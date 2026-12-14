import { describe, expect, it } from "vitest";
import { compactDocumentSearchResult } from "./compact-search";
import { search } from "./document-access";

function file(n: number, text: string) {
  const metadata = { fileAssetId: "f" + n, filename: n + ".pdf", parseRunId: "r" + n };
  const result = search({
    ...metadata,
    pages: [],
    objects: [{
      id: "o" + n, objectType: "text", ordinal: 1, blockId: "b1", pageNumber: n,
      text, locator: { pageNumber: n },
    }],
  }, "卷积");
  return { ...metadata, ...result };
}

describe("compactDocumentSearchResult", () => {
  it("ranks matches across 191 files before applying the global limit", () => {
    const files = Array.from({ length: 191 }, (_, i) => file(i + 1,
      i === 190 ? "卷积和卷积定理" : i === 0 ? "卷积" : "无关"
    ));
    const result = compactDocumentSearchResult({ query: "卷积", files }, 1);
    expect(result).not.toHaveProperty("files");
    expect(result.hits).toEqual([expect.objectContaining({
      filename: "191.pdf", fileAssetId: "f191", objectId: "o191", parseRunId: "r191",
      pageNumber: 191, score: 2, excerpt: "卷积和卷积定理",
    })]);
    expect(compactDocumentSearchResult({ files: files.slice(1, -1) }).hits).toEqual([]);
  });

  it("keeps the reranker's order even when lexical scores disagree", () => {
    const hits = [file(1, "卷积"), file(2, "卷积卷积")].map(({ fileAssetId, filename, hits }) =>
      ({ fileAssetId, filename, ...hits[0] })
    );
    const result = compactDocumentSearchResult({ ranking: "bailian", hits }, 1);
    expect(result).toMatchObject({ ranking: "bailian", hits: [{ fileAssetId: "f1", filename: "1.pdf" }] });
  });

  it("retains single-file identity at both levels", () => {
    const result = compactDocumentSearchResult(file(3, "卷积"));
    const source = { fileAssetId: "f3", filename: "3.pdf" };
    expect(result).toMatchObject({ ...source, hits: [source] });
  });

  it("fits escaped JSON without partial hits or large locators", () => {
    const files = Array.from({ length: 24 }, (_, i) => ({
      ...file(i, "卷积"), filename: "\u0001".repeat(220),
      hits: [{ excerpt: "卷积", objectId: "o" + i, locator: { extra: "a".repeat(30_000) } }],
    }));
    const result = compactDocumentSearchResult({ files, query: "卷积".repeat(20_000) }, 99);
    expect(JSON.stringify(result, null, 2).length).toBeLessThanOrEqual(16_000);
    expect(result.hits).toEqual(expect.arrayContaining([expect.objectContaining({ excerpt: "卷积" })]));
    expect(result.hits).not.toHaveLength(24);
  });
});
