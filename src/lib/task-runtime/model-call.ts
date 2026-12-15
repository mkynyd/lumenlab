import { buildQwenResponsesBody, normalizeResponsesStream, ResponsesStreamAccumulator } from "@/lib/agent/providers/responses/serialize";
import { streamResponses } from "@/lib/agent/providers/responses/transport";
import { getProviderApiKey } from "@/lib/data/provider-access";
import { resolveResponsesBaseUrl } from "@/lib/models/endpoints";
import { enforceModelBudget } from "@/lib/models/budget-service";
import { estimateCostMicros } from "@/lib/models/pricing";
import { calculateCredits } from "@/lib/tokens/credits";
import {
  checkQuotaForRequest,
  recordTokenUsage,
  releaseQuotaReservation,
  reserveQuota,
  settleQuotaReservation,
} from "@/lib/tokens/quota";
import { randomUUID } from "node:crypto";
import type { ToolExecutionContext } from "@/lib/agent/tool-executor";
import type { ServerFileAttachment } from "@/lib/chat/router";
import type { NodeExecutionContext } from "./engine";
import type { ResponsesRequestBody } from "@/lib/agent/providers/responses/types";

const reviewTextFormat: ResponsesRequestBody["text"] = {
  format: {
    type: "json_schema",
    json_schema: {
      name: "artifact_review",
      strict: true,
      schema: {
        type: "object",
        properties: { pass: { type: "boolean" }, issues: { type: "array", items: { type: "string" } } },
        required: ["pass", "issues"],
        additionalProperties: false,
      },
    },
  },
};

export async function callTaskModel(input: {
  ctx: Pick<ToolExecutionContext, "userId" | "projectId" | "agentExecutionId"> & { conversationId?: string };
  step: Pick<NodeExecutionContext, "binding" | "signal" | "budgetMicros"> & { runId?: string; node: { nodeKey: string } };
  system: string;
  prompt: string;
  maxOutputTokens: number;
  role: "sub_agent" | "verifier" | "vision";
  images?: ServerFileAttachment[];
  reviewFormat?: ResponsesRequestBody["text"];
}) {
  const { ctx, step, system, prompt, maxOutputTokens, role } = input;
  const binding = step.binding;
  if (binding.providerId !== "bailian") throw new Error("任务模型必须使用百炼");
  const at = new Date();
  const pricing = {
    providerId: binding.providerId,
    logicalModelId: binding.logicalModelId,
    providerModelId: binding.providerModelId,
    serviceTier: binding.serviceTier,
    at,
  };
  const inputTokenBound = Buffer.byteLength(system + prompt, "utf8") + 128 + (input.images?.length ?? 0) * 4096;
  const estimate = estimateCostMicros({
    ...pricing,
    usage: { uncachedInputTokens: inputTokenBound, cachedInputTokens: 0, outputTokens: maxOutputTokens },
  });
  if (!estimate || estimate.costMicros > step.budgetMicros) throw new Error("任务额度不足以发起模型请求");

  step.signal.throwIfAborted();
  const decision = await enforceModelBudget({ userId: ctx.userId, estimatedMicros: estimate.costMicros, now: at });
  if (decision?.allowed === false) throw new Error("模型预算不足");
  const quota = await checkQuotaForRequest(ctx.userId, calculateCredits(binding.logicalModelId, {
    inputCacheHitTokens: 0, inputCacheMissTokens: inputTokenBound, outputTokens: maxOutputTokens,
  }, { requestStartedAt: at }));
  if (!quota.allowed) throw new Error("账户可用积分不足");
  const runKey = `task:${step.runId ?? ctx.agentExecutionId ?? "run"}:${step.node.nodeKey}:${role}:${randomUUID()}`;
  const reservation = await reserveQuota({
    userId: ctx.userId,
    runKey,
    credits: calculateCredits(binding.logicalModelId, {
      inputCacheHitTokens: 0,
      inputCacheMissTokens: inputTokenBound,
      outputTokens: maxOutputTokens,
    }, { requestStartedAt: at }),
  });
  if (!reservation.allowed) throw new Error("账户可用积分不足");
  let reservationSettled = false;
  try {
    const response = await streamResponses({
    apiKey: await getProviderApiKey(ctx.userId, binding.providerId),
    baseUrl: resolveResponsesBaseUrl(binding.providerId),
    signal: step.signal,
    timeoutMs: 110_000,
    connectTimeoutMs: 35_000,
    networkRetryAttempts: 0,
    body: {
      ...buildQwenResponsesBody({
        model: binding.providerModelId,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt, attachments: input.images }],
        maxOutputTokens,
        thinkingEnabled: false,
        reasoningEffort: "low",
      }),
      ...(role === "verifier" ? { text: input.reviewFormat ?? reviewTextFormat } : {}),
    },
  });

  const accumulator = new ResponsesStreamAccumulator();
  let interrupted = false;
  try {
    for await (const event of normalizeResponsesStream(response, accumulator)) {
      if (event.type === "terminal") break;
    }
  } catch {
    interrupted = true;
  }
  const usage = accumulator.usage;
  const totalInput = usage?.prompt_tokens ?? inputTokenBound;
  const cached = Math.min(totalInput, usage?.prompt_cache_hit_tokens ?? 0);
  const output = usage?.completion_tokens ?? maxOutputTokens;
  await recordTokenUsage({
    userId: ctx.userId, conversationId: ctx.conversationId, projectId: ctx.projectId,
    agentExecutionId: ctx.agentExecutionId, taskRunId: step.runId, taskNodeId: step.node.nodeKey,
    provider: binding.providerId, model: binding.logicalModelId, providerModelId: binding.providerModelId,
    requestStartedAt: at, modelBinding: binding, callRole: role,
    inputCacheHitTokens: cached, inputCacheMissTokens: totalInput - cached, outputTokens: output,
    totalTokens: usage?.total_tokens ?? totalInput + output,
    reasoningTokens: usage?.reasoning_tokens,
    usageSource: usage ? "actual" : interrupted ? "partial" : "estimated",
    latencyMs: Date.now() - at.getTime(), providerRequestId: accumulator.terminal?.responseId,
  });
  const costMicros = estimateCostMicros({
    ...pricing,
    usage: { uncachedInputTokens: totalInput - cached, cachedInputTokens: cached, outputTokens: output },
  })?.costMicros ?? estimate.costMicros;
  if (reservation.reservationId) {
    await settleQuotaReservation(runKey);
    reservationSettled = true;
  }
  if (interrupted) throw new Error("百炼响应中断，任务未收到完整输出");
  const terminal = accumulator.terminal;
  return {
    costMicros, text: terminal?.status === "completed" ? accumulator.rawText.trim() : "",
    ...(terminal?.status === "incomplete" && terminal.reason === "max_output_tokens" && { outputLimited: true }),
  };
  } catch (error) {
    if (!reservationSettled && reservation.reservationId) {
      await releaseQuotaReservation(runKey).catch(() => {});
    }
    throw error;
  }
}
