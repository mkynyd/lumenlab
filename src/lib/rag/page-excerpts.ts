import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { safeTextPrefix } from "@/lib/text-boundary";

type PageExcerpt = { pageNumber: number; text: string; clipped?: boolean };
type PageFile = {
  id: string;
  processingMetadata?: unknown;
  enhancementStatus: string;
  enhancedContent: string | null;
};

const MAX_FILES = 512;
const MAX_PAGES = 2048;
const PAGE_CHARS = 4096;
const GAP = " […] ";
const nonBlank = "[^\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";

/** Pin each file to its current parse. Recheck ownership and version in the same read. */
export async function loadPageExcerpts(input: {
  userId: string;
  projectId: string;
  files: readonly PageFile[];
  completeOnly?: boolean;
}): Promise<Map<string, PageExcerpt[]>> {
  const pages = new Map<string, PageExcerpt[]>();
  const runs = new Map<string, string>();
  for (const file of input.files) {
    if (file.enhancementStatus === "enhanced" && file.enhancedContent?.trim()) continue;
    const meta = file.processingMetadata;
    if (!meta || typeof meta !== "object" || !("parseRunId" in meta)) continue;
    const id = meta.parseRunId;
    if (typeof id !== "string" || !id.trim() || id.length > 128) continue;
    runs.set(file.id, id);
    if (runs.size === MAX_FILES) break;
  }
  if (!runs.size) return pages;

  // Limit the returned text in PostgreSQL. Interleave files so a long first file
  // cannot consume the entire page quota. Keep the page count to flag omissions.
  const pairs = JSON.stringify([...runs].map(([file, run]) => ({ file, run })));
  const rows = await prisma.$queryRaw<Array<PageExcerpt & {
    fileId: string; runId: string; total: number; pageCount: number | null;
  }>>(Prisma.sql`
    WITH ranked AS (
      SELECT p.id, f.id AS "fileId", r.id AS "runId", p."pageNumber", r."pageCount",
             row_number() OVER (PARTITION BY f.id ORDER BY p."pageNumber") AS ordinal,
             count(*) OVER (PARTITION BY f.id)::int AS total
      FROM jsonb_to_recordset(${pairs}::jsonb) AS wanted(file text, run text)
      JOIN "FileAsset" f ON f.id = wanted.file
      JOIN "DocumentParseRun" r ON r.id = wanted.run AND r."fileAssetId" = f.id
      JOIN "DocumentPage" p ON p."parseRunId" = r.id AND p."fileAssetId" = f.id
      WHERE f."userId" = ${input.userId} AND f."projectId" = ${input.projectId}
        AND f.status IN ('parsed', 'partial', 'parsed_partial')
        AND r."userId" = f."userId" AND r.status IN ('completed','partial')
        ${input.completeOnly ? Prisma.sql`AND f.status = 'parsed' AND r.status = 'completed'
          AND coalesce(f."processingMetadata"->>'truncated', 'false') <> 'true'` : Prisma.empty}
        AND f."processingMetadata"->>'parseRunId' = r.id
        AND f."processingMetadata"->>'correctedAt' IS NULL
        AND NOT (f."enhancementStatus" = 'enhanced' AND coalesce(f."enhancedContent",'') ~ ${nonBlank})
        AND p."pageNumber" > 0 AND jsonb_typeof(p.metadata->'rawText') = 'string'
        AND (p.metadata->>'rawText') ~ ${nonBlank}
      ORDER BY ordinal, f.id
      LIMIT ${MAX_PAGES}
    )
    SELECT ranked."fileId", ranked."runId", ranked."pageNumber", ranked."pageCount", ranked.total,
           length(raw.body) > ${PAGE_CHARS} AS clipped,
           CASE WHEN length(raw.body) > ${PAGE_CHARS}
             THEN left(raw.body, ${Math.ceil((PAGE_CHARS - GAP.length) / 2)}::int) || ${GAP}
               || right(raw.body, ${Math.floor((PAGE_CHARS - GAP.length) / 2)}::int)
             ELSE raw.body END AS text
    FROM ranked JOIN "DocumentPage" p ON p.id = ranked.id
    CROSS JOIN LATERAL (SELECT p.metadata->>'rawText' AS body) raw
    ORDER BY ranked."fileId", ranked."pageNumber"
  `);
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (runs.get(row.fileId) !== row.runId || row.pageNumber <= 0 || !row.text.trim()) continue;
    const list = pages.get(row.fileId) ?? [];
    list.push({ pageNumber: row.pageNumber, text: row.text, ...(row.clipped ? { clipped: true } : {}) });
    pages.set(row.fileId, list);
    totals.set(row.fileId, Math.max(row.total, row.pageCount ?? 0));
  }
  for (const [id, list] of pages) {
    const missingPage = list.length < totals.get(id)! || list.some((page, index) => page.pageNumber !== index + 1);
    if (missingPage && input.completeOnly) pages.delete(id);
    else if (missingPage) list[0].clipped = true;
  }
  return pages;
}

function sampleText(text: string, size: number) {
  if (text.length <= size) return text;
  if (size < 24) return safeTextPrefix(text, size).trimEnd();
  const head = Math.ceil((size - GAP.length) / 2);
  const tail = text.length - (size - GAP.length - head);
  return safeTextPrefix(text, head) + GAP + text.slice(tail).replace(/^[\uDC00-\uDFFF]/, "");
}

export function samplePageExcerpts(pages: readonly PageExcerpt[], budget: number) {
  const candidates = pages.flatMap(({ pageNumber, text, clipped }) => {
    const body = text.replace(/\s+/g, " ").trim();
    if (!Number.isSafeInteger(pageNumber) || pageNumber <= 0 || !body) return [];
    return [{ label: `【第${pageNumber}页】`, body, clipped, size: 0 }];
  });
  const limit = Number.isFinite(budget) ? Math.floor(budget) : 0;
  if (!candidates.length || limit <= 0) return { body: "", truncated: pages.length > 0 };
  // Reserve readable excerpts, then distribute remaining space to the longest pages.
  const cost = (p: typeof candidates[number]) => p.label.length + 1 + Math.min(6, p.body.length);
  const total = candidates.reduce((sum, p) => sum + cost(p), 0);
  const largest = candidates.reduce((max, p) => Math.max(max, cost(p)), 1);
  const count = total <= limit + 1 ? candidates.length : Math.max(1, Math.floor((limit + 1) / largest));
  const selected = Array.from({ length: count }, (_, i) =>
    candidates[count === 1 ? 0 : Math.round(i * (candidates.length - 1) / (count - 1))]
  );
  let remaining = selected.reduce((sum, p) => sum - p.label.length - 1, limit + 1);
  const shortest = [...selected].sort((a, b) => a.body.length - b.body.length);
  for (const [i, page] of shortest.entries()) {
    page.size = Math.min(page.body.length, Math.floor(remaining / (count - i)));
    remaining -= page.size;
  }
  let truncated = selected.length < pages.length;
  const parts = [];
  for (const page of selected) {
    const text = sampleText(page.body, page.size);
    if (page.clipped || text !== page.body) truncated = true;
    if (text) parts.push(page.label + text);
  }
  return { body: parts.join("\n"), truncated };
}

/** Server only. Carry identifiers through the current run, never the page bodies. */
export type ReviewSource = { id: string; originalName: string; parseRunId: string };

export function snapshotReviewSources(
  files: readonly (PageFile & { originalName: string })[],
  usedIds: readonly string[],
  pages: ReadonlyMap<string, PageExcerpt[]>,
): ReviewSource[] {
  const used = new Set(usedIds);
  return files.flatMap(({ id, originalName, processingMetadata: meta }) => {
    if (!used.has(id) || !pages.get(id)?.length || !meta || typeof meta !== "object" ||
        !("parseRunId" in meta) || typeof meta.parseRunId !== "string" || !meta.parseRunId) return [];
    return [{ id, originalName, parseRunId: meta.parseRunId }];
  });
}
