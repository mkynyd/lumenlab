/**
 * Versioned model pricing registry. Prices are configured in CNY per million
 * tokens (the unit both production providers publish) and converted to
 * integer micro-CNY so historical cost records never accumulate float drift.
 */
import type { ChatModelProvider, ServiceTier } from "@/lib/chat/model-catalog";
import { BAILIAN_RERANK_MODEL } from "./registry";

export type PricingPeriod = "peak" | "offPeak" | "flat";

export interface ModelPrice {
  providerId: ChatModelProvider;
  logicalModelId: string;
  providerModelId: string;
  serviceTier: ServiceTier;
  period: PricingPeriod;
  currency: "CNY";
  /** CNY per million uncached input tokens. */
  uncachedInputPerMillion: number;
  /** CNY per million cached input tokens. */
  cachedInputPerMillion: number;
  /** CNY per million output tokens, including visible text and reasoning. */
  outputPerMillion: number;
  /** CNY per million cached tokens per hour when explicitly stored. */
  cacheStoragePerMillionHour?: number;
  effectiveFrom: string;
  effectiveUntil?: string;
  pricingVersion: string;
  source: string;
  lastVerifiedAt: string;
}

const VERIFIED_AT = "2026-11-29";
const ARK_PRICE_SOURCE = "https://docs.volcengine.com/docs/82379/1544106";
const DASHSCOPE_PRICE_SOURCE = "https://help.aliyun.com/zh/model-studio/model-pricing";

export const MODEL_PRICES: readonly ModelPrice[] = [
  {
    providerId: "bailian", logicalModelId: BAILIAN_RERANK_MODEL, providerModelId: BAILIAN_RERANK_MODEL,
    serviceTier: "standard", period: "flat", currency: "CNY",
    uncachedInputPerMillion: 0.8, cachedInputPerMillion: 0.8, outputPerMillion: 0,
    effectiveFrom: "2026-11-29", pricingVersion: "dashscope-rerank-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/gte-rerank-v2", lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "seed-evolving",
    providerModelId: "doubao-seed-evolving",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 6,
    cachedInputPerMillion: 1.2,
    outputPerMillion: 30,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-11-24",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4-1-flash-261017",
    serviceTier: "standard",
    period: "offPeak",
    currency: "CNY",
    uncachedInputPerMillion: 1,
    cachedInputPerMillion: 0.02,
    outputPerMillion: 4,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-10-17",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4-1-flash-261017",
    serviceTier: "standard",
    period: "peak",
    currency: "CNY",
    uncachedInputPerMillion: 2,
    cachedInputPerMillion: 0.04,
    outputPerMillion: 8,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-10-17",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4-1-flash-261017",
    serviceTier: "flex",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 1,
    cachedInputPerMillion: 0.02,
    outputPerMillion: 4,
    effectiveFrom: "2026-11-24",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4-1-flash-economy-261017",
    serviceTier: "standard",
    period: "offPeak",
    currency: "CNY",
    uncachedInputPerMillion: 0.8,
    cachedInputPerMillion: 0.016,
    outputPerMillion: 3.2,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-10-17",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4-1-flash-economy-261017",
    serviceTier: "standard",
    period: "peak",
    currency: "CNY",
    uncachedInputPerMillion: 1.6,
    cachedInputPerMillion: 0.032,
    outputPerMillion: 6.4,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-10-17",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "seed-2.1-lite",
    providerModelId: "doubao-seed-2-1-lite-260915",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 0.8,
    cachedInputPerMillion: 0.16,
    outputPerMillion: 2.7,
    cacheStoragePerMillionHour: 0.017,
    effectiveFrom: "2026-09-15",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "volcengine",
    logicalModelId: "seed-2.1-lite",
    providerModelId: "doubao-seed-2-1-lite-260915",
    serviceTier: "flex",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 0.4,
    cachedInputPerMillion: 0.16,
    outputPerMillion: 1.35,
    effectiveFrom: "2026-09-15",
    pricingVersion: "ark-2026-11-29",
    source: ARK_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "qwen4-max",
    providerModelId: "qwen4-max",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 10,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 30,
    effectiveFrom: "2026-11-25",
    pricingVersion: "dashscope-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/qwen4-max",
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "qwen4-max",
    providerModelId: "qwen4-max",
    serviceTier: "batch",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 5,
    cachedInputPerMillion: 0.5,
    outputPerMillion: 15,
    effectiveFrom: "2026-11-25",
    pricingVersion: "dashscope-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/qwen4-max",
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "qwen3.8-max",
    providerModelId: "qwen3.8-max",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 12,
    cachedInputPerMillion: 1.5,
    outputPerMillion: 36,
    effectiveFrom: "2026-09-02",
    pricingVersion: "dashscope-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/qwen3-8-max",
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4.1-flash-1214",
    serviceTier: "standard",
    period: "offPeak",
    currency: "CNY",
    uncachedInputPerMillion: 1,
    cachedInputPerMillion: 0.02,
    outputPerMillion: 4,
    effectiveFrom: "2026-12-14",
    pricingVersion: "dashscope-2026-12-15",
    source: "https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash",
    lastVerifiedAt: "2026-12-15",
  },
  {
    providerId: "bailian",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4.1-flash-1214",
    serviceTier: "standard",
    period: "peak",
    currency: "CNY",
    uncachedInputPerMillion: 2,
    cachedInputPerMillion: 0.04,
    outputPerMillion: 8,
    effectiveFrom: "2026-12-14",
    pricingVersion: "dashscope-2026-12-15",
    source: "https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash",
    lastVerifiedAt: "2026-12-15",
  },
  {
    providerId: "bailian",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4.1-flash-1017",
    serviceTier: "standard",
    period: "offPeak",
    currency: "CNY",
    uncachedInputPerMillion: 1,
    cachedInputPerMillion: 0.02,
    outputPerMillion: 4,
    effectiveFrom: "2026-09-13",
    pricingVersion: "dashscope-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash",
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "deepseek-flash",
    providerModelId: "deepseek-v4.1-flash-1017",
    serviceTier: "standard",
    period: "peak",
    currency: "CNY",
    uncachedInputPerMillion: 2,
    cachedInputPerMillion: 0.04,
    outputPerMillion: 8,
    effectiveFrom: "2026-09-13",
    pricingVersion: "dashscope-2026-11-29",
    source: "https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash",
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "kimi-k3.1-pro",
    providerModelId: "kimi-k3.1-pro",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 13,
    cachedInputPerMillion: 1.3,
    outputPerMillion: 68,
    effectiveFrom: "2026-11-01",
    pricingVersion: "dashscope-2026-11-29",
    source: DASHSCOPE_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "qwen3.8-flash",
    providerModelId: "qwen3.8-flash",
    serviceTier: "standard",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 0.8,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 2.7,
    effectiveFrom: "2026-08-25",
    pricingVersion: "dashscope-2026-11-29",
    source: DASHSCOPE_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
  {
    providerId: "bailian",
    logicalModelId: "qwen3.8-flash",
    providerModelId: "qwen3.8-flash",
    serviceTier: "batch",
    period: "flat",
    currency: "CNY",
    uncachedInputPerMillion: 0.4,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 1.35,
    effectiveFrom: "2026-08-25",
    pricingVersion: "dashscope-2026-11-29",
    source: DASHSCOPE_PRICE_SOURCE,
    lastVerifiedAt: VERIFIED_AT,
  },
];

/** Ark charges peak on Asia/Shanghai weekdays 09:00–12:00 and 14:00–18:00. */
export function isArkPeakHour(date: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  if (weekday === "Sat" || weekday === "Sun") return false;
  const minutes =
    Number(parts.find((part) => part.type === "hour")?.value ?? "0") * 60 +
    Number(parts.find((part) => part.type === "minute")?.value ?? "0");
  return (
    (minutes >= 9 * 60 && minutes < 12 * 60) ||
    (minutes >= 14 * 60 && minutes < 18 * 60)
  );
}

export function pricingPeriodFor(
  providerId: ChatModelProvider,
  at: Date,
  logicalModelId?: string,
  providerModelId?: string
): PricingPeriod {
  // Beijing Bailian pricing for the current revision uses daily 08:00–22:00 UTC+8.
  // Preserve Ark and previously frozen 1017 records with their original schedule.
  if (providerId === "bailian" && logicalModelId === "deepseek-flash" &&
      (!providerModelId || providerModelId === "deepseek-v4.1-flash-1214")) {
    const hour = (at.getUTCHours() + 8) % 24;
    return hour >= 8 && hour < 22 ? "peak" : "offPeak";
  }
  if (providerId === "volcengine" || (providerId === "bailian" && logicalModelId === "deepseek-flash")) {
    return isArkPeakHour(at) ? "peak" : "offPeak";
  }
  return "flat";
}

export function findModelPrice(input: {
  providerId: ChatModelProvider;
  logicalModelId: string;
  providerModelId?: string;
  serviceTier?: ServiceTier;
  at?: Date;
  pricingVersion?: string;
}): ModelPrice | undefined {
  const revision = input.providerModelId ??
    (input.pricingVersion === "dashscope-2026-11-29" && input.logicalModelId === "deepseek-flash"
      ? "deepseek-v4.1-flash-1017" : undefined);
  const period = pricingPeriodFor(input.providerId, input.at ?? new Date(), input.logicalModelId, revision);
  const tier = input.serviceTier ?? "standard";
  return (
    MODEL_PRICES.find(
      (price) =>
        price.providerId === input.providerId &&
        price.logicalModelId === input.logicalModelId &&
        price.serviceTier === tier &&
        price.period === period &&
        (!input.providerModelId || price.providerModelId === input.providerModelId) &&
        (!input.pricingVersion || price.pricingVersion === input.pricingVersion)
    ) ??
    MODEL_PRICES.find(
      (price) =>
        price.providerId === input.providerId &&
        price.logicalModelId === input.logicalModelId &&
        price.serviceTier === tier &&
        price.period === "flat" &&
        (!input.providerModelId || price.providerModelId === input.providerModelId)
    )
  );
}

export interface UsageForCost {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/**
 * CNY per million times token count equals micro-CNY:
 * 1,000,000 tokens × 6 CNY/M = 6 CNY = 6,000,000 micro-CNY.
 */
export function calculateCostMicros(
  price: ModelPrice,
  usage: UsageForCost
): number {
  return Math.round(
    usage.uncachedInputTokens * price.uncachedInputPerMillion +
      usage.cachedInputTokens * price.cachedInputPerMillion +
      usage.outputTokens * price.outputPerMillion
  );
}

export function estimateCostMicros(input: {
  providerId: ChatModelProvider;
  logicalModelId: string;
  providerModelId?: string;
  serviceTier?: ServiceTier;
  at?: Date;
  usage: UsageForCost;
}): { costMicros: number; price: ModelPrice } | null {
  const price = findModelPrice(input);
  if (!price) return null;
  return { costMicros: calculateCostMicros(price, input.usage), price };
}
