// @vitest-environment node
import { expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
import JSZip from "jszip";
import sharp from "sharp";
import { DocumentPipeline } from "@/lib/document-pipeline/pipeline";
import { callTaskModel } from "@/lib/task-runtime/model-call";
import { localProjectPdf } from "./project-visual-source";
import { supplementProjectVisual } from "./project-visual";

vi.mock("@/lib/task-runtime/model-call", () => ({ callTaskModel: vi.fn() }));

const scope = { userId: "test", projectId: "project", fileId: "file", attempt: 0 };
const image = () => sharp(Buffer.from('<svg width="320" height="128"><path d="M20 10L100 110L290 10" fill="none" stroke="black" stroke-width="6"/></svg>')).png().toBuffer();

it("skips blank leading pages and text layers, keeps physical scan pages and bounds the sample", async () => {
  const doc = new PDFDocument({ size: [320, 320], margin: 0 });
  const buffers: Buffer[] = [];
  doc.on("data", chunk => buffers.push(chunk));
  const done = new Promise<void>(resolve => doc.on("end", resolve));
  doc.addPage().text("native text");
  const png = await image();
  for (let i = 0; i < 5; i++) doc.addPage().image(png, 0, 0);
  doc.end();
  await done;
  const data = Buffer.concat(buffers);
  const result = await localProjectPdf(data);
  expect(result.metadata.pageCount).toBe(7);
  expect(result.content).toContain("native text");
  vi.mocked(callTaskModel).mockResolvedValue({ text: "手写公式", costMicros: 999 });
  await supplementProjectVisual(result, scope, async () => data);
  expect(callTaskModel).toHaveBeenCalledTimes(3);
  expect(result.metadata.visualRead).toMatchObject({ transcribed: 3, partial: true });
  expect(result.blocks.map(b => b.pageNumber)).toEqual([2,3,4,5]);
  expect(result.content).toContain("第 3 页·图像转写");
  expect(result.content).toContain("native text");
});

it("resolves only the embedded raster on a sparse PPTX slide and never charges on retry", async () => {
  const zip = new JSZip();
  zip.file("ppt/slides/slide1.xml", '<p:pic><a:blip r:embed="rId2"/></p:pic>');
  zip.file("ppt/slides/_rels/slide1.xml.rels", '<Relationship Id="rId2" Target="../media/notes.png"/>');
  zip.file("ppt/media/notes.png", await image());
  zip.file("ppt/slides/slide2.xml", '<a:p><a:t>这是已有完整正文的一页课件，不需要对这张课件里的装饰图片进行分析。</a:t></a:p><p:pic><a:blip r:embed="rId2"/></p:pic>');
  const data = await zip.generateAsync({ type: "nodebuffer" });
  const result = await new DocumentPipeline().run({
    filename: "slides.pptx", mimeType: "", userId: "test", fileAssetId: "file", data, apiKeys: {},
  });
  const model = vi.mocked(callTaskModel).mockClear().mockResolvedValue({ text: "$x^2$", costMicros: 999 });
  await supplementProjectVisual(result, scope, async () => data);
  expect(model).toHaveBeenCalledTimes(1);
  expect(result.content).toContain("$x^2$");
  expect(result.metadata.visualRead).toEqual({ candidates: 1, attempted: 1, transcribed: 1, partial: false });
  await supplementProjectVisual(result, { ...scope, attempt: 1 }, async () => data);
  expect(model).toHaveBeenCalledTimes(1);
});

it("rechecks queued images before storage access and again before a paid call", async () => {
  const read = vi.fn(image);
  const model = vi.mocked(callTaskModel).mockClear();
  for (const currentInitially of [false, true]) {
    const isCurrent = vi.fn().mockResolvedValueOnce(currentInitially).mockResolvedValue(false);
    const result = await supplementProjectVisual({
      status: "parsed", content: "", blocks: [], assets: [],
      metadata: { parser: "direct-image", pipelineVersion: "1", sourceKind: "image",
        assetCount: 0, parseStartedAt: "", parseCompletedAt: "", parseWarnings: [] },
    }, { ...scope, isCurrent }, read);
    expect(isCurrent).toHaveBeenCalledTimes(currentInitially ? 2 : 1);
    expect(result.metadata.visualRead?.attempted).toBe(0);
  }
  expect(read).toHaveBeenCalledOnce();
  expect(model).not.toHaveBeenCalled();
});
