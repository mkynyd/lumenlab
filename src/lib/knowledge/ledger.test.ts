import { expect, it, vi } from "vitest";
import { recordProjectSearch } from "./ledger";

const mocks = vi.hoisted(() => ({ evidence: vi.fn(), coverage: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {
  evidenceRecord: { createMany: mocks.evidence },
  knowledgeCoverage: { createMany: mocks.coverage },
  $transaction: mocks.transaction,
} }));

it("records each document's own hits and parse version, including misses", async () => {
  const scope = { userId: "u", projectId: "p", taskId: "t", query: "卷积" };
  await recordProjectSearch(scope, [
    { fileAssetId: "a", parseRunId: "r1", empty: false, hits: [] },
    { fileAssetId: "b", parseRunId: "r2", empty: false, hits: [{ pageNumber: 8, excerpt: "卷积和" }] },
    { fileAssetId: "c", parseRunId: "r3", empty: false, hits: [{ pageNumber: 5, excerpt: "卷积定理" }] },
    { fileAssetId: "d", parseRunId: "r4", empty: true, hits: [] },
  ]);
  const [b, c] = mocks.evidence.mock.calls[0][0].data;
  expect(b).toMatchObject({ ...scope, fileAssetId: "b", parseRunId: "r2", pageNumber: 8 });
  expect(c).toMatchObject({ ...scope, fileAssetId: "c", parseRunId: "r3", pageNumber: 5 });
  expect(b.id).not.toEqual(c.id);
  expect(mocks.coverage.mock.calls[0][0].data).toMatchObject([
    { fileAssetId: "a", verdict: "retrieval_miss", evidenceIds: [] },
    { fileAssetId: "b", parseRunId: "r2", verdict: "covered", evidenceIds: [b.id] },
    { fileAssetId: "c", parseRunId: "r3", verdict: "covered", evidenceIds: [c.id] },
    { fileAssetId: "d", verdict: "material_absent", evidenceIds: [] },
  ]);
  expect(mocks.transaction).toHaveBeenCalledTimes(1);
});
