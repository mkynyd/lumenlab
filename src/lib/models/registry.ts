/**
 * Capability registry over the chat model catalog. It is intentionally a thin
 * projection, not a second model list: wire IDs, limits, reasoning mappings
 * and lifecycle stay in `model-catalog.ts`.
 */
import {
  getModelCatalogEntry,
  type ChatModelProvider,
  type ModelCapability,
  type ModelCatalogEntry,
  type ServiceTier,
} from "@/lib/chat/model-catalog";

export const BAILIAN_EMBEDDING_MODEL = "qwen3-vl-embedding";
export const BAILIAN_RERANK_MODEL = "gte-rerank-v2";

export interface ModelDeployment {
  deploymentId: string;
  providerModelId: string;
  serviceTier: ServiceTier;
  displayName: string;
  /** Explicitly marked when the provider publishes identical weights. */
  weightCompatibility: "identical" | "unknown";
}

export function modelCapabilities(model: string): readonly ModelCapability[] {
  return getModelCatalogEntry(model)?.capabilities ?? [];
}

export function modelSupports(model: string, capability: ModelCapability): boolean {
  return modelCapabilities(model).includes(capability);
}

export function modelSupportsServiceTier(model: string, tier: ServiceTier): boolean {
  return getModelCatalogEntry(model)?.serviceTiers.includes(tier) ?? false;
}

export function modelDeployments(model: string): readonly ModelDeployment[] {
  const entry = getModelCatalogEntry(model);
  if (!entry) return [];
  const base: ModelDeployment[] = [{
    deploymentId: `${entry.provider}:${entry.id}:standard`,
    providerModelId: entry.wireId,
    serviceTier: "standard",
    displayName: entry.displayName,
    weightCompatibility: "identical",
  }];
  return base;
}

/** 统一主供应商为百炼；火山等历史供应商仅用于历史账单展示。 */
export function isProviderAllowed(provider: ChatModelProvider): boolean {
  return provider === "bailian";
}

export function activeModelEntry(model: string): ModelCatalogEntry | undefined {
  const entry = getModelCatalogEntry(model);
  return entry?.enabled && isProviderAllowed(entry.provider) ? entry : undefined;
}

/** 业务模块统一从任务路由获取模型，不在各模块散落模型 ID。 */
export {
  TASK_ROUTES,
  modelForTask,
  reasoningEffortForTask,
  type ModelTask,
} from "@/lib/models/task-routing";
