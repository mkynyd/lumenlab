import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { loadPageExcerpts, samplePageExcerpts } from "./page-excerpts";

vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: vi.fn() } }));

describe("loadPageExcerpts", () => {
  const file = { id: "f", enhancementStatus: "none", enhancedContent: null };
  const scope = { userId: "u", projectId: "p" };
  it("does not read an unversioned or enhanced file", async () => {
    const result = await loadPageExcerpts({ ...scope, files: [
      file, { ...file, processingMetadata: { parseRunId: " " } },
      { ...file, processingMetadata: { parseRunId: "r" }, enhancementStatus: "enhanced", enhancedContent: "新版" },
    ] });
    expect(result.size).toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("uses one query and rejects mismatched or blank rows", async () => {
    const row = { fileId: "f", runId: "r", pageNumber: 2, text: "正文", total: 1 };
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([
      { ...row, runId: "old" }, { ...row, fileId: "outside" }, { ...row, pageNumber: 0 },
      { ...row, text: "　" }, row, { ...row, fileId: "b", runId: "rb", total: 3 },
    ]);
    const result = await loadPageExcerpts({ ...scope, files: [
      { ...file, processingMetadata: { parseRunId: "r" } },
      { ...file, id: "b", processingMetadata: { parseRunId: "rb" } },
    ] });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect([...result]).toEqual([
      ["f", [{ pageNumber: 2, text: "正文", clipped: true }]],
      ["b", [{ pageNumber: 2, text: "正文", clipped: true }]],
    ]);
  });
});

describe("samplePageExcerpts", () => {
  const pages = [
    { pageNumber: 1, text: "短页" },
    { pageNumber: 2, text: "中间".repeat(500) + "末段" },
    { pageNumber: 123, text: "🔬".repeat(500) + "文尾" },
  ];
  it("shares the budget across pages and preserves their physical page numbers", () => {
    const { body, truncated } = samplePageExcerpts(pages, 120);
    expect(truncated).toBe(true);
    expect(body).toMatch(/^【第1页】短页\n【第2页】中间.*末段\n【第123页】🔬.*文尾$/u);
    expect(body.length).toBeLessThanOrEqual(120);
  });

  it("never leaves a label alone or splits a Unicode pair", () => {
    for (let budget = 0; budget <= 200; budget++) {
      const { body } = samplePageExcerpts(pages, budget);
      expect(body.length).toBeLessThanOrEqual(budget);
      expect(body).not.toMatch(/[\uD800-\uDFFF]/u);
      if (body) for (const part of body.split("\n")) expect(part).toMatch(/^【第\d+页】\S/);
    }
    expect(samplePageExcerpts([{ pageNumber: 1, text: "🔬" }], 6)).toEqual({ body: "", truncated: true });
  });

  it("flags omitted, unnumbered and database-clipped pages even with spare budget", () => {
    expect(samplePageExcerpts([pages[0]], 7)).toEqual({ body: "【第1页】短页", truncated: false });
    expect(samplePageExcerpts([{ ...pages[0], clipped: true }], 999).truncated).toBe(true);
    expect(samplePageExcerpts([{ pageNumber: 0, text: "无页码" }, { pageNumber: 5, text: " " }], 100))
      .toEqual({ body: "", truncated: true });
  });
});
