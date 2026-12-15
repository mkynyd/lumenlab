/**
 * P3 coverage and evidence ledger. A verdict distinguishes three cases:
 * the material genuinely lacks the topic, retrieval missed an existing object,
 * or the topic is covered at a measurable depth.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { CoverageLevel } from "./document-access";

export interface CoverageInput {
  userId: string;
  fileAssetId: string;
  parseRunId?: string;
  projectId?: string;
  taskId?: string;
  query: string;
  level: CoverageLevel;
  verdict: "material_absent" | "retrieval_miss" | "covered";
  evidenceIds?: string[];
  metadata?: Record<string, unknown>;
}

export function verdictFor(input: {
  level: CoverageLevel;
  retrievalMatched: boolean;
  materialAbsent: boolean;
}): "material_absent" | "retrieval_miss" | "covered" {
  if (input.materialAbsent) return "material_absent";
  if (!input.retrievalMatched) return "retrieval_miss";
  return "covered";
}

export async function recordCoverage(input: CoverageInput) {
  return prisma.knowledgeCoverage.create({
    data: {
      userId: input.userId,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      fileAssetId: input.fileAssetId,
      parseRunId: input.parseRunId ?? null,
      query: input.query,
      level: input.level,
      verdict: input.verdict,
      evidenceIds: (input.evidenceIds ?? []) as unknown as Prisma.InputJsonValue,
      metadata: (input.metadata ?? {}) as unknown as Prisma.InputJsonValue,
    },
  });
}

export interface EvidenceInput {
  userId: string;
  fileAssetId: string;
  parseRunId?: string;
  projectId?: string;
  taskId?: string;
  pageNumber?: number | null;
  objectId?: string | null;
  query: string;
  excerpt: string;
  locator?: Record<string, unknown>;
}

export async function recordEvidence(input: EvidenceInput) {
  return prisma.evidenceRecord.create({
    data: {
      userId: input.userId,
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      fileAssetId: input.fileAssetId,
      parseRunId: input.parseRunId ?? null,
      pageNumber: input.pageNumber ?? null,
      objectId: input.objectId ?? null,
      query: input.query,
      excerpt: input.excerpt.slice(0, 2_000),
      locator: (input.locator ?? {}) as unknown as Prisma.InputJsonValue,
    },
  });
}

export async function listCoverageForTask(userId: string, taskId: string) {
  return prisma.knowledgeCoverage.findMany({
    where: { userId, taskId },
    orderBy: { createdAt: "asc" },
  });
}

export async function listEvidenceForTask(userId: string, taskId: string) {
  return prisma.evidenceRecord.findMany({
    where: { userId, taskId },
    orderBy: { createdAt: "asc" },
  });
}

/** A project search can match many documents. Never attach another file's
 * evidence to the first file, even when that file has no matches. */
export async function recordProjectSearch(
  scope: { userId: string; projectId: string; taskId: string; query: string },
  files: Array<{
    fileAssetId: string;
    parseRunId: string;
    empty: boolean;
    hits: Array<Pick<EvidenceInput, "pageNumber" | "objectId" | "excerpt" | "locator">>;
  }>,
) {
  const evidence: Prisma.EvidenceRecordCreateManyInput[] = [];
  const coverage = files.map(({ fileAssetId, parseRunId, empty, hits }) => {
    const origin = { ...scope, fileAssetId, parseRunId };
    const evidenceIds = hits.map((hit) => {
      const id = randomUUID();
      evidence.push({
        ...origin, id, pageNumber: hit.pageNumber, objectId: hit.objectId,
        locator: (hit.locator ?? {}) as Prisma.InputJsonValue, excerpt: hit.excerpt.slice(0, 2000),
      });
      return id;
    });
    const level = hits.length === 0 ? "none" : hits.length < 3 ? "mentioned" : "described";
    return {
      ...origin, level, evidenceIds,
      verdict: verdictFor({ level, retrievalMatched: hits.length > 0, materialAbsent: empty }),
      metadata: { dimension: "retrieval", hits: hits.length },
    };
  });
  await prisma.$transaction([
    ...(evidence.length ? [prisma.evidenceRecord.createMany({ data: evidence })] : []),
    prisma.knowledgeCoverage.createMany({ data: coverage }),
  ]);
}
