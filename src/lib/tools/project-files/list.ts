import { projectFileOrder, isReadable } from "@/lib/files/import-status";
import { prisma } from "@/lib/db";
import { assertProjectOwned } from "../shared/sanitize";

export async function listProjectFiles(
  userId: string,
  projectId: string,
  selectedFileIds?: string[]
): Promise<Record<string, unknown>> {
  await assertProjectOwned(userId, projectId);
  const files = await prisma.fileAsset.findMany({
    where: { userId, projectId, ...(selectedFileIds?.length ? { id: { in: selectedFileIds } } : {}) },
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      size: true,
      status: true,
      category: true,
      createdAt: true,
    },
    orderBy: projectFileOrder(),
  });
  return {
    files: files.map((f) => ({
      id: f.id,
      name: f.originalName,
      mimeType: f.mimeType,
      sizeKb: Math.round(f.size / 1024),
      status: f.status,
      readable: isReadable(f),
      category: f.category,
    })),
    count: files.length,
    readableCount: files.filter(isReadable).length,
  };
}