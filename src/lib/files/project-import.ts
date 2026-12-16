import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { FileCategory } from "@/lib/file-categories";
import { logger } from "@/lib/logger";
import { deleteStoredObject, uploadFileBuffer } from "@/lib/storage/object-storage";
import { extensionOf, getMimeTypeForExtension, validateImageFileBytes } from "./file-upload-policy";

export const projectFileSelect = {
  id: true, filename: true, originalName: true, mimeType: true, size: true,
  status: true, enhancementStatus: true, processingMetadata: true, category: true,
  categoryConfidence: true, createdAt: true, importBatchId: true, importIndex: true,
  parseJob: { select: { status: true, stage: true } },
} satisfies Prisma.FileAssetSelect;

type FileRow = Prisma.FileAssetGetPayload<{ select: typeof projectFileSelect }>;

/** Frequent progress responses must not include document text, OCR detail,
 * provider payloads, internal run identifiers or full quality reports. */
export function projectFileSummary(row: FileRow) {
  const meta = row.processingMetadata;
  const fields = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
  return {
    ...row,
    processingMetadata: {
      parsingStage: typeof fields.parsingStage === "string" ? fields.parsingStage : undefined,
      originalOnly: row.mimeType.startsWith("image/") && fields.visualRead && typeof fields.visualRead === "object" &&
        "transcribed" in fields.visualRead && fields.visualRead.transcribed === 0 && !fields.correctedAt || undefined,
      current: typeof fields.current === "number" ? fields.current : undefined,
      total: typeof fields.total === "number" ? fields.total : undefined,
      embeddingStatus: typeof fields.embeddingStatus === "string" ? fields.embeddingStatus : undefined,
      parseError: row.importBatchId && typeof fields.parseError === "string" ? fields.parseError.slice(0, 120) : undefined,
    },
  };
}

interface Upload {
  userId: string;
  projectId: string;
  category: FileCategory;
  files: File[];
  requestId: string;
}

function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

export class ImportConflict extends Error {}

function batchIdOf(userId: string, projectId: string, requestId: string) {
  return digest(JSON.stringify([userId, projectId, requestId]));
}

// Only the original order and a safe reason code are retained. Never persist
// another copy of the rejected payload, its name or an exception message.
const rejectionSchema = z.object({
  index: z.number().int().nonnegative(), reason: z.enum(["format", "storage"]),
});
type Rejection = z.infer<typeof rejectionSchema>;
function transferErrors(data: unknown) {
  return z.array(rejectionSchema).parse(data).map(({ index, reason }) => ({
    index, reselect: reason === "format",
    error: reason === "format" ? "图片格式与文件名不符，请重新选择" : "文件保存失败，请重试",
  }));
}

function readBatch(id: string, userId: string, projectId: string) {
  return prisma.fileImportBatch.findUnique({
    where: { id, userId, projectId },
    select: {
      requestHash: true, rejections: true,
      files: { where: { userId, projectId }, orderBy: { importIndex: "asc" }, select: projectFileSelect },
    },
  });
}

// Reconcile a lost response without sending the bytes a second time.
export async function findSavedImport(userId: string, projectId: string, requestId: string) {
  const id = batchIdOf(userId, projectId, requestId);
  const batch = await readBatch(id, userId, projectId);
  if (!batch) return null;
  const errors = transferErrors(batch.rejections);
  return {
    importBatchId: id, replayed: true, files: batch.files.map(projectFileSummary), errors,
    summary: { total: batch.files.length + errors.length, succeeded: batch.files.length, failed: errors.length },
  };
}

type StagedFile = Prisma.FileAssetCreateManyInput & { id: string; storageProvider: "local" | "qiniu" };

async function discard(files: StagedFile[]) {
  for (const file of files) {
    try {
      await deleteStoredObject({ provider: file.storageProvider, key: file.storagePath });
    } catch {
      logger.warn("未能清理本次上传的临时对象", { fileId: file.id });
    }
  }
}

/**
 * A selection is identified independently of its filenames. Replaying it must
 * return the same ordered records, including a partially accepted selection.
 * The DB unique key is the arbiter when requests arrive simultaneously.
 */
export async function saveProjectImport(input: Upload) {
  const { userId, projectId, category, files } = input;
  const id = batchIdOf(userId, projectId, input.requestId);
  const read = () => readBatch(id, userId, projectId);
  let saved = await read();
  const staged: StagedFile[] = [];
  const rejections: Rejection[] = [];
  const fingerprints: string[][] = [];
  try {
    // Hold only one file buffer at a time. Never re-upload an existing batch.
    for (const [importIndex, file] of files.entries()) {
      const originalName = file.name;
      const mimeType = getMimeTypeForExtension(extensionOf(originalName)) || file.type || "application/octet-stream";
      const buffer = Buffer.from(await file.arrayBuffer());
      fingerprints.push([originalName, mimeType, digest(buffer)]);
      if (mimeType.startsWith("image/")) {
        const check = validateImageFileBytes(originalName, buffer);
        if (!check.ok) {
          rejections.push({ index: importIndex, reason: "format" });
          continue;
        }
      }
      if (saved) continue;
      const fileId = randomUUID();
      try {
        const stored = await uploadFileBuffer({ userId, projectId, fileId, originalName, mimeType, buffer });
        const storedOnly = mimeType.startsWith("video/");
        staged.push({
          id: fileId, userId, projectId, importBatchId: id, importIndex,
          filename: stored.filename, originalName, mimeType, size: file.size,
          storageProvider: stored.provider, storagePath: stored.key,
          status: storedOnly ? "stored" : "parsing", category, categoryConfidence: 1,
          processingMetadata: storedOnly ? { parser: "original-only" } : {
            parsingStage: "pending", parsingStageLabel: "等待解析",
            queuedAt: new Date().toISOString(),
            ...(mimeType.startsWith("image/") ? { mediaReady: true, parser: "direct-image" } : {}),
          },
        });
      } catch {
        logger.warn("项目资料保存失败", { batchId: id, importIndex });
        rejections.push({ index: importIndex, reason: "storage" });
      }
    }
  } catch (error) {
    await discard(staged);
    throw error;
  }
  const requestHash = digest(JSON.stringify([category, fingerprints]));
  let replayed = !!saved;
  if (!saved && staged.length) {
    try {
      // The original files, order, and durable jobs become visible together.
      await prisma.$transaction(async tx => {
        await tx.fileImportBatch.create({ data: { id, userId, projectId, requestHash, rejections } });
        await tx.fileAsset.createMany({ data: staged });
        const jobs = staged.filter(file => file.status !== "stored").map(file => ({ userId, fileAssetId: file.id }));
        if (jobs.length) await tx.fileParseJob.createMany({ data: jobs });
      });
    } catch (error) {
      // A concurrent request may have won, or our COMMIT reply may be lost.
      // Never delete an object referenced by the winning transaction.
      saved = await read();
      const retained = new Set(saved?.files.map(file => file.id));
      await discard(staged.filter(file => !retained.has(file.id)));
      if (!saved) throw error;
      replayed = true;
    }
    saved ??= await read();
    if (!saved) throw new Error("未找到已保存的导入记录");
  }
  if (saved && saved.requestHash !== requestHash) {
    throw new ImportConflict("这次上传的文件已改变，请重新选择");
  }
  const errors = transferErrors(saved?.rejections ?? rejections).map(item => ({
    ...item, name: files[item.index].name,
  }));
  const accepted = saved?.files ?? [];
  if (saved && accepted.length + errors.length !== files.length) {
    throw new ImportConflict("这批资料中已有文件被删除，请刷新后重新选择");
  }
  return {
    importBatchId: id, replayed, files: accepted.map(projectFileSummary), errors,
    summary: { total: files.length, succeeded: accepted.length, failed: errors.length },
  };
}
