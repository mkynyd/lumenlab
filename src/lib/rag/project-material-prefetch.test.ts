import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { prefetchProjectMaterialForQuickTask } from "./project-material-prefetch";

vi.mock("@/lib/db", () => ({
  prisma: {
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

  function mockFiles(files: { id: string; textContent: string; status?: string }[]) {
    vi.mocked(prisma.fileAsset.findMany).mockResolvedValueOnce(
      files.map((file) => ({ status: "parsed", originalName: file.id, ...file })) as unknown as
        Awaited<ReturnType<typeof prisma.fileAsset.findMany>>
    );
  }
  const input = { userId: "u", projectId: "p", selectedFileIds: [], prompt: "提取考点" };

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
