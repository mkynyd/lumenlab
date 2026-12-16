import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { availabilityNotice, loadMaterialAvailability } from "./material-availability";
import { lookupTableComparison, resolveTableCell } from "./table-lookup";
import { retrieveProjectContext } from "./vector-store";

const query = "表里哪种算法的平均访问时间最短？";
let userId: string, projectId: string, fileId: string, runId: string;
const scope = () => ({ userId, projectId, selectedFileIds: [] as string[], query, maxChars: 16_000 });
const base = { filename: "4.pdf", originalName: "04-讲义.pdf", size: 170, storagePath: "fixture", mimeType: "application/pdf" };
beforeAll(async () => {
  userId = (await prisma.user.create({ data: { passwordHash: "test-only" } })).id;
  projectId = (await prisma.project.create({ data: { name: "跨页对照", userId } })).id;
  const pages = ["表 4\n算法 平均访问时间（ns） 命中率（%）\nFIFO 18.6 87.2\nRandom 21.8 83.4", "续表 4\nLRU 12.4 93.7\nLFU 14.9 91.1"];
  fileId = (await prisma.fileAsset.create({
    data: { userId, projectId, ...base, status: "parsed", textContent: pages.join("\n") },
  })).id;
  runId = (await prisma.documentParseRun.create({
    data: { userId, fileAssetId: fileId, status: "completed", pageCount: 2 },
  })).id;
  await prisma.documentPage.createMany({ data: pages.map((rawText, i) => ({
    parseRunId: runId, fileAssetId: fileId, pageNumber: i + 1, metadata: { rawText },
  })) });
  await prisma.fileAsset.update({ where: { id: fileId }, data: { processingMetadata: { parseRunId: runId } } });
  await prisma.fileAsset.createMany({ data: Array.from({ length: 9 }, (_, i) => ({
    ...base, userId, projectId, filename: i + ".md", originalName: i + ".md", mimeType: "text/markdown",
    status: i < 2 ? "parsed" : "paused", textContent: i < 2 ? "计算机组成" : "不可引用的半成品",
  })) });
});
afterAll(async () => {
  if (userId) await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("真实项目的可读范围和页码回查", () => {
  it("只读可用的 3 份，明确另 7 份未读，按文件选择时不扩大范围", async () => {
    const scopeAll = await loadMaterialAvailability(userId, projectId, []);
    expect(scopeAll).toMatchObject({ total: 10, ready: 3, partial: 0 });
    expect(availabilityNotice(scopeAll)).toContain("另有 7 份暂不可读");
    const selected = await loadMaterialAvailability(userId, projectId, [fileId, "not-owned"]);
    expect(selected).toMatchObject({ total: 2, ready: 1, selected: true });
    const loadQueryEmbedding = vi.fn();
    const located = await retrieveProjectContext({ ...scope(), query: "这十份讲义里，哪一章讲到了缓存替换算法？", loadQueryEmbedding });
    expect(located.debug.path).toBe("complete_location_lookup");
    expect(located.usedFileIds).toHaveLength(3);
    expect(located.context).not.toContain("半成品");
    expect(loadQueryEmbedding).not.toHaveBeenCalled();
    expect(await lookupTableComparison({ ...scope(), selectedFileIds: ["not-owned"] })).toBeNull();
  });

  it("点名的文件不可读、同名或只匹配后缀时不能用别的表代替", async () => {
    const paused = await prisma.fileAsset.create({
      data: { ...base, userId, projectId, status: "paused", originalName: "暂停.pdf" },
    });
    try {
      for (const name of ["暂停.pdf", "不存在.pdf", "104-讲义.pdf", "04-讲义.pdf 和 暂停.pdf"]) {
        const request = { ...scope(), query: `请看 ${name}，${query}` };
        expect(await lookupTableComparison(request)).toBeNull();
        const result = await retrieveProjectContext(request);
        expect(result.sources).toEqual([]);
        expect(result.notice).toContain("不得从其他文件");
      }
      const request = { ...scope(), query: "请看 04-讲义.PDF，" + query };
      expect((await retrieveProjectContext(request)).usedFileIds).toEqual([fileId]);
      await prisma.fileAsset.update({ where: { id: paused.id }, data: { originalName: base.originalName } });
      expect((await retrieveProjectContext(request)).usedFileIds).toEqual([]);
      expect((await retrieveProjectContext({ ...request, selectedFileIds: [fileId] })).usedFileIds).toEqual([fileId]);
    } finally {
      await prisma.fileAsset.delete({ where: { id: paused.id } });
    }
  });

  it("短练习保留行列与物理页，缺页不宣称读全也不生成极值证据", async () => {
    const query = "只根据讲义中的表格出三道单选题。";
    const study = () => retrieveProjectContext({
      ...scope(), selectedFileIds: [fileId], preferCompleteText: true, query,
    });
    const result = await study();
    expect(result.debug.path).toBe("complete_study_text");
    expect(result.context).toContain("【第2页】\n续表 4\nLRU 12.4 93.7\nLFU 14.9 91.1");
    expect(result.usedFileIds).toEqual([fileId]);
    await prisma.documentParseRun.update({ where: { id: runId }, data: { pageCount: 3 } });
    try {
      expect(await lookupTableComparison(scope())).toBeNull();
      expect((await study()).debug.path).not.toBe("complete_study_text");
    } finally {
      await prisma.documentParseRun.update({ where: { id: runId }, data: { pageCount: 2 } });
    }
  });

  it("只还原当前用户、当前版本、完整页面中的原始单元格", async () => {
    const result = await retrieveProjectContext(scope());
    expect(result.debug.strategy).toBe("table_comparison");
    expect(result.context).toContain("平均访问时间");
    const cells = result.sources[0].metadata?.tableCells as Array<{ key: string }>;
    const { key } = cells[0];
    const read = () => resolveTableCell(userId, fileId, key);
    expect(await read()).toMatchObject({
      headerPage: 1, cell: { row: "LRU", value: "12.4", unit: "ns", page: 2 },
    });
    expect(await resolveTableCell("other", fileId, key)).toBeNull();
    expect(await resolveTableCell(userId, fileId, "a".repeat(32))).toBeNull();
    for (const data of [
      { status: "paused" }, { status: "partial" }, { processingMetadata: { parseRunId: "obsolete" } },
      { processingMetadata: { parseRunId: runId, correctedAt: "updated" } },
      { processingMetadata: { parseRunId: runId, truncated: true } },
      { enhancementStatus: "enhanced", enhancedContent: "不再使用原表" },
    ]) {
      await prisma.fileAsset.update({ where: { id: fileId }, data: {
        status: "parsed", enhancementStatus: "none", processingMetadata: { parseRunId: runId }, ...data,
      } });
      expect(await read()).toBeNull();
    }
    await prisma.fileAsset.update({ where: { id: fileId }, data: { enhancementStatus: "none", enhancedContent: null } });
    await prisma.documentParseRun.update({ where: { id: runId }, data: { status: "partial" } });
    expect(await read()).toBeNull();
    await prisma.documentParseRun.update({ where: { id: runId }, data: { status: "completed" } });
    expect((await read())?.rows).toHaveLength(4);
  });
});
