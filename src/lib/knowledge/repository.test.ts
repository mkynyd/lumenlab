import { beforeEach, describe, expect, it, vi } from "vitest";
import { findProjectFileByName } from "./repository";
import { runKnowledgeOperation } from "./service";

const db = vi.hoisted(() => ({
  fileAsset: { findMany: vi.fn(), findFirst: vi.fn() },
  documentParseRun: { findFirst: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));

const file = { id: "f1", originalName: "§1.8\u00a0 系统分析方法.pptx" };
const request = "§1.8  系统分析方法.pptx";
const scope = { userId: "u", projectId: "p", project: { userId: "u" } };
const select = { id: true, originalName: true };
const resolve = (name: string) => findProjectFileByName("u", "p", name);
const read = (selectedFileIds: string[]) => runKnowledgeOperation({
  userId: "u", request: { operation: "document.read", file: request, projectId: "p", selectedFileIds },
});

describe("project file name resolution", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it.each([file.id, file.originalName])("prefers exact id or name %s without a directory lookup", async (name) => {
    db.fileAsset.findMany.mockResolvedValueOnce([file]);
    expect(await resolve(name)).toEqual(file);
    expect(db.fileAsset.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { ...scope, OR: [{ id: name }, { originalName: name }] }, select, take: 2,
    });
  });

  it("rejects duplicate exact names without trying a fallback", async () => {
    db.fileAsset.findMany.mockResolvedValueOnce([file, { ...file, id: "f2" }]);
    expect(await resolve(file.originalName)).toBeNull();
    expect(db.fileAsset.findMany).toHaveBeenCalledTimes(1);
  });

  it("matches NBSP and consecutive whitespace only inside the owned project", async () => {
    db.fileAsset.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([file]);
    expect(await resolve(request)).toEqual(file);
    expect(db.fileAsset.findMany).toHaveBeenNthCalledWith(2, { where: scope, select });
  });

  it("accepts canonical Unicode equivalence but not compatibility, substring or case matches", async () => {
    const composed = { id: "f2", originalName: "Café 1.pdf" };
    db.fileAsset.findMany.mockImplementation(({ where }) => Promise.resolve(where.OR ? [] : [composed]));
    expect(await resolve("Cafe\u0301\t1.pdf")).toEqual(composed);
    for (const name of ["Café", "Café1.pdf", "Café １.pdf", "café 1.pdf", "Café 1.pdf.bak", "%"]) {
      expect(await resolve(name)).toBeNull();
    }
  });

  it("fails closed for multiple equivalent names, even if only one is selected", async () => {
    db.fileAsset.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      file, { id: "f2", originalName: "§1.8 系统分析方法.pptx" },
    ]);
    await expect(read(["f1"])).rejects.toThrow("文件不在当前项目中");
    expect(db.fileAsset.findFirst).not.toHaveBeenCalled();
  });

  it("does not read a matching file outside the selection", async () => {
    db.fileAsset.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([file]);
    await expect(read(["other"])).rejects.toThrow("文件不在本次选择");
    expect(db.fileAsset.findFirst).not.toHaveBeenCalled();
  });

  it("rechecks ownership before reading and never caches a revoked match", async () => {
    db.fileAsset.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([file]).mockResolvedValue([]);
    db.fileAsset.findFirst.mockResolvedValue(null);
    await expect(read(["f1"])).rejects.toThrow("找不到可读取");
    expect(db.fileAsset.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u", id: "f1", status: { in: ["parsed", "partial", "parsed_partial"] } } }));
    await expect(read(["f1"])).rejects.toThrow("文件不在当前项目中");
    expect(db.documentParseRun.findFirst).not.toHaveBeenCalled();
  });

  it("does not query with missing scope or blank names", async () => {
    expect(await findProjectFileByName("", "p", request)).toBeNull();
    expect(await findProjectFileByName("u", "", request)).toBeNull();
    expect(await resolve(" \u00a0")).toBeNull();
    expect(db.fileAsset.findMany).not.toHaveBeenCalled();
  });
});
