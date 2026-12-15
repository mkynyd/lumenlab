// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest";
import JSZip from "jszip";
import { DocumentPipeline } from "../pipeline";
import * as mineru from "@/lib/parse/mineru";

vi.mock("@/lib/parse/mineru", async (original) => ({
  ...await original<typeof mineru>(), parseFileWithMinerU: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function makeInput(
  filename: string,
  mimeType: string,
  data: Buffer,
  apiKeys: { mineru?: string } = {}
) {
  return {
    userId: "u1",
    fileAssetId: "f1",
    filename,
    mimeType,
    data,
    apiKeys,
  };
}

describe("DocumentPipeline", () => {
  it("recovers slide numbers on 401 and scopes the cooldown to the rejected token", async () => {
    const deck = new JSZip();
    deck.file("ppt/slides/slide1.xml", "<a:p><a:t>能量</a:t></a:p>");
    deck.file("ppt/slides/slide2.xml", "<a:p><a:t>功率</a:t></a:p>");
    const input = makeInput("slides.pptx", "application/octet-stream", await deck.generateAsync({ type: "nodebuffer" }), { mineru: "expired" });
    vi.mocked(mineru.parseFileWithMinerU).mockRejectedValueOnce(new mineru.MinerUError(401, "unauthorized"));
    for (let i = 0; i < 2; i++) {
      const result = await new DocumentPipeline().run(input);
      expect(result.metadata.parser).toBe("office-local");
      expect(result.blocks.map(b => b.pageNumber)).toEqual([1, 2]);
      expect(result.metadata.parseWarnings.join("")).toContain("鉴权失败");
    }
    expect(mineru.parseFileWithMinerU).toHaveBeenCalledTimes(1);
    const failure = new mineru.MinerUError(500, "cloud failure");
    vi.mocked(mineru.parseFileWithMinerU).mockRejectedValueOnce(failure);
    await expect(new DocumentPipeline().run({ ...input, apiKeys: { mineru: "rotated" } })).rejects.toBe(failure);
    const denied = new mineru.MinerUError(401, "rejected");
    vi.mocked(mineru.parseFileWithMinerU).mockRejectedValueOnce(denied);
    await expect(new DocumentPipeline().run({ ...input, filename: "slides.pdf" })).rejects.toBe(denied);
  });

  it("parses a text file without vision", async () => {
    const pipeline = new DocumentPipeline();
    const result = await pipeline.run(makeInput("note.md", "text/markdown", Buffer.from("Hello world")));

    expect(result.content).toBe("Hello world");
    expect(result.status).toBe("parsed");
  });

  it("throws for unsupported file types", async () => {
    const pipeline = new DocumentPipeline();
    await expect(
      pipeline.run(makeInput("song.mp3", "audio/mpeg", Buffer.from("mp3")))
    ).rejects.toThrow("不支持的文件类型: .mp3");
  });

  it.each([["small", 512], ["large", 21 * 1024 * 1024]])("routes a %s PDF to MinerU", async (size, bytes) => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# Parsed PDF",
      assets: [],
      metadata: { parser: "mineru-pipeline", taskId: "task-pdf", parsedAt: new Date().toISOString() },
    });

    const result = await new DocumentPipeline().run(
      makeInput(size + ".pdf", "application/pdf", Buffer.alloc(bytes), { mineru: "token" })
    );

    expect(mineru.parseFileWithMinerU).toHaveBeenCalledTimes(1);
    expect(result.metadata).toMatchObject({ parser: "mineru-pdf", sourceKind: "pdf" });
    expect(result.content).toContain("# Parsed PDF");
  });

  it("passes source page and formula blocks to persistence while rendering Markdown separately", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# Display text",
      assets: [],
      layout: { pageCount: 3, entries: [{ pageNumber: 2, type: "equation", text: "x^2" }] },
      metadata: { parser: "mineru-pipeline", taskId: "task-pdf", parsedAt: new Date().toISOString() },
    });

    const result = await new DocumentPipeline().run(
      makeInput("formula.pdf", "application/pdf", Buffer.from("pdf"), { mineru: "token" })
    );

    expect(result.content).toContain("# Display text");
    expect(result.metadata.pageCount).toBe(3);
    expect(result.structureBlocks).toMatchObject([{ type: "formula", pageNumber: 2, latex: "x^2" }]);
  });

  it("reports missing MinerU access for PDFs before an upstream request", async () => {
    const pipeline = new DocumentPipeline();
    await expect(pipeline.run(makeInput("doc.pdf", "application/pdf", Buffer.from("pdf"))))
      .rejects.toThrow("MinerU Token");
    expect(mineru.parseFileWithMinerU).not.toHaveBeenCalled();
  });

  it("rejects PDFs above the MinerU 200MB limit with a clear error", async () => {
    const pipeline = new DocumentPipeline();
    await expect(
      pipeline.run(
        makeInput("huge.pdf", "application/pdf", Buffer.alloc(200 * 1024 * 1024 + 1), {
          mineru: "token",
        })
      )
    ).rejects.toThrow("PDF 文件超过 200MB 解析上限");
    expect(mineru.parseFileWithMinerU).not.toHaveBeenCalled();
  });
});
