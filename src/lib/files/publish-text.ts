import type { FileAsset, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { computeContentFingerprint } from "./content-fingerprint";
import { createDocumentChunks } from "@/lib/rag/vector-store";
import { embedChunksForFile } from "@/lib/rag/embedding";
import { getProviderApiKey } from "@/lib/data/provider-access";
import { refreshProjectIndex } from "@/lib/rag/project-index";
import { invalidateSearchCache } from "@/lib/cache/rag-search-cache";
import { invalidateFileSelectCache } from "@/lib/cache/rag-file-select-cache";
import { logger } from "@/lib/logger";

type ScopedFile = Pick<FileAsset, "id" | "userId" | "projectId" | "originalName" | "status" | "contentFingerprint">;

export async function refreshFileSearch(file: Pick<ScopedFile, "projectId" | "userId">) {
  const { projectId, userId } = file;
  if (!projectId) return;
  await Promise.allSettled([
    invalidateSearchCache(projectId), invalidateFileSelectCache(projectId),
    refreshProjectIndex({ userId, projectId }),
  ]);
}

/** One version check and one transaction for the effective text and its search index.
 * Expensive network calls run outside the transaction and cannot republish an obsolete version. */
export async function publishFileText({
  file, content, version, data, metadata,
}: {
  file: ScopedFile;
  content: string;
  version: { correctedAt: string; updatedAt: Date } | { enhancedAt: string; runId: string };
  data: Prisma.FileAssetUpdateManyMutationInput;
  metadata: Prisma.InputJsonObject;
}) {
  const { id, projectId, userId, originalName } = file;
  const contentFingerprint = computeContentFingerprint(content);
  const manual = "correctedAt" in version;
  const saved = await prisma.$transaction(async transaction => {
    const { count } = await transaction.fileAsset.updateMany({
      where: {
        id, userId, projectId, status: file.status, contentFingerprint: file.contentFingerprint,
        ...(manual
          ? { updatedAt: version.updatedAt }
          : { processingMetadata: { path: ["enhancementRunId"], equals: version.runId } }),
      },
      data: {
        ...data, contentFingerprint,
        processingMetadata: {
          ...metadata, enhancementRunId: null, enhanceStartedAt: null, enhanceError: null,
          embeddingStatus: "partial",
          ...(manual
            ? { parseRunId: null, correctedAt: version.correctedAt, parseError: null }
            : { enhancedAt: version.enhancedAt }),
        },
      },
    });
    if (!count) return false;
    await createDocumentChunks({
      transaction, fileAssetId: id, projectId, userId, textContent: content, title: originalName,
    });
    return true;
  }, { timeout: 30_000 });
  if (!saved) return false;

  await refreshFileSearch(file);
  try {
    const apiKey = await getProviderApiKey(userId, "bailian").catch(() => undefined);
    if (apiKey) {
      const stats = await embedChunksForFile({ fileAssetId: id, apiKey });
      const state = stats.total > 0 && stats.embedded === stats.total ? "complete" : "partial";
      if (manual) {
        await prisma.$executeRaw`
          UPDATE "FileAsset"
          SET "processingMetadata" = jsonb_set("processingMetadata", '{embeddingStatus}', to_jsonb(${state}::text))
          WHERE id = ${id} AND "userId" = ${userId}
            AND "contentFingerprint" = ${contentFingerprint}
            AND "processingMetadata"->>'correctedAt' = ${version.correctedAt}
            AND "processingMetadata"->>'parseRunId' IS NULL
            AND "processingMetadata"->>'activeParseRunId' IS NULL AND "enhancementStatus" <> 'enhanced'
        `;
      } else {
        await prisma.$executeRaw`
          UPDATE "FileAsset"
          SET "processingMetadata" = jsonb_set("processingMetadata", '{embeddingStatus}', to_jsonb(${state}::text))
          WHERE id = ${id} AND "userId" = ${userId}
            AND "contentFingerprint" = ${contentFingerprint}
            AND "processingMetadata"->>'enhancedAt' = ${version.enhancedAt}
            AND "processingMetadata"->>'activeParseRunId' IS NULL AND "enhancementStatus" = 'enhanced'
        `;
      }
      if (projectId) await invalidateSearchCache(projectId);
    }
  } catch {
    logger.warn("正文已保存，向量索引未完成", { fileId: id });
  }
  return true;
}
