import { prisma } from "@/lib/db";
import { isReadable } from "@/lib/files/import-status";
import { logger } from "@/lib/logger";
import {
  acknowledgeStop, claimLegacyJob, claimNextImportFile,
  ParseInterrupted, type ParseLease,
} from "./import-queue";

export const PARSE_STAGES = [
  "pending", "read_file", "parse_layout", "store_assets",
  "render", "rewrite_refs", "chunk_index", "complete",
] as const;

export type ParseStage = (typeof PARSE_STAGES)[number];
export const MAX_ATTEMPTS = 3;
export const STALE_JOB_MINUTES = 3;

export interface JobContext {
  jobId: string;
  userId: string;
  fileAssetId: string;
  stage: ParseStage;
  attempt: number;
  leaseId?: string;
}

const jobSelection = { fileAsset: { select: { importBatchId: true } } } as const;
const reset = {
  status: "pending", stage: "pending", attempt: 0, error: null, leaseId: null,
  completedAt: null, startedAt: null,
};

class ReparseConflict extends Error {}

// A retry must never reset a running, queued or explicitly paused import.
export async function queueReparse(fileAssetId: string, userId: string) {
  return prisma.$transaction(async tx => {
    const file = await tx.fileAsset.findUnique({
      where: { id: fileAssetId, userId },
      select: { status: true, updatedAt: true, enhancementStatus: true, processingMetadata: true, parseJob: { select: { status: true } } },
    });
    if (!file || file.status === "stored" || file.status === "paused" ||
        (file.parseJob && !["completed", "failed"].includes(file.parseJob.status))) return null;
    const job = await tx.fileParseJob.upsert({
      where: { fileAssetId }, create: { userId, fileAssetId, ...reset }, update: {},
    });
    if (job.userId !== userId) return null;
    if (job.status !== "pending") {
      const claimed = await tx.fileParseJob.updateMany({
        where: { id: job.id, userId, status: { in: ["completed", "failed"] } }, data: reset,
      });
      if (!claimed.count) return null;
    }
    const meta = file.processingMetadata;
    const accepted = await tx.fileAsset.updateMany({
      where: { id: fileAssetId, userId, status: file.status, updatedAt: file.updatedAt },
      data: {
        status: "parsing",
        ...(file.enhancementStatus === "enhancing" ? { enhancementStatus: "none" } : {}),
        processingMetadata: {
          ...(meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {}),
          enhancementRunId: null, enhanceStartedAt: null,
          retainedStatus: isReadable(file) ? file.status : null,
          parsingStage: "pending", parseError: null, current: null, total: null,
        },
      },
    });
    if (!accepted.count) throw new ReparseConflict();
    return job.id;
  }).catch(error => {
    if (error instanceof ReparseConflict) return null;
    throw error;
  });
}

export async function enqueueFileParseJobs(fileAssetIds: string[], userId: string) {
  let accepted = 0;
  for (const id of new Set(fileAssetIds)) {
    const jobId = await queueReparse(id, userId);
    if (!jobId) continue;
    accepted++;
    runInBackground(runFileParseJob(jobId));
  }
  return accepted;
}

function runInBackground(work: Promise<unknown>) {
  void work.catch(() => logger.error("未能派发解析任务，将在下一次队列检查时重试"));
}

export async function recoverStaleJobs(maxAgeMinutes = STALE_JOB_MINUTES): Promise<number> {
  const updatedAt = { lt: new Date(Date.now() - maxAgeMinutes * 60_000) };
  const stale = await prisma.fileParseJob.findMany({
    where: { status: { in: ["running", "stopping"] }, updatedAt },
    select: { id: true, userId: true, leaseId: true, status: true, fileAssetId: true },
  });
  let recovered = 0;
  for (const job of stale) {
    recovered += await prisma.$transaction(async tx => {
      const stopping = job.status === "stopping";
      const result = await tx.fileParseJob.updateMany({
        where: { id: job.id, status: job.status, leaseId: job.leaseId, updatedAt },
        data: stopping ? { status: "paused", leaseId: null, error: null }
          : { status: "pending", stage: "pending", leaseId: null },
      });
      if (!result.count) return 0;
      await tx.documentParseRun.updateMany({
        where: { fileAssetId: job.fileAssetId, userId: job.userId, status: "running" },
        data: { status: "failed", errorMessage: "上一轮解析已中断", completedAt: new Date() },
      });
      if (stopping) {
        await tx.fileAsset.updateMany({
          where: { id: job.fileAssetId, userId: job.userId, status: "parsing" },
          data: { status: "paused" },
        });
      }
      return 1;
    });
  }
  return recovered;
}

async function sweepQueue() {
  const recovered = await recoverStaleJobs();
  const jobs = await prisma.fileParseJob.findMany({
    where: { status: "pending" }, include: jobSelection, orderBy: { createdAt: "asc" },
  });
  const batches = new Set<string>();
  for (const job of jobs) {
    if (job.fileAsset.importBatchId) batches.add(job.fileAsset.importBatchId);
    else runInBackground(runFileParseJob(job.id));
  }
  for (const batchId of batches) startImportBatch(batchId);
  return { recovered, pending: jobs.length };
}

const worker = globalThis as typeof globalThis & { parseRecoveryTimer?: NodeJS.Timeout };
export async function startParseJobWorker() {
  // A new release may start while its predecessor still owns a live lease.
  worker.parseRecoveryTimer ??= setInterval(() => runInBackground(sweepQueue()), 60_000).unref();
  return sweepQueue();
}

export function startImportBatch(batchId: string) {
  runInBackground(drainImport(batchId));
}

export async function drainImport(batchId: string) {
  for (;;) {
    const job = await claimNextImportFile(batchId);
    if (!job) return;
    await runClaimedJob(job);
  }
}

export async function runFileParseJob(jobId: string) {
  const job = await prisma.fileParseJob.findUnique({ where: { id: jobId }, include: jobSelection });
  if (!job || job.status !== "pending") return;
  if (job.fileAsset.importBatchId) return drainImport(job.fileAsset.importBatchId);
  const lease = await claimLegacyJob(job);
  if (lease) await runClaimedJob(lease);
}

function publicFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/超出|超过.*限制/.test(message)) return "文件超过解析限制，请拆分后上传";
  if (/密码|加密|PasswordException|password/i.test(message)) return "文件已加密，请先解除密码保护";
  if (/不支持|unsupported/i.test(message)) return "文件格式不受支持，请转换格式后上传";
  if (/无可读|未能提取|没有提取|empty document/i.test(message)) return "未提取到可读内容，请核对原件";
  if (/超时|timeout/i.test(message)) return "解析超时，请重试";
  if (/invalid pdf|损坏|文件头|zip format|corrupt/i.test(message)) return "文件无法打开，请核对原件";
  return "解析未完成，请重试或核对原文件";
}

async function runClaimedJob(job: ParseLease) {
  const where = { id: job.id, status: "running", leaseId: job.leaseId };
  const heartbeat = setInterval(() => runInBackground(prisma.fileParseJob.updateMany({
    where, data: { updatedAt: new Date() },
  })), 30_000).unref();
  try {
    const { runParseStages } = await import("@/lib/files/parse-job");
    for (let attempt = job.attempt; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        const stage = PARSE_STAGES.includes(job.stage as ParseStage) ? job.stage as ParseStage : "pending";
        const finished = await runParseStages({
          jobId: job.id, fileAssetId: job.fileAssetId, userId: job.userId,
          leaseId: job.leaseId, stage, attempt,
        }, async next => {
          const progress = await prisma.fileParseJob.updateMany({ where, data: { stage: next, attempt } });
          if (!progress.count) throw new ParseInterrupted();
        });
        if (finished === "committed") return;
        // A superseding manual edit may have finished instead of the parser.
        await prisma.fileParseJob.updateMany({
          where, data: { status: "completed", stage: "complete", completedAt: new Date(), leaseId: null, error: null },
        });
        return;
      } catch (error) {
        if (error instanceof ParseInterrupted) return;
        const message = publicFailure(error);
        if (attempt + 1 < MAX_ATTEMPTS) {
          const next = await prisma.fileParseJob.updateMany({
            where, data: { stage: "pending", attempt: attempt + 1, error: message },
          });
          if (!next.count) return;
          continue;
        }
        await prisma.$transaction(async tx => {
          const failed = await tx.fileParseJob.updateMany({
            where, data: { status: "failed", error: message, attempt: attempt + 1, completedAt: new Date(), leaseId: null },
          });
          if (!failed.count) return;
          const file = await tx.fileAsset.findUnique({
            where: { id: job.fileAssetId, userId: job.userId, status: "parsing" },
            select: { processingMetadata: true },
          });
          if (!file) return;
          const meta = file.processingMetadata;
          const metadata = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
          const retained = typeof metadata.retainedStatus === "string" && isReadable({ status: metadata.retainedStatus })
            ? metadata.retainedStatus : null;
          await tx.fileAsset.updateMany({
            where: { id: job.fileAssetId, userId: job.userId, status: "parsing" },
            data: { status: retained ?? "failed", processingMetadata: {
              ...metadata, activeParseRunId: null, retainedStatus: null,
              parseError: retained ? `重新解析失败，已保留上次内容。${message}` : message,
              parsingStage: retained ? "complete" : "failed", failedAt: new Date().toISOString(),
            } },
          });
        });
        return;
      }
    }
  } finally {
    clearInterval(heartbeat);
    await acknowledgeStop(job);
  }
}
