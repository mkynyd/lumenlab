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
import { runFileParseJob } from "@/lib/document-pipeline/job-runner";
import type { JobContext, ParseStage } from "@/lib/document-pipeline/job-runner";
import { computeContentFingerprint } from "@/lib/files/content-fingerprint";

export async function runParseStages(
  ctx: JobContext,
  onStageUpdate: (stage: ParseStage, data: { attempt: number; warnings: string[] }) => void
): Promise<void> {
  const file = await prisma.fileAsset.findFirst({
    where: { id: ctx.fileAssetId, userId: ctx.userId },
  });
  if (!file) throw new Error("文件不存在");

  const attempt = (stage: ParseStage) => {
    const current = ctx.attempt + 1;
    onStageUpdate(stage, { attempt: current, warnings: [] });
    return current;
  };

  const parseRunId = crypto.randomUUID();
  // Claim exactly the version that was read. A later run or manual correction
  // supersedes this one, including late progress, failure and retry writes.
  const identity = {
    id: file.id, userId: ctx.userId, projectId: file.projectId,
    storageProvider: file.storageProvider, storagePath: file.storagePath,
  };
  const startedAt = new Date().toISOString();
  try {
    await updateStage({ ...identity, updatedAt: file.updatedAt, contentFingerprint: file.contentFingerprint }, "uploading", {
      parseStartedAt: startedAt, parseRunId,
    });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  let current: Prisma.FileAssetWhereUniqueInput & { id: string } = {
    ...identity, contentFingerprint: file.contentFingerprint,
    processingMetadata: { path: ["parseRunId"], equals: parseRunId },
  };
  const isCurrent = async () => !!await prisma.fileAsset.findUnique({ where: current, select: { id: true } });
  await startDocumentParseRun({
    id: parseRunId,
    fileAssetId: file.id,
    userId: ctx.userId,
  });

  let staged: StoredFileAsset[] = [];
  try {
    // Stage: read_file
    attempt("read_file");

    // Stage: parse_layout
    attempt("parse_layout");
    const result = await runDocumentPipelineForFile(file, ctx.userId, {
      current, projectId: file.projectId, attempt: ctx.attempt, isCurrent,
    });
    if (!await isCurrent()) {
      await failDocumentParseRun({ id: parseRunId, errorMessage: "解析版本已更新" });
      return;
    }
    if (result.metadata.visualRead?.partial && file.textContent?.trim()
        && (!result.metadata.visualRead.transcribed || freshMetadata(file.processingMetadata).visualRead)) {
      // A failed re-read must not wipe the previous pages, resources or index.
      await failDocumentParseRun({ id: parseRunId, errorMessage: "图像转写不完整，已保留原解析" });
      await updateStage(current, "complete", {
        parseStartedAt: freshMetadata(file.processingMetadata).parseStartedAt ?? null,
        parser: freshMetadata(file.processingMetadata).parser ?? "previous",
        parseRunId: freshMetadata(file.processingMetadata).parseRunId ?? null,
        parseWarnings: result.metadata.parseWarnings,
      });
      return;
    }

    // Stage: store_assets
    attempt("store_assets");
    staged = result.assets.length > 0
      ? await storeFileAssets({ fileAssetId: file.id, userId: ctx.userId, assets: result.assets })
      : [];

    // Stage: rewrite_refs
    attempt("rewrite_refs");
    const resourceUrlMap = new Map(staged.map((s) => [s.relativePath, s.resourceUrl]));
    const content = rewriteAssetReferences(result.content, resourceUrlMap);

    // Stage: render metadata already done by pipeline; build index metadata.
    await updateStage(current, "writing");
    const indexMetadata = await generateFileIndexMetadata({
      userId: ctx.userId,
      filename: file.originalName,
      content,
    });

    const completedMetadata = {
      ...result.metadata,
      ...indexMetadata,
      parseRunId,
      correctedAt: null,
      parsingStage: "complete",
      parsingStageLabel: PARSING_STAGES.complete,
    };

    const currentFingerprint = computeContentFingerprint(content);
    const metadata = mergeMetadata(await readProcessingMetadata(file.id), completedMetadata);
    const removed = await prisma.$transaction(async tx => {
      await tx.fileAsset.update({
        where: current,
        data: {
          textContent: content,
          contentFingerprint: currentFingerprint,
          status: result.status,
          enhancementStatus: file.enhancedContent ? "stale" : "none",
          processingMetadata: metadata,
        },
      });
      return replaceResources(tx, file.id, staged);
    });
    staged = [];
    current = { ...current, contentFingerprint: currentFingerprint };
    await discardResources(removed);
    await persistDocumentStructure({
      parseRunId,
      fileAssetId: file.id,
      userId: ctx.userId,
      blocks: result.structureBlocks ?? result.blocks,
      metadata: result.metadata,
      status: result.metadata.visualRead?.partial ? "partial" : "completed",
    });
    // Stage: chunk_index
    attempt("chunk_index");

    // Build absolute URLs for local resources so the multimodal embedding provider can fetch them.
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
    const absoluteResourceUrlMap = new Map(
      [...resourceUrlMap.entries()].map(([path, url]) => [
        path,
        url.startsWith("/") && appUrl ? `${appUrl.replace(/\/$/, "")}${url}` : url,
      ])
    );

    if (!await isCurrent()) return;
    let chunksCreated = false;
    try {
      await createDocumentChunks({
        fileAssetId: file.id,
        projectId: file.projectId,
        userId: ctx.userId,
        textContent: content,
        title: file.originalName,
        blocks: result.blocks,
        assetResourceUrlMap: absoluteResourceUrlMap,
      });
      chunksCreated = true;
    } catch {
      await prisma.fileAsset.update({
        where: current,
        data: {
          processingMetadata: mergeMetadata(freshMetadata(await readProcessingMetadata(file.id)), {
            ...result.metadata,
            chunkWarning: "解析内容已保存，但检索分块创建失败",
          }),
        },
      });
    }

    if (chunksCreated && await isCurrent()) {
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
      // 向量索引状态写入文件元数据,前端可提示"检索索引不完整",
      // 避免 embedding 缺失时向量检索静默降级而用户无感知。
      await prisma.fileAsset.update({
        where: current,
        data: {
          processingMetadata: mergeMetadata(freshMetadata(await readProcessingMetadata(file.id)), {
            embeddingStatus,
          }),
        },
      });
    }

    if (file.projectId) {
      await refreshProjectIndex({
        userId: ctx.userId,
        projectId: file.projectId,
      }).catch(() => {});
    }
  } catch (error) {
    await discardResources(staged);
    const message = error instanceof Error ? error.message : String(error);
    await failDocumentParseRun({ id: parseRunId, errorMessage: message });
    if (!await isCurrent()) return;
    const failed = await prisma.fileAsset.update({
      where: current,
      data: {
        status: "failed",
        processingMetadata: mergeMetadata(freshMetadata(await readProcessingMetadata(file.id)), {
          parsingStage: "failed",
          parseError: message,
          failedAt: new Date().toISOString(),
        }),
      },
    }).catch(writeError => {
      if (!isMissing(writeError)) throw writeError;
      return null;
    });
    if (failed) throw error;
  }
}

export const PARSING_STAGES = {
  uploading: "上传文件中",
  converting: "转换格式中",
  pending: "排队等待中",
  model: "模型解析中",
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
}): Promise<StoredFileAsset[]> {
  const stored: StoredFileAsset[] = [];
  for (const asset of input.assets) {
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
  project?: { projectId: string | null; attempt: number; current: Prisma.FileAssetWhereUniqueInput & { id: string }; isCurrent: () => Promise<boolean> }
): Promise<PipelineResult> {
  const read = () => readStoredObject({
    provider: file.storageProvider as StorageProvider,
    key: file.storagePath,
  });
  const scope = project?.projectId ? {
    projectId: project.projectId, attempt: project.attempt, isCurrent: project.isCurrent, userId, fileId: file.id,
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
  let progressWrites = Promise.resolve();

  const pipeline = new DocumentPipeline();
  const result = await pipeline.run(input, (stage, progress) => {
    const normalizedStage =
      stage === "running" || stage === "converting"
        ? "model"
        : stage === "complete" || stage === "done"
          ? "complete"
          : stage;
    if (project && normalizedStage !== "complete" && normalizedStage in PARSING_STAGES) {
      progressWrites = progressWrites.then(() => updateStage(project.current, normalizedStage as keyof typeof PARSING_STAGES, {
        ...(progress ? { current: progress.current, total: progress.total } : {}),
      })).catch(() => {});
    }
  }).finally(() => progressWrites).catch(async error => {
    if (!scope || !(file.mimeType === "application/pdf" || /\.pdf$/i.test(file.originalName))) throw error;
    return localProjectPdf(data).catch(() => { throw error; });
  });
  if (scope && result.metadata.sourceKind === "pdf" && !result.metadata.pageCount
      && result.blocks.every(block => block.type === "image" || block.type === "page-break")) {
    // Cloud extraction can succeed with only image links and no page layout.
    // Keep those resources and use the source PDF for physical page identity.
    const local = await localProjectPdf(data).catch(() => null);
    if (local) {
      result.metadata.pageCount = local.metadata.pageCount;
      result.structureBlocks = local.blocks;
      result.blocks = [...result.blocks, ...local.blocks];
      result.content = [result.content, local.content].filter(Boolean).join("\n\n");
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
  if (!stored.length) return [];
  const old = await tx.fileAssetResource.findMany({
    where: { fileAssetId }, select: { storageProvider: true, storagePath: true },
  });
  if (old.length) await tx.fileAssetResource.deleteMany({ where: { fileAssetId } });
  await tx.fileAssetResource.createMany({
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
  // Ensure a job exists and run it.
  const job = await prisma.fileParseJob.upsert({
    where: { fileAssetId: file.id },
    create: {
      userId: input.userId,
      fileAssetId: file.id,
      status: "pending",
      stage: "pending",
      attempt: 0,
    },
    update: {
      status: "pending",
      stage: "pending",
      attempt: 0,
      error: null,
      completedAt: null,
    },
  });

  await runFileParseJob(job.id);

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
  void dispatchJob({ kind: "document.parse", fileIds: input.fileIds, userId: input.userId });
}
