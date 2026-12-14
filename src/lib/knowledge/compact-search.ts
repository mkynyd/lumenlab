type Row = Record<string, unknown>;

function records(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter((item): item is Row => !!item && typeof item === "object")
    : [];
}

function withFile(file: Row) {
  return records(file.hits).map((hit) => ({
    fileAssetId: file.fileAssetId ?? hit.fileAssetId,
    filename: file.filename ?? hit.filename,
    parseRunId: file.parseRunId ?? hit.parseRunId,
    objectId: hit.objectId,
    pageNumber: hit.pageNumber,
    ordinal: hit.ordinal,
    blockId: hit.blockId,
    score: Number(hit.score) || 0,
    excerpt: typeof hit.excerpt === "string" ? hit.excerpt.slice(0, 400) : "",
  }));
}

/** Keep only evidence that fits the tool envelope. Object IDs allow a follow-up document.locate. */
export function compactDocumentSearchResult(result: Row, limit = 8): Row {
  // Flat hits already follow the service's ranking, including model reranking.
  const candidates = Array.isArray(result.files)
    ? records(result.files).flatMap(withFile).sort((a, b) =>
        b.score - a.score || String(a.fileAssetId).localeCompare(String(b.fileAssetId))
      )
    : withFile(result);
  const count = Number.isFinite(limit) ? Math.max(1, Math.min(24, Math.trunc(limit))) : 8;
  const hits = candidates.slice(0, count);
  const output = {
    operation: "document.search",
    query: typeof result.query === "string" ? result.query.slice(0, 512) : "",
    ranking: result.ranking === "bailian" ? "bailian" : "lexical",
    fileAssetId: result.fileAssetId,
    filename: result.filename,
    parseRunId: result.parseRunId,
    hits,
  };
  while (JSON.stringify(output, null, 2).length > 16_000) {
    if (!hits.length) return { operation: output.operation, query: output.query, hits };
    hits.pop();
  }
  return output;
}
