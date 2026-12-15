import { describe, expect, it } from "vitest";
import { createModelBinding } from "@/lib/models/affinity";
import {
  ALL_CHAT_MODELS,
  DEFAULT_CHAT_MODELS,
  INTERNAL_CHAT_MODELS,
  LEGACY_CHAT_MODELS,
  MODEL_CATALOG,
  MODEL_CATALOG_ENTRIES,
  MODEL_BILLING_VERSION,
  QWEN_CHAT_MODEL,
  QWEN4_MAX_CHAT_MODEL,
  DEEPSEEK_CHAT_MODEL,
  RESERVED_CHAT_MODELS,
  activeModelForStoredModel,
  availableChatModels,
  chatModelLabel,
  getModelCatalogEntry,
  isActiveChatModel,
  isChatModelEnabled,
  isKnownChatModel,
  isUserSelectableChatModel,
  providerForChatModel,
} from "./model-catalog";

describe("chat model catalog", () => {
  it("exposes only three user-selectable models and hides Kimi", () => {
    expect(availableChatModels()).toEqual([
      DEEPSEEK_CHAT_MODEL,
      QWEN_CHAT_MODEL,
      QWEN4_MAX_CHAT_MODEL,
    ]);
    expect(availableChatModels()).not.toContain("kimi-k3.1-pro");
    expect(isUserSelectableChatModel("kimi-k3.1-pro")).toBe(false);
    expect(isChatModelEnabled("kimi-k3.1-pro")).toBe(true);
  });

  it("activates the Bailian model matrix", () => {
    expect(DEFAULT_CHAT_MODELS).toEqual([
      "deepseek-flash",
      "qwen3.8-flash",
      "qwen4-max",
    ]);
    expect(ALL_CHAT_MODELS).toEqual([
      "deepseek-flash",
      "qwen3.8-flash",
      "qwen4-max",
      "kimi-k3.1-pro",
    ]);
    expect(INTERNAL_CHAT_MODELS).toEqual(["kimi-k3.1-pro"]);
    expect(QWEN_CHAT_MODEL).toBe("qwen3.8-flash");
  });

  it("keeps historical aliases mapped but disabled for new requests", () => {
    expect(LEGACY_CHAT_MODELS).toEqual([
      "deepseek-v4-flash",
      "deepseek-v4-flash-vision-exp",
      "deepseek-v4-pro",
      "qwen3.7-plus",
      "qwen3.8-max",
      "seed-evolving",
      "seed-2.1-lite",
      "minimax-m3",
      "minimax-m3.1",
    ]);
    for (const legacy of LEGACY_CHAT_MODELS) {
      expect(isKnownChatModel(legacy)).toBe(true);
      expect(isActiveChatModel(legacy)).toBe(false);
      expect(isChatModelEnabled(legacy)).toBe(false);
    }
  });

  it("keeps the id arrays and catalog entries consistent", () => {
    const enabledIds = MODEL_CATALOG_ENTRIES.filter((e) => e.enabled).map(
      (e) => e.id
    );
    const disabledIds = MODEL_CATALOG_ENTRIES.filter((e) => !e.enabled).map(
      (e) => e.id
    );
    expect(enabledIds).toEqual([...ALL_CHAT_MODELS]);
    expect(disabledIds.slice().sort()).toEqual(
      [...RESERVED_CHAT_MODELS, ...LEGACY_CHAT_MODELS].sort()
    );
    for (const entry of MODEL_CATALOG_ENTRIES) {
      expect(MODEL_CATALOG[entry.id as keyof typeof MODEL_CATALOG]).toBe(entry);
    }
  });

  it("pins new DeepSeek bindings to 1214 while retaining the public logical ID", () => {
    const binding = createModelBinding({
      logicalModelId: DEEPSEEK_CHAT_MODEL,
      affinityScopeId: "new-request",
      thinkingEnabled: true,
      reasoningEffort: "max",
    });
    expect(binding).toMatchObject({
      logicalModelId: "deepseek-flash",
      providerId: "bailian",
      providerModelId: "deepseek-v4.1-flash-1214",
      endpointId: "bailian:deepseek-v4.1-flash-1214",
      modelRevision: "deepseek-v4.1-flash-1214",
    });
    expect(isUserSelectableChatModel(binding.providerModelId)).toBe(false);
  });

  it("describes active models with wire IDs, modalities, limits and reasoning mapping", () => {
    expect(getModelCatalogEntry("deepseek-flash")).toMatchObject({
      wireId: "deepseek-v4.1-flash-1214",
      detailName: "DeepSeek V4.1 Flash 1214",
      provider: "bailian",
      inputTypes: ["text", "image"],
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 393_216,
      reasoningEffort: { low: "low", high: "high", max: "max" },
      enabled: true,
      billingVersion: MODEL_BILLING_VERSION,
    });
    expect(getModelCatalogEntry("qwen3.8-flash")).toMatchObject({
      wireId: "qwen3.8-flash",
      provider: "bailian",
      inputTypes: ["text", "image", "video"],
      reasoningEffort: { low: "low", high: "high", max: "xhigh" },
      enabled: true,
    });
    expect(getModelCatalogEntry("qwen4-max")).toMatchObject({
      wireId: "qwen4-max",
      provider: "bailian",
      displayName: "Qwen4-Max",
      inputTypes: ["text", "image", "video"],
      contextWindowTokens: 1_000_000,
      maxOutputTokens: 131_072,
      reasoningEffort: { low: "low", high: "high", max: "xhigh" },
      enabled: true,
      billingVersion: MODEL_BILLING_VERSION,
    });
    expect(getModelCatalogEntry("kimi-k3.1-pro")).toMatchObject({
      provider: "bailian",
      contextWindowTokens: 1_048_576,
      usageScopes: ["deep_research"],
      userSelectable: false,
      internalOnly: true,
      enabled: true,
    });
    expect(getModelCatalogEntry("qwen3.8-omni-flash")).toMatchObject({
      lifecycleStatus: "reserved",
      enabled: false,
    });
  });

  it("resolves providers for active and legacy models", () => {
    expect(providerForChatModel("deepseek-flash")).toBe("bailian");
    expect(providerForChatModel("seed-evolving")).toBe("volcengine");
    expect(providerForChatModel("qwen4-max")).toBe("bailian");
    expect(providerForChatModel("deepseek-v4-flash-vision-exp")).toBe("deepseek");
    expect(providerForChatModel("minimax-m3.1")).toBeUndefined();
    expect(providerForChatModel("qwen3.8-flash")).toBe("bailian");
    expect(providerForChatModel("qwen3.8-max")).toBe("bailian");
    expect(providerForChatModel("deepseek-v4-flash")).toBe("deepseek");
    expect(providerForChatModel("deepseek-v4-pro")).toBe("deepseek");
    expect(providerForChatModel("qwen3.7-plus")).toBe("bailian");
    expect(providerForChatModel("unknown-model")).toBeUndefined();
  });

  it("upgrades stored legacy IDs only when starting a new request", () => {
    expect(activeModelForStoredModel("deepseek-v4-flash")).toBe("deepseek-flash");
    expect(activeModelForStoredModel("deepseek-v4-flash-vision-exp")).toBe(
      "deepseek-flash"
    );
    expect(activeModelForStoredModel("deepseek-v4-pro")).toBe("deepseek-flash");
    expect(activeModelForStoredModel("qwen3.7-plus")).toBe("qwen3.8-flash");
    expect(activeModelForStoredModel("qwen3.8-max")).toBe("qwen4-max");
    expect(activeModelForStoredModel("minimax-m3")).toBe("deepseek-flash");
    expect(activeModelForStoredModel("minimax-m3.1")).toBe("deepseek-flash");
    expect(activeModelForStoredModel("seed-evolving")).toBe("deepseek-flash");
    expect(activeModelForStoredModel("kimi-k3.1-pro")).toBe("deepseek-flash");
    expect(chatModelLabel("minimax-m3.1")).toBe("MiniMax M3.1");
    expect(chatModelLabel("minimax-m3")).toBe("MiniMax M3");
  });

  it("keeps display labels for historical aliases and falls back to the raw id", () => {
    expect(chatModelLabel("deepseek-v4-flash")).toBe("DeepSeek V4 Flash");
    expect(chatModelLabel("deepseek-v4-pro")).toBe("DeepSeek V4 Pro");
    expect(chatModelLabel("qwen3.7-plus")).toBe("Qwen3.7-Plus");
    expect(chatModelLabel("deepseek-v4-flash-vision-exp")).toBe(
      "DeepSeek V4 Flash Vision"
    );
    expect(chatModelLabel("deepseek-flash")).toBe("DeepSeek V4.1 Flash");
    expect(chatModelLabel("qwen3.8-flash")).toBe("Qwen3.8-Flash");
    expect(chatModelLabel("qwen3.8-max")).toBe("Qwen3.8-Max");
    expect(chatModelLabel("kimi-k3.1-pro")).toBe("Kimi K3.1 Pro");
    expect(chatModelLabel("some-old-model")).toBe("some-old-model");
  });
});
