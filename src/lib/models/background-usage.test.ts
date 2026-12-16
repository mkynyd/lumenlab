import { beforeEach, expect, it, vi } from "vitest";
import { runBackgroundRequest } from "./background-usage";
import { modelForTask } from "./task-routing";
import { getModelCatalogEntry } from "@/lib/chat/model-catalog";

const create = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { modelUsageRecord: { create } } }));
const model = modelForTask("background");
const scope = {
  userId: "u", projectId: "p", provider: "bailian", callRole: "auxiliary" as const,
  model, providerModelId: getModelCatalogEntry(model)!.wireId,
};
beforeEach(() => { create.mockClear(); });

it("records one response without saving content or double counting cached tokens", async () => {
  const result = await runBackgroundRequest(scope, async () => ({ text: "private transcript", count: 20 }),
    data => ({ input: data.count, cached: 4, output: 2, reasoning: 1, total: 22, requestId: "request-1" }));
  expect(result.text).toBe("private transcript");
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0].data).toMatchObject({
    userId: "u", projectId: "p", providerRequestId: "request-1", callRole: "auxiliary",
    cachedInputTokens: 4, uncachedInputTokens: 16, outputTokens: 2, reasoningTokens: 1,
    totalTokens: 22, status: "completed",
  });
  expect(JSON.stringify(create.mock.calls)).not.toContain("private");
});

it("retains failed attempts as unknown cost and omits provider error bodies", async () => {
  await expect(runBackgroundRequest(scope, async () => { throw new Error("private body"); }, () => ({})))
    .rejects.toThrow("private body");
  expect(create.mock.calls[0][0].data).toMatchObject({ status: "failed", costMicros: null, usageSource: "unknown" });
  expect(JSON.stringify(create.mock.calls)).not.toContain("private");
});

it("cannot assign a zero price to an unpriced model or incomplete usage", async () => {
  await runBackgroundRequest({ ...scope, model: "unknown-model", providerModelId: "missing", callRole: "embedding" },
    async () => 1, () => ({ input: 80, cached: 100, total: 80 }));
  expect(create.mock.calls[0][0].data).toMatchObject({
    usageSource: "unknown", pricingVersion: "unknown", costMicros: null, cachedInputTokens: 80, uncachedInputTokens: 0,
  });
  await runBackgroundRequest(scope, async () => 1, () => ({ total: 12, status: "incomplete" }));
  expect(create.mock.calls[1][0].data).toMatchObject({ totalTokens: 12, status: "incomplete", costMicros: null });
});
