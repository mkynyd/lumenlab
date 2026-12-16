import type { ProjectFile } from "@/lib/api/types";
import type { Prisma } from "@/generated/prisma/client";

// createMany gives every file in a batch the same timestamp. Keep the
// original selection together, even when two batches share that timestamp.
export function projectFileOrder(createdAt: "asc" | "desc" = "desc"): Prisma.FileAssetOrderByWithRelationInput[] {
  return [{ createdAt }, { importBatchId: "asc" }, { importIndex: "asc" }, { id: "asc" }];
}

export const READABLE_STATUSES = ["parsed", "partial", "parsed_partial"];

export function isReadable(file: { status: string }) {
  return READABLE_STATUSES.includes(file.status);
}

export function materialScope(files: ProjectFile[], selected: ReadonlySet<string>) {
  const scope = selected.size ? files.filter(f => selected.has(f.id)) : files;
  const ready = scope.filter(isReadable);
  return { total: selected.size || files.length, ready };
}

export function importSummary(files: ProjectFile[]) {
  const paused = files.filter(f => f.status === "paused").length;
  const done = files.filter(file => isReadable(file) || file.status === "stored").length;
  const failed = files.filter(f => f.status === "failed").length;
  const stopping = files.some(f => f.parseJob?.status === "stopping");
  const running = files.some(f => f.status === "parsing");
  return { paused, done, failed, stopping, running, total: files.length };
}

export function pageProgress(file: ProjectFile) {
  if (file.status !== "parsing" || file.parseJob?.status === "pending") return null;
  const { current, total } = file.processingMetadata ?? {};
  if (typeof current !== "number" || !Number.isSafeInteger(current) || current < 0) return null;
  const knownTotal = typeof total === "number" && Number.isSafeInteger(total) && total > 0 && total >= current;
  return { current, total: knownTotal ? total : null };
}

export function importFileLabel(file: ProjectFile) {
  if (file.status === "stored") return "仅原件";
  if (file.status === "paused") return "已暂停";
  if (file.status === "failed") return "失败";
  if (isReadable(file)) {
    if (file.processingMetadata?.originalOnly) return "原图可用";
    if (file.status !== "parsed") return "部分可读";
    if (file.processingMetadata?.embeddingStatus === "partial" || file.processingMetadata?.embeddingStatus === "missing") {
      return file.mimeType.startsWith("image/") ? "原图可用" : "正文可搜";
    }
    return "已导入";
  }
  if (file.parseJob?.status === "stopping") return "正在停止";
  if (file.parseJob?.status === "pending") return "等待中";
  if (file.processingMetadata?.parsingStage === "writing") return "写入中";
  if (file.processingMetadata?.parsingStage === "uploading") return "传输中";
  return "解析中";
}
