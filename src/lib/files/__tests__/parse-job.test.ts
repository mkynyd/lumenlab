import { describe, it, expect, vi, beforeEach } from "vitest";
import { callTaskModel } from "@/lib/task-runtime/model-call";
import { parseFileContent, parseFileAsset, rewriteAssetReferences, runParseStages } from "../parse-job";
import * as storage from "@/lib/storage/object-storage";
import * as providerAccess from "@/lib/data/provider-access";
import * as mineru from "@/lib/parse/mineru";
import * as vectorStore from "@/lib/rag/vector-store";
import * as projectIndex from "@/lib/rag/project-index";
import * as embedding from "@/lib/rag/embedding";
import { prisma } from "@/lib/db";

vi.mock("@/lib/storage/object-storage");
vi.mock("@/lib/task-runtime/model-call", () => ({ callTaskModel: vi.fn() }));
vi.mock("@/lib/data/provider-access");
vi.mock("@/lib/parse/mineru");
vi.mock("@/lib/rag/vector-store");
vi.mock("@/lib/rag/project-index");
vi.mock("@/lib/rag/embedding");

vi.mock("@/lib/db", () => ({
  prisma: {
    $executeRaw: vi.fn(async () => 1),
    fileAsset: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    fileAssetResource: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    fileParseJob: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    documentParseRun: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    documentPage: { createMany: vi.fn() },
    documentObject: { createMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  },
}));

describe("parseFileContent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(storage.readStoredObject).mockResolvedValue(Buffer.from("content"));
    vi.mocked(providerAccess.getProviderApiKey).mockResolvedValue("key");
    vi.mocked(prisma.fileAsset.update).mockResolvedValue({} as never);
    vi.mocked(prisma.fileAsset.findUnique).mockResolvedValue({ processingMetadata: {} } as never);
    vi.mocked(prisma.documentParseRun.create).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.update).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.updateMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.documentPage.createMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.documentObject.createMany).mockResolvedValue({ count: 0 } as never);
  });

  it("routes text files to text-local parser", async () => {
    const result = await parseFileContent({
      userId: "u1",
      file: {
        id: "f1",
        originalName: "notes.md",
        mimeType: "text/markdown",
        storageProvider: "local",
        storagePath: "files/f1.md",
        processingMetadata: {},
      },
    });
    expect(result.metadata.parser).toBe("text-local");
  });

  it("routes project PDFs through MinerU", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# PDF",
      assets: [],
      metadata: { parser: "mineru-pipeline", taskId: "task-pdf", parsedAt: new Date().toISOString() },
    });
    const result = await parseFileContent({
      userId: "u1",
      file: {
        id: "f1",
        originalName: "doc.pdf",
        mimeType: "application/pdf",
        storageProvider: "local",
        storagePath: "files/f1.pdf",
        processingMetadata: {},
      },
    });
    expect(result.metadata.parser).toBe("mineru-pdf");
  });

  it("routes office files to mineru-office parser", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# Slide",
      assets: [],
      metadata: {
        parser: "mineru-pipeline" as const,
        taskId: "task-1",
        parsedAt: new Date().toISOString(),
      },
    });
    const result = await parseFileContent({
      userId: "u1",
      file: {
        id: "f1",
        originalName: "slides.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        storageProvider: "local",
        storagePath: "files/f1.pptx",
        processingMetadata: {},
      },
    });
    expect(result.metadata.parser).toBe("mineru-office");
  });
});

describe("rewriteAssetReferences", () => {
  it("rewrites markdown image references", () => {
    const map = new Map<string, string>([["pics/chart.png", "/api/files/f1/resources/r1"]]);
    const content = "![chart](pics/chart.png)";
    expect(rewriteAssetReferences(content, map)).toBe("![chart](/api/files/f1/resources/r1)");
  });

  it("rewrites html img src references", () => {
    const map = new Map<string, string>([["images/diagram.png", "/api/files/f1/resources/r2"]]);
    const content = '<img src="images/diagram.png" alt="diagram" width="400">';
    expect(rewriteAssetReferences(content, map)).toBe(
      '<img src="/api/files/f1/resources/r2" alt="diagram" width="400">'
    );
  });

  it("rewrites multiple references", () => {
    const map = new Map<string, string>([
      ["a.png", "/api/files/f1/resources/ra"],
      ["b.png", "/api/files/f1/resources/rb"],
    ]);
    const content = "![a](a.png) and <img src=\"b.png\" />";
    expect(rewriteAssetReferences(content, map)).toBe(
      "![a](/api/files/f1/resources/ra) and <img src=\"/api/files/f1/resources/rb\" />"
    );
  });

  it("leaves external urls unchanged", () => {
    const map = new Map<string, string>([["pics/chart.png", "/api/files/f1/resources/r1"]]);
    const content = "![external](https://example.com/img.png) ![local](pics/chart.png)";
    expect(rewriteAssetReferences(content, map)).toBe(
      "![external](https://example.com/img.png) ![local](/api/files/f1/resources/r1)"
    );
  });

  it("leaves anchors unchanged", () => {
    const map = new Map<string, string>([["pics/chart.png", "/api/files/f1/resources/r1"]]);
    const content = "![section](#intro) ![image](pics/chart.png)";
    expect(rewriteAssetReferences(content, map)).toBe(
      "![section](#intro) ![image](/api/files/f1/resources/r1)"
    );
  });

  it("leaves unmapped paths unchanged", () => {
    const map = new Map<string, string>();
    const content = "![other](pics/other.png)";
    expect(rewriteAssetReferences(content, map)).toBe(content);
  });

  it("returns original content when map is empty", () => {
    const content = "![chart](pics/chart.png)";
    expect(rewriteAssetReferences(content, new Map())).toBe(content);
  });

  it("rewrites markdown image references with URL-encoded paths", () => {
    const map = new Map<string, string>([
      ["pics/my chart.png", "/api/files/f1/resources/r1"],
    ]);
    const content = "![chart](pics/my%20chart.png)";
    expect(rewriteAssetReferences(content, map)).toBe(
      "![chart](/api/files/f1/resources/r1)"
    );
  });

  it("rewrites html img src references with URL-encoded paths", () => {
    const map = new Map<string, string>([
      ["images/my diagram.png", "/api/files/f1/resources/r2"],
    ]);
    const content = '<img src="images/my%20diagram.png" alt="diagram">';
    expect(rewriteAssetReferences(content, map)).toBe(
      '<img src="/api/files/f1/resources/r2" alt="diagram">'
    );
  });

  it("rewrites paths with encoded parentheses and brackets", () => {
    const map = new Map<string, string>([
      ["pics/chart (v2) [final].png", "/api/files/f1/resources/r3"],
    ]);
    const content = "![chart](pics/chart%20%28v2%29%20%5Bfinal%5D.png)";
    expect(rewriteAssetReferences(content, map)).toBe(
      "![chart](/api/files/f1/resources/r3)"
    );
  });

  it("rewrites mixed external URLs, anchors, and asset references", () => {
    const map = new Map<string, string>([
      ["pics/my chart.png", "/api/files/f1/resources/r1"],
      ["images/diagram.png", "/api/files/f1/resources/r2"],
    ]);
    const content = [
      "![external](https://example.com/img.png)",
      "![anchor](#section)",
      '![encoded](pics/my%20chart.png)',
      '<img src="images/diagram.png" alt="local">',
    ].join("\n\n");
    expect(rewriteAssetReferences(content, map)).toBe(
      [
        "![external](https://example.com/img.png)",
        "![anchor](#section)",
        "![encoded](/api/files/f1/resources/r1)",
        '<img src="/api/files/f1/resources/r2" alt="local">',
      ].join("\n\n")
    );
  });
});

describe("parseFileAsset", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(storage.readStoredObject).mockResolvedValue(Buffer.from("pptx"));
    vi.mocked(storage.uploadObjectBuffer).mockResolvedValue({
      provider: "local",
      key: "users/u1/file-assets/f1/resources/RESOURCE_ID/filename.png",
    });
    vi.mocked(providerAccess.getProviderApiKey).mockResolvedValue("key");
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValue({
      id: "f1",
      userId: "u1",
      originalName: "slides.pptx",
      mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      projectId: "p1",
      enhancedContent: null,
      contentFingerprint: "sha256:v1:previous",
      processingMetadata: {},
      status: "parsing",
    } as never);
    vi.mocked(prisma.fileAsset.update).mockResolvedValue({} as never);
    vi.mocked(prisma.fileAsset.findUnique).mockResolvedValue({ processingMetadata: {} } as never);
    vi.mocked(prisma.documentParseRun.create).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.update).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.updateMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.documentPage.createMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.documentObject.createMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.fileAssetResource.findMany).mockResolvedValue([]);
    vi.mocked(prisma.fileAssetResource.deleteMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.fileAssetResource.createMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.fileAsset.findUnique).mockResolvedValue({ processingMetadata: {} } as never);
    vi.mocked(prisma.documentParseRun.create).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.update).mockResolvedValue({} as never);
    vi.mocked(prisma.documentParseRun.updateMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.documentPage.createMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.documentObject.createMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.fileAsset.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.fileParseJob.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.fileParseJob.upsert).mockResolvedValue({
      id: "job-1",
      userId: "u1",
      fileAssetId: "f1",
      status: "pending",
      stage: "pending",
      attempt: 0,
    } as never);
    vi.mocked(prisma.fileParseJob.findUnique).mockResolvedValue({
      fileAsset: { importBatchId: null },
      id: "job-1",
      userId: "u1",
      fileAssetId: "f1",
      status: "pending",
      stage: "pending",
      attempt: 0,
    } as never);
    vi.mocked(prisma.fileParseJob.update).mockResolvedValue({} as never);
    vi.mocked(projectIndex.generateFileIndexMetadata).mockResolvedValue({
      summary: "Summary",
      keywords: ["a", "b"],
    });
    vi.mocked(vectorStore.createDocumentChunks).mockResolvedValue(1);
    vi.mocked(embedding.embedChunksForFile).mockResolvedValue({
  total: 0,
  embedded: 0,
});
    vi.mocked(projectIndex.refreshProjectIndex).mockResolvedValue("project index");
  });


  it("saves project image text to search chunks and page 1 under the uploader", async () => {
    const { default: sharp } = await import("sharp");
    const png = await sharp(Buffer.from('<svg width="256" height="128"><path d="M0 0L220 120" stroke="black" stroke-width="6"/></svg>')).png().toBuffer();
    vi.mocked(storage.readStoredObject).mockResolvedValue(png);
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValue({
      id: "f1", userId: "u1", projectId: "p1", originalName: "notes.png", mimeType: "image/png",
      processingMetadata: { mediaReady: true }, storageProvider: "local", storagePath: "notes.png",
    } as never);
    vi.mocked(callTaskModel).mockResolvedValue({ text: "手写初值 $x(0)$", costMicros: 888 });
    await parseFileAsset({ userId: "u1", fileId: "f1" });
    expect(prisma.fileAsset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "f1", userId: "u1" } }));
    expect(callTaskModel).toHaveBeenCalledWith(expect.objectContaining({
      ctx: { userId: "u1", projectId: "p1" }, role: "vision", maxOutputTokens: 1000,
    }));
    expect(prisma.documentPage.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      pageNumber: 1, metadata: expect.objectContaining({ rawText: expect.stringContaining("手写初值") }),
    })] });
    expect(vectorStore.createDocumentChunks).toHaveBeenCalledWith(expect.objectContaining({
      textContent: expect.stringContaining("手写初值"), blocks: [expect.objectContaining({ pageNumber: 1 })],
    }));
    vi.mocked(callTaskModel).mockRejectedValue(new Error("quota"));
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValue({
      id: "f1", userId: "u1", projectId: "p1", originalName: "notes.png", mimeType: "image/png",
      processingMetadata: { parseRunId: "previous" }, textContent: "已有正文",
    } as never);
    vi.mocked(prisma.fileAsset.update).mockClear();
    await parseFileAsset({ userId: "u1", fileId: "f1" });
    expect(vi.mocked(prisma.fileAsset.update).mock.calls.some(([args]) => "textContent" in args.data)).toBe(false);
    expect(vectorStore.createDocumentChunks).toHaveBeenCalledTimes(1);
  });

  it("marks a stored image with missing transcription as partial in both records", async () => {
    const { default: sharp } = await import("sharp");
    vi.mocked(storage.readStoredObject).mockResolvedValue(await sharp({
      create: { width: 256, height: 128, channels: 3, background: "white" },
    }).png().toBuffer());
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValue({
      id: "f1", userId: "u1", projectId: "p1", originalName: "image.png", mimeType: "image/png",
      processingMetadata: { mediaReady: true }, storageProvider: "local", storagePath: "image.png",
    } as never);
    vi.mocked(callTaskModel).mockRejectedValue(new Error("offline"));
    await runParseStages({ fileAssetId: "f1", userId: "u1", jobId: "j", stage: "pending", attempt: 0 }, vi.fn());
    expect(prisma.fileAsset.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "partial", textContent: "" }),
    }));
    expect(prisma.documentParseRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "partial" }),
    }));
  });

  it("does not send non-project images to a model", async () => {
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValue({
      id: "f1", userId: "u1", projectId: null, originalName: "private.png", mimeType: "image/png",
    } as never);
    await parseFileAsset({ userId: "u1", fileId: "f1" });
    expect(callTaskModel).not.toHaveBeenCalled();
    expect(storage.readStoredObject).not.toHaveBeenCalled();
  });

  it("does not reset an ongoing manual reparse", async () => {
    vi.mocked(prisma.fileAsset.findFirst).mockResolvedValueOnce({
      id: "f1", status: "parsing", processingMetadata: { parseRunId: "active" }, textContent: "previous",
    } as never);
    const res = await parseFileAsset({ userId: "u1", fileId: "f1" });
    expect(res).toMatchObject({ status: "parsing", hasTextContent: true });
    expect(prisma.fileParseJob.upsert).not.toHaveBeenCalled();
  });

  it("never replaces resources or retries a write after losing the pinned version", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# text\n\n![img](pic.png)",
      assets: [{ relativePath: "pic.png", mimeType: "image/png", buffer: Buffer.alloc(32) }],
      metadata: { parser: "mineru-pipeline", taskId: "task", parsedAt: new Date().toISOString() },
    });
    vi.mocked(storage.deleteStoredObject).mockResolvedValue(undefined);
    let lost = false;
    vi.mocked(prisma.fileAsset.update).mockImplementation(({ where, data }) => {
      if ("textContent" in data) {
        expect(where).toMatchObject({
          id: "f1", userId: "u1", projectId: "p1", contentFingerprint: "sha256:v1:previous",
          processingMetadata: { path: ["activeParseRunId"], equals: expect.any(String) },
        });
        expect(data.processingMetadata).toMatchObject({ correctedAt: null });
        lost = true;
        vi.mocked(prisma.fileAsset.findUnique).mockResolvedValue(null);
        throw Object.assign(new Error("superseded"), { code: "P2025" });
      }
      return Promise.resolve({}) as never;
    });
    await runParseStages({ fileAssetId: "f1", userId: "u1", jobId: "j", stage: "pending", attempt: 0 }, vi.fn());
    expect(lost).toBe(true);
    expect(prisma.fileAssetResource.deleteMany).not.toHaveBeenCalled();
    expect(prisma.fileAssetResource.createMany).not.toHaveBeenCalled();
    expect(storage.deleteStoredObject).toHaveBeenCalledOnce();
    expect(prisma.documentParseRun.updateMany).toHaveBeenCalledOnce();
    expect(vectorStore.createDocumentChunks).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.fileAsset.update).mock.calls.some(([args]) => args.data.status === "failed")).toBe(false);
  });

  it("rewrites image references after persisting assets", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# Slide\n\n![chart](pics/chart.png)",
      assets: [
        {
          relativePath: "pics/chart.png",
          mimeType: "image/png",
          buffer: Buffer.alloc(10_000),
        },
      ],
      metadata: {
        parser: "mineru-pipeline" as const,
        taskId: "task-1",
        parsedAt: new Date().toISOString(),
      },
    });

    await parseFileAsset({ userId: "u1", fileId: "f1" });

    expect(storage.uploadObjectBuffer).toHaveBeenCalledTimes(1);
    expect(prisma.fileAssetResource.createMany).toHaveBeenCalledTimes(1);

    const updateCall = vi.mocked(prisma.fileAsset.update).mock.calls.find(
      (call) => call[0].data && "textContent" in call[0].data
    );
    expect(updateCall).toBeDefined();
    const textContent = (updateCall![0] as { data: { textContent: string } }).data.textContent;
    expect(textContent).not.toContain("pics/chart.png");
    expect(textContent).toContain("/api/files/f1/resources/");
    expect(updateCall![0].data).toMatchObject({
      contentFingerprint: expect.stringMatching(/^sha256:v1:[a-f0-9]{64}$/),
    });

    expect(vectorStore.createDocumentChunks).toHaveBeenCalledWith(
      expect.objectContaining({
        textContent: expect.stringContaining("/api/files/f1/resources/"),
      })
    );

    expect(vectorStore.createDocumentChunks).toHaveBeenCalledWith(
      expect.objectContaining({
        assetResourceUrlMap: expect.any(Map),
      })
    );

    expect(projectIndex.generateFileIndexMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining("/api/files/f1/resources/"),
      })
    );
  });

  it("keeps content unchanged when there are no assets", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
      content: "# Slide\n\nJust text.",
      assets: [],
      metadata: {
        parser: "mineru-pipeline" as const,
        taskId: "task-1",
        parsedAt: new Date().toISOString(),
      },
    });

    await parseFileAsset({ userId: "u1", fileId: "f1" });

    expect(storage.uploadObjectBuffer).not.toHaveBeenCalled();

    const updateCall = vi.mocked(prisma.fileAsset.update).mock.calls.find(
      (call) => call[0].data && "textContent" in call[0].data
    );
    const textContent = (updateCall![0] as { data: { textContent: string } }).data.textContent;
    expect(textContent).toBe("# Slide\n\nJust text.");
  });

  it("converts local resource URLs to absolute URLs when NEXT_PUBLIC_APP_URL is set", async () => {
    const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    try {
      vi.mocked(mineru.parseFileWithMinerU).mockResolvedValue({
        content: "# Slide\n\n![chart](pics/chart.png)",
        assets: [
          {
            relativePath: "pics/chart.png",
            mimeType: "image/png",
            buffer: Buffer.alloc(10_000),
          },
        ],
        metadata: {
          parser: "mineru-pipeline" as const,
          taskId: "task-1",
          parsedAt: new Date().toISOString(),
        },
      });

      await parseFileAsset({ userId: "u1", fileId: "f1" });

      const callArgs = vi.mocked(vectorStore.createDocumentChunks).mock.calls[0][0];
      expect(callArgs.assetResourceUrlMap).toBeInstanceOf(Map);
      const map = callArgs.assetResourceUrlMap as Map<string, string>;
      const resourceUrl = map.get("pics/chart.png");
      expect(resourceUrl).toBeDefined();
      expect(resourceUrl!.startsWith("https://app.example.com/api/files/f1/resources/")).toBe(true);
    } finally {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it("delegates failures to the durable job runner without throwing", async () => {
    vi.mocked(mineru.parseFileWithMinerU).mockRejectedValue(new Error("MinerU failed"));

    const result = await parseFileAsset({ userId: "u1", fileId: "f1" });

    expect(result.fileId).toBe("f1");
    expect(prisma.fileParseJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { fileAssetId: "f1" },
        create: expect.objectContaining({ status: "pending", stage: "pending" }),
      })
    );
    const failedJobUpdate = vi.mocked(prisma.fileParseJob.updateMany).mock.calls.find(
      (call) => call[0].data && "status" in call[0].data && call[0].data.status === "failed"
    );
    expect(failedJobUpdate).toBeDefined();
    const data = (failedJobUpdate![0] as { data: { error: string } }).data;
    expect(data.error).toBe("解析未完成，请重试或核对原文件");
  });
});
