import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { controlImport, claimNextImportFile } from "@/lib/document-pipeline/import-queue";
import { drainImport, queueReparse, recoverStaleJobs } from "@/lib/document-pipeline/job-runner";
import { publishFileText } from "./publish-text";
import { findSavedImport, ImportConflict, saveProjectImport } from "./project-import";

const storage = vi.hoisted(() => new Map<string, Buffer>());
const controls = vi.hoisted(() => ({
  before: vi.fn(), after: vi.fn(), fail: false, reject: "",
}));
vi.mock("@/lib/storage/object-storage", () => ({
  uploadFileBuffer: async (input: { fileId: string; originalName: string; buffer: Buffer }) => {
    if (input.originalName === controls.reject) throw new Error("write failed");
    storage.set(input.fileId, input.buffer);
    return { provider: "local", key: input.fileId, filename: input.originalName };
  },
  deleteStoredObject: async ({ key }: { key: string }) => { storage.delete(key); },
  readStoredObject: async ({ key }: { key: string }) => storage.get(key),
}));
vi.mock("@/lib/data/provider-access", () => ({ getProviderApiKey: async () => undefined }));
vi.mock("@/lib/rag/project-index", () => ({
  generateFileIndexMetadata: controls.before, refreshProjectIndex: controls.after,
}));
vi.mock("@/lib/rag/vector-store", async importOriginal => {
  const original = await importOriginal<typeof import("@/lib/rag/vector-store")>();
  return {
    ...original,
    createDocumentChunks: async (params: Parameters<typeof original.createDocumentChunks>[0]) => {
      const result = await original.createDocumentChunks(params);
      if (controls.fail && params.title === "04.md") throw new Error("simulated private DB failure");
      return result;
    },
  };
});

const files = (count: number) => Array.from({ length: count }, (_, i) =>
  new File(["# 第 " + (i + 1) + " 讲\n\n样本 " + (i + 1)], String(i + 1).padStart(2, "0") + ".md")
);
let owner: { userId: string; projectId: string };
const upload = (count = 10) => ({ ...owner, files: files(count), category: "讲义" as const, requestId: randomUUID() });
const read = () => prisma.fileAsset.findMany({
  where: owner, orderBy: { importIndex: "asc" },
  include: { parseJob: true, _count: { select: { chunks: true, parseRuns: true } } },
});
beforeEach(async () => {
  const user = await prisma.user.create({ data: { passwordHash: "fixture" } });
  const project = await prisma.project.create({ data: { userId: user.id, name: "导入恢复" } });
  owner = { userId: user.id, projectId: project.id };
  controls.before.mockReset().mockResolvedValue({});
  controls.after.mockReset().mockResolvedValue(undefined);
  controls.fail = false;
  controls.reject = "";
});
afterEach(async () => {
  await prisma.user.delete({ where: { id: owner.userId } });
  storage.clear();
});
afterAll(async () => { await prisma.$disconnect(); });

describe("durable project imports", () => {
  it("has one winner on duplicate delivery, preserves repeated filenames and accepts a new version", async () => {
    const request = upload(2);
    request.files[1] = new File(["新内容"], "01.md");
    const [first, second] = await Promise.all([saveProjectImport(request), saveProjectImport(request)]);
    expect(first.files.map(file => file.id)).toEqual(second.files.map(file => file.id));
    expect(first.replayed).not.toBe(second.replayed);
    expect(storage.size).toBe(2);
    await Promise.all([drainImport(first.importBatchId), drainImport(first.importBatchId)]);
    expect((await saveProjectImport(request)).files.map(file => file.status)).toEqual(["parsed", "parsed"]);
    expect((await read()).map(f => f._count.parseRuns)).toEqual([1, 1]);
    const changed = { ...request, files: [request.files[0], new File(["不同版"], "01.md")] };
    await expect(saveProjectImport(changed)).rejects.toBeInstanceOf(ImportConflict);
    const next = await saveProjectImport({ ...changed, requestId: randomUUID() });
    await drainImport(next.importBatchId);
    expect((await read()).map(f => f.textContent)).toEqual(expect.arrayContaining(["新内容", "不同版"]));
    expect(storage.size).toBe(4);
  });

  it.each([3, 4])("resumes from the server's %i committed files despite a stale client", async committed => {
    const request = upload();
    const { importBatchId: batchId } = await saveProjectImport(request);
    const stop = { ...owner, batchId, action: "stop" as const };
    expect(await controlImport({ ...stop, projectId: randomUUID() })).toBeNull();
    expect(await controlImport({ ...stop, userId: randomUUID() })).toBeNull();
    let count = 0;
    const gate = committed === 3 ? controls.before : controls.after;
    gate.mockImplementation(async () => {
      if (++count === 4) {
        expect(await controlImport(stop)).toBe("ok");
        if (committed === 3) expect(await controlImport({ ...stop, action: "resume" })).toBe("stopping");
      }
      return {};
    });
    await drainImport(batchId);
    const snapshot = await read();
    expect(snapshot.map(file => file.status)).toEqual([
      ...Array(committed).fill("parsed"), ...Array(10 - committed).fill("paused"),
    ]);
    expect(snapshot.slice(0, committed).every(f => f.textContent && f._count.chunks && f.parseJob?.status === "completed")).toBe(true);
    expect(snapshot.slice(committed).every(f => !f.textContent && !f._count.chunks && f.parseJob?.status === "paused")).toBe(true);
    expect(await queueReparse(snapshot[committed].id, owner.userId)).toBeNull();
    await saveProjectImport(request);
    await drainImport(batchId);
    expect((await read()).filter(f => f.status === "parsed")).toHaveLength(committed);
    await Promise.all([controlImport({ ...stop, action: "resume" }), controlImport({ ...stop, action: "resume" })]);
    await Promise.all([drainImport(batchId), drainImport(batchId)]);
    const ready = await read();
    // Each fixture has two distinct chunks, one heading and one body.
    expect(ready.map(f => [f.status, f._count.chunks, f.parseJob?.status])).toEqual(ready.map(() => ["parsed", 2, "completed"]));
    const bodies = await prisma.documentChunk.findMany({ where: { ...owner, chunkIndex: 1 } });
    for (const [index, file] of ready.entries()) {
      expect(bodies.find(chunk => chunk.fileAssetId === file.id)?.content).toContain("样本 " + (index + 1));
    }
    expect(ready.map(f => f._count.parseRuns)).toEqual(ready.map((_, i) => i === 3 && committed === 3 ? 2 : 1));
  });

  it("rolls back the page, text, chunks and final status together and retries only the failed row", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(5));
    controls.fail = true;
    await drainImport(batchId);
    const before = await read();
    const row = before[3];
    expect(row.status).toBe("failed");
    expect(row._count.chunks).toBe(0);
    expect(row.textContent).toBeNull();
    expect(row.parseJob?.error).not.toMatch(/private DB/);
    expect(await prisma.documentPage.count({ where: { fileAssetId: row.id } })).toBe(0);
    expect(before[4].status).toBe("parsed");
    controls.fail = false;
    await queueReparse(row.id, owner.userId);
    await drainImport(batchId);
    const after = await read();
    expect(after[3].textContent).toContain("样本 4");
    expect(after.filter(f => f.id !== row.id)).toEqual(before.filter(f => f.id !== row.id));
  });

  it("keeps the committed version and page pointer when a reparse transaction rolls back", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(4));
    await drainImport(batchId);
    const previous = (await read())[3];
    const where = { fileAssetId: previous.id };
    const originalChunks = await prisma.documentChunk.findMany({ where, select: { id: true }, orderBy: { id: "asc" } });
    controls.fail = true;
    expect(await queueReparse(previous.id, owner.userId)).toBeTruthy();
    expect(await queueReparse(previous.id, owner.userId)).toBeNull();
    await drainImport(batchId);
    const current = (await read())[3];
    expect(current.status).toBe("parsed");
    expect(current.parseJob?.status).toBe("failed");
    expect(current.textContent).toEqual(previous.textContent);
    expect(current.processingMetadata).toMatchObject({
      parseRunId: (previous.processingMetadata as { parseRunId: string }).parseRunId,
      parseError: expect.stringContaining("已保留上次内容"),
    });
    expect(await prisma.documentChunk.findMany({ where, select: { id: true }, orderBy: { id: "asc" } })).toEqual(originalChunks);
  });

  it("admits one simultaneous reparse and keeps one committed job", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(1));
    await drainImport(batchId);
    const [old] = await read();
    const queued = await Promise.all(Array.from({ length: 5 }, () => queueReparse(old.id, owner.userId)));
    expect(queued.filter(Boolean)).toHaveLength(1);
    await drainImport(batchId);
    const [fresh] = await read();
    expect(fresh.parseJob?.status).toBe("completed");
    expect(fresh._count.parseRuns).toBe(2);
    expect(fresh._count.chunks).toBe(old._count.chunks);
  });

  it("publishes edits atomically, rejects two stale writers and cannot orphan old chunks", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(4));
    await drainImport(batchId);
    const row = (await read())[3];
    const chunks = () => prisma.documentChunk.findMany({
      where: { fileAssetId: row.id }, select: { id: true, content: true },
    });
    const original = await chunks();
    const file = await prisma.fileAsset.update({ where: { id: row.id }, data: {
      processingMetadata: { enhancementRunId: "run-old" }, enhancementStatus: "enhancing",
    } });
    const edit = (content: string) => publishFileText({
      file, content, version: { correctedAt: new Date().toISOString(), updatedAt: file.updatedAt },
      data: { textContent: content, enhancementStatus: "none" }, metadata: {},
    });
    controls.fail = true;
    await expect(edit("未保存的草稿")).rejects.toThrow("simulated");
    expect(await chunks()).toEqual(original);
    expect((await read())[3].textContent).toBe(row.textContent);
    controls.fail = false;
    const results = await Promise.all([edit("手工修订 A"), edit("手工修订 B")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0] ? "手工修订 A" : "手工修订 B";
    expect(await publishFileText({
      file, content: "迟到的模型回复", version: { enhancedAt: new Date().toISOString(), runId: "run-old" },
      data: { enhancedContent: "迟到的模型回复", enhancementStatus: "enhanced" }, metadata: {},
    })).toBe(false);
    const fresh = (await read())[3];
    expect(fresh.textContent).toBe(winner);
    expect(fresh.processingMetadata).toMatchObject({ parseRunId: null, enhancementRunId: null });
    expect((await chunks()).map(item => item.content).join("")).toContain(winner);
  });

  it("retires a dead worker before accepting a new lease and rejects its late stop", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(1));
    const abandoned = (await claimNextImportFile(batchId))!;
    await prisma.documentParseRun.create({
      data: { userId: owner.userId, fileAssetId: abandoned.fileAssetId, status: "running" },
    });
    await prisma.fileParseJob.update({ where: { id: abandoned.id }, data: { updatedAt: new Date(0) } });
    expect(await recoverStaleJobs()).toBeGreaterThan(0);
    const next = (await claimNextImportFile(batchId))!;
    expect(next.leaseId).not.toBe(abandoned.leaseId);
    const { acknowledgeStop, checkLease } = await import("@/lib/document-pipeline/import-queue");
    await expect(checkLease(abandoned)).rejects.toThrow();
    expect(await prisma.documentParseRun.count({ where: { fileAssetId: abandoned.fileAssetId, status: "running" } })).toBe(0);
    await controlImport({ ...owner, batchId, action: "stop" });
    expect(await acknowledgeStop(abandoned)).toBe(0);
    expect(await acknowledgeStop(next)).toBe(1);
  });

  it("does not advertise an empty document as searchable", async () => {
    const { importBatchId: batchId } = await saveProjectImport({ ...upload(1), files: [new File(["  "], "empty.md")] });
    await drainImport(batchId);
    const [row] = await read();
    expect(row.status).toBe("failed");
    expect(row._count.chunks).toBe(0);
  });

  it("retains a video original without claiming it is searchable or blocking the following lecture", async () => {
    const request = upload(3);
    request.files[1] = new File(["video-fixture"], "第二讲.mp4", { type: "video/mp4" });
    const first = await saveProjectImport(request);
    await drainImport(first.importBatchId);
    const rows = await read();
    expect(rows.map(f => f.status)).toEqual(["parsed", "stored", "parsed"]);
    expect(rows[1]).toMatchObject({ parseJob: null, textContent: null, _count: { chunks: 0, parseRuns: 0 } });
    expect(await queueReparse(rows[1].id, owner.userId)).toBeNull();
    expect((await saveProjectImport(request)).files.map(f => f.id)).toEqual(rows.map(f => f.id));
    expect(storage.size).toBe(3);
  });

  it("keeps valid files and identifies an image to replace even after a dropped reply", async () => {
    const request = upload(3);
    request.files[1] = new File(["not an actual image"], "错版.png", { type: "image/png" });
    const first = await saveProjectImport(request);
    const retry = await saveProjectImport(request);
    const get = await findSavedImport(owner.userId, owner.projectId, request.requestId);
    expect(first.files.map(file => file.originalName)).toEqual(["01.md", "03.md"]);
    expect(first.errors).toEqual(retry.errors);
    expect(get?.errors).toEqual([{ index: 1, error: "图片格式与文件名不符，请重新选择", reselect: true }]);
    expect(get?.summary).toEqual({ total: 3, succeeded: 2, failed: 1 });
    expect(storage.size).toBe(2);
    await drainImport(first.importBatchId);
    expect((await read()).map(f => f.status)).toEqual(["parsed", "parsed"]);
  });

  it("replays storage errors by original ordinal without losing the good items", async () => {
    const request = upload(3);
    controls.reject = "02.md";
    const first = await saveProjectImport(request);
    controls.reject = "";
    const replay = await saveProjectImport(request);
    expect(replay.files.map(f => f.id)).toEqual(first.files.map(f => f.id));
    expect(replay.errors).toMatchObject([{ index: 1, name: "02.md" }]);
    expect(storage.size).toBe(2);
  });

  it("keeps live workers and turns an abandoned stop into a pause", async () => {
    const { importBatchId: batchId } = await saveProjectImport(upload(2));
    const [one, two] = await Promise.all([claimNextImportFile(batchId), claimNextImportFile(batchId)]);
    const active = one || two;
    expect([one, two].filter(Boolean)).toHaveLength(1);
    await recoverStaleJobs();
    expect(await claimNextImportFile(batchId)).toBeNull();
    await controlImport({ ...owner, batchId, action: "stop" });
    await prisma.fileParseJob.update({ where: { id: active!.id }, data: { updatedAt: new Date(0) } });
    await recoverStaleJobs();
    expect((await read()).map(f => f.status)).toEqual(["paused", "paused"]);
  });
});
