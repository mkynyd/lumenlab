import { runBackgroundRequest, type BackgroundScope } from "@/lib/models/background-usage";
import {
  buildDeepSeekResponsesBody,
  buildQwenResponsesBody,
  buildVolcengineResponsesBody,
  mapResponsesUsage,
} from "@/lib/agent/providers/responses/serialize";
import {
  postResponses,
  ResponsesHttpError,
  ResponsesStreamInterruptedError,
  ResponsesTimeoutError,
} from "@/lib/agent/providers/responses/transport";
import type {
  ResponsesOutputItem,
  ResponsesResponsePayload,
  ResponsesToolChoice,
} from "@/lib/agent/providers/responses/types";
import { sanitizeModelText } from "@/lib/agent/tool-call-parser";
import { DEFAULT_CHAT_MODEL, getModelCatalogEntry, type ReasoningEffortLevel } from "@/lib/chat/model-catalog";
import {
  resolveResponsesBaseUrl,
  type ResponsesProvider,
} from "@/lib/models/endpoints";

const ACTIVE_DEEPSEEK_MODEL = DEFAULT_CHAT_MODEL;

/**
 * One-shot calls follow the current catalog. Legacy ids use the active model.\n */
function resolveOneShotRoute(model: string): {
  provider: ResponsesProvider;
  wireModel: string;
} {
  const entry = getModelCatalogEntry(model);
  // 历史别名/未知 ID 先升级到当前活跃逻辑模型，供应商与密钥必须跟着升级后的
  // 模型走；否则会出现「百炼 key 打到 DeepSeek 域名」的错配。
  if (!entry?.enabled) {
    const active = mapDeepSeekModel(model);
    const activeEntry = getModelCatalogEntry(active);
    if (activeEntry?.enabled && activeEntry.provider !== "minimax") {
      return {
        provider: activeEntry.provider === "volcengine" ? "volcengine" : activeEntry.provider === "bailian" ? "bailian" : "deepseek",
        wireModel: activeEntry.wireId,
      };
    }
    return { provider: "deepseek", wireModel: active };
  }
  return {
    provider: entry.provider === "volcengine" ? "volcengine" : entry.provider === "bailian" ? "bailian" : "deepseek",
    wireModel: entry.wireId,
  };
}

function buildOneShotBody(
  provider: ResponsesProvider,
  input: Parameters<typeof buildDeepSeekResponsesBody>[0]
) {
  if (provider === "volcengine") return buildVolcengineResponsesBody(input);
  if (provider === "bailian") return buildQwenResponsesBody(input);
  return buildDeepSeekResponsesBody(input);
}

export type DeepSeekContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

export interface DeepSeekMessage {
  role: string;
  content: string | DeepSeekContentBlock[];
  reasoning_content?: string;
  /** Request-local media only. Durable attachment recovery remains gated until checkpoint v2. */
  attachments?: import("@/lib/chat/router").ServerFileAttachment[];
}

export interface DeepSeekRequest {
  model: string;
  messages: DeepSeekMessage[];
  thinking?: { type: "enabled" | "disabled" };
  reasoning_effort?: ReasoningEffortLevel;
  max_tokens?: number;
  tools?: Array<{ type?: string; name: string; description?: string; input_schema?: Record<string, unknown>; [key: string]: unknown }>;
  tool_choice?: { type: "auto" | "any" | "tool" | "none"; name?: string };
}

export interface DeepSeekUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
}

export interface ToolUseBlock {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export const DEEPSEEK_ERROR_MAP: Record<number, string> = {
  400: "DeepSeek 拒绝了当前消息（格式或长度不符合要求）。请尝试关闭深度后再发送。",
  401: "DeepSeek API Key 无效，请在设置中更新",
  402: "DeepSeek 账户余额不足，请前往平台充值",
  422: "参数错误，请检查模型设置",
  429: "DeepSeek 请求频率过高，请稍后重试",
  500: "DeepSeek 服务器异常，请稍后重试",
  503: "DeepSeek 服务繁忙，请稍后重试",
  529: "DeepSeek 服务过载，请稍后重试",
};

export class DeepSeekError extends Error {
  constructor(public status: number, message?: string) {
    super(message || DEEPSEEK_ERROR_MAP[status] || `DeepSeek API 错误 (${status})`);
    this.name = "DeepSeekError";
  }
}

export function mapDeepSeekModel(model: string): string {
  // Legacy aliases remain readable in stored conversations, but every new
  // one-shot request uses the sole active DeepSeek Responses model.
  return model === ACTIVE_DEEPSEEK_MODEL ? model : ACTIVE_DEEPSEEK_MODEL;
}

function toDeepSeekError(error: unknown): DeepSeekError {
  if (error instanceof DeepSeekError) return error;
  if (error instanceof ResponsesHttpError) {
    const fallback =
      DEEPSEEK_ERROR_MAP[error.status] || `DeepSeek API 错误 (${error.status})`;
    const upstreamMessage = error.body.trim();
    return new DeepSeekError(
      error.status,
      upstreamMessage && !fallback.includes(upstreamMessage)
        ? `${fallback}（${upstreamMessage.slice(0, 500)}）`
        : fallback
    );
  }
  if (error instanceof ResponsesTimeoutError) {
    return new DeepSeekError(0, "请求超时，请重试");
  }
  if (error instanceof ResponsesStreamInterruptedError) {
    return new DeepSeekError(0, "无法连接 DeepSeek API，请检查网络");
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new DeepSeekError(0, "请求超时，请重试");
  }
  return new DeepSeekError(0, "无法连接 DeepSeek API，请检查网络");
}

function responseText(response: ResponsesResponsePayload): string {
  if (typeof response.output_text === "string" && response.output_text.trim()) {
    return response.output_text.trim();
  }
  return (response.output ?? [])
    .filter((item) => item.type === "message" || item.role === "assistant")
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

function responseReasoning(response: ResponsesResponsePayload): string {
  return (response.output ?? [])
    .filter((item) => item.type === "reasoning")
    .flatMap((item) => [...(item.content ?? []), ...(item.summary ?? [])])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

function responseRefusal(response: ResponsesResponsePayload): string | null {
  for (const item of response.output ?? []) {
    for (const part of item.content ?? []) {
      if (part.type !== "refusal") continue;
      const refusal = (part as { refusal?: unknown }).refusal;
      return typeof refusal === "string" && refusal.trim()
        ? refusal.trim()
        : "DeepSeek 拒绝了当前请求";
    }
  }
  return null;
}

function requireCompletedResponse(response: ResponsesResponsePayload): string {
  const refusal = responseRefusal(response);
  if (refusal) throw new DeepSeekError(400, refusal);
  if (response.status !== "completed") {
    const reason =
      response.error?.message || response.incomplete_details?.reason || response.status;
    throw new DeepSeekError(
      502,
      `DeepSeek Responses 未正常完成${reason ? `（${reason}）` : ""}`
    );
  }
  const text = responseText(response);
  if (!text) {
    throw new DeepSeekError(502, "DeepSeek Responses 返回了空正文");
  }
  return text;
}

function responsesToolChoice(
  choice: DeepSeekRequest["tool_choice"]
): ResponsesToolChoice | undefined {
  if (!choice) return undefined;
  if (choice.type === "any") return "required";
  if (choice.type === "tool") {
    return choice.name ? { type: "function", name: choice.name } : "auto";
  }
  return choice.type;
}

async function postOneShotResponse(
  apiKey: string,
  route: ReturnType<typeof resolveOneShotRoute>,
  input: Parameters<typeof buildDeepSeekResponsesBody>[0],
  scope: BackgroundScope,
  logicalModel: string
) {
  return runBackgroundRequest({
    ...scope, model: getModelCatalogEntry(logicalModel)?.enabled ? logicalModel : ACTIVE_DEEPSEEK_MODEL,
    provider: route.provider, providerModelId: route.wireModel, callRole: "auxiliary",
  }, () => postResponses({
    baseUrl: resolveResponsesBaseUrl(route.provider),
    apiKey,
    body: buildOneShotBody(route.provider, { ...input, model: route.wireModel }),
    timeoutMs: 120_000,
  }), response => ({
      requestId: response.id, input: response.usage?.input_tokens,
      cached: response.usage?.input_tokens_details?.cached_tokens, output: response.usage?.output_tokens,
      reasoning: response.usage?.output_tokens_details?.reasoning_tokens, total: response.usage?.total_tokens,
      status: response.status === "completed" ? "completed" : response.status === "incomplete" ? "incomplete" : "failed",
    }));
}

export async function createTextMessage(
  apiKey: string,
  options: {
    model?: string;
    usageScope: BackgroundScope;
    system: string;
    prompt: string;
    maxTokens?: number;
    temperature?: number;
    thinking?: { type: "enabled" | "disabled" | "adaptive"; [key: string]: unknown };
  }
): Promise<string> {
  try {
    const thinkingType = (options.thinking as { type?: string } | undefined)?.type;
    const model = options.model || ACTIVE_DEEPSEEK_MODEL;
    const route = resolveOneShotRoute(model);
    const response = await postOneShotResponse(apiKey, route, {
      model: route.wireModel,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.prompt },
      ],
      thinkingEnabled:
        thinkingType === "enabled" || thinkingType === "adaptive",
      reasoningEffort: "high",
      maxOutputTokens: options.maxTokens || 4096,
      temperature: options.temperature ?? 0.3,
    }, options.usageScope, model);
    return requireCompletedResponse(response);
  } catch (error) {
    throw toDeepSeekError(error);
  }
}

/**
 * Non-streaming chat completion with full message history.
 * Used by the Agent Orchestrator continuation loop to consume tool decisions
 * server-side before streaming the final answer to the client.
 */
export async function completeChat(
  apiKey: string,
  params: DeepSeekRequest & { usageScope: BackgroundScope }
): Promise<{
  content: string;
  reasoningContent?: string;
  usage: DeepSeekUsage | null;
  rawContentBlocks?: unknown[];
}> {
  try {
    const route = resolveOneShotRoute(params.model);
    const response = await postOneShotResponse(apiKey, route, {
      model: route.wireModel,
      messages: params.messages,
      thinkingEnabled: params.thinking?.type === "enabled",
      reasoningEffort: params.reasoning_effort ?? "high",
      maxOutputTokens: params.max_tokens || 4096,
      tools: params.tools,
      toolChoice: responsesToolChoice(params.tool_choice),
    }, params.usageScope, params.model);
    const content = sanitizeModelText(requireCompletedResponse(response));
    const reasoningContent = sanitizeModelText(responseReasoning(response));
    const usage = response.usage ? mapResponsesUsage(response.usage) : null;

    return {
      content,
      ...(reasoningContent ? { reasoningContent } : {}),
      usage,
      rawContentBlocks: (response.output ?? []) as ResponsesOutputItem[],
    };
  } catch (error) {
    throw toDeepSeekError(error);
  }
}
