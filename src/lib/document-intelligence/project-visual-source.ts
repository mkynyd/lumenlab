import type { PipelineResult } from "@/lib/document-pipeline/pipeline";
import type { DocumentBlock } from "@/lib/document-pipeline/types";
import { PIPELINE_VERSION } from "@/lib/document-pipeline/version";
import { extractOfflinePdfPages } from "@/lib/files/document-structure-backfill-pdf";

export const MAX_SOURCE_BYTES = 40 * 1024 * 1024;

export async function localProjectPdf(data: Buffer, onPage?: (current: number, total: number) => Promise<void>): Promise<PipelineResult> {
  const started = new Date().toISOString();
  if (data.length > MAX_SOURCE_BYTES) throw new RangeError("PDF 超出本地解析限制");
  const pages = await extractOfflinePdfPages(data, onPage);
  const blocks: Extract<DocumentBlock, { type: "text" }>[] = pages.flatMap((content, i) => content
    ? [{ type: "text", content, id: crypto.randomUUID(), pageNumber: i + 1 }]
    : []);
  return {
    content: blocks.map(block => `第 ${block.pageNumber} 页\n${block.content}`).join("\n\n"),
    status: "parsed", blocks, assets: [],
    metadata: {
      parser: "pdf-local", sourceKind: "pdf", pipelineVersion: PIPELINE_VERSION,
      pageCount: pages.length, assetCount: 0, parseStartedAt: started,
      parseCompletedAt: new Date().toISOString(), parseWarnings: ["云解析不可用，已改用本地 PDF 文字层"],
    },
  };
}

// Keep one document open for the bounded page sample. Never render all pages.
export async function openPdfRenderer(data: Buffer) {
  const [{ createCanvas }, { getDocument }] = await Promise.all([
    import("@napi-rs/canvas"), import("pdfjs-dist/legacy/build/pdf.mjs"),
  ]);
  const task = getDocument({
    data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false,
    maxImageSize: 24_000_000, verbosity: 0,
  });
  return {
    close: () => task.destroy(),
    async render(n: number) {
      const page = await (await task.promise).getPage(n);
      try {
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2, 1600 / Math.max(base.width, base.height)) });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
        return canvas.toBuffer("image/png");
      } finally {
        page.cleanup();
      }
    },
  };
}

// Native PPTX image blocks use the slide's p:pic ordinal. Resolve only local
// raster relationships from that slide, never external links or arbitrary paths.
export async function openSlideImages(data: Buffer) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const slides = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a,b) => a.localeCompare(b, "en", { numeric: true }));
  const seen = new Set<string>();
  return async (assetId: string) => {
    const coords = /^slide-(\d+)-image-(\d+)$/.exec(assetId);
    if (!coords) return;
    const path = slides[Number(coords[1]) - 1];
    if (!path) return;
    const xml = await zip.file(path)?.async("string");
    const rels = await zip.file(path.replace("slides/", "slides/_rels/") + ".rels")?.async("string");
    if (!xml || !rels) return;
    const pic = xml.match(/<p:pic\b[^>]*>[\s\S]*?<\/p:pic>/g)?.[Number(coords[2]) - 1];
    const id = pic?.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/)?.[1];
    if (!id) return;
    const relation = rels.match(/<Relationship\s[^>]+>/g)?.find(tag => tag.match(/\bId="([^"]+)"/)?.[1] === id);
    if (!relation || /TargetMode="External"/i.test(relation)) return;
    const target = relation.match(/\bTarget="(?:\.\.\/|\/ppt\/)(media\/[\w.-]+\.(?:png|jpe?g|webp))"/i)?.[1];
    if (!target || seen.has(target)) return;
    seen.add(target);
    const entry = zip.file("ppt/" + target);
    if (!entry) return;
    const chunks: Buffer[] = [];
    let bytes = 0;
    return new Promise<Buffer | undefined>((resolve, reject) => {
      const stream = entry.nodeStream("nodebuffer");
      stream.on("error", reject).on("end", () => resolve(Buffer.concat(chunks))).on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) {
          stream.pause();
          resolve(undefined);
        } else chunks.push(chunk);
      }).resume();
    });
  };
}
