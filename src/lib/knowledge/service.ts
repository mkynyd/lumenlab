/**
 * P3 unified knowledge service. All six operations read the persisted
 * page/object structure; none of them re-parse or fall back to Top-K sampling.
 */
import {
  condition,
  gradeCoverage,
  listObjects,
  locate,
  read,
  search,
  toc,
  walkDocument,
  type KnowledgeIndex,
} from "./document-access";
import { findProjectFileByName, loadKnowledgeIndex, loadProjectKnowledge } from "./repository";
import { recordCoverage, recordEvidence, verdictFor } from "./ledger";

export const KNOWLEDGE_OPERATIONS = [
  "document.toc",
  "document.read",
  "document.search",
  "document.locate",
  "document.objects",
  "document.condition",
  "document.walk",
] as const;

export type KnowledgeOperationName = (typeof KNOWLEDGE_OPERATIONS)[number];

export interface KnowledgeRequest {
  operation: KnowledgeOperationName;
  /** File id or original filename; omit to span the whole project for search. */
  file?: string;
  projectId?: string;
  taskId?: string;
  selectedFileIds?: readonly string[];
  rerank?: boolean;
  signal?: AbortSignal;
  /** TOC / read / condition windows. */
  fromPage?: number;
  toPage?: number;
  fromOrdinal?: number;
  toOrdinal?: number;
  maxChars?: number;
  query?: string;
  limit?: number;
  objectId?: string;
  blockId?: string;
  ordinal?: number;
  objectType?: string;
  textIncludes?: string;
  minChars?: number;
  emptyPage?: boolean;
}

export function executeOnIndex(index: KnowledgeIndex, request: KnowledgeRequest) {
  switch (request.operation) {
    case "document.toc":
      return toc(index);
    case "document.read":
      return request.fromOrdinal !== undefined || request.toOrdinal !== undefined
        ? read(index, {
            fromOrdinal: request.fromOrdinal ?? 0,
            toOrdinal: request.toOrdinal,
            maxChars: request.maxChars,
          })
        : read(index, {
            fromPage: request.fromPage,
            toPage: request.toPage,
            maxChars: request.maxChars,
          });
    case "document.search":
      return search(index, request.query ?? "", request.limit);
    case "document.locate":
      return locate(index, {
        objectId: request.objectId,
        blockId: request.blockId,
        ordinal: request.ordinal,
      });
    case "document.objects":
      return listObjects(index, { objectType: request.objectType, limit: request.limit });
    case "document.condition":
      return condition(index, {
        objectType: request.objectType,
        textIncludes: request.textIncludes,
        minChars: request.minChars,
        pageNumber: request.fromPage,
        emptyPage: request.emptyPage,
      });
    case "document.walk": {
      const objects = walkDocument(index).filter((object) => object.ordinal >= (request.fromOrdinal ?? 0));
      const limit = Math.max(1, Math.min(100, request.limit ?? 40));
      return {
        operation: "document.walk" as const,
        fileAssetId: index.fileAssetId,
        parseRunId: index.parseRunId,
        totalObjects: index.objects.length,
        objects: objects.slice(0, limit),
        nextOrdinal: objects[limit]?.ordinal ?? null,
      };
    }
    default:
      throw new Error(`未知知识操作：${String((request as { operation?: string }).operation)}`);
  }
}

export async function runKnowledgeOperation(input: {
  userId: string;
  request: KnowledgeRequest;
}): Promise<Record<string, unknown>> {
  const { userId, request } = input;

  if (request.operation === "document.search" && !request.file) {
    if (!request.projectId) throw new Error("跨文件检索需要 projectId 或指定 file");
    const files = request.selectedFileIds?.length
      ? await loadProjectKnowledge(userId, request.projectId, request.selectedFileIds)
      : await loadProjectKnowledge(userId, request.projectId);
    if (files.length === 0) return { operation: "document.search", query: request.query, files: [] } as unknown as Record<string, unknown>;
    const perFile = files.map((file) => ({
      fileAssetId: file.fileAssetId,
      filename: file.filename,
      parseRunId: file.index.parseRunId,
      ...search(file.index, request.query ?? "", request.limit ?? 5),
    }));
    const evidenceIds: string[] = [];
    if (request.taskId) {
      for (const result of perFile) {
        for (const hit of (result as { hits?: Array<{ objectId: string; pageNumber: number | null; excerpt: string; locator: Record<string, unknown> }> }).hits ?? []) {
          const row = await recordEvidence({
            userId,
            projectId: request.projectId,
            taskId: request.taskId,
            fileAssetId: result.fileAssetId,
            parseRunId: result.parseRunId,
            pageNumber: hit.pageNumber,
            objectId: hit.objectId,
            query: request.query ?? "",
            excerpt: hit.excerpt,
            locator: hit.locator,
          });
          evidenceIds.push(row.id);
        }
      }
      const combined = perFile.reduce(
        (sum, file) => {
          const hits = (file as { hits?: unknown[] }).hits ?? [];
          sum.charCount += hits.length > 0 ? hits.length * 120 : 0;
          sum.hits += hits.length;
          return sum;
        },
        { charCount: 0, hits: 0 }
      );
      await recordCoverage({
        userId,
        projectId: request.projectId,
        taskId: request.taskId,
        fileAssetId: perFile[0].fileAssetId,
        parseRunId: perFile[0].parseRunId,
        query: request.query ?? "",
        level: combined.hits === 0 ? "none" : combined.hits < 3 ? "mentioned" : "described",
        verdict: verdictFor({
          level: combined.hits === 0 ? "none" : "mentioned",
          retrievalMatched: combined.hits > 0,
          materialAbsent: files.every((file) => file.index.objects.length === 0),
        }),
        evidenceIds,
        metadata: { files: perFile.length, hits: combined.hits },
      });
    }
    if (request.rerank) {
      const { rerankDocumentHits } = await import("./rerank");
      const hits = perFile.flatMap((file) => file.hits.map((hit) => ({
        ...hit, filename: file.filename, fileAssetId: file.fileAssetId, parseRunId: file.parseRunId,
      }))).sort((left, right) => right.score - left.score);
      return {
        operation: "document.search", query: request.query,
        ...await rerankDocumentHits({
          userId, projectId: request.projectId, agentExecutionId: request.taskId, query: request.query ?? "",
          hits, limit: request.limit ?? 8, signal: request.signal,
        }),
      };
    }
    return { operation: "document.search", query: request.query, files: perFile };
  }

  if (!request.file) throw new Error("该知识操作需要指定 file");
  const resolved = request.projectId
    ? await findProjectFileByName(userId, request.projectId, request.file)
    : null;
  if (request.projectId && !resolved) throw new Error("文件不在当前项目中");
  const fileAssetId = resolved?.id ?? request.file;
  if (request.selectedFileIds?.length && !request.selectedFileIds.includes(fileAssetId)) {
    throw new Error("文件不在本次选择的资料范围中");
  }
  const index = await loadKnowledgeIndex({ userId, fileAssetId });
  if (!index) throw new Error("找不到可读取的解析结构，请先完成文件解析");

  let result = executeOnIndex(index, request);
  if (request.operation === "document.search" && request.rerank) {
    const { rerankDocumentHits } = await import("./rerank");
    const lexical = search(index, request.query ?? "", 24);
    const ordered = await rerankDocumentHits({
      userId, projectId: request.projectId, agentExecutionId: request.taskId, query: request.query ?? "",
      hits: lexical.hits, limit: request.limit ?? 8, signal: request.signal,
    });
    result = { ...lexical, ...ordered };
  }

  if (request.taskId) {
    if (request.operation === "document.search") {
      const hits = (result as { hits: Array<{ objectId: string; pageNumber: number | null; excerpt: string; locator: Record<string, unknown> }> }).hits;
      const evidenceIds: string[] = [];
      for (const hit of hits) {
        const row = await recordEvidence({
          userId,
          projectId: request.projectId,
          taskId: request.taskId,
          fileAssetId: index.fileAssetId,
          parseRunId: index.parseRunId,
          pageNumber: hit.pageNumber,
          objectId: hit.objectId,
          query: request.query ?? "",
          excerpt: hit.excerpt,
          locator: hit.locator,
        });
        evidenceIds.push(row.id);
      }
      const coverage = gradeCoverage(index, request.query ?? "");
      await recordCoverage({
        userId,
        projectId: request.projectId,
        taskId: request.taskId,
        fileAssetId: index.fileAssetId,
        parseRunId: index.parseRunId,
        query: request.query ?? "",
        level: coverage.level,
        verdict: verdictFor({
          level: coverage.level,
          retrievalMatched: hits.length > 0,
          materialAbsent: index.objects.length === 0,
        }),
        evidenceIds,
        metadata: { matchedTerms: coverage.matchedTerms, charCount: coverage.charCount },
      });
    } else if (request.operation === "document.walk") {
      const walk = result as Extract<ReturnType<typeof executeOnIndex>, { operation: "document.walk" }>;
      const complete = walk.objects.length > 0 && walk.objects.length === walk.totalObjects;
      await recordCoverage({
        userId,
        projectId: request.projectId,
        taskId: request.taskId,
        fileAssetId: index.fileAssetId,
        parseRunId: index.parseRunId,
        query: request.query ?? "对象枚举",
        level: complete ? "complete" : walk.objects.length ? "mentioned" : "none",
        verdict: walk.objects.length ? "covered" : walk.totalObjects ? "retrieval_miss" : "material_absent",
        metadata: {
          dimension: "inventory",
          fromOrdinal: request.fromOrdinal ?? 0,
          nextOrdinal: walk.nextOrdinal,
          walkedObjects: walk.objects.length,
          totalObjects: walk.totalObjects,
        },
      });
    }
  }

  return { fileAssetId, filename: resolved?.originalName, ...result };
}
