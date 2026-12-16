/**
 * P3 repository: load the persisted document structure into the in-memory
 * KnowledgeIndex used by the six knowledge operations. Ownership is enforced
 * here so tools can never read another user's parse runs by guessing ids.
 */
import { projectFileOrder, READABLE_STATUSES } from "@/lib/files/import-status";
import { prisma } from "@/lib/db";
import type { KnowledgeIndex, KnowledgeObject, KnowledgePage } from "./document-access";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export interface LoadKnowledgeIndexInput {
  userId: string;
  fileAssetId: string;
  /** Omit to use the newest completed/partial parse run for the file. */
  parseRunId?: string;
}

export async function loadKnowledgeIndex(
  input: LoadKnowledgeIndexInput
): Promise<KnowledgeIndex | null> {
  const file = await prisma.fileAsset.findFirst({
    where: { id: input.fileAssetId, userId: input.userId, status: { in: READABLE_STATUSES } },
    select: { id: true, projectId: true, processingMetadata: true },
  });
  if (!file) return null;
  const metadata = asRecord(file.processingMetadata);
  if (metadata.correctedAt) return null;
  const current = typeof metadata.parseRunId === "string" ? metadata.parseRunId : undefined;
  if (input.parseRunId && current && input.parseRunId !== current) return null;

  const run = await prisma.documentParseRun.findFirst({
    where: {
      id: input.parseRunId ?? current, fileAssetId: input.fileAssetId,
      userId: input.userId, status: { in: ["completed", "partial"] },
    },
    orderBy: input.parseRunId ? undefined : { startedAt: "desc" },
    select: { id: true, fileAssetId: true, status: true },
  });
  if (!run) return null;

  const [pageRows, objectRows] = await Promise.all([
    prisma.documentPage.findMany({
      where: { parseRunId: run.id },
      orderBy: { pageNumber: "asc" },
    }),
    prisma.documentObject.findMany({
      where: { parseRunId: run.id },
      orderBy: { ordinal: "asc" },
    }),
  ]);

  const pages: KnowledgePage[] = pageRows.map((page) => {
    const metadata = asRecord(page.metadata);
    return {
      pageNumber: page.pageNumber,
      pageLabel: page.pageLabel ?? `第 ${page.pageNumber} 页`,
      charCount: page.charCount,
      blockCount: page.blockCount,
      rawText: typeof metadata.rawText === "string" ? metadata.rawText : "",
      emptyReason: typeof metadata.emptyReason === "string" ? metadata.emptyReason : null,
    };
  });

  const pageNumberById = new Map(pageRows.map((page) => [page.id, page.pageNumber]));
  const objects: KnowledgeObject[] = objectRows.map((object) => ({
    id: object.id,
    objectType: object.objectType,
    ordinal: object.ordinal,
    blockId: object.blockId,
    pageNumber: object.pageId ? (pageNumberById.get(object.pageId) ?? null) : null,
    text: object.text ?? "",
    locator: asRecord(object.locator),
  }));

  return { fileAssetId: run.fileAssetId, parseRunId: run.id, pages, objects };
}

export interface ProjectKnowledgeFile {
  fileAssetId: string;
  filename: string;
  index: KnowledgeIndex;
}

export async function loadProjectKnowledge(
  userId: string,
  projectId: string,
  selectedFileIds?: readonly string[]
): Promise<ProjectKnowledgeFile[]> {
  const files = await prisma.fileAsset.findMany({
    where: {
      userId,
      projectId,
      status: { in: READABLE_STATUSES },
      ...(selectedFileIds?.length ? { id: { in: [...selectedFileIds] } } : {}),
    },
    select: { id: true, originalName: true },
    orderBy: projectFileOrder("asc"),
  });
  const loaded: ProjectKnowledgeFile[] = [];
  for (const file of files) {
    const index = await loadKnowledgeIndex({ userId, fileAssetId: file.id });
    if (index) loaded.push({ fileAssetId: file.id, filename: file.originalName, index });
  }
  return loaded;
}

/** Resolve a file by project-relative name so tools can address files by name. */
export async function findProjectFileByName(
  userId: string,
  projectId: string,
  name: string
): Promise<{ id: string; originalName: string } | null> {
  if (!userId || !projectId || !name.trim()) return null;
  const scope = { userId, projectId, project: { userId } };
  const select = { id: true, originalName: true };
  const exact = await prisma.fileAsset.findMany({
    where: { ...scope, OR: [{ id: name }, { originalName: name }] },
    select,
    take: 2,
  });
  // Duplicate names (including a collision with another file's id) are ambiguous.
  if (exact.length) return exact.length === 1 ? exact[0] : null;

  // Compare only names in this user's project. Keep punctuation, case and word
  // boundaries intact. Never take a partial candidate set as proof of uniqueness.
  const key = (value: string) => value.normalize("NFC").replace(/\p{White_Space}+/gu, " ").replace(/^ | $/g, "");
  const wanted = key(name);
  if (!wanted) return null;
  const files = await prisma.fileAsset.findMany({ where: scope, select });
  let match = null;
  for (const file of files) {
    if (key(file.originalName) !== wanted) continue;
    if (match) return null;
    match = file;
  }
  return match;
}
