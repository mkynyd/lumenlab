import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { listProjectFiles } from "@/lib/tools/project-files/list";
import { prefetchProjectMaterialForQuickTask } from "./project-material-prefetch";
import { retrieveProjectContext } from "./vector-store";

let userId: string, projectId: string, target: string;
let first: string[];
const term = "A_B%实验组";
const query = `哪一份讲义写了“${term}”？给出文件名和原文。`;
const params = () => ({ userId, projectId, query, selectedFileIds: [] as string[], maxChars: 16_000 });
const body = `开篇\n${"原始材料".repeat(100)}\n${term} 的标记为 R-997。`;

beforeAll(async () => {
  userId = (await prisma.user.create({ data: { passwordHash: "test-only" } })).id;
  const project = async () => (await prisma.project.create({ data: { name: "测试原文定位", userId } })).id;
  projectId = await project();
  const base = {
    userId, projectId, size: 42, status: "parsed", mimeType: "text/markdown", storagePath: "fixture",
    filename: "notes.md", originalName: "方法.md", textContent: body,
  };
  await prisma.fileAsset.createMany({ data: [
    ...Array.from({ length: 190 }, (_, i) => ({
      ...base, filename: i + ".md", originalName: i + ".md",
      textContent: "前面的讲义提到 A0B第二实验组。共同章节",
    })),
    { ...base, projectId: await project() },
    { ...base, status: "paused", textContent: body + "未提交" },
  ] });
  first = (await prisma.fileAsset.findMany({ where: { projectId, status: "parsed" }, select: { id: true } })).map(f => f.id);
  target = (await prisma.fileAsset.create({ data: base })).id;
});
afterAll(async () => {
  if (userId) await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("大项目中的精确原词定位", () => {
  it("同一时间入库的讲义按上传顺序进入文件工具、首轮正文和快捷任务", async () => {
    const id = (await prisma.project.create({ data: { name: "顺序回放", userId } })).id;
    const createdAt = new Date();
    const names = ["片段 C.md", "片段 A.md", "片段 B.md"];
    const ids = ["c", "b", "a"].map(suffix => id + suffix);
    await prisma.fileImportBatch.create({ data: { id, projectId: id, userId, requestHash: "test" } });
    await prisma.fileAsset.createMany({ data: [1, 2, 0].map(importIndex => ({
      userId, projectId: id, createdAt, importBatchId: id, importIndex, id: ids[importIndex],
      size: 24, mimeType: "text/markdown", storagePath: "fixture", status: "parsed",
      filename: ids[importIndex] + ".md", originalName: names[importIndex], textContent: "这页是原文 " + importIndex,
    })) });
    const args = { ...params(), projectId: id, query: "哪份讲义提到原文？" };
    const context = await retrieveProjectContext(args);
    expect(context.usedFileIds).toEqual(ids);
    expect(context.sources.map(source => source.title)).toEqual(names);
    const task = await prefetchProjectMaterialForQuickTask({ ...args, prompt: "请提取每份讲义里的原文" });
    expect(task).toMatchObject({ status: "ok", usedFileIds: ids });
    const tools = await listProjectFiles(userId, id);
    expect(tools.files).toMatchObject(ids.map(id => ({ id })));
  });

  it("在当前项目可读正文定位末份原文，保留原词附近的引文，按字面匹配下划线和百分号", async () => {
    const loadQueryEmbedding = vi.fn();
    const hit = await retrieveProjectContext({ ...params(), loadQueryEmbedding });
    expect(hit.debug).toMatchObject({ path: "exact_phrase_location", scopeSource: "project", candidateFileCount: 1 });
    expect(hit.usedFileIds).toEqual([target]);
    expect(hit.context).toContain(body);
    expect(hit.sources[0]?.snippet).toContain("R-997");
    expect(hit.notice).toContain("精确匹配");
    expect(hit.notice).not.toContain("所有可读文件");
    expect(loadQueryEmbedding).not.toHaveBeenCalled();
  });

  it("勾选范围外的同名文件与未提交原文不能补进答案", async () => {
    const selected = { ...params(), selectedFileIds: first };
    const miss = await retrieveProjectContext(selected);
    expect(miss.debug.path).not.toBe("exact_phrase_location");
    expect(miss.context).not.toContain("R-997");
    expect(miss.usedFileIds).not.toContain(target);
    const hit = await retrieveProjectContext({ ...selected, selectedFileIds: [...first, target] });
    expect(hit.debug).toMatchObject({ path: "exact_phrase_location", scopeSource: "selected_files" });
    expect(hit.usedFileIds).toEqual([target]);
  });

  it("多个来源、几个原词和要求分析时沿用原检索流程", async () => {
    for (const prompt of [
      "哪一份讲义提到“共同章节”？",
      `哪一份讲义没有提到“${term}”？`,
      query + "还有“共同章节”呢？",
      query + "请分析比较试验数据。",
    ]) {
      const result = await retrieveProjectContext({ ...params(), query: prompt, selectedFileIds: [...first, target] });
      expect(result.debug.path).not.toBe("exact_phrase_location");
    }
  });

  it("资料不完整、已换用增强内容或超出上下文预算时不当作完整引文", async () => {
    const selected = { ...params(), selectedFileIds: [...first, target] };
    expect((await retrieveProjectContext({ ...selected, maxChars: 100 })).debug.path).not.toBe("exact_phrase_location");
    try {
      for (const data of [
        { status: "partial" }, { processingMetadata: { truncated: true } },
        { enhancementStatus: "enhanced", enhancedContent: "新的增强版" },
      ]) {
        await prisma.fileAsset.update({ where: { id: target }, data: { status: "parsed", processingMetadata: {}, ...data } });
        expect((await retrieveProjectContext(selected)).debug.path).not.toBe("exact_phrase_location");
      }
    } finally {
      await prisma.fileAsset.update({ where: { id: target }, data: { status: "parsed", processingMetadata: {}, enhancementStatus: "none", enhancedContent: null } });
    }
  });
});
