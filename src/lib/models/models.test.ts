import { afterEach, describe, expect, it, vi } from "vitest";
import { canRebindAt, createModelBinding } from "./affinity";
import { checkBudget, resolveBudgetPolicy } from "./budget";
import { isArkPeakHour, estimateCostMicros } from "./pricing";
import { ModelSelectionError, reasoningEffortForProfile, routeModel } from "./router";
import { buildModelUsageLedgerRecord } from "./usage-ledger";

describe("model pricing registry", () => {
  it("uses Asia/Shanghai workday peak windows", () => {
    expect(isArkPeakHour(new Date("2026-11-30T02:00:00Z"))).toBe(true); // Mon 10:00
    expect(isArkPeakHour(new Date("2026-11-30T04:00:00Z"))).toBe(false); // Mon 12:00
    expect(isArkPeakHour(new Date("2026-11-28T02:00:00Z"))).toBe(false); // Sat
  });

  it("computes integer micro-CNY from the frozen period", () => {
    const offPeak = estimateCostMicros({
      providerId: "volcengine",
      logicalModelId: "deepseek-flash",
      providerModelId: "deepseek-v4-1-flash-261017",
      at: new Date("2026-11-28T02:00:00Z"),
      usage: { uncachedInputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 100_000 },
    });
    expect(offPeak?.costMicros).toBe(1_400_000); // 1 CNY input + 0.4 CNY output
    const peak = estimateCostMicros({
      providerId: "volcengine",
      logicalModelId: "deepseek-flash",
      providerModelId: "deepseek-v4-1-flash-261017",
      at: new Date("2026-11-30T02:00:00Z"),
      usage: { uncachedInputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 100_000 },
    });
    expect(peak?.costMicros).toBe(2_800_000);
    expect(estimateCostMicros({
      providerId: "bailian",
      logicalModelId: "unknown-model",
      usage: { uncachedInputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
    })).toBeNull();
  });
});

describe("model routing", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("maps automatic execution profiles through the shared task table", () => {
    expect(routeModel({ selectionMode: "auto", requestedModel: "deepseek-flash", executionProfile: "fast" }).logicalModelId).toBe("qwen3.8-flash");
    expect(routeModel({ selectionMode: "auto", requestedModel: "deepseek-flash", executionProfile: "balanced" }).logicalModelId).toBe("deepseek-flash");
    expect(routeModel({ selectionMode: "auto", requestedModel: "deepseek-flash", executionProfile: "deep" }).logicalModelId).toBe("qwen4-max");
    expect(reasoningEffortForProfile("fast")).toBe("low");
    expect(reasoningEffortForProfile("deep")).toBe("max");
  });

  it("honors an available manual model and rejects retired IDs", () => {
    expect(routeModel({ selectionMode: "manual", requestedModel: "qwen4-max", executionProfile: "balanced" }).logicalModelId).toBe("qwen4-max");
    expect(() => routeModel({ selectionMode: "manual", requestedModel: "seed-evolving", executionProfile: "balanced" })).toThrow(ModelSelectionError);
  });

  it("forces Deep Research models to stay inside their scope", () => {
    expect(() => routeModel({ selectionMode: "manual", requestedModel: "kimi-k3.1-pro", executionProfile: "balanced" })).toThrow(ModelSelectionError);
    expect(() => routeModel({ selectionMode: "manual", requestedModel: "kimi-k3.1-pro", executionProfile: "balanced", usageScope: "background" })).toThrow(ModelSelectionError);
    expect(routeModel({ selectionMode: "manual", requestedModel: "kimi-k3.1-pro", executionProfile: "balanced", usageScope: "deep_research" }).logicalModelId).toBe("kimi-k3.1-pro");
    for (const requestedModel of ["qwen3.8-flash", "deepseek-flash", "qwen4-max"]) {
      expect(routeModel({ selectionMode: "manual", requestedModel, executionProfile: "balanced", usageScope: "deep_research" }).logicalModelId).toBe(requestedModel);
    }
  });
});

describe("model affinity and budget", () => {
  it("freezes a binding and only rebinds at safe boundaries", () => {
    const binding = createModelBinding({ logicalModelId: "deepseek-flash", thinkingEnabled: true, reasoningEffort: "high", affinityScopeId: "run-1" });
    expect(binding.providerId).toBe("bailian");
    expect(binding.reasoningConfiguration.effort).toBe("high");
    expect(canRebindAt("new_user_request")).toBe(true);
    expect(canRebindAt("verified_recovery")).toBe(true);
  });

  it("blocks concurrent spend against the smallest remaining scope", () => {
    const policy = resolveBudgetPolicy({ MODEL_BUDGET_TASK_CNY: "1", MODEL_BUDGET_USER_DAILY_CNY: "10" } as unknown as NodeJS.ProcessEnv);
    expect(checkBudget({ policy, estimatedMicros: 500_000 }).allowed).toBe(true);
    expect(checkBudget({ policy, estimatedMicros: 500_000, usage: { taskUsedMicros: 600_000 } }).blockedBy).toBe("task");
  });
});

describe("usage ledger", () => {
  it("keeps unknown cost null instead of zero", () => {
    const unknown = buildModelUsageLedgerRecord({ userId: "u", model: "qwen3.7-plus", provider: "bailian", uncachedInputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalTokens: 15 });
    expect(unknown.costMicros).toBeNull();
    expect(unknown.usageSource).toBe("unknown");
    const actual = buildModelUsageLedgerRecord({ userId: "u", model: "deepseek-flash", provider: "volcengine", uncachedInputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0, totalTokens: 1_000_000, at: new Date("2026-11-28T02:00:00Z") });
    expect(actual.costMicros).toBe(1_000_000);
    expect(actual.pricingVersion).toBe("ark-2026-11-29");
  });
});

describe("Bailian Flash revisions", () => {
  const call = {
    userId: "qa", provider: "bailian", model: "deepseek-flash",
    uncachedInputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 1_000_000, totalTokens: 3_000_000,
  };
  const old = { providerId: "bailian", logicalModelId: "deepseek-flash", providerModelId: "deepseek-v4.1-flash-1017" };
  it.each([
    ["2026-12-18T23:59:59Z", 5_020_000],
    ["2026-12-19T00:00:00Z", 10_040_000],
    ["2026-12-19T13:59:59Z", 10_040_000],
    ["2026-12-19T14:00:00Z", 5_020_000],
  ])("uses the Beijing daily rate at %s", (when, costMicros) => {
    const row = buildModelUsageLedgerRecord({ ...call, at: new Date(when) });
    expect(row).toMatchObject({
      costMicros, providerModelId: "deepseek-v4.1-flash-1214",
      endpointId: "bailian:deepseek-v4.1-flash-1214", pricingVersion: "dashscope-2026-12-15",
    });
  });
  it("respects the frozen revision and tier without taking an unrelated binding", () => {
    const at = new Date("2026-12-19T05:00:00Z");
    expect(buildModelUsageLedgerRecord({ ...call, at, modelBinding: old })).toMatchObject({
      providerModelId: old.providerModelId, endpointId: "bailian:" + old.providerModelId,
      pricingVersion: "dashscope-2026-11-29", costMicros: 5_020_000,
    });
    for (const modelBinding of [{...old, providerId: "volcengine"}, {...old, logicalModelId: "qwen4-max"}]) {
      expect(buildModelUsageLedgerRecord({ ...call, at, modelBinding }).providerModelId).toBe("deepseek-v4.1-flash-1214");
    }
    expect(buildModelUsageLedgerRecord({ ...call, at, modelBinding: {...old, serviceTier: "batch"} })).toMatchObject({
      serviceTier: "batch", pricingVersion: "unknown", costMicros: null,
    });
  });
});
