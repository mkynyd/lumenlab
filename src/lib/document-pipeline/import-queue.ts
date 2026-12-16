import { randomUUID } from "node:crypto";
import type { FileParseJob, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

export type ImportAction = "stop" | "resume";
export type ParseLease = FileParseJob & { leaseId: string };

type Transaction = Prisma.TransactionClient;

// Serialize dispatch and stop/resume for this batch only. Never keep a lock
// open while reading a file, polling a provider, or generating embeddings.
async function lockBatch(tx: Transaction, id: string, owner?: { userId: string; projectId: string }) {
  const [batch] = await tx.$queryRaw<{ userId: string; projectId: string }[]>`
    SELECT "userId", "projectId" FROM "FileImportBatch" WHERE id = ${id} FOR UPDATE
  `;
  if (!batch || (owner && (batch.userId !== owner.userId || batch.projectId !== owner.projectId))) return null;
  return { ...batch, importBatchId: id };
}

export async function controlImport(input: {
  batchId: string; userId: string; projectId: string; action: ImportAction;
}) {
  return prisma.$transaction(async tx => {
    const fileAsset = await lockBatch(tx, input.batchId, input);
    if (!fileAsset) return null;
    const scope = { userId: input.userId, fileAsset };
    if (input.action === "stop") {
      await tx.fileParseJob.updateMany({
        where: { ...scope, status: "pending" }, data: { status: "paused" },
      });
      // The final commit uses the same job row. If it already committed we
      // leave it untouched, even if the browser was a poll behind.
      await tx.fileParseJob.updateMany({
        where: { ...scope, status: "running" }, data: { status: "stopping" },
      });
      await tx.fileAsset.updateMany({
        where: { ...fileAsset, status: "parsing", parseJob: { status: "paused" } },
        data: { status: "paused" },
      });
    } else {
      if (await tx.fileParseJob.findFirst({ where: { ...scope, status: "stopping" }, select: { id: true } })) {
        return "stopping" as const;
      }
      await tx.fileAsset.updateMany({
        where: { ...fileAsset, status: "paused", parseJob: { status: "paused" } },
        data: { status: "parsing" },
      });
      await tx.fileParseJob.updateMany({
        where: { ...scope, status: "paused" },
        data: { status: "pending", stage: "pending", leaseId: null, startedAt: null },
      });
    }
    return "ok" as const;
  });
}

async function claim(tx: Transaction, job: FileParseJob | null): Promise<ParseLease | null> {
  if (!job || job.status !== "pending") return null;
  const leaseId = randomUUID();
  const result = await tx.fileParseJob.updateMany({
    where: { id: job.id, status: "pending", userId: job.userId },
    data: { status: "running", leaseId, startedAt: new Date(), error: null },
  });
  return result.count === 1 ? { ...job, leaseId } : null;
}

export function claimNextImportFile(batchId: string) {
  return prisma.$transaction(async tx => {
    const fileAsset = await lockBatch(tx, batchId);
    if (!fileAsset) return null;
    const scope = { userId: fileAsset.userId, fileAsset };
    if (await tx.fileParseJob.findFirst({
      where: { ...scope, status: { in: ["running", "stopping"] } }, select: { id: true },
    })) return null;
    return claim(tx, await tx.fileParseJob.findFirst({
      where: { ...scope, status: "pending" },
      orderBy: { fileAsset: { importIndex: "asc" } },
    }));
  });
}

export function claimLegacyJob(job: FileParseJob) {
  return claim(prisma, job);
}

export class ParseInterrupted extends Error {
  constructor() { super("导入已停止或任务已交接"); }
}

export async function checkLease(job: Pick<ParseLease, "id" | "leaseId">) {
  const active = await prisma.fileParseJob.findUnique({
    where: { id: job.id, leaseId: job.leaseId, status: "running" }, select: { id: true },
  });
  if (!active) throw new ParseInterrupted();
}

export async function acknowledgeStop(job: Pick<ParseLease, "id" | "fileAssetId" | "userId" | "leaseId">) {
  return prisma.$transaction(async tx => {
    const result = await tx.fileParseJob.updateMany({
      where: { id: job.id, leaseId: job.leaseId, status: "stopping" },
      data: { status: "paused", leaseId: null, error: null },
    });
    if (result.count) {
      await tx.fileAsset.updateMany({
        where: { id: job.fileAssetId, userId: job.userId, status: "parsing" },
        data: { status: "paused" },
      });
    }
    return result.count;
  });
}
