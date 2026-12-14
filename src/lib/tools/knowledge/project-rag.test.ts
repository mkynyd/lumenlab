import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractSearchKeywords, ragSearch } from "./project-rag";

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: queryRaw } }));

beforeEach(() => {
  queryRaw.mockReset();
});

describe("project RAG keyword search", () => {
  it("extracts bounded Chinese keywords from natural prompts", () => {
    expect(extractSearchKeywords("请提取网络安全核心知识点")).toEqual(
      expect.arrayContaining(["网络", "安全"])
    );
    expect(extractSearchKeywords(Array.from({ length: 100 }, (_, i) => "term" + i).join(" "))).toHaveLength(32);
  });

  it("never runs an unscoped or empty search", async () => {
    for (const [user, project, query] of [["", "p", "网络"], ["u", "", "网络"], ["u", "p", ""]]) {
      expect(await ragSearch(user, project, query)).toMatchObject({ hits: [], totalMatched: 0 });
    }
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("returns only ranked evidence and binds scope and query values", async () => {
    const hit = { file: "网络协议安全上.pptx", fileId: "file-1", snippet: "证书校验", score: 3 };
    queryRaw.mockResolvedValueOnce([{ ...hit, total: 191 }]);
    const result = await ragSearch("user-1", "project-1", "提取网络安全知识点", 200, ["file-1"]);
    expect(result).toMatchObject({ totalMatched: 191, hits: [hit] });
    const [sql] = queryRaw.mock.calls[0];
    expect(sql.values).toEqual(expect.arrayContaining(["user-1", "project-1", "file-1", "网络", 10]));
    expect(sql.text).not.toMatch(/user-1|project-1|file-1|网络/);
  });

  it("drops entire hits before a long escaped result can be cut mid-source", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      fileId: String(i), file: "文档", snippet: "\u0001".repeat(400), score: 1, total: 191,
    }));
    queryRaw.mockResolvedValueOnce(rows);
    const result = await ragSearch("u", "p", "网络 " + "test".repeat(1000), 10);
    expect(JSON.stringify(result, null, 2).length).toBeLessThanOrEqual(16_000);
    expect(result.totalMatched).toBe(191);
    expect(result.hits).toEqual(expect.arrayContaining([expect.objectContaining({ fileId: "0" })]));
    expect(result.hits).not.toHaveLength(10);
  });

  it("keeps representative samples scoped and labeled for broad quick tasks", async () => {
    const hit = { file: "实习指导书.docx", fileId: "f1", snippet: "实验一", score: 0 };
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([hit]);
    const result = await ragSearch("u", "p", "基于选中的资料生成 Mermaid 逻辑图", 2, ["f1"]);
    expect(result).toMatchObject({
      totalMatched: 1,
      fallback: "representative_project_material",
      hits: [hit],
    });
    for (const [sql] of queryRaw.mock.calls) {
      expect(sql.values).toEqual(expect.arrayContaining(["u", "p", "f1", 2]));
    }
  });
});
