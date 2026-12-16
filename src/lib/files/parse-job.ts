import crypto from "crypto";
import path from "path";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { failDocumentParseRun, persistDocumentStructure, startDocumentParseRun } from "@/lib/files/document-structure";
import { dispatchJob } from "@/lib/jobs/dispatcher";
import { getProviderApiKey } from "@/lib/data/provider-access";
import { createDocumentChunks } from "@/lib/rag/vector-store";
import {
  generateFileIndexMetadata,
  refreshProjectIndex,
} from "@/lib/rag/project-index";
import { logger } from "@/lib/logger";
import { embedChunksForFile } from "@/lib/rag/embedding";
import {
  readStoredObject,
  uploadObjectBuffer,
  deleteStoredObject,
  type StorageProvider,
} from "@/lib/storage/object-storage";
import type { ParsedImageAsset } from "@/lib/parse/mineru-result";
import { supplementProjectVisual } from "@/lib/document-intelligence/project-visual";
import { localProjectPdf } from "@/lib/document-intelligence/project-visual-source";
import { DocumentPipeline } from "@/lib/document-pipeline/pipeline";
import type { PipelineResult } from "@/lib/document-pipeline/pipeline";
import type { ParseInput } from "@/lib/document-pipeline/types";
import { checkLease, ParseInterrupted } from "@/lib/document-pipeline/import-queue";
import { invalidateSearchCache } from "@/lib/cache/rag-search-cache";
import { invalidateFileSelectCache } from "@/lib/cache/rag-file-select-cache";
import { queueReparse, runFileParseJob } from "@/lib/document-pipeline/job-runner";
import type { JobContext, ParseStage } from "@/lib/document-pipeline/job-runner";
import { isReadable } from "@/lib/files/import-status";
import { computeContentFingerprint } from "@/lib/files/content-fingerprint";

export async function runParseStages(
  ctx: JobContext,
  onStageUpdate: (stage: ParseStage) => void | Promise<void>
): Promise<void | "committed"> {
  const file = await prisma.fileAsset.findFirst({
    where: { id: ctx.fileAssetId, userId: ctx.userId },
  });
  if (!file) throw new Error("文件不存在");

  const guard = async () => {
    if (ctx.leaseId) await checkLease({ id: ctx.jobId, leaseId: ctx.leaseId });
  };
  await onStageUpdate("read_file");

  const parseRunId = crypto.randomUUID();
  // Claim exactly the version that was read. A later run or manual correction
  // supersedes this one, including late progress, failure and retry writes.
  const identity = {
    id: file.id, userId: ctx.userId, projectId: file.projectId,
    storageProvider: file.storageProvider, storagePath: file.storagePath,
  };
  const startedAt = new Date().toISOString();
  const lease = ctx.leaseId
    ? { parseJob: { id: ctx.jobId, status: "running", leaseId: ctx.leaseId } }
    : { updatedAt: file.updatedAt };
  try {
    await updateStage({ ...identity, ...lease, contentFingerprint: file.contentFingerprint }, "pending", {
      parseStartedAt: startedAt, activeParseRunId: parseRunId, parseError: null, failedAt: null, current: null, total: null,
    });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  let current: Prisma.FileAssetWhereUniqueInput & { id: string } = {
    ...identity, contentFingerprint: file.contentFingerprint,
    processingMetadata: { path: ["activeParseRunId"], equals: parseRunId },
  };
  const progressVersion = ctx.leaseId ? { ...current, ...lease } : current;
  const isCurrent = async () => !!await prisma.fileAsset.findUnique({ where: current, select: { id: true } });
  await startDocumentParseRun({
    id: parseRunId,
    fileAssetId: file.id,
    userId: ctx.userId,
  });

  let staged: StoredFileAsset[] = [];
  let commitAttempted = false;
  let committed = false;
  try {
    await onStageUpdate("parse_layout");
    const result = await runDocumentPipelineForFile(file, ctx.userId, {
      current: progressVersion, projectId: file.projectId, attempt: ctx.attempt, isCurrent, guard,
    });
    if (!await isCurrent()) {
      await failDocumentParseRun({ id: parseRunId, errorMessage: "解析版本已更新" });
      return;
    }
    if (result.metadata.visualRead?.partial && file.textContent?.trim()
        && (!result.metadata.visualRead.transcribed || freshMetadata(file.processingMetadata).visualRead)) {
      // A failed re-read must not wipe the previous pages, resources or index.
      await failDocumentParseRun({ id: parseRunId, errorMessage: "图像转写不完整，已保留原解析" });
      const previous = freshMetadata(file.processingMetadata);
      const retained = typeof previous.retainedStatus === "string" && isReadable({ status: previous.retainedStatus })
        ? previous.retainedStatus : "parsed";
      const message = "重新识别不完整，已保留上次内容";
      await prisma.$transaction(async tx => {
        if (ctx.leaseId) {
          const finished = await tx.fileParseJob.updateMany({
            where: { id: ctx.jobId, userId: ctx.userId, fileAssetId: file.id, status: "running", leaseId: ctx.leaseId },
            data: { status: "failed", completedAt: new Date(), leaseId: null, error: message },
          });
          if (!finished.count) throw new ParseInterrupted();
        }
        await tx.fileAsset.update({
          where: current,
          data: {
            status: retained,
            processingMetadata: mergeMetadata(previous, {
              activeParseRunId: null, retainedStatus: null, parsingStage: "complete",
              parsingStageLabel: PARSING_STAGES.complete, parseError: message,
              parseWarnings: result.metadata.parseWarnings,
            }),
          },
        });
      });
      return "committed";
    }

    if (!result.content.trim() && !file.mimeType.startsWith("image/")) {
      throw new Error("未能提取可读正文");
    }
    // Stage: store_assets
    await onStageUpdate("store_assets");
    staged = result.assets.length > 0
      ? await storeFileAssets({ fileAssetId: file.id, userId: ctx.userId, assets: result.assets, guard })
      : [];

    // Stage: rewrite_refs
    await onStageUpdate("rewrite_refs");
    const resourceUrlMap = new Map(staged.map((s) => [s.relativePath, s.resourceUrl]));
    const content = rewriteAssetReferences(result.content, resourceUrlMap);

    // Stage: render metadata already done by pipeline; build index metadata.
    await guard();
    await updateStage(progressVersion, "writing");
    const indexMetadata = await generateFileIndexMetadata({
      userId: ctx.userId, projectId: file.projectId ?? undefined,
      filename: file.originalName,
      content,
    });

    const completedMetadata = {
      embeddingStatus: null, chunkWarning: null,
      ...result.metadata,
      ...indexMetadata,
      parseRunId, activeParseRunId: null, retainedStatus: null,
      correctedAt: null,
      parsingStage: "complete",
      parsingStageLabel: PARSING_STAGES.complete,
    };

    const fileStatus = result.metadata.visualRead?.partial ? "partial" : result.status;
    const currentFingerprint = computeContentFingerprint(content);
    const metadata = mergeMetadata(await readProcessingMetadata(file.id), completedMetadata);
    await onStageUpdate("chunk_index");
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
    const absoluteResourceUrlMap = new Map(
      [...resourceUrlMap.entries()].map(([path, url]) => [
        path,
        url.startsWith("/") && appUrl ? `${appUrl.replace(/\/$/, "")}${url}` : url,
      ])
    );

    commitAttempted = true;
    const { removed, chunks } = await prisma.$transaction(async tx => {
      // This is the stop/commit boundary. Lock the job first, then the file.
      // A lease lost to a stop or a worker restart cannot publish any part.
      if (ctx.leaseId) {
        const finished = await tx.fileParseJob.updateMany({
          where: { id: ctx.jobId, userId: ctx.userId, fileAssetId: file.id, status: "running", leaseId: ctx.leaseId },
          data: { status: "completed", stage: "complete", completedAt: new Date(), leaseId: null, error: null },
        });
        if (finished.count !== 1) throw new ParseInterrupted();
      }
      await tx.fileAsset.update({
        where: current,
        data: {
          textContent: content, contentFingerprint: currentFingerprint, status: fileStatus,
          enhancementStatus: file.enhancedContent ? "stale" : "none",
          processingMetadata: metadata,
        },
      });
      const removed = await replaceResources(tx, file.id, staged);
      await persistDocumentStructure({
        parseRunId, fileAssetId: file.id, userId: ctx.userId,
        blocks: result.structureBlocks ?? result.blocks,
        metadata: result.metadata,
        status: fileStatus === "partial" ? "partial" : "completed",
      }, tx);
      const chunks = await createDocumentChunks({
        transaction: tx, fileAssetId: file.id, projectId: file.projectId, userId: ctx.userId,
        textContent: content, title: file.originalName, blocks: result.blocks,
        assetResourceUrlMap: absoluteResourceUrlMap,
      });
      return { removed, chunks };
    }, { timeout: 30_000 });
    committed = true;
    staged = [];
    current = {
      ...identity, contentFingerprint: currentFingerprint, status: fileStatus,
      processingMetadata: { path: ["parseRunId"], equals: parseRunId },
    };
    if (file.projectId) {
      await Promise.allSettled([invalidateSearchCache(file.projectId), invalidateFileSelectCache(file.projectId)]);
    }
    await discardResources(removed);
    if (chunks && await isCurrent()) {
      const bailianKey = await getBailianKey(ctx.userId);
      let embeddingStatus: "missing" | "complete" | "partial" = "missing";
      if (bailianKey) {
        const stats = await embedChunksForFile({
          fileAssetId: file.id,
          apiKey: bailianKey,
        }).catch((error) => {
          logger.error("嵌入向量生成失败", {
            fileId: file.id,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        });
        embeddingStatus =
          stats && stats.total > 0 && stats.embedded === stats.total
            ? "complete"
            : "partial";
      }
      // The expensive call can outlive a reparse or edit. Patch one JSON key
      // on the exact version, without overwriting a newer lease or stage.
      await prisma.$executeRaw`
        UPDATE "FileAsset"
        SET "processingMetadata" = jsonb_set("processingMetadata", '{embeddingStatus}', to_jsonb(${embeddingStatus}::text))
        WHERE id = ${file.id} AND "userId" = ${ctx.userId}
          AND "projectId" IS NOT DISTINCT FROM ${file.projectId}
          AND "contentFingerprint" = ${currentFingerprint} AND status = ${fileStatus}
          AND "processingMetadata"->>'parseRunId' = ${parseRunId}
          AND "processingMetadata"->>'activeParseRunId' IS NULL
          AND "enhancementStatus" NOT IN ('enhancing','enhanced')
      `;
      if (file.projectId && embeddingStatus !== "missing") await invalidateSearchCache(file.projectId);
    }

    if (file.projectId) {
      await refreshProjectIndex({
        userId: ctx.userId,
        projectId: file.projectId,
      }).catch(() => {});
    }
    return "committed";
  } catch (error) {
    if (committed) {
      logger.warn("文件已保存，后续索引更新未完成", { fileId: file.id });
      return "committed";
    }
    if (commitAttempted && staged.length) {
      // A dropped COMMIT response cannot justify deleting objects which may
      // already back a readable file. On an unavailable DB, leave them intact.
      const owned = await prisma.fileAssetResource.findMany({
        where: { fileAssetId: file.id, id: { in: staged.map(r => r.id) } }, select: { id: true },
      }).catch(() => null);
      if (owned) {
        const retained = new Set(owned.map(r => r.id));
        await discardResources(staged.filter(r => !retained.has(r.id)));
      }
    } else {
      await discardResources(staged);
    }
    await failDocumentParseRun({
      id: parseRunId, errorMessage: error instanceof ParseInterrupted ? "导入已停止" : "解析未完成",
    });
    if (error instanceof ParseInterrupted) throw error;
    if (!await isCurrent()) return;
    await guard();
    throw error;
  }
}

export const PARSING_STAGES = {
  uploading: "上传文件中",
  converting: "转换格式中",
  pending: "等待解析",
  model: "解析中",
  writing: "写入中",
  complete: "完成",
} as const;

function mergeMetadata(current: unknown, next: Record<string, unknown>): Prisma.InputJsonObject {
  return {
    ...(current && typeof current === "object"
      ? (current as Prisma.InputJsonObject)
      : {}),
    ...(next as Prisma.InputJsonObject),
  } as Prisma.InputJsonObject;
}

async function readProcessingMetadata(fileAssetId: string): Promise<unknown> {
  const current = await prisma.fileAsset.findUnique({
    where: { id: fileAssetId },
    select: { processingMetadata: true },
  });
  return current?.processingMetadata ?? null;
}

function freshMetadata(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isMissing(error: unknown) {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2025";
}

async function updateStage(
  where: Prisma.FileAssetWhereUniqueInput & { id: string },
  stage: keyof typeof PARSING_STAGES,
  extra: Record<string, unknown> = {}
) {
  // Always merge against the latest row. Using the stale upload snapshot here
  // is what previously dropped parseReport and later stage metadata.
  const latest = freshMetadata(await readProcessingMetadata(where.id));
  await prisma.fileAsset.update({
    where,
    data: {
      status: stage === "complete" ? "parsed" : "parsing",
      processingMetadata: mergeMetadata(latest, {
        parsingStage: stage,
        parsingStageLabel: PARSING_STAGES[stage],
        ...extra,
      }),
    },
  });
}

async function getBailianKey(userId: string) {
  try {
    return await getProviderApiKey(userId, "bailian");
  } catch {
    return undefined;
  }
}

async function getMinerUToken(userId: string) {
  try {
    return await getProviderApiKey(userId, "mineru");
  } catch {
    return undefined;
  }
}

interface StoredFileAsset {
  id: string;
  relativePath: string;
  mimeType: string;
  size: number;
  storageProvider: StorageProvider;
  storagePath: string;
  resourceUrl: string;
}

function isInternalRelativePath(value: string): boolean {
  if (!value) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  if (value.startsWith("#")) return false;
  return true;
}

export function rewriteAssetReferences(
  content: string,
  assetMap: Map<string, string>
): string {
  if (assetMap.size === 0) return content;

  function resolveAssetUrl(rawValue: string): string | undefined {
    if (assetMap.has(rawValue)) return assetMap.get(rawValue);
    try {
      const decoded = decodeURIComponent(rawValue);
      if (decoded !== rawValue && assetMap.has(decoded)) {
        return assetMap.get(decoded);
      }
    } catch {
      // decodeURIComponent failed; fall through
    }
    return undefined;
  }

  // Markdown image references: ![alt](relative/path.png)
  let rewritten = content.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (match, alt, href) => {
      if (!isInternalRelativePath(href)) return match;
      const url = resolveAssetUrl(href);
      if (!url) return match;
      return `![${alt}](${url})`;
    }
  );

  // HTML img src references: <img src="relative/path.png" ...>
  rewritten = rewritten.replace(
    /<img([^>]*)\bsrc=["']([^"']+)["']([^>]*)>/gi,
    (match, before, src, after) => {
      if (!isInternalRelativePath(src)) return match;
      const url = resolveAssetUrl(src);
      if (!url) return match;
      return `<img${before}src="${url}"${after}>`;
    }
  );

  return rewritten;
}

async function storeFileAssets(input: {
  userId: string;
  fileAssetId: string;
  assets: ParsedImageAsset[];
  guard: () => Promise<void>;
}): Promise<StoredFileAsset[]> {
  const stored: StoredFileAsset[] = [];
  try {
    for (const asset of input.assets) {
      await input.guard();
      const id = crypto.randomUUID();
      const filename = path.posix.basename(asset.relativePath);
      const object = await uploadObjectBuffer({
        key: [
          "users",
          input.userId,
          "file-assets",
          input.fileAssetId,
          "resources",
          id,
          filename,
        ].join("/"),
        mimeType: asset.mimeType,
        buffer: asset.buffer,
      });
      stored.push({
        id,
        relativePath: asset.relativePath,
        mimeType: asset.mimeType,
        size: asset.buffer.length,
        storageProvider: object.provider,
        storagePath: object.key,
        resourceUrl: `/api/files/${input.fileAssetId}/resources/${id}`,
      });
    }
    return stored;
  } catch (error) {
    await discardResources(stored);
    throw error;
  }
}

async function runDocumentPipelineForFile(
  file: {
    id: string;
    originalName: string;
    mimeType: string;
    storageProvider: string;
    storagePath: string;
    processingMetadata: unknown;
  },
  userId: string,
  project?: { projectId: string | null; attempt: number; current: Prisma.FileAssetWhereUniqueInput & { id: string }; isCurrent: () => Promise<boolean>; guard: () => Promise<void> }
): Promise<PipelineResult> {
  const read = () => readStoredObject({
    provider: file.storageProvider as StorageProvider,
    key: file.storagePath,
  });
  const scope = project?.projectId ? {
    projectId: project.projectId, attempt: project.attempt, userId, fileId: file.id,
    isCurrent: async () => { await project.guard(); return project.isCurrent(); },
  } : undefined;
  if (file.mimeType?.startsWith("image/")) {
    const image: PipelineResult = {
      content: "", status: "parsed", blocks: [], assets: [],
      metadata: {
        parser: "direct-image", pipelineVersion: "direct-image", sourceKind: "image",
        pageCount: 1, assetCount: 0, parseStartedAt: new Date().toISOString(),
        parseCompletedAt: new Date().toISOString(), parseWarnings: [],
      },
    };
    return scope ? supplementProjectVisual(image, scope, read) : image;
  }
  const data = await read();

  const input: ParseInput = {
    userId,
    fileAssetId: file.id,
    filename: file.originalName,
    mimeType: file.mimeType,
    data,
    apiKeys: {
      mineru: await getMinerUToken(userId),
    },
  };

  if (project) await updateStage(project.current, "model", { parser: "document-pipeline" });
  // Await polling callbacks so an acknowledged stop cannot be overwritten
  // by an older progress write. A provider may not yet know the total.
  let lastWrite = 0;
  const progress = async (stage: string, pages?: { current: number; total: number }) => {
    if (!project) return;
    await project.guard();
    if (stage === "done" || stage === "complete") return;
    const normalized = stage === "running" || stage === "converting" ? "model" : stage;
    if (!(normalized in PARSING_STAGES)) return;
    await updateStage(project.current, normalized as keyof typeof PARSING_STAGES, {
      ...(pages ? { current: pages.current, total: pages.total } : {}),
    });
    lastWrite = Date.now();
  };
  const local = () => localProjectPdf(data, async (current, total) => {
    if (current === 1 || current === total || Date.now() - lastWrite >= 300) {
      await progress("model", { current, total });
    }
  });
  const pipeline = new DocumentPipeline();
  const result = await pipeline.run(input, progress).catch(async error => {
    if (error instanceof ParseInterrupted || !scope ||
        !(file.mimeType === "application/pdf" || /\.pdf$/i.test(file.originalName))) throw error;
    await project?.guard();
    return local();
  });
  await project?.guard();
  if (scope && result.metadata.sourceKind === "pdf" && !result.metadata.pageCount
      && result.blocks.every(block => block.type === "image" || block.type === "page-break")) {
    // Cloud extraction can succeed with only image links and no page layout.
    // Keep those resources and use the source PDF for physical page identity.
    const fallback = await local().catch(error => {
      if (error instanceof ParseInterrupted) throw error;
      return null;
    });
    if (fallback) {
      result.metadata.pageCount = fallback.metadata.pageCount;
      result.structureBlocks = fallback.blocks;
      result.blocks = [...result.blocks, ...fallback.blocks];
      result.content = [result.content, fallback.content].filter(Boolean).join("\n\n");
      result.metadata.parseWarnings.push("云解析无页结构，使用本地 PDF 页码");
    }
  }
  return scope ? supplementProjectVisual(result, scope, async () => data) : result;
}

export async function parseFileContent(options: {
  userId: string;
  file: {
    id: string;
    originalName: string;
    mimeType: string;
    storageProvider: string;
    storagePath: string;
    processingMetadata: unknown;
  };
}) {
  const result = await runDocumentPipelineForFile(options.file, options.userId);
  return {
    content: result.content,
    status: result.status,
    metadata: result.metadata,
    assets: result.assets,
  };
}

async function replaceResources(
  tx: Prisma.TransactionClient,
  fileAssetId: string,
  stored: Awaited<ReturnType<typeof storeFileAssets>>,
) {
  const old = await tx.fileAssetResource.findMany({
    where: { fileAssetId }, select: { storageProvider: true, storagePath: true },
  });
  if (old.length) await tx.fileAssetResource.deleteMany({ where: { fileAssetId } });
  if (stored.length) await tx.fileAssetResource.createMany({
    data: stored.map(({ id, relativePath, mimeType, size, storageProvider, storagePath }) => ({
      id, fileAssetId, relativePath, mimeType, size, storageProvider, storagePath,
    })),
  });
  return old;
}

async function discardResources(resources: { storageProvider: string; storagePath: string }[]) {
  await Promise.all(resources.map(r => deleteStoredObject({
    provider: r.storageProvider as StorageProvider, key: r.storagePath,
  }).catch(() => {})));
}

export async function parseFileAsset(input: {
  userId: string;
  fileId: string;
}) {
  const file = await prisma.fileAsset.findFirst({
    where: { id: input.fileId, userId: input.userId },
  });
  if (!file) {
    throw new Error("文件不存在");
  }

  // A manual request must not reset an in-flight job and its OCR budget.
  if (file.status === "parsing" && freshMetadata(file.processingMetadata).parseRunId) {
    return { fileId: file.id, projectId: file.projectId, status: file.status,
      metadata: file.processingMetadata, hasTextContent: !!file.textContent?.trim() };
  }
  const jobId = await queueReparse(file.id, input.userId);
  if (jobId) await runFileParseJob(jobId);

  // Return latest state
  const updated = await prisma.fileAsset.findFirst({
    where: { id: input.fileId, userId: input.userId },
  });
  return {
    fileId: updated?.id,
    projectId: updated?.projectId,
    status: updated?.status,
    metadata: updated?.processingMetadata,
    hasTextContent: !!updated?.textContent?.trim(),
  };
}

export async function parseFileBatch(input: {
  userId: string;
  fileIds: string[];
}) {
  for (const fileId of [...new Set(input.fileIds)]) {
    try {
      await parseFileAsset({ userId: input.userId, fileId });
    } catch (error) {
      logger.error("文件解析任务失败", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export function startFileParseBatch(input: {
  userId: string;
  fileIds: string[];
}) {
  return dispatchJob({ kind: "document.parse", fileIds: input.fileIds, userId: input.userId });
}
