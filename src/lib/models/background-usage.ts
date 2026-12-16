import { prisma } from "@/lib/db";
import { buildModelUsageLedgerRecord } from "./usage-ledger";

export interface BackgroundScope {
  userId: string;
  projectId?: string;
  conversationId?: string;
}

type Usage = {
  input?: number; cached?: number; output?: number; reasoning?: number; total?: number;
  requestId?: string; status?: "failed" | "incomplete" | "completed";
};

function tokens(count?: number) {
  return Number.isSafeInteger(count) && count! >= 0 ? count! : 0;
}

/** Observe background work without changing the student's credit plan. Never
 * persist prompts, credentials, file contents or provider error bodies. */
export async function runBackgroundRequest<T>(
  scope: BackgroundScope & { model: string; providerModelId: string; provider: string; callRole: "auxiliary" | "embedding" },
  request: () => Promise<T>, readUsage: (response: T) => Usage,
): Promise<T> {
  const at = new Date();
  let usage: Usage = { status: "failed" };
  try {
    const response = await request();
    usage = readUsage(response);
    return response;
  } finally {
    const input = tokens(usage.input);
    const output = tokens(usage.output);
    const cached = Math.min(input, tokens(usage.cached));
    const total = tokens(usage.total) || input + output;
    const record = buildModelUsageLedgerRecord({
      ...scope, at, latencyMs: Date.now() - at.getTime(), providerRequestId: usage.requestId,
      uncachedInputTokens: input - cached, cachedInputTokens: cached, outputTokens: output,
      reasoningTokens: tokens(usage.reasoning), totalTokens: total,
      usageSource: total > 0 ? "actual" : "unknown",
    });
    await prisma.modelUsageRecord.create({
      data: {
        ...record, status: usage.status ?? "completed",
        costMicros: total > 0 && input + output === total ? record.costMicros : null,
      },
    });
  }
}
