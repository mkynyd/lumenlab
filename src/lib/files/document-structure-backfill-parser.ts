import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { convertWithLibreOffice } from "@/lib/artifacts/runtime/office";
import { parseOoxml } from "@/lib/document-intelligence/ooxml";
import { readOmml } from "@/lib/document-intelligence/omml";
import type { DocumentBlock } from "@/lib/document-pipeline/types";
import { extractOfflinePdfPages } from "./document-structure-backfill-pdf";

export class BackfillSkip extends Error {}

async function convertDoc(buffer: Buffer) {
  if (process.platform !== "linux") throw new BackfillSkip("sandbox_unavailable");
  const dir = await mkdtemp(join(tmpdir(), "backfill-"));
  try {
    const inputPath = join(dir, "source.doc");
    await writeFile(inputPath, buffer);
    const result = await convertWithLibreOffice({
      inputPath, outputDir: dir, target: "docx", isolate: true, timeoutMs: 45_000,
    });
    if (!result.ok || !result.outputPath) throw new BackfillSkip("doc_conversion_failed");
    return await readFile(result.outputPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// The old parser enumerates slideN.xml numerically. The actual deck order is in sldIdLst.
async function slidePositions(zip: JSZip) {
  const presentation = await zip.file("ppt/presentation.xml")?.async("string");
  const rels = await zip.file("ppt/_rels/presentation.xml.rels")?.async("string");
  if (!presentation || !rels) throw new BackfillSkip("slide_order_unknown");
  const targets = new Map<string, string>();
  for (const [tag] of rels.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = /\sId=["']([^"']+)["']/.exec(tag)?.[1];
    const slide = /\sTarget=["'](?:\/ppt\/)?slides\/slide(\d+)\.xml["']/.exec(tag)?.[1];
    if (id && slide) targets.set(id, slide);
  }
  const order = [...presentation.matchAll(/<p:sldId\b[^>]*?\sr:id=["']([^"']+)["']/g)]
    .map(match => targets.get(match[1]));
  const slides = Object.keys(zip.files).flatMap(name => /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1] ?? [])
    .sort((a, b) => Number(a) - Number(b));
  if (!order.length || order.length > 2000 || new Set(order).size !== order.length ||
      order.some(id => !id || !slides.includes(id))) throw new BackfillSkip("slide_order_unknown");
  return { pages: order.length, positions: slides.map(id => order.indexOf(id) + 1) };
}

export async function parseBackfillOriginal(buffer: Buffer, extension: string) {
  const warnings = new Set<string>();
  let pages = 0;
  const blocks: DocumentBlock[] = [];
  if (extension === ".pdf") {
    const text = await extractOfflinePdfPages(buffer);
    pages = text.length;
    text.forEach((content, i) => {
      if (content.includes("\0")) warnings.add("nul_replaced");
      if (content) blocks.push({ type: "text", id: "pdf-" + (i + 1), content: content.replaceAll("\0", "\uFFFD"), pageNumber: i + 1 });
    });
  } else if (extension === ".md" || extension === ".txt") {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    blocks.push({ type: "text", id: "text", content, pageNumber: 0, preserveMarkdown: extension === ".md" });
  } else if ([".doc", ".docx", ".pptx"].includes(extension)) {
    const data = extension === ".doc" ? await convertDoc(buffer) : buffer;
    const zip = await JSZip.loadAsync(data);
    const entries = Object.values(zip.files);
    let xmlBytes = 0;
    for (const entry of entries) {
      if (!/\.(xml|rels)$/i.test(entry.name)) continue;
      // JSZip stores central-directory sizes on the compressed entry.
      const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
      if (size === undefined || size < 0 || size > 24_000_000) throw new BackfillSkip("xml_limit");
      xmlBytes += size;
    }
    if (entries.length > 20_000 || xmlBytes > 96_000_000) throw new BackfillSkip("archive_limit");
    const deck = extension === ".pptx" ? await slidePositions(zip) : null;
    const result = await parseOoxml(data, deck ? "source.pptx" : "source.docx");
    for (const warning of result.warnings) warnings.add(warning.code);
    pages = deck?.pages ?? 0;
    for (const block of result.blocks) {
      const page = deck ? deck.positions[(block.pageNumber ?? 0) - 1] : 0;
      if (deck && !page) continue; // orphan slide part
      block.pageNumber = page;
      if (deck) block.slideNumber = page;
      if (block.type === "table") block.caption = page ? "第 " + page + " 页表格" : undefined;
      if (block.type === "image") {
        block.analysisStatus = "skipped";
        block.skipReason = "offline";
        if (deck) block.assetId = block.assetId.replace(/^slide-\d+/, "slide-" + page);
        warnings.add("images_unread");
      }
      blocks.push(block);
    }
    if (deck) {
      blocks.sort((a, b) => (a.pageNumber ?? 0) - (b.pageNumber ?? 0));
    } else {
      const xml = await zip.file("word/document.xml")!.async("string");
      warnings.delete("omml_equation_kept_as_markup");
      for (const [mathml] of xml.matchAll(/<m:oMath\b[^>]*?(?:\/>|>[\s\S]*?<\/m:oMath>)/g)) {
        const { content, issues } = readOmml(mathml);
        if (issues.length || !content) warnings.add("omml_partial");
        blocks.push({ id: "math-" + blocks.length, type: "formula", source: "omml", pageNumber: 0, content, mathml });
      }
    }
  } else throw new BackfillSkip("unsupported");
  if (blocks.length > 40_000) throw new BackfillSkip("object_limit");
  return { blocks, pages, warnings };
}
