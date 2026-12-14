import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

export function extractSearchKeywords(query: string) {
  const lower = query.toLowerCase();
  const keywords = lower
    .split(/[^\p{L}\p{N}_+-]+/u)
    .map((k) => k.trim())
    .filter((k) => k.length >= 2 && k.length <= 128);

  for (const match of lower.matchAll(/\p{Script=Han}{2,}/gu)) {
    const text = match[0];
    for (let i = 0; i < text.length - 1; i += 1) {
      keywords.push(text.slice(i, i + 2));
    }
  }

  return [...new Set(keywords)].slice(0, 32);
}

function isBroadProjectMaterialQuery(query: string) {
  const lower = query.toLowerCase();
  return /资料|材料|文档|文件|内容|知识点|考点|速记|整理|总结|复习|选中|生成|逻辑图|思维导图|mermaid|flowchart/.test(lower);
}

// 与 getEffectiveFileContent 保持一致。C locale 中 [:space:] 不含全角空格等
// Unicode 空白，显式采用 String.trim() 的字符集，保留有效正文原始偏移。
const nonBlank = "[^\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";
const effectiveBody = Prisma.sql`CASE
  WHEN f."enhancementStatus" = 'enhanced' AND f."enhancedContent" ~ ${nonBlank}
    THEN f."enhancedContent"
  ELSE f."textContent"
END`;

interface SearchHit {
  file: string;
  fileId: string;
  snippet: string;
  score: number;
}

// AgentLoop 和前奏都在 16,000 字符处截断工具输出。只保留能完整送达的来源。
function fitSearchResult(query: string, hits: SearchHit[], totalMatched?: number) {
  const result = {
    query,
    hits,
    totalMatched: totalMatched ?? hits.length,
    ...(totalMatched === undefined ? { fallback: "representative_project_material" } : {}),
  };
  while (hits.length && JSON.stringify(result, null, 2).length > 16_000) {
    hits.pop();
    if (totalMatched === undefined) result.totalMatched = hits.length;
  }
  return result;
}

export async function ragSearch(
  userId: string,
  projectId: string,
  query: string,
  maxResults = 5,
  selectedFileIds?: readonly string[]
): Promise<Record<string, unknown>> {
  query = query.slice(0, 1024);
  const keywords = extractSearchKeywords(query);
  if (!userId || !projectId || !keywords.length) {
    return { hits: [], query, totalMatched: 0 };
  }
  const limit = Number.isFinite(maxResults)
    ? Math.min(10, Math.max(1, Math.trunc(maxResults)))
    : 5;
  const scope = Prisma.sql`
    FROM "FileAsset" f
    JOIN "Project" p ON p.id = f."projectId" AND p."userId" = ${userId}
    WHERE f."userId" = ${userId} AND f."projectId" = ${projectId}
      AND f.status IN ('parsed', 'partial', 'parsed_partial')
      AND (f."textContent" IS NOT NULL OR f."enhancedContent" IS NOT NULL)
      ${selectedFileIds?.length ? Prisma.sql`AND f.id IN (${Prisma.join(selectedFileIds)})` : Prisma.empty}
  `;

  // 搜索旧资料也有的解析正文。每个词每份文件只计一次，优先展示少见词
  // 附近的原文。排序只携带 ID、分数和位置，取前 N 名后才回表截取片段。
  // OFFSET 0 保留子查询边界，避免 PostgreSQL 将 lower 和 strpos 展开后重复求值。
  const rows = await prisma.$queryRaw<Array<SearchHit & { total: number }>>(Prisma.sql`
    WITH matches AS (
      SELECT docs.id, hit.term, hit.pos
      FROM (SELECT f.id, lower(${effectiveBody}) AS body ${scope} OFFSET 0) docs
      CROSS JOIN LATERAL (
        SELECT term, strpos(docs.body, term) AS pos
        FROM unnest(ARRAY[${Prisma.join(keywords)}]::text[]) AS terms(term)
        OFFSET 0
      ) hit
    ), weighted AS (
      SELECT id, pos, length(term)::float8 / count(*) OVER (PARTITION BY term) AS weight
      FROM matches WHERE pos > 0
    ), ranked AS (
      SELECT id, sum(weight) AS score,
             (array_agg(pos ORDER BY weight DESC, pos))[1] AS anchor,
             (count(*) OVER ())::int AS total
      FROM weighted GROUP BY id
      ORDER BY score DESC, id
      LIMIT ${limit}
    )
    SELECT f."originalName" AS file, f.id AS "fileId", r.score, r.total,
           substring(${effectiveBody} FROM greatest(1, r.anchor - 80) FOR 400) AS snippet
    FROM ranked r JOIN "FileAsset" f ON f.id = r.id
    ORDER BY r.score DESC, r.id
  `);

  if (!rows.length && isBroadProjectMaterialQuery(query)) {
    const hits = await prisma.$queryRaw<SearchHit[]>(Prisma.sql`
      SELECT f."originalName" AS file, f.id AS "fileId",
             left(${effectiveBody}, 1000) AS snippet, 0 AS score
      ${scope}
        AND left(${effectiveBody}, 1000) ~ ${nonBlank}
      ORDER BY f.id LIMIT ${limit}
    `);
    return fitSearchResult(query, hits);
  }

  return fitSearchResult(
    query,
    rows.map(({ file, fileId, snippet, score }) => ({ file, fileId, snippet, score })),
    rows[0]?.total ?? 0
  );
}
