import { getModelCatalogEntry } from "@/lib/chat/model-catalog";
import { MODEL_PRICES } from "@/lib/models/pricing";

/** A previous deployment is usable only for its exact provider, logical model and tier. */
export function isBailianRevision(model: string, wireId: string): boolean {
  const entry = getModelCatalogEntry(model);
  return !!entry?.enabled && entry.provider === "bailian" &&
    (entry.wireId === wireId || MODEL_PRICES.some(price =>
      price.providerId === "bailian" && price.logicalModelId === model &&
      price.providerModelId === wireId && price.serviceTier === "standard"));
}

export function hasPriorBailianRevision(model: string): boolean {
  const current = getModelCatalogEntry(model)?.wireId;
  return !!current && MODEL_PRICES.some(price =>
    price.providerId === "bailian" && price.logicalModelId === model &&
    price.providerModelId !== current && price.serviceTier === "standard");
}
