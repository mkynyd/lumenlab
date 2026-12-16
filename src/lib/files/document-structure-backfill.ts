import { createHash, randomUUID } from "node:crypto";
import { extname } from "node:path";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { PIPELINE_VERSION } from "@/lib/document-pipeline/version";
import { createSignedDownloadUrl, readStoredObjectRange } from "@/lib/storage/object-storage";
import { computeContentFingerprint } from "./content-fingerprint";
import { validateBackfillQuality } from "./document-structure-backfill-quality";
import { assembleDocumentPages } from "./document-pages";
import { summarizeDocumentBlocks } from "./document-structure";
import { BackfillSkip, parseBackfillOriginal } from "./document-structure-backfill-parser";

const PARSER = "offline-structure-backfill-v1";
const active = { status: { not: "rolled_back" } };
const select = {
  id: true, projectId: true, userId: true, filename: true, originalName: true, storageProvider: true,
  storagePath: true, size: true, updatedAt: true, contentFingerprint: true, status: true, textContent: true,
  enhancementStatus: true, enhancedContent: true, processingMetadata: true,
  project: { select: { userId: true } }, parseJob: { select: { userId: true, status: true, updatedAt: true } },
  parseRuns: { where: active, take: 2, select: { id: true, userId: true, metadata: true, parser: true, status: true } },
} satisfies Prisma.FileAssetSelect;
type FileRow = Prisma.FileAssetGetPayload<{ select: typeof select }>;
type Prepared = Awaited<ReturnType<typeof prepare>>;
export interface BackfillOptions {
  mode: "inventory" | "preview" | "apply" | "rollback";
  limit: number;
  batch?: string;
  projectId?: string;
  fileId?: string;
  verifyLegacyPdf?: boolean;
}

function sha(value: Buffer | string) {
  return createHash("sha256").update(value).digest("hex");
}

function record(value: Prisma.JsonValue) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function version(file: FileRow) {
  const metadata = { ...record(file.processingMetadata) };
  delete metadata.parseRunId;
  return sha(JSON.stringify({ ...file, parseRuns: undefined, processingMetadata: metadata }));
}

function validate(file: FileRow, options: BackfillOptions) {
  if (!file.projectId || file.project?.userId !== file.userId ||
      (options.projectId && options.projectId !== file.projectId) ||
      (file.parseJob && file.parseJob.userId !== file.userId)) throw new BackfillSkip("ownership");
  if (file.parseJob && !["parsed", "completed", "partial", "parsed_partial"].includes(file.parseJob.status)) {
    throw new BackfillSkip("job_conflict");
  }
  const meta = record(file.processingMetadata);
  if (options.mode === "rollback") {
    const run = file.parseRuns[0];
    const marker = record(run?.metadata ?? null);
    if (file.parseRuns.length !== 1 || run.parser !== PARSER || run.userId !== file.userId ||
        run.id !== meta.parseRunId || marker.batch !== options.batch || marker.version !== version(file) ||
        !["completed", "partial"].includes(run.status)) throw new BackfillSkip("version_conflict");
    return;
  }
  if (file.parseRuns.length || meta.parseRunId != null || meta.correctedAt != null ||
      (file.processingMetadata !== null && meta !== file.processingMetadata)) throw new BackfillSkip("version_conflict");
  if (file.enhancedContent?.trim() || ["enhancing", "enhanced"].includes(file.enhancementStatus)) {
    throw new BackfillSkip("enhanced");
  }
  if (file.size < 1 || file.size > 64 * 1024 * 1024) throw new BackfillSkip("size_limit");
  const extension = extname(file.originalName).toLowerCase();
  if (![".pdf", ".doc", ".docx", ".pptx", ".md", ".txt"].includes(extension)) throw new BackfillSkip("unsupported");
  if (!/^[a-zA-Z0-9_-]+\.[A-Za-z0-9]+$/.test(file.filename) || extname(file.filename).toLowerCase() !== extension ||
      ![file.userId, file.projectId, file.id].every(id => /^[a-zA-Z0-9_-]+$/.test(id))) throw new BackfillSkip("storage_scope");
  const expected = ["users", file.userId, "projects", file.projectId, "files", file.id, file.filename].join("/");
  if (file.storageProvider === "local" ? file.storagePath !== file.filename :
      file.storageProvider !== "qiniu" || file.storagePath !== expected) throw new BackfillSkip("storage_scope");
}

async function original(file: FileRow) {
  const key = file.storagePath;
  if (file.storageProvider === "local") {
    const local = await readStoredObjectRange({ provider: "local", key, start: 0, end: file.size - 1 });
    if (local.totalSize !== file.size || local.data.length !== file.size) throw new BackfillSkip("size_mismatch");
    return { data: local.data, etag: null };
  }
  const url = createSignedDownloadUrl({ provider: "qiniu", key, expiresInSeconds: 90 });
  if (new URL(url).protocol !== "https:") throw new BackfillSkip("tls_required");
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(45_000), cache: "no-store" });
  if (res.status !== 200 || !res.body) {
    await res.body?.cancel();
    throw new BackfillSkip("download_failed");
  }
  const reader = res.body.getReader();
  const data = Buffer.alloc(file.size);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > file.size) throw new BackfillSkip("size_mismatch");
      data.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (offset !== file.size) throw new BackfillSkip("size_mismatch");
  return { data, etag: res.headers.get("etag") };
}

async function prepare(file: FileRow, parsed: Awaited<ReturnType<typeof parseBackfillOriginal>>,
  verify?: Parameters<typeof validateBackfillQuality>[0]["verify"]) {
  const { blocks, pages, warnings } = parsed;
  const { pageStats, ...summary } = summarizeDocumentBlocks(blocks, pages);
  const snapshots = new Map(assembleDocumentPages(blocks).map(p => [p.pageNumber, p]));
  if (summary.charCount > 5_000_000) throw new BackfillSkip("low_quality");
  await validateBackfillQuality({
    old: file.textContent ?? "", extension: extname(file.originalName).toLowerCase(), warnings, verify,
    pages: [...pageStats.keys()].sort((a, b) => a - b).map(n => snapshots.get(n)?.rawText ?? ""),
  });
  const emptyPages = [...pageStats].filter(([, p]) => !p.charCount).map(([n]) => n);
  if (emptyPages.length) warnings.add("pages_without_text");
  if (file.status !== "parsed") warnings.add("legacy_partial");
  const structure = { ...summary, objectCount: blocks.length, emptyPages, pagesWithoutText: emptyPages.length, source: "block_tree" };
  return { structure, pageStats, snapshots, blocks, warnings: [...warnings], paginated: pages > 0 };
}

async function install(tx: Prisma.TransactionClient, file: FileRow, batch: string, prepared: Prepared, sourceSha256: string) {
  const { structure, blocks, warnings, pageStats, snapshots, paginated } = prepared;
  const { emptyPages, pagesWithoutText, source, ...counts } = structure;
  const fileAssetId = file.id;
  const parseRunId = randomUUID();
  const prior = await tx.$queryRaw<Array<{ kind: string }>>`
    SELECT CASE WHEN "processingMetadata" IS NULL THEN 'sql_null'
      WHEN "processingMetadata" = 'null'::jsonb THEN 'json_null'
      WHEN "processingMetadata" ? 'parseRunId' THEN 'null_key'
      ELSE 'missing_key' END AS kind FROM "FileAsset" WHERE id = ${file.id}`;
  await tx.documentParseRun.create({ data: {
    id: parseRunId, userId: file.userId, fileAssetId, parser: PARSER, pipelineVersion: PIPELINE_VERSION,
    status: warnings.length ? "partial" : "completed", ...counts, completedAt: new Date(),
    parseReport: { structure: { ...counts, emptyPages, pagesWithoutText, source } },
    warnings: warnings.map(code => ({ code, message: code })),
    metadata: { batch, version: version(file), sourceSha256, prior: prior[0].kind, paginated, offline: true },
  } });
  const ids = new Map<number, string>();
  const pages = [...pageStats].map(([pageNumber, stats]) => {
    const id = randomUUID();
    ids.set(pageNumber, id);
    const page = snapshots.get(pageNumber);
    return {
      id, parseRunId, fileAssetId, pageNumber, ...stats, pageLabel: page?.pageLabel ?? "第 " + pageNumber + " 页",
      metadata: { source, rawText: page?.rawText ?? "", emptyReason: page ? page.emptyReason : "no_objects" },
    };
  });
  await tx.documentPage.createMany({ data: pages });
  for (let i = 0; i < blocks.length; i += 500) {
    const objects = blocks.slice(i, i + 500).map((block, j) => {
      const pageNumber = block.pageNumber ?? 0;
      const text = "content" in block ? block.content : block.type === "table" ? block.markdown : null;
      const metadata = { ...block, blockType: block.type, content: undefined, markdown: undefined };
      return {
        parseRunId, pageId: ids.get(pageNumber), fileAssetId, ordinal: i + j, blockId: block.id,
        locator: { blockId: block.id, pageNumber, slideNumber: block.slideNumber, blockType: block.type },
        objectType: block.type, text, contentHash: text ? sha(text) : null, metadata,
      };
    });
    await tx.documentObject.createMany({ data: objects });
  }
  // Only the version pointer changes. Leave updatedAt, cache keys and existing JSON untouched.
  await tx.$executeRaw`UPDATE "FileAsset" SET "processingMetadata" =
    COALESCE(NULLIF("processingMetadata", 'null'::jsonb), '{}'::jsonb) ||
    jsonb_build_object('parseRunId', ${parseRunId}::text) WHERE id = ${file.id}`;
}

async function rollback(tx: Prisma.TransactionClient, file: FileRow) {
  const run = file.parseRuns[0];
  const prior = record(run.metadata).prior;
  if (typeof prior !== "string" || !["sql_null", "json_null", "null_key", "missing_key"].includes(prior)) {
    throw new BackfillSkip("version_conflict");
  }
  // Keep rows for historical tasks explicitly pinned to this run.
  await tx.documentParseRun.update({ where: { id: run.id }, data: { status: "rolled_back" } });
  await tx.$executeRaw`UPDATE "FileAsset" SET "processingMetadata" =
    CASE ${prior}::text WHEN 'sql_null' THEN NULL WHEN 'json_null' THEN 'null'::jsonb
    WHEN 'null_key' THEN jsonb_set("processingMetadata", '{parseRunId}', 'null'::jsonb)
    ELSE "processingMetadata" - 'parseRunId' END WHERE id = ${file.id}`;
}

function scope(options: BackfillOptions): Prisma.FileAssetWhereInput {
  return {
    id: options.fileId, projectId: options.projectId ?? { not: null },
    status: { in: ["parsed", "partial", "parsed_partial"] },
    parseRuns: options.mode === "rollback" ? {
      some: { ...active, parser: PARSER, metadata: { path: ["batch"], equals: options.batch } },
    } : { none: active },
  };
}

async function change(file: FileRow, options: BackfillOptions, prepared?: Prepared, sourceSha256?: string) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
    await tx.$queryRaw`SELECT f.id FROM "FileAsset" f JOIN "Project" p ON p.id = f."projectId"
      WHERE f.id = ${file.id} AND p."userId" = f."userId" FOR UPDATE OF f FOR SHARE OF p`;
    // FOR UPDATE prevents new child rows via the FK, but an existing job or
    // run can still be edited independently of FileAsset.
    if (file.parseJob) {
      await tx.$queryRaw`SELECT id FROM "FileParseJob" WHERE "fileAssetId" = ${file.id} FOR SHARE`;
    }
    if (options.mode === "rollback") {
      await tx.$queryRaw`SELECT id FROM "DocumentParseRun" WHERE id = ${file.parseRuns[0].id} FOR UPDATE`;
    }
    // The transaction owns just one PostgreSQL connection. Fetch child
    // relations serially under these locks instead of issuing parallel queries.
    const { parseJob: job, parseRuns: runs, ...baseSelect } = select;
    const base = await tx.fileAsset.findFirst({ where: { ...scope(options), id: file.id }, select: baseSelect });
    if (!base) throw new BackfillSkip("version_conflict");
    const parseJob = await tx.fileParseJob.findUnique({ where: { fileAssetId: file.id }, select: job.select });
    const parseRuns = await tx.documentParseRun.findMany({
      ...runs, where: { ...runs.where, fileAssetId: file.id },
    });
    const current: FileRow = { ...base, parseJob, parseRuns };
    if (version(current) !== version(file) ||
        current.parseRuns[0]?.id !== file.parseRuns[0]?.id) throw new BackfillSkip("version_conflict");
    validate(current, options);
    if (options.mode === "rollback") return rollback(tx, current);
    if (!prepared || !sourceSha256 || !options.batch || options.mode !== "apply") throw new Error("invalid operation");
    return install(tx, current, options.batch, prepared, sourceSha256);
  }, { timeout: 30_000 });
}

export async function runDocumentStructureBackfill(options: BackfillOptions) {
  if (!["inventory", "preview", "apply", "rollback"].includes(options.mode) ||
      !Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100 ||
      (["apply", "rollback"].includes(options.mode) && !options.batch) ||
      [options.projectId, options.fileId, options.batch].some(id => id !== undefined &&
        (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(id)))) throw new Error("invalid backfill options");
  const where = scope(options);
  const candidates = await prisma.fileAsset.count({ where });
  const files = await prisma.fileAsset.findMany({ where, select: { id: true }, orderBy: { id: "asc" }, take: options.limit });
  const results = [];
  for (const { id } of files) {
    const item = { ref: sha(id).slice(0, 16), format: "unknown", bytes: 0 };
    let failure = "read_failed";
    try {
      const file = await prisma.fileAsset.findFirst({ where: { ...where, id }, select });
      if (!file) throw new BackfillSkip("version_conflict");
      const extension = extname(file.originalName).toLowerCase();
      item.format = /^\.[a-z0-9]{1,6}$/.test(extension) ? extension.slice(1) : "unknown";
      item.bytes = file.size;
      validate(file, options);
      if (options.mode === "inventory") {
        results.push({ ...item, outcome: "eligible" });
      } else if (options.mode === "rollback") {
        failure = "transaction_failed";
        await change(file, options);
        results.push({ ...item, outcome: "rolled_back" });
      } else {
        failure = "download_failed";
        const { data, etag } = await original(file);
        const sourceSha256 = sha(data);
        failure = "parse_failed";
        const verify = options.verifyLegacyPdf === true && file.storageProvider === "qiniu" && extension === ".pdf" ? {
          data, etag, sha256: sourceSha256,
          fingerprintValid: file.contentFingerprint === computeContentFingerprint(file.textContent ?? ""),
        } : undefined;
        const prepared = await prepare(file, await parseBackfillOriginal(data, extension), verify);
        if (options.mode === "apply") {
          failure = "transaction_failed";
          await change(file, options, prepared, sourceSha256);
        }
        const { pageCount, objectCount, charCount, pagesWithoutText } = prepared.structure;
        results.push({ ...item, outcome: options.mode === "apply" ? "applied" : "ready",
          pageCount, objectCount, charCount, pagesWithoutText, paginated: prepared.paginated, warnings: prepared.warnings });
      }
    } catch (error) {
      results.push({ ...item, outcome: error instanceof BackfillSkip ? "skipped" : "failed",
        reason: error instanceof BackfillSkip ? error.message : failure });
    }
  }
  const counts: Record<string, number> = {};
  for (const { outcome } of results) counts[outcome] = (counts[outcome] ?? 0) + 1;
  return { mode: options.mode, batch: options.batch, candidates, examined: results.length, counts, results };
}
