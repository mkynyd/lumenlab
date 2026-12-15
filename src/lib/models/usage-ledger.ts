import { getModelCatalogEntry, type ServiceTier } from "@/lib/chat/model-catalog";
import type { ModelBinding } from "./affinity";
import { estimateCostMicros } from "@/lib/models/pricing";

export type UsageSource = "actual" | "estimated" | "partial" | "unknown";

export interface ModelUsageLedgerInput {
  userId: string;
  projectId?: string;
  conversationId?: string;
  messageId?: string;
  agentExecutionId?: string;
  taskRunId?: string;
  taskNodeId?: string;
  callRole?: "main" | "sub_agent" | "vision" | "verifier" | "auxiliary" | "embedding" | "rerank";
  model: string;
  provider: string;
  providerModelId?: string;
  serviceTier?: ServiceTier;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  totalTokens: number;
  latencyMs?: number;
  at?: Date;
  usageSource?: UsageSource;
  providerRequestId?: string;
  modelBinding?: unknown;
}

export function buildModelUsageLedgerRecord(input: ModelUsageLedgerInput) {
  const entry = getModelCatalogEntry(input.model);
  const provider = input.provider as "volcengine" | "bailian" | "deepseek" | "minimax";
  // 历史账单 provider 可能与当前目录供应商不同；此时不能拿新 wire ID 去匹配旧价格。
  const candidate = input.modelBinding as Partial<ModelBinding> | null;
  const binding = candidate?.providerId === provider && candidate.logicalModelId === input.model &&
    typeof candidate.providerModelId === "string" && candidate.providerModelId.trim() &&
    (!input.providerModelId || input.providerModelId === candidate.providerModelId) ? candidate : undefined;
  const serviceTier = input.serviceTier ?? binding?.serviceTier ?? "standard";
  const priceProviderModelId =
    input.providerModelId ?? binding?.providerModelId ??
    (entry?.provider === provider ? entry.wireId : undefined);
  const providerModelId = priceProviderModelId ?? input.model;
  const cost = estimateCostMicros({
    providerId: provider,
    logicalModelId: input.model,
    ...(priceProviderModelId ? { providerModelId: priceProviderModelId } : {}),
    serviceTier,
    at: input.at ?? new Date(),
    usage: {
      uncachedInputTokens: input.uncachedInputTokens,
      cachedInputTokens: input.cachedInputTokens,
      outputTokens: input.outputTokens,
    },
  });
  return {
    userId: input.userId,
    projectId: input.projectId,
    conversationId: input.conversationId,
    messageId: input.messageId,
    agentExecutionId: input.agentExecutionId,
    taskRunId: input.taskRunId,
    taskNodeId: input.taskNodeId,
    callRole: input.callRole ?? "main",
    provider: input.provider,
    logicalModelId: input.model,
    providerModelId,
    endpointId: priceProviderModelId ? `${provider}:${priceProviderModelId}` : null,
    serviceTier,
    pricingVersion: cost?.price.pricingVersion ?? "unknown",
    currency: "CNY",
    uncachedInputTokens: input.uncachedInputTokens,
    cachedInputTokens: input.cachedInputTokens,
    outputTokens: input.outputTokens,
    reasoningTokens: input.reasoningTokens ?? 0,
    totalTokens: input.totalTokens,
    costMicros: cost?.costMicros ?? null,
    latencyMs: input.latencyMs,
    status: "completed",
    usageSource: cost ? (input.usageSource ?? "actual") : "unknown",
    providerRequestId: input.providerRequestId,
    modelBinding: input.modelBinding as object | undefined,
  };
}
