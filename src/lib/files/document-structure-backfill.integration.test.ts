import { randomUUID } from "node:crypto";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import * as parser from "./document-structure-backfill-parser";
import { prisma } from "@/lib/db";
import { runDocumentStructureBackfill } from "./document-structure-backfill";

vi.mock("@/lib/storage/object-storage", () => ({
  createSignedDownloadUrl: () => "https://private.invalid/fake-token",
}));
const contents = "私密笔记，离散卷积与脉冲响应。".repeat(10);
const fakeDownload = vi.fn(async () => new Response(contents));
const owners: string[] = [];
async function fixture() {
  vi.stubGlobal("fetch", fakeDownload);
  const { id: userId } = await prisma.user.create({ data: { passwordHash: "integration-only" } });
  owners.push(userId);
  const { id: projectId } = await prisma.project.create({ data: { userId, name: "test" } });
  const id = randomUUID(), filename = randomUUID() + ".md";
  const file = await prisma.fileAsset.create({ data: {
    id, userId, projectId, originalName: "private.md", mimeType: "text/markdown", filename,
    size: Buffer.byteLength(contents), storageProvider: "qiniu", status: "parsed", textContent: contents,
    storagePath: ["users", userId, "projects", projectId, "files", id, filename].join("/"),
    contentFingerprint: "unchanged", processingMetadata: { preserved: true },
  } });
  return { file, options: { projectId, fileId: id, limit: 1, batch: "test" }, where: { id } };
}
afterEach(async () => {
  vi.unstubAllGlobals();
  fakeDownload.mockClear();
  await prisma.user.deleteMany({ where: { id: { in: owners.splice(0) } } });
});
afterAll(async () => { await prisma.$disconnect(); });

it("previews without writes, publishes once, preserves content and restores the exact metadata", async () => {
  const { file, options, where } = await fixture();
  const run = (mode: "apply" | "rollback" | "inventory" | "preview") => runDocumentStructureBackfill({ ...options, mode });
  expect((await run("inventory")).counts).toEqual({ eligible: 1 });
  expect(fakeDownload).not.toHaveBeenCalled();
  const preview = await run("preview");
  expect(preview.counts).toEqual({ ready: 1 });
  expect(JSON.stringify(preview)).not.toMatch(/私密|private|fake-token/);
  const runs = () => prisma.documentParseRun.findMany({ where: { fileAssetId: file.id }, include: { pages: true, objects: true } });
  expect(await runs()).toHaveLength(0);
  const reports = await Promise.all([run("apply"), run("apply")]);
  expect(reports.flatMap(r => r.results).filter(item => item.outcome === "applied"), JSON.stringify(reports)).toHaveLength(1);
  const stored = await runs();
  expect(stored).toHaveLength(1);
  expect(stored[0].pages).toMatchObject([{ pageNumber: 0, pageLabel: "未分页", metadata: { rawText: contents } }]);
  expect(stored[0].objects).toMatchObject([{ pageId: stored[0].pages[0].id, text: contents }]);
  expect(await prisma.fileAsset.findUnique({ where })).toEqual({
    ...file, processingMetadata: { preserved: true, parseRunId: stored[0].id },
  });
  expect((await run("apply")).examined).toBe(0);
  expect((await runDocumentStructureBackfill({ ...options, batch: "another", mode: "rollback" })).examined).toBe(0);
  expect((await run("rollback")).counts).toEqual({ rolled_back: 1 });
  expect(await prisma.fileAsset.findUnique({ where })).toEqual(file);
  expect((await runs())[0].status).toBe("rolled_back");
  expect((await run("rollback")).examined).toBe(0);
});

it("rejects an out-of-scope key, a shortened object and an unrelated original", async () => {
  const { options, where } = await fixture();
  const run = async () => (await runDocumentStructureBackfill({ ...options, mode: "apply" })).results;
  fakeDownload.mockResolvedValueOnce(new Response("短"));
  expect(await run()).toMatchObject([{ reason: "size_mismatch" }]);
  fakeDownload.mockResolvedValueOnce(new Response("错".repeat(contents.length)));
  expect(await run()).toMatchObject([{ reason: "content_mismatch" }]);
  await prisma.fileAsset.update({ where, data: { storagePath: "another-key" } });
  expect(await run()).toMatchObject([{ reason: "storage_scope" }]);
  expect(fakeDownload).toHaveBeenCalledTimes(2);
});

it("refuses to commit after a concurrent edit or roll back a superseded version", async () => {
  const { options, where } = await fixture();
  fakeDownload.mockImplementationOnce(async () => {
    await prisma.fileAsset.update({ where, data: { contentFingerprint: "replacement" } });
    return new Response(contents);
  });
  const apply = () => runDocumentStructureBackfill({ ...options, mode: "apply" });
  expect((await apply()).results).toMatchObject([{ reason: "version_conflict" }]);
  expect((await apply()).counts).toEqual({ applied: 1 });
  await prisma.fileAsset.update({ where, data: { processingMetadata: { parseRunId: "other" } } });
  const result = await runDocumentStructureBackfill({ ...options, mode: "rollback" });
  expect(result.results).toMatchObject([{ reason: "version_conflict" }]);
});

it("rolls back all three tables on an object insert failure and restores SQL NULL after a retry", async () => {
  const { options, where } = await fixture();
  await prisma.fileAsset.update({ where, data: { processingMetadata: Prisma.DbNull } });
  const apply = () => runDocumentStructureBackfill({ ...options, mode: "apply" });
  // PostgreSQL jsonb rejects NUL. Only the last insert carries this invalid metadata.
  const spy = vi.spyOn(parser, "parseBackfillOriginal").mockResolvedValueOnce({
    pages: 0, warnings: new Set(), blocks: [
      { id: "valid", type: "text", content: contents },
      { id: "error", type: "image", assetId: "invalid\0metadata", relativePath: "", analysisStatus: "skipped" },
    ],
  });
  try {
    expect((await apply()).results).toMatchObject([{ reason: "transaction_failed" }]);
  } finally {
    spy.mockRestore();
  }
  const scope = { fileAssetId: where.id };
  expect(await prisma.documentParseRun.count({ where: scope })).toBe(0);
  expect(await prisma.documentPage.count({ where: scope })).toBe(0);
  expect(await prisma.documentObject.count({ where: scope })).toBe(0);
  expect((await apply()).counts).toEqual({ applied: 1 });
  expect((await runDocumentStructureBackfill({ ...options, mode: "rollback" })).counts).toEqual({ rolled_back: 1 });
  expect(await prisma.fileAsset.count({ where: { ...where, processingMetadata: { equals: Prisma.DbNull } } })).toBe(1);
});

it("does not touch enhanced files or other owners' files even in preview", async () => {
  const { options, where } = await fixture();
  await prisma.fileAsset.update({ where, data: { enhancedContent: "已有增强内容" } });
  const preview = () => runDocumentStructureBackfill({ ...options, mode: "preview" });
  expect((await preview()).results).toMatchObject([{ reason: "enhanced" }]);
  const second = await fixture();
  await prisma.fileAsset.update({ where, data: { userId: second.file.userId, enhancedContent: null } });
  expect((await preview()).results).toMatchObject([{ reason: "ownership" }]);
  expect(fakeDownload).not.toHaveBeenCalled();
});

it("publishes a 592-page structure in one transaction without dropping blank pages or the final object", async () => {
  const { options, where, file } = await fixture();
  const size = 592;
  const pageText = contents.repeat(Math.ceil(2150 / contents.length));
  const blocks = Array.from({ length: size }, (_, i) => i + 1)
    .filter(n => n % 50 !== 0)
    .map(pageNumber => ({ id: "pdf-" + pageNumber, type: "text" as const, pageNumber, content: pageText + pageNumber }));
  const filename = file.filename.replace(".md", ".pdf");
  await prisma.fileAsset.update({ where, data: {
    filename, originalName: "source.pdf", mimeType: "application/pdf", storagePath: file.storagePath.replace(".md", ".pdf"),
  } });
  const spy = vi.spyOn(parser, "parseBackfillOriginal").mockResolvedValueOnce({ pages: size, blocks, warnings: new Set() });
  try {
    const result = await runDocumentStructureBackfill({ ...options, mode: "apply" });
    expect(result.results).toMatchObject([{ outcome: "applied", pageCount: 592, objectCount: 581, pagesWithoutText: 11 }]);
    const fileAssetId = where.id;
    expect(await prisma.documentPage.count({ where: { fileAssetId } })).toBe(592);
    expect(await prisma.documentObject.count({ where: { fileAssetId } })).toBe(581);
    const last = await prisma.documentObject.findFirst({ where: { fileAssetId, ordinal: 580 }, include: { page: true } });
    expect(last?.text).toBe(pageText + "592");
    expect(last?.page?.pageNumber).toBe(592);
    expect((await runDocumentStructureBackfill({ ...options, mode: "rollback" })).counts).toEqual({ rolled_back: 1 });
  } finally {
    spy.mockRestore();
  }
});
