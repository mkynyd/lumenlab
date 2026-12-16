import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { prefetchProjectMaterialForQuickTask } from "./project-material-prefetch";

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    fileAsset: {
      findMany: vi.fn(),
    },
  },
}));

describe("prefetchProjectMaterialForQuickTask", () => {
  it("uses every readable project file when no files are selected", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce([
      {
        id: "file-1",
        originalName: "第一章.md",
        category: "讲义",
        categoryConfidence: 1,
        status: "parsed",
        textContent: "第一章 网络安全基础与安全目标。",
        enhancedContent: null,
        processingMetadata: { summary: "网络安全基础", keywords: ["网络安全"] },
      },
      {
        id: "file-2",
        originalName: "第二章.md",
        category: "讲义",
        categoryConfidence: 1,
        status: "partial",
        textContent: "第二章 威胁建模与风险评估。",
        enhancedContent: null,
        processingMetadata: { summary: "威胁建模", keywords: ["风险评估"] },
      },
      {
        id: "file-3",
        originalName: "解析中.pdf",
        category: "讲义",
        categoryConfidence: 1,
        status: "parsing",
        textContent: null,
        enhancedContent: null,
        processingMetadata: {},
      },
    ] as unknown as Awaited<ReturnType<typeof prisma.fileAsset.findMany>>);

    const result = await prefetchProjectMaterialForQuickTask({
      userId: "user-1",
      projectId: "project-1",
      selectedFileIds: [],
      prompt: "生成 Mermaid 逻辑图",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.selectedOnly).toBe(false);
    expect(result.readableFileCount).toBe(2);
    expect(result.totalCandidateFileCount).toBe(3);
    expect(result.usedFileIds).toEqual(["file-1", "file-2"]);
    expect(result.context).toContain("当前项目 3 份，可读 2 份");
    expect(result.context).toContain("第一章 网络安全基础");
    expect(result.context).toContain("第二章 威胁建模");
  });

  it("counts image-only material only when the correct original is present", async () => {
    const request = { userId: "user", projectId: "project", selectedFileIds: ["image"], prompt: "整理讲义" };
    const run = (attachedImageIds: string[]) => {
      vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce([{
        id: "image", originalName: "电路.png", status: "partial", mimeType: "image/png",
        textContent: "", enhancementStatus: "none", enhancedContent: null, processingMetadata: {},
      }] as never);
      return prefetchProjectMaterialForQuickTask({ ...request, attachedImageIds });
    };
    expect((await run([])).status).toBe("selected_unreadable");
    expect((await run(["other"])).status).toBe("selected_unreadable");
    expect(await run(["image"])).toMatchObject({
      status: "ok", readableFileCount: 1, unreadFileCount: 0, context: expect.stringContaining("已附原图"),
      sources: [expect.objectContaining({ fileAssetId: "image", coverage: "partial" })],
    });
  });

  it("returns a deterministic error when selected files are not readable", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce([
      {
        id: "file-1",
        originalName: "未解析.pdf",
        category: "讲义",
        categoryConfidence: 1,
        status: "parsing",
        textContent: null,
        enhancedContent: null,
        processingMetadata: {},
      },
    ] as unknown as Awaited<ReturnType<typeof prisma.fileAsset.findMany>>);

    const result = await prefetchProjectMaterialForQuickTask({
      userId: "user-1",
      projectId: "project-1",
      selectedFileIds: ["file-1"],
      prompt: "提取知识点",
    });

    expect(result).toMatchObject({
      status: "selected_unreadable",
      selectedOnly: true,
      readableFileCount: 0,
    });
  });

  it("does not prefetch stale enhanced content after the OCR source changes", async () => {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce([
      {
        id: "file-1",
        originalName: "修订讲义.md",
        category: "讲义",
        categoryConfidence: 1,
        status: "parsed",
        textContent: "当前 OCR 正文",
        enhancedContent: "已经过期的增强正文",
        enhancementStatus: "stale",
        processingMetadata: { summary: "修订讲义" },
      },
    ] as unknown as Awaited<ReturnType<typeof prisma.fileAsset.findMany>>);

    const result = await prefetchProjectMaterialForQuickTask({
      userId: "user-1",
      projectId: "project-1",
      selectedFileIds: [],
      prompt: "复习讲义",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.context).toContain("当前 OCR 正文");
    expect(result.context).not.toContain("已经过期的增强正文");
  });

  function mockFiles(files: {
    id: string; textContent: string | null; status?: string;
    processingMetadata?: { parseRunId: string; pageCount?: number };
    enhancementStatus?: string; enhancedContent?: string;
  }[]) {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce(
      files.map((file) => ({ status: "parsed", originalName: file.id, ...file })) as unknown as
        Awaited<ReturnType<typeof prisma.fileAsset.findMany>>
    );
  }
  const input = { userId: "u", projectId: "p", selectedFileIds: [], prompt: "提取考点" };

  it("returns short files' unused budget to long page-numbered courseware", async () => {
    mockFiles([
      { id: "short", textContent: "短说明" },
      { id: "deck", textContent: "旧的平面文本", processingMetadata: { parseRunId: "r", pageCount: 3 } },
    ]);
    const pages = ["序章", "重点".repeat(1800), "本章结束"];
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(pages.map((text, index) => ({
      fileId: "deck", runId: "r", pageNumber: index + 1, total: 3, text,
    })));
    const result = await prefetchProjectMaterialForQuickTask({
      ...input, maxChars: 4100, prompt: "按章节总结并标注页码",
    });
    expect(result).toMatchObject({
      status: "ok", excerptFileCount: 0, usedFileIds: ["short", "deck"],
      sources: [{ coverage: "full_text" }, { coverage: "full_text", snippet: expect.stringContaining("【第1页】序章") }],
    });
    if (result.status !== "ok") return;
    expect(result.context.length).toBeLessThanOrEqual(4100);
    expect(result.context).toContain("【第2页】" + pages[1] + "\n【第3页】本章结束");
    expect(result.context).not.toContain("旧的平面文本");
    expect(result.context).toContain("可简注文件名和页码");
  });

  it("keeps page gaps, empty pages and unknown page counts out of full coverage", async () => {
    mockFiles([
      { id: "gap", textContent: null, processingMetadata: { parseRunId: "r", pageCount: 3 } },
      { id: "empty", textContent: "仅有平面正文", processingMetadata: { parseRunId: "e", pageCount: 1 } },
      { id: "unknown", textContent: null, processingMetadata: { parseRunId: "u" } },
    ]);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([
      { fileId: "gap", runId: "r", pageNumber: 1, total: 2, text: "第一节" },
      { fileId: "gap", runId: "r", pageNumber: 3, total: 2, text: "第三节" },
      { fileId: "unknown", runId: "u", pageNumber: 1, total: 1, text: "有正文" },
    ]);
    const result = await prefetchProjectMaterialForQuickTask(input);
    expect(result).toMatchObject({
      status: "ok", excerptFileCount: 3, unreadFileCount: 0,
      sources: [
        { coverage: "partial", snippet: "【第1页】第一节\n【第3页】第三节" },
        { coverage: "partial", snippet: "仅有平面正文" },
        { coverage: "excerpt", snippet: "【第1页】有正文" },
      ],
    });
  });

  it("keeps enhanced and old text unnumbered and separates supplements from clipped pages", async () => {
    mockFiles([
      { id: "old", textContent: "【第99页】旧文" },
      { id: "new", textContent: "旧文", enhancementStatus: "enhanced", enhancedContent: "增强正文",
        processingMetadata: { parseRunId: "new", pageCount: 1 } },
      { id: "deck", textContent: "超长正文".repeat(800), processingMetadata: { parseRunId: "r", pageCount: 1 } },
    ]);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([
      { fileId: "new", runId: "new", pageNumber: 1, total: 1, text: "不应混入" },
      { fileId: "deck", runId: "r", pageNumber: 1, total: 1, text: "课件节选", clipped: true },
    ]);
    const result = await prefetchProjectMaterialForQuickTask(input);
    expect(result).toMatchObject({
      status: "ok", sources: [
        { coverage: "full_text" }, { coverage: "full_text", snippet: "增强正文" }, { coverage: "excerpt" },
      ],
    });
    if (result.status !== "ok") return;
    expect(result.context).not.toMatch(/【第99页】|不应混入/);
    expect(result.context).toContain("【第1页】课件节选\n【补充正文，无页码】超长正文");
    expect(result.context).toContain("正文不列来源");
  });

  it("preserves physical page markers across 191 files and 761 pages under the hard cap", async () => {
    const files = Array.from({ length: 191 }, (_, i) => ({
      id: `lecture-${i}`, textContent: null,
      processingMetadata: { parseRunId: `run-${i}`, pageCount: i ? 4 : 1 },
    }));
    mockFiles(files);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(files.flatMap(({ id, processingMetadata }) =>
      Array.from({ length: processingMetadata.pageCount }, (_, i) => ({
        fileId: id, runId: processingMetadata.parseRunId, pageNumber: i + 1,
        text: "信号".repeat(600) + `末尾-${id}-${i + 1}`, total: processingMetadata.pageCount,
      }))
    ));
    const result = await prefetchProjectMaterialForQuickTask({
      ...input, maxChars: 1_000_000, prompt: "请给出关键考点及具体页码",
    });
    expect(result).toMatchObject({ status: "ok", unreadFileCount: 0, excerptFileCount: 191 });
    if (result.status !== "ok") return;
    expect(result.context.length).toBeLessThanOrEqual(180_000);
    expect(result.context.length).toBeGreaterThan(179_000);
    expect(result.context.match(/^【第[1-4]页】/gm)).toHaveLength(761);
    expect(result.context).toContain("末尾-lecture-190-4");
    expect(result.sources.every(({ snippet }) => result.context.includes(snippet))).toBe(true);
  });

  it("shares the full framing budget across 191 files", async () => {
    mockFiles(Array.from({ length: 191 }, (_, i) => ({
      id: `file-${i}`, textContent: "章".repeat(3000) + "LASTSLIDE731",
    })));
    const result = await prefetchProjectMaterialForQuickTask(input);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.context.length).toBeLessThanOrEqual(180000);
    expect(result.excerptFileCount).toBe(191);
    expect(result.unreadFileCount).toBe(0);
    expect(result.context.match(/LASTSLIDE731/g)).toHaveLength(191);
    const lengths = Array.from(result.context.matchAll(/章.*LASTSLIDE731/g), ([body]) => body.length);
    expect(lengths).toHaveLength(191);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    expect(result.sources.every((source) => source.coverage === "excerpt")).toBe(true);
  });

  it("counts missing selections and preserves explicit order and partial status", async () => {
    mockFiles([{ id: "a", textContent: "甲" }, { id: "b", status: "parsed_partial", textContent: "乙" }]);
    const result = await prefetchProjectMaterialForQuickTask({
      ...input, selectedFileIds: ["b", "missing", "a", "b"],
    });
    expect(result).toMatchObject({
      usedFileIds: ["b", "a"], totalCandidateFileCount: 3, unreadFileCount: 1,
      sources: [{ coverage: "partial", snippet: "乙" }, { coverage: "full_text", snippet: "甲" }],
    });
  });

  it("excludes omitted sources and never splits an emoji or the instructions", async () => {
    const files = Array.from({ length: 191 }, (_, i) => ({
      id: `file-${i}`, textContent: "🔬".repeat(2000),
    }));
    for (const maxChars of [0, 250, 500, 1300]) {
      mockFiles(files);
      const result = await prefetchProjectMaterialForQuickTask({ ...input, maxChars });
      if (!maxChars) {
        expect(result.status).not.toBe("ok");
        continue;
      }
      expect(result.status).toBe("ok");
      if (result.status !== "ok") return;
      expect(result.context.length).toBeLessThanOrEqual(maxChars);
      expect(result.context).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(result.context).toContain("## 使用要求");
      expect(result.unreadFileCount).toBeGreaterThan(0);
      expect(result.unreadFileCount + result.sources.length).toBe(191);
      expect(result.context.match(/### 资料 /g)).toHaveLength(result.sources.length);
      expect(result.sources.every((source) => result.context.includes(source.snippet))).toBe(true);
    }
  });
});
