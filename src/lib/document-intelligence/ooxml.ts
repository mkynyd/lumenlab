/**
 * P2 OOXML object parser. It keeps slide/section/page identity and marks every
 * object it cannot decode (OLE, MathType, diagram) instead of flattening the
 * deck into one Markdown blob.
 */
import JSZip from "jszip";
import { readOmml } from "./omml";
import type {
  DocumentBlock,
  FormulaBlock,
  HeadingBlock,
  ImageBlock,
  TableBlock,
  TextBlock,
} from "@/lib/document-pipeline/types";

export interface OfficeParseResult {
  blocks: DocumentBlock[];
  warnings: Array<{ code: string; message: string; pageNumber?: number }>;
  pageCount: number;
  objectCounts: Record<string, number>;
}

let blockSequence = 0;
function nextId(prefix: string): string {
  blockSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${blockSequence}`;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

function textsOf(xml: string, tag: "a:t" | "w:t"): string[] {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?(?<!/)>([\\s\\S]*?)</${tag}>`, "g");
  return [...xml.matchAll(pattern)].map((match) => decodeXmlEntities(match[1]));
}

function countMatches(xml: string, tag: string): number {
  return [...xml.matchAll(new RegExp(`<${tag}[\\s>]`, "g"))].length;
}

function tableToMarkdown(xml: string, cellTag: "a:tc" | "w:tc", textTag: "a:t" | "w:t"): string {
  const rows = [...xml.matchAll(new RegExp(`<${cellTag === "a:tc" ? "a:tr" : "w:tr"}[\\s>][\\s\\S]*?</${cellTag === "a:tc" ? "a:tr" : "w:tr"}>`, "g"))];
  return rows
    .map((row) => {
      const cells = [...row[0].matchAll(new RegExp(`<${cellTag}[\\s>][\\s\\S]*?</${cellTag}>`, "g"))];
      return `| ${cells.map((cell) => textsOf(cell[0], textTag).join(" ").replace(/\|/g, "/").trim()).join(" | ")} |`;
    })
    .join("\n");
}

async function slidePaths(zip: JSZip): Promise<string[]> {
  const files = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  return files.sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0));
}

export async function parsePptxToBlocks(buffer: Buffer): Promise<OfficeParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const blocks: DocumentBlock[] = [];
  const warnings: OfficeParseResult["warnings"] = [];
  const counts: Record<string, number> = {};
  const slides = await slidePaths(zip);

  for (const [index, path] of slides.entries()) {
    const pageNumber = index + 1;
    const xml = await zip.file(path)!.async("string");
    const isTitle = index === 0;

    const paragraphs = [...xml.matchAll(/<a:p[\s>][\s\S]*?<\/a:p>/g)].map((match) => textsOf(match[0], "a:t").join("").trim()).filter(Boolean);
    paragraphs.forEach((text, paragraphIndex) => {
      const block: TextBlock | HeadingBlock =
        isTitle && paragraphIndex === 0
          ? { type: "heading", id: nextId("h"), content: text, level: 1, pageNumber }
          : { type: "text", id: nextId("t"), content: text, pageNumber };
      blocks.push(block);
      counts[block.type] = (counts[block.type] ?? 0) + 1;
    });

    for (const match of xml.matchAll(/<a:tbl[\s>][\s\S]*?<\/a:tbl>/g)) {
      const markdown = tableToMarkdown(match[0], "a:tc", "a:t");
      if (!markdown) continue;
      const block: TableBlock = { type: "table", id: nextId("tb"), markdown, caption: `第 ${pageNumber} 页表格`, pageNumber };
      blocks.push(block);
      counts.table = (counts.table ?? 0) + 1;
    }

    const pictureCount = countMatches(xml, "p:pic");
    for (let offset = 0; offset < pictureCount; offset += 1) {
      const block: ImageBlock = {
        type: "image",
        id: nextId("img"),
        assetId: `slide-${pageNumber}-image-${offset + 1}`,
        relativePath: "",
        pageNumber,
        analysisStatus: "pending",
      };
      blocks.push(block);
      counts.image = (counts.image ?? 0) + 1;
    }

    // MathType/Visio objects remain OLE streams. A converted deck still carries
    // them, so they are recorded explicitly as formula objects with no MathML.
    for (const match of xml.matchAll(/<p:oleObj[\s>][\s\S]*?<\/p:oleObj>/g)) {
      const progId = /progId="([^"]+)"/.exec(match[0])?.[1] ?? "OLE";
      const isEquation = /Equation|MathType/i.test(progId);
      const block: FormulaBlock = {
        type: "formula",
        id: nextId("f"),
        content: "",
        latex: undefined,
        pageNumber,
        source: "ole_embedded",
        progId,
        unparsedReason: isEquation ? "math_type_ole_without_mathml" : "unsupported_ole_object",
      };
      blocks.push(block);
      counts.formula = (counts.formula ?? 0) + 1;
      warnings.push({ code: "ole_object_unparsed", message: `${progId} 未解出内容，已标记为对象`, pageNumber });
    }

    for (const [mathXml] of xml.matchAll(/<m:oMath\b[^>]*?(?:\/>|>[\s\S]*?<\/m:oMath>)/g)) {
      const { content, issues } = readOmml(mathXml);
      if (issues.length) {
        warnings.push({ code: "omml_partial", message: `公式需核对：${issues.join("、")}`, pageNumber });
      }
      const block: FormulaBlock = {
        type: "formula",
        id: nextId("f"),
        content,
        mathml: mathXml,
        pageNumber,
        source: "omml",
      };
      blocks.push(block);
      counts.formula = (counts.formula ?? 0) + 1;
    }
  }

  return { blocks, warnings, pageCount: slides.length, objectCounts: counts };
}

export async function parseDocxToBlocks(buffer: Buffer): Promise<OfficeParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) throw new Error("DOCX 缺少 word/document.xml");
  const blocks: DocumentBlock[] = [];
  const warnings: OfficeParseResult["warnings"] = [];
  const counts: Record<string, number> = {};
  let pageNumber = 1;

  const body = /<w:body[\s>][\s\S]*<\/w:body>/.exec(xml)?.[0] ?? xml;
  const tokens = body.match(/<w:p[\s>][\s\S]*?<\/w:p>|<w:tbl[\s>][\s\S]*?<\/w:tbl>/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith("<w:tbl")) {
      const markdown = tableToMarkdown(token, "w:tc", "w:t");
      if (markdown) {
        blocks.push({ type: "table", id: nextId("tb"), markdown, caption: `第 ${pageNumber} 页表格`, pageNumber });
        counts.table = (counts.table ?? 0) + 1;
      }
      continue;
    }
    const style = /<w:pStyle w:val="([^"]+)"/.exec(token)?.[1];
    const text = textsOf(token, "w:t").join("").trim();
    if (text) {
      if (/^Heading\d|^Title/i.test(style ?? "")) {
        const level = Number(/Heading(\d)/.exec(style ?? "")?.[1] ?? 1);
        blocks.push({ type: "heading", id: nextId("h"), content: text, level, pageNumber });
        counts.heading = (counts.heading ?? 0) + 1;
      } else {
        blocks.push({ type: "text", id: nextId("t"), content: text, pageNumber });
        counts.text = (counts.text ?? 0) + 1;
      }
    }
    if (/<w:br w:type="page"/.test(token)) pageNumber += 1;
  }

  const pictureCount = countMatches(body, "w:drawing");
  for (let offset = 0; offset < pictureCount; offset += 1) {
    blocks.push({
      type: "image",
      id: nextId("img"),
      assetId: `docx-image-${offset + 1}`,
      relativePath: "",
      pageNumber,
      analysisStatus: "pending",
    });
    counts.image = (counts.image ?? 0) + 1;
  }

  const equationCount = countMatches(body, "m:oMath");
  for (let offset = 0; offset < equationCount; offset += 1) {
    warnings.push({ code: "omml_equation_kept_as_markup", message: "DOCX 公式保留 OMML 标记，未转 LaTeX" });
    counts.formula = (counts.formula ?? 0) + 1;
  }

  return { blocks, warnings, pageCount: pageNumber, objectCounts: counts };
}

export async function parseXlsxToBlocks(buffer: Buffer): Promise<OfficeParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const sheetFiles = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort();
  const blocks: DocumentBlock[] = [];
  const counts: Record<string, number> = {};
  for (const [index, file] of sheetFiles.entries()) {
    const xml = await zip.file(file)!.async("string");
    const rows = [...xml.matchAll(/<row[\s>][\s\S]*?<\/row>/g)].map((row) =>
      [...row[0].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((cell) => decodeXmlEntities(cell[1]).trim())
    );
    const markdown = rows.filter((row) => row.length).map((row) => `| ${row.join(" | ")} |`).join("\n");
    if (!markdown) continue;
    blocks.push({
      type: "table",
      id: nextId("tb"),
      markdown,
      caption: `工作表 ${index + 1}`,
      pageNumber: index + 1,
    });
    counts.table = (counts.table ?? 0) + 1;
  }
  return { blocks, warnings: [], pageCount: sheetFiles.length, objectCounts: counts };
}

export async function parseOoxml(buffer: Buffer, filename: string): Promise<OfficeParseResult> {
  const extension = filename.toLowerCase().split(".").pop();
  if (extension === "pptx") return parsePptxToBlocks(buffer);
  if (extension === "docx") return parseDocxToBlocks(buffer);
  if (extension === "xlsx") return parseXlsxToBlocks(buffer);
  throw new Error(`不支持的 OOXML 类型：${filename}`);
}
