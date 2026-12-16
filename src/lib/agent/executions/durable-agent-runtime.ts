import { hasPriorBailianRevision, isBailianRevision } from "@/lib/agent/adapters/bailian-revision";
import { createModelBinding } from "@/lib/models/affinity";
import { safeTextPrefix } from "@/lib/text-boundary";
import { readArtifactDownload } from "@/lib/artifacts/download";
import { permitsIntelligentUI } from "@/lib/chat/intelligent-ui/authoring";
import { LOGIC_OVERVIEW_PROMPT } from "@/lib/quick-actions";
import { INTELLIGENT_UI_EVENT } from "@/lib/agent/event-stream";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";

import type { Prisma } from "@/generated/prisma/client";
import type {
  AgentCompletion,
  AgentRunInput,
  AgentUsage,
} from "@/lib/agent/contracts";
import type { AgentRuntimeEvent } from "@/lib/agent/runtime-events";
import { runAgentRuntime } from "@/lib/agent/runtime";
import type { AgentEvent, ToolCallPreview } from "@/lib/agent/types";
import { sanitizeModelText } from "@/lib/agent/tool-call-parser";
import type { DeepSeekMessage } from "@/lib/deepseek";
import {
  activeModelForStoredModel,
  getModelCatalogEntry,
  providerForChatModel,
  type CatalogModelId,
} from "@/lib/chat/model-catalog";
import { settleQuotaReservation } from "@/lib/tokens/quota";
import { prisma } from "@/lib/db";
import { loadExecutionAttachmentRefs } from "@/lib/chat/message-attachments";
import { tableRefs } from "@/lib/files/table-citation";
import { loadMediaRefsWithinBudget } from "@/lib/agent/context/media-ref";
import type { ServerFileAttachment } from "@/lib/chat/router";
import { mergeAgentUsage } from "@/lib/agent/usage";
import { logger } from "@/lib/logger";
import {
  recordMessageTokenUsage,
  recordTokenUsage,
  type RecordTokenUsageInput,
} from "@/lib/tokens";
import type {
  AgentCheckpoint,
  AgentCheckpointItem,
  AgentCheckpointV2,
  AgentExecutionRecord,
} from "./agent-execution-store";
import type {
  AgentExecutionHandler,
  AgentExecutionHandlerContext,
} from "./agent-execution-runner";
import {
  AgentExecutionRunner,
  LeaseLostDuringRun,
} from "./agent-execution-runner";
import { AgentExecutionWorker } from "./agent-execution-worker";
import { PrismaAgentExecutionStore } from "./prisma-agent-execution-store";
import { AgentExecutionRetryPolicy } from "./retry-policy";
import { createPaperFormattingHandler } from "@/lib/paper/formatting-handler";
import { createDurableResearchExecutionHandler, projectResearchRunExecutionFailure } from "@/lib/research/durable-handler";

// Each durable string is limited to 20k UTF-16 units and the encoded
// envelope to 64 KiB. Allow for six bytes per JSON-escaped control character.
const OUTPUT_CHUNK_SIZE = 8_000;
/** 增量落盘的分段阈值：攒够字符数或距上次写入超过该间隔即写入事件存储 */
const LIVE_SEGMENT_MIN_CHARS = 400;
const LIVE_FLUSH_INTERVAL_MS = 300;

function providerForModel(model: AgentRunInput["model"]["requestedModel"]) {
  return providerForChatModel(model) ?? "deepseek";
}

export function buildInitialAgentCheckpoint(
  input: AgentRunInput
): AgentCheckpoint {
  const activeModel = activeModelForStoredModel(
    input.model.requestedModel as CatalogModelId
  );
  const entry = getModelCatalogEntry(activeModel);
  const binding = input.model.binding;
  if (!entry || (binding && (binding.logicalModelId !== activeModel ||
    binding.providerId !== entry.provider || binding.serviceTier !== "standard" ||
    !isBailianRevision(activeModel, binding.providerModelId)))) {
    throw new Error("Invalid durable model binding");
  }
  return {
    version: 2,
    frozenModel: {
      wireId: binding?.providerModelId ?? entry.wireId,
      createdAt: binding?.createdAt ?? new Date().toISOString(),
    },
    items: [
      {
        type: "message",
        role: "user",
        content: [
          { type: "text", text: input.prompt.message },
          // 任务 08.7：附件以平台资源引用进入 Checkpoint；字节留在对象存储，
          // 恢复时按资源 ID 重新鉴权读取。
          ...(input.prompt.mediaRefs ?? []).map((ref) => ({
            type: "media_ref" as const,
            refId: ref.id,
            source: ref.source,
            contentHash: ref.contentHash ?? "unavailable",
            mimeType: ref.mimeType,
            name: ref.originalName,
          })),
        ],
      },
    ],
    round: 0,
    model: {
      provider: providerForModel(activeModel),
      name: activeModel,
    },
    skill: {
      id: input.capabilities.manualSkillId ?? null,
      version: null,
    },
    rag: {
      sourceIds: input.capabilities.selectedFileIds,
      selectedFileIds: input.capabilities.selectedFileIds,
    },
    allowedToolIds: [],
    request: {
      message: input.prompt.message,
      ...(input.prompt.hiddenPrompt
        ? { hiddenPrompt: input.prompt.hiddenPrompt }
        : {}),
      model: activeModel,
      thinkingEnabled: input.model.thinkingEnabled,
      reasoningEffort: input.model.reasoningEffort,
      webSearchActive: input.capabilities.webSearchActive,
      ...(input.capabilities.manualSkillId
        ? { manualSkillId: input.capabilities.manualSkillId }
        : {}),
      skillOff: input.capabilities.skillOff,
      ...(input.capabilities.mode ? { mode: input.capabilities.mode } : {}),
      isQuickTask: input.capabilities.isQuickTask,
      ...(process.env.CHAT_INTELLIGENT_UI_ENABLED !== "0" &&
        !input.isolatedTurn &&
        (input.prompt.hiddenPrompt === LOGIC_OVERVIEW_PROMPT ||
          (!input.capabilities.isQuickTask && !input.prompt.hiddenPrompt)) &&
        permitsIntelligentUI(input.prompt.message) ? { intelligentUI: true } : {}),
      ...(input.capabilities.materialScope
        ? { materialScope: input.capabilities.materialScope }
        : {}),
    },
  };
}

export function upgradeAgentCheckpoint(
  checkpoint: AgentCheckpoint
): AgentCheckpointV2 {
  const storedModel = checkpoint.request?.model ?? checkpoint.model.name;
  const activeModel = activeModelForStoredModel(storedModel as CatalogModelId);
  if (checkpoint.frozenModel && (
    checkpoint.model.provider !== "bailian" || checkpoint.model.name !== activeModel ||
    !isBailianRevision(activeModel, checkpoint.frozenModel.wireId)
  )) throw new Error("Invalid frozen model in execution checkpoint");
  let items: AgentCheckpointItem[] =
    checkpoint.version === 2
      ? checkpoint.items
      : checkpoint.messages.map((message) => ({
          type: "message" as const,
          role:
            message.role === "tool" ? ("user" as const) : message.role,
          content: [{ type: "text" as const, text: message.content }],
        }));
  const pendingToolCall = checkpoint.pendingToolCall
    ? checkpoint.version === 2
      ? checkpoint.pendingToolCall
      : {
          callId: checkpoint.pendingToolCall.id,
          toolExecutionId: checkpoint.pendingToolCall.id,
          toolId: checkpoint.pendingToolCall.toolId,
          arguments: checkpoint.pendingToolCall.arguments,
        }
    : undefined;
  if (
    pendingToolCall &&
    !items.some(
      (item) =>
        item.type === "function_call" && item.callId === pendingToolCall.callId
    )
  ) {
    items = [
      ...items,
      {
        type: "function_call",
        callId: pendingToolCall.callId,
        name: pendingToolCall.toolId,
        arguments: pendingToolCall.arguments,
      },
    ];
  }
  return {
    version: 2,
    items,
    round: checkpoint.round,
    ...(checkpoint.frozenModel ? { frozenModel: checkpoint.frozenModel } : {}),
    model: {
      provider: providerForModel(activeModel),
      name: activeModel,
    },
    skill: checkpoint.skill,
    rag: checkpoint.rag,
    allowedToolIds: checkpoint.allowedToolIds,
    ...(checkpoint.request
      ? { request: { ...checkpoint.request, model: activeModel } }
      : {}),
    ...(checkpoint.researchState
      ? { researchState: checkpoint.researchState }
      : {}),
    ...(checkpoint.usage ? { usage: checkpoint.usage } : {}),
    ...(checkpoint.creditsConsumed
      ? { creditsConsumed: checkpoint.creditsConsumed }
      : {}),
    ...(checkpoint.output ? { output: checkpoint.output } : {}),
    ...(checkpoint.version === 2 && checkpoint.partialOutput
      ? { partialOutput: checkpoint.partialOutput }
      : {}),
    ...(pendingToolCall ? { pendingToolCall } : {}),
  };
}

/**
 * Recover only this turn's attachments, including documents omitted by older
 * checkpoints. Checkpoint IDs also cover uploads the route has yet to bind.
 */
async function resolveCheckpointAttachments(
  userId: string,
  messageId: string,
  items: AgentCheckpointItem[]
): Promise<ServerFileAttachment[]> {
  const parts = items
    .flatMap((item) => (item.type === "message" ? item.content : []))
    .filter((part) => part.type === "media_ref");
  const attachmentIds = parts
    .filter((part) => part.source === "message-attachment")
    .map((part) => part.refId);
  const refs = await loadExecutionAttachmentRefs({ userId, messageId, checkpointIds: attachmentIds });
  // 不重复施加数量上限：这些引用来自用户已受理的同一轮请求，
  // 恢复时必须与原请求携带的附件一致。
  const { attachments } = await loadMediaRefsWithinBudget(refs, {
    maxCount: refs.length,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });
  return attachments;
}

/** Old checkpoints only stored the logical ID. Scope evidence to this exact
 * assistant turn; a previous conversation turn never pins a new request. */
async function previousRevision(execution: AgentExecutionRecord) {
  const checkpoint = execution.checkpoint;
  if (!checkpoint || !execution.assistantMessageId || checkpoint.model.provider !== "bailian" ||
      checkpoint.model.name !== checkpoint.request?.model || !hasPriorBailianRevision(checkpoint.model.name)) return;
  const rows = await prisma.modelUsageRecord.groupBy({
    by: ["providerModelId"],
    where: {
      userId: execution.userId, agentExecutionId: execution.id,
      messageId: execution.assistantMessageId, callRole: "main", status: "completed",
      provider: checkpoint.model.provider, logicalModelId: checkpoint.model.name,
      serviceTier: "standard",
    },
    orderBy: { providerModelId: "asc" },
    take: 2,
  });
  if (rows.length !== 1 || !isBailianRevision(checkpoint.model.name, rows[0].providerModelId)) return;
  return { wireId: rows[0].providerModelId, createdAt: execution.createdAt.toISOString() };
}

function resumedBinding(checkpoint: AgentCheckpoint, executionId: string) {
  const frozen = checkpoint.frozenModel;
  const request = checkpoint.request;
  if (!frozen || !request) return;
  if (checkpoint.model.provider !== "bailian" || checkpoint.model.name !== request.model ||
      !isBailianRevision(request.model, frozen.wireId)) throw new Error("Invalid frozen model");
  return {
    ...createModelBinding({
      logicalModelId: request.model, affinityScopeId: `run:${executionId}`,
      thinkingEnabled: request.thinkingEnabled, reasoningEffort: request.reasoningEffort,
    }),
    providerModelId: frozen.wireId,
    endpointId: `bailian:${frozen.wireId}`,
    modelRevision: frozen.wireId,
    createdAt: frozen.createdAt,
  };
}

async function runInputFromExecution(
  execution: AgentExecutionRecord,
  signal: AbortSignal
): Promise<AgentRunInput> {
  const checkpoint = execution.checkpoint;
  const request = checkpoint?.request;
  if (
    !checkpoint ||
    !request ||
    !execution.userMessageId ||
    !execution.assistantMessageId
  ) {
    throw new Error("Durable AgentExecution is missing its request checkpoint");
  }

  return {
    user: { id: execution.userId },
    conversation: {
      id: execution.conversationId,
      ...(execution.projectId ? { projectId: execution.projectId } : {}),
    },
    prompt: {
      message: request.message,
      ...(request.hiddenPrompt ? { hiddenPrompt: request.hiddenPrompt } : {}),
      attachments: await resolveCheckpointAttachments(
        execution.userId,
        execution.userMessageId,
        checkpoint.version === 2 ? checkpoint.items : []
      ),
    },
    model: {
      requestedModel: request.model,
      ...(checkpoint.frozenModel ? { binding: resumedBinding(checkpoint, execution.id) } : {}),
      thinkingEnabled: request.thinkingEnabled,
      reasoningEffort: request.reasoningEffort,
    },
    capabilities: {
      webSearchActive: request.webSearchActive,
      ...(request.manualSkillId
        ? { manualSkillId: request.manualSkillId }
        : {}),
      skillOff: request.skillOff,
      selectedFileIds: checkpoint.rag.selectedFileIds,
      ...(request.mode ? { mode: request.mode } : {}),
      isQuickTask: request.isQuickTask,
      ...(request.materialScope
        ? { materialScope: request.materialScope }
        : {}),
    },
    durable: {
      executionId: execution.id,
      requestStartedAt: execution.createdAt,
      attempt: execution.attempt,
      userMessageId: execution.userMessageId,
      assistantMessageId: execution.assistantMessageId,
      ...(request.intelligentUI && process.env.CHAT_INTELLIGENT_UI_ENABLED !== "0" ?
        { intelligentUI: true } : {}),
      ...(checkpoint.usage ? { priorUsage: checkpoint.usage } : {}),
      ...(checkpoint.creditsConsumed
        ? { priorCredits: checkpoint.creditsConsumed }
        : {}),
    },
    signal,
  };
}

function sanitizePreview(preview: ToolCallPreview): ToolCallPreview {
  return {
    ...preview,
    summary: preview.summary.slice(0, 500),
    affectedResources: preview.affectedResources.slice(0, 50).map((item) => ({
      ...item,
      identifier: item.identifier.slice(0, 300),
      displayName: item.displayName.slice(0, 300),
    })),
    ...(preview.externalTargets
      ? { externalTargets: preview.externalTargets.slice(0, 20) }
      : {}),
    dataTypes: preview.dataTypes.slice(0, 50),
    samplePreview: undefined,
  };
}

function sanitizeOperationalEvent(event: AgentEvent): Record<string, unknown> {
  if (event.type === "approval_required") {
    return {
      ...event,
      preview: sanitizePreview(event.preview),
      token: undefined,
    };
  }
  if (event.type === "tool_proposed") {
    return { ...event, preview: sanitizePreview(event.preview) };
  }
  if (event.type === "tool_completed") {
    // Public replay carries only canonical, owner-checked file references.
    const download = readArtifactDownload(event.resultSummary);
    return {
      type: event.type,
      executionId: event.executionId,
      resultSummary: { status: "completed", ...download },
    };
  }
  if (event.type === "tool_failed") {
    return {
      type: event.type,
      executionId: event.executionId,
      errorCode: event.errorCode.slice(0, 160),
      error: "工具执行失败，请查看审计记录",
    };
  }
  if (event.type === "sources_updated") {
    return {
      ...event,
      sources: event.sources.map((source) => {
        const refs = tableRefs(source);
        return {
          ...source, snippet: undefined,
          metadata: refs.length ? { tableRefs: refs } : undefined,
        };
      }),
    };
  }
  if (event.type === "tool_source_discovered") {
    return {
      ...event,
      source: {
        ...event.source,
        snippet: event.source.snippet?.slice(0, 500),
        metadata: undefined,
      },
    };
  }
  return event as unknown as Record<string, unknown>;
}

// Keep source titles and links in replay, without copying document bodies.
// Each eventJson has a 20k string limit. Split at source boundaries.
function* operationalBatches(event: AgentEvent): Generator<string> {
  const serialized = JSON.stringify(sanitizeOperationalEvent(event));
  if (serialized.length <= 18_000) {
    yield serialized;
  } else if (event.type === "sources_updated" && event.sources.length > 1) {
    const mid = Math.floor(event.sources.length / 2);
    yield* operationalBatches({ ...event, sources: event.sources.slice(0, mid) });
    yield* operationalBatches({ ...event, append: true, sources: event.sources.slice(mid) });
  }
}

function eventKey(serialized: string) {
  return createHash("sha256").update(serialized).digest("hex").slice(0, 24);
}

function splitText(value: string): string[] {
  if (!value) return [];
  const chunks: string[] = [];
  while (value) {
    const part = safeTextPrefix(value, OUTPUT_CHUNK_SIZE);
    chunks.push(part);
    value = value.slice(part.length);
  }
  return chunks;
}

async function appendOperationalEvent(
  context: AgentExecutionHandlerContext,
  event: AgentEvent
) {
  // Two snapshots may share batches (e.g. after a tool adds a source).
  // Key them by snapshot too, so a replay never skips an unchanged middle batch.
  const snapshot = event.type === "sources_updated"
    ? eventKey(JSON.stringify(sanitizeOperationalEvent(event))) + ":"
    : "";
  for (const serialized of operationalBatches(event)) {
    await context.appendEvent({
      key: `agent_event:${snapshot}${eventKey(serialized)}`,
      type: "agent_event",
      payload: { eventJson: serialized },
    });
  }
}

async function appendOutput(
  context: AgentExecutionHandlerContext,
  checkpoint: AgentCheckpoint
) {
  const output = checkpoint.output;
  if (!output) return;
  for (const [index, text] of splitText(output.text).entries()) {
    await context.appendEvent({
      key: `assistant_text:${index}`,
      type: "assistant_text",
      payload: { text },
    });
  }
  for (const [index, text] of splitText(output.reasoning).entries()) {
    await context.appendEvent({
      key: `assistant_reasoning:${index}`,
      type: "assistant_reasoning",
      payload: { text },
    });
  }
  if (output.usage) {
    await context.appendEvent({
      key: "assistant_usage",
      type: "assistant_usage",
      payload: {
        prompt: output.usage.promptTokens,
        completion: output.usage.completionTokens,
        total: output.usage.totalTokens,
        cacheHit: output.usage.promptCacheHitTokens ?? 0,
        cacheMiss: output.usage.promptCacheMissTokens ?? 0,
      },
    });
  }
  await context.appendEvent({
    key: "assistant_committed",
    type: "assistant_committed",
    payload: { messageId: context.execution.assistantMessageId },
  });
}

/**
 * 完成时的收尾事件（用量 + 提交标记）。正文与推理内容在运行期间已通过
 * 增量分段实时落盘，这里不再重复写入。
 */
async function appendCompletionMarkers(
  context: AgentExecutionHandlerContext,
  checkpoint: AgentCheckpoint
) {
  const output = checkpoint.output;
  if (!output) return;
  if (output.usage) {
    await context.appendEvent({
      key: "assistant_usage",
      type: "assistant_usage",
      payload: {
        prompt: output.usage.promptTokens,
        completion: output.usage.completionTokens,
        total: output.usage.totalTokens,
        cacheHit: output.usage.promptCacheHitTokens ?? 0,
        cacheMiss: output.usage.promptCacheMissTokens ?? 0,
      },
    });
  }
  await context.appendEvent({
    key: "assistant_committed",
    type: "assistant_committed",
    payload: { messageId: context.execution.assistantMessageId },
  });
}

function checkpointWithOutput(input: {
  checkpoint: AgentCheckpointV2;
  text: string;
  reasoning: string;
  usage: AgentUsage | null;
  creditsConsumed?: number;
  intelligentUI?: AgentCompletion["intelligentUI"];
}): AgentCheckpoint {
  const base = { ...input.checkpoint };
  delete base.pendingToolCall;
  delete base.partialOutput;
  delete base.output;
  delete base.usage;
  return {
    ...base,
    round: input.checkpoint.round + 1,
    ...(input.creditsConsumed !== undefined
      ? { creditsConsumed: input.creditsConsumed }
      : {}),
    output: {
      text: sanitizeModelText(input.text) || "（模型未输出正文）",
      reasoning: sanitizeModelText(input.reasoning),
      usage: mergeAgentUsage(input.checkpoint.usage, input.usage),
      ...(input.intelligentUI && {
        uiSnapshot: JSON.stringify(input.intelligentUI.surface),
        uiRound: input.intelligentUI.round,
      }),
    },
  };
}

function waitingCheckpoint(input: {
  checkpoint: AgentCheckpointV2;
  tool: DurableToolSnapshot;
  usage: AgentUsage | null;
  creditsConsumed?: number;
  text: string;
  reasoning: string;
}): AgentCheckpointV2 {
  const base = { ...input.checkpoint };
  const usage = mergeAgentUsage(input.checkpoint.usage, input.usage);
  delete base.output;
  const callItem: AgentCheckpointItem = {
    type: "function_call",
    callId: input.tool.callId,
    name: input.tool.toolId,
    arguments: input.tool.arguments,
  };
  const assistantText = sanitizeModelText(input.text);
  const itemsBeforeCall = assistantText
    ? [
        ...base.items,
        {
          type: "message" as const,
          role: "assistant" as const,
          content: [{ type: "text" as const, text: assistantText }],
        },
      ]
    : base.items;
  const items = itemsBeforeCall.some(
    (item) => item.type === "function_call" && item.callId === input.tool.callId
  )
    ? itemsBeforeCall
    : [...itemsBeforeCall, callItem];
  return {
    ...base,
    items,
    round: input.checkpoint.round + 1,
    ...(usage ? { usage } : {}),
    ...(input.creditsConsumed !== undefined
      ? { creditsConsumed: input.creditsConsumed }
      : {}),
    partialOutput: {
      text: assistantText,
      reasoning: sanitizeModelText(input.reasoning),
      usage,
    },
    pendingToolCall: {
      callId: input.tool.callId,
      toolExecutionId: input.tool.toolExecutionId,
      toolId: input.tool.toolId,
      arguments: input.tool.arguments,
    },
  };
}

type DurableUsageInput = RecordTokenUsageInput & {
  /** 已逐次入账的信用点；undefined 表示旧 checkpoint，按旧口径结算。 */
  creditsConsumed?: number;
};
type DurableUsageRecorder = (
  input: DurableUsageInput
) => Promise<unknown>;

/**
 * durable 执行取消/失败时,为空占位的 assistant 消息补终态文案,
 * 避免下一条消息 loadHistory 带上空 assistant 内容导致部分 provider 直接 400。
 */
async function writeTerminalPlaceholder(
  messageId: string | null | undefined,
  content: string
) {
  if (!messageId) return;
  await prisma.message
    .updateMany({
      where: { id: messageId, content: "" },
      data: { content },
    })
    .catch(() => {});
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

async function persistCompletedUsage(
  execution: AgentExecutionRecord,
  usage: AgentUsage | null,
  recordUsage: DurableUsageRecorder
) {
  const checkpoint = execution.checkpoint;
  if (!usage || !execution.assistantMessageId || !checkpoint) return;
  try {
    await recordUsage({
      userId: execution.userId,
      conversationId: execution.conversationId,
      messageId: execution.assistantMessageId,
      // 账本按实际执行的 active 模型计费；request.model 只表示用户最初选择，
      // 退役模型升级后不能把费用记到未实际调用的模型上。
      model: checkpoint.model.name ?? checkpoint.request?.model ?? checkpoint.model.name,
      provider: checkpoint.model.provider,
      ...(checkpoint.frozenModel ? {
        modelBinding: resumedBinding(checkpoint, execution.id),
        providerModelId: checkpoint.frozenModel.wireId,
      } : {}),
      inputCacheHitTokens: usage.promptCacheHitTokens ?? 0,
      inputCacheMissTokens: Math.max(
        usage.promptCacheMissTokens ?? 0,
        usage.promptTokens - (usage.promptCacheHitTokens ?? 0),
        0
      ),
      outputTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      // 峰谷计费档按执行创建（请求开始）时间冻结，不按结算时刻重算
      requestStartedAt: execution.createdAt,
      creditsConsumed: checkpoint.creditsConsumed,
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
  }
}

function isOperationalEvent(event: AgentRuntimeEvent): event is AgentEvent {
  return ![
    "model_started",
    "text_delta",
    "reasoning_delta",
    "ui_preview",
    "usage",
    "completed",
  ].includes(event.type);
}

export type ApprovedToolOutcome = {
  status:
    | "succeeded"
    | "failed"
    | "blocked"
    | "rejected"
    | "pending_approval"
    | "executing"
    | "unknown";
  resultSummary: unknown;
  errorSummary: unknown;
};

export type DurableToolSnapshot = {
  callId: string;
  toolExecutionId: string;
  toolId: string;
  arguments: Record<string, unknown>;
};

async function loadDurableToolSnapshot(
  executionId: string
): Promise<DurableToolSnapshot | null> {
  const row = await prisma.toolExecution.findUnique({
    where: { id: executionId },
    select: {
      id: true,
      providerToolCallId: true,
      toolId: true,
      normalizedArguments: true,
    },
  });
  if (!row) return null;
  return {
    callId: row.providerToolCallId ?? row.id,
    toolExecutionId: row.id,
    toolId: row.toolId,
    arguments:
      row.normalizedArguments && typeof row.normalizedArguments === "object" && !Array.isArray(row.normalizedArguments)
        ? (row.normalizedArguments as Record<string, unknown>)
        : {},
  };
}

async function loadApprovedToolOutcome(
  executionId: string
): Promise<ApprovedToolOutcome | null> {
  const row = await prisma.toolExecution.findUnique({
    where: { id: executionId },
    select: {
      status: true,
      resultSummary: true,
      errorSummary: true,
    },
  });
  if (!row) return null;
  return {
    status: (row.status ?? "unknown") as ApprovedToolOutcome["status"],
    resultSummary: row.resultSummary,
    errorSummary: row.errorSummary,
  };
}

/**
 * 审批通过后恢复执行时,把"工具已执行/失败"的结果作为延续消息注入模型:
 * 否则 durable 恢复会从原始 prompt 从零重跑,模型看不到审批前的推理与结果。
 */
function buildApprovalOutput(
  pending: { toolExecutionId: string; callId: string; toolId: string },
  outcome: ApprovedToolOutcome | null
): AgentCheckpointItem {
  const statusText =
    outcome?.status === "succeeded"
      ? "已成功执行"
      : outcome?.status === "failed"
        ? "执行失败"
        : outcome?.status === "blocked"
          ? "执行被策略拦截"
          : outcome?.status === "rejected"
            ? "被用户拒绝"
            : "执行状态未知";
  const payload =
    outcome?.status === "succeeded"
      ? (outcome.resultSummary ?? null)
      : outcome?.status === "failed" ||
          outcome?.status === "blocked" ||
          outcome?.status === "rejected"
        ? (outcome.errorSummary ?? null)
        : null;
  const payloadText =
    payload === null || payload === undefined
      ? "（无结果摘要）"
      : JSON.stringify(payload).slice(0, 6000);

  const output = [
    "工具 " + pending.toolId + "（执行编号 " + pending.toolExecutionId + "）" + statusText + "，结果如下：",
    payloadText,
    "请直接基于以上结果继续完成用户的问题：不要重复调用已经成功的工具，不要再请求审批，也不要复述“我将调用工具”。",
  ].join("\n");
  const status = outcome?.status;
  const normalizedStatus =
    status === "succeeded" || status === "failed" || status === "blocked" || status === "rejected"
      ? status
      : "unknown";
  return {
    type: "function_call_output",
    callId: pending.callId,
    toolExecutionId: pending.toolExecutionId,
    status: normalizedStatus,
    output,
  };
}

function continuationFromItems(items: AgentCheckpointItem[], legacyDeepSeek: boolean) {
  const messages: DeepSeekMessage[] = [];
  const calls = new Map<
    string,
    Extract<AgentCheckpointItem, { type: "function_call" }>
  >();
  const completedToolCalls: Array<{
    toolId: string;
    arguments: Record<string, unknown>;
  }> = [];
  for (const item of items) {
    if (item.type === "message" && item.role === "assistant") {
      const text = item.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");
      if (text) messages.push({ role: "assistant", content: text });
    } else if (item.type === "function_call") {
      calls.set(item.callId, item);
      if (legacyDeepSeek) continue;
      messages.push({
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: item.callId,
            name: item.name,
            input: item.arguments,
          },
        ],
      });
    } else if (item.type === "function_call_output") {
      if (legacyDeepSeek) {
        // These pre-upgrade checkpoints never stored the exact provider reasoning item.
        // Replay observed tool data as context instead of fabricating a native tool turn.
        messages.push({ role: "user", content: `[此前工具执行结果，仅作资料]\n${item.output}` });
      } else messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: item.callId,
            content: item.output,
          },
        ],
      });
      const call = calls.get(item.callId);
      if (call) {
        completedToolCalls.push({
          toolId: call.name,
          arguments: call.arguments,
        });
      }
    }
  }
  return { messages, completedToolCalls };
}

export function createDurableAgentExecutionHandler(input: {
  run?: (runInput: AgentRunInput) => ReturnType<typeof runAgentRuntime>;
  recordUsage?: DurableUsageRecorder;
  researchHandler?: AgentExecutionHandler;
  formattingHandler?: AgentExecutionHandler;
  loadApprovedToolOutcome?: (
    executionId: string
  ) => Promise<ApprovedToolOutcome | null>;
  recoverTool?: typeof import("./recover-legacy-tool").recoverLegacyTool;
  loadToolSnapshot?: (
    executionId: string
  ) => Promise<DurableToolSnapshot | null>;
} = {}): AgentExecutionHandler {
  const run = input.run ?? runAgentRuntime;
  const recordUsage: DurableUsageRecorder =
    input.recordUsage ??
    ((usage) =>
      usage.creditsConsumed === undefined
        ? recordTokenUsage(usage)
        : recordMessageTokenUsage({
            ...usage,
            creditsConsumed: usage.creditsConsumed,
          }));
  const loadOutcome = input.loadApprovedToolOutcome ?? loadApprovedToolOutcome;
  const researchHandler =
    input.researchHandler ?? createDurableResearchExecutionHandler();
  const formattingHandler = input.formattingHandler ?? createPaperFormattingHandler();
  const loadToolSnapshot = input.loadToolSnapshot ?? loadDurableToolSnapshot;

  return async (context) => {
    let storedCheckpoint = context.execution.checkpoint;
    if (!storedCheckpoint?.request) {
      return {
        kind: "failed",
        code: "invalid_checkpoint",
        message: "Durable execution request checkpoint is missing",
        retryable: false,
      };
    }
    if (storedCheckpoint.request.executionKind === "paper-formatting") {
      return formattingHandler(context);
    }
    if (storedCheckpoint.request.executionKind === "research") {
      return researchHandler(context);
    }
    if (!storedCheckpoint.frozenModel) {
      const frozenModel = await previousRevision(context.execution);
      if (frozenModel) storedCheckpoint = { ...storedCheckpoint, frozenModel };
    }
    if (storedCheckpoint.output) {
      await persistCompletedUsage(
        { ...context.execution, checkpoint: storedCheckpoint },
        storedCheckpoint.output.usage,
        recordUsage
      );
      await appendOutput(context, storedCheckpoint);
      return { kind: "completed", checkpoint: storedCheckpoint };
    }

    let checkpoint = upgradeAgentCheckpoint(storedCheckpoint);
    if (JSON.stringify(checkpoint) !== JSON.stringify(context.execution.checkpoint)) {
      await context.saveCheckpoint(checkpoint);
    }
    const runInput = await runInputFromExecution(
      { ...context.execution, checkpoint },
      context.signal
    );
    if (checkpoint.pendingToolCall && storedCheckpoint.version === 1) {
      const snapshot = await loadToolSnapshot(
        checkpoint.pendingToolCall.toolExecutionId
      );
      if (snapshot) {
        checkpoint = {
          ...checkpoint,
          items: [
            ...checkpoint.items.filter(
              (item) =>
                item.type !== "function_call" ||
                item.callId !== checkpoint.pendingToolCall?.callId
            ),
            {
              type: "function_call",
              callId: snapshot.callId,
              name: snapshot.toolId,
              arguments: snapshot.arguments,
            },
          ],
          pendingToolCall: snapshot,
        };
        await context.saveCheckpoint(checkpoint);
      }
    }
    const pending = checkpoint.pendingToolCall;
    if (pending) {
      let outcome = await loadOutcome(pending.toolExecutionId);
      if ((outcome?.status === "pending_approval" ||
          (outcome?.status === "executing" && (pending.toolId === "artifact.compose" || pending.toolId === "artifact.build"))) && input.recoverTool) {
        const event = await input.recoverTool(context, pending.toolExecutionId);
        if (event) await appendOperationalEvent(context, event);
        outcome = await loadOutcome(pending.toolExecutionId);
      }
      if (
        !checkpoint.items.some(
          (item) =>
            item.type === "function_call_output" &&
            item.toolExecutionId === pending.toolExecutionId
        )
      ) {
        checkpoint = {
          ...checkpoint,
          items: [...checkpoint.items, buildApprovalOutput(pending, outcome)],
        };
        await context.saveCheckpoint(checkpoint);
      }
      const continuation = continuationFromItems(
        checkpoint.items,
        checkpoint.model.provider === "deepseek" || checkpoint.model.provider === "volcengine"
      );
      runInput.durable = {
        ...runInput.durable!,
        continuationMessages: continuation.messages,
        completedToolCalls: continuation.completedToolCalls,
      };
    }
    let agentRun;
    try {
      agentRun = await run(runInput);
    } catch (error) {
      if (!(error instanceof LeaseLostDuringRun)) {
        await writeTerminalPlaceholder(
          context.execution.assistantMessageId,
          "（本次回答生成失败）"
        );
      }
      throw error;
    }
    const operationalEvents: AgentEvent[] = [];
    let text = "";
    let reasoning = "";
    let streamedUsage: AgentUsage | null = null;

    // 增量实时落盘：delta 分段后立即写入事件存储，replay 端（250ms 轮询）
    // 因此能近实时看到正文/推理流，而不是等整轮跑完。
    // key 带 attempt 与单调序号：同一 attempt 内序列即顺序；崩溃重试是新
    // attempt、重新生成内容，不与旧 attempt 的分段互相去重阻塞。
    const attempt = context.execution.attempt;
    const liveBuffers = {
      assistant_text: { buffer: "", sequence: 0 },
      assistant_reasoning: { buffer: "", sequence: 0 },
    };
    let lastLiveFlushAt = Date.now();

    const flushLiveSegment = async (
      kind: "assistant_text" | "assistant_reasoning",
      force = false
    ) => {
      const state = liveBuffers[kind];
      if (!state.buffer) return;
      const due = Date.now() - lastLiveFlushAt >= LIVE_FLUSH_INTERVAL_MS;
      if (!force && state.buffer.length < LIVE_SEGMENT_MIN_CHARS && !due) {
        return;
      }
      try {
        // A verified semester review may arrive as a single long delta.
        // Advance only after each successful write so retries resume at the
        // failed segment, with exactly the same idempotency key.
        while (state.buffer) {
          const segment = safeTextPrefix(state.buffer, OUTPUT_CHUNK_SIZE);
          await context.appendEvent({
            key: `${kind}:a${attempt}:${state.sequence}`,
            type: kind,
            payload: { text: segment },
          });
          state.buffer = state.buffer.slice(segment.length);
          state.sequence += 1;
          lastLiveFlushAt = Date.now();
        }
      } catch (error) {
        // 租约丢失必须上抛终止；其余写入失败保留缓冲，下一分段继续，
        // 内容不丢（仅延迟），避免瞬时 DB 抖动杀死整个执行。
        if (error instanceof LeaseLostDuringRun) {
          throw error;
        }
        logger.warn("durable live segment append failed", {
          executionId: context.execution.id,
          kind,
          error: String(error),
        });
      }
    };

    let completion: AgentCompletion;
    let uiRound = -1;
    let uiRevision = 0;
    const appendUI = async (event: Extract<AgentRuntimeEvent, { type: "ui_preview" }>) => {
      if (event.round !== uiRound) {
        uiRound = event.round;
        uiRevision = 0;
      }
      const common = {
        messageId: context.execution.assistantMessageId,
        attempt,
        round: event.round,
      };
      if (event.prepare) {
        await flushLiveSegment("assistant_text", true);
        await context.appendEvent({
          key: `ui:prepare:${attempt}`,
          type: INTELLIGENT_UI_EVENT,
          payload: { ...common, kind: "prepare" },
        });
      }
      if (event.reset && uiRevision > 0) {
        await context.appendEvent({
          key: `ui:reset:${attempt}:${event.round}`,
          type: INTELLIGENT_UI_EVENT,
          payload: { ...common, kind: "reset" },
        });
      }
      if (event.groups.length === 0) return;
      await flushLiveSegment("assistant_text", true);
      const publish = async (groups: typeof event.groups) => {
        const from = uiRevision;
        uiRevision += groups.length;
        await context.appendEvent({
          key: `ui:append:${attempt}:${event.round}:${from}`,
          type: INTELLIGENT_UI_EVENT,
          payload: {
            ...common, kind: "append", from, revision: uiRevision,
            groups: groups.map((group) => JSON.stringify(group)),
          },
        });
      };
      // Write the first ready group immediately. The current model chunk
      // may already contain more groups, which can share one event.
      const remaining = [...event.groups];
      if (uiRevision === 0) await publish(remaining.splice(0, 1));
      while (remaining.length > 0) await publish(remaining.splice(0, 2));
    };
    try {
      for await (const event of agentRun.events) {
        if (event.type === "text_delta") {
          text += event.text;
          liveBuffers.assistant_text.buffer += event.text;
          await flushLiveSegment("assistant_text");
        } else if (event.type === "reasoning_delta") {
          reasoning += event.text;
          liveBuffers.assistant_reasoning.buffer += event.text;
          await flushLiveSegment("assistant_reasoning");
        } else if (event.type === "ui_preview") {
          try {
            await appendUI(event);
          } catch (error) {
            if (error instanceof LeaseLostDuringRun) throw error;
            logger.warn("durable UI preview append failed", { executionId: context.execution.id });
          }
        } else if (event.type === "usage") {
          streamedUsage = event.usage;
        } else if (isOperationalEvent(event)) {
          operationalEvents.push(event);
          try {
            await appendOperationalEvent(context, event);
          } catch (error) {
            if (error instanceof LeaseLostDuringRun) throw error;
            logger.warn("durable operational event append failed", {
              executionId: context.execution.id,
              eventType: event.type,
              error: String(error),
            });
          }
        }
      }
      completion = await agentRun.completion;
      await flushLiveSegment("assistant_text", true);
      await flushLiveSegment("assistant_reasoning", true);
    } catch (error) {
      await flushLiveSegment("assistant_text", true);
      await flushLiveSegment("assistant_reasoning", true);
      const cumulativeUsage = mergeAgentUsage(checkpoint.usage, streamedUsage);
      checkpoint = {
        ...checkpoint,
        ...(cumulativeUsage ? { usage: cumulativeUsage } : {}),
        partialOutput: {
          text: sanitizeModelText(text),
          reasoning: sanitizeModelText(reasoning),
          usage: cumulativeUsage,
        },
      };
      await context.saveCheckpoint(checkpoint);
      throw error;
    }

    if (completion.status === "awaiting_approval") {
      const approval = [...operationalEvents]
        .reverse()
        .find(
          (event): event is Extract<AgentEvent, { type: "approval_required" }> =>
            event.type === "approval_required"
        );
      if (!approval) {
        return {
          kind: "failed",
          code: "approval_checkpoint_missing",
          message: "Runtime paused without a durable approval event",
          retryable: false,
        };
      }
      const tool = await loadToolSnapshot(approval.executionId);
      if (!tool) {
        return {
          kind: "failed",
          code: "approval_checkpoint_missing",
          message: "Durable tool call identity is missing",
          retryable: false,
        };
      }
      return {
        kind: "waiting_approval",
        toolExecutionId: approval.executionId,
        checkpoint: waitingCheckpoint({
          checkpoint,
          tool,
          usage: completion.usage ?? streamedUsage,
          creditsConsumed: completion.creditsConsumed,
          text,
          reasoning,
        }),
      };
    }
    if (completion.status === "cancelled" || context.signal.aborted) {
      const cumulativeUsage = mergeAgentUsage(
        checkpoint.usage,
        completion.usage ?? streamedUsage
      );
      checkpoint = {
        ...checkpoint,
        ...(cumulativeUsage ? { usage: cumulativeUsage } : {}),
        ...(completion.creditsConsumed !== undefined
          ? { creditsConsumed: completion.creditsConsumed }
          : {}),
        partialOutput: {
          text: sanitizeModelText(text),
          reasoning: sanitizeModelText(reasoning),
          usage: cumulativeUsage,
        },
      };
      await context.saveCheckpoint(checkpoint);
      // 取消也要留下消息级用量；额度已在逐次调用时扣除，这里只补展示账。
      if (cumulativeUsage) {
        await persistCompletedUsage(
          { ...context.execution, checkpoint },
          cumulativeUsage,
          recordUsage
        ).catch((error) => {
          logger.warn("cancelled usage record failed", {
            error: String(error),
          });
        });
      }
      await writeTerminalPlaceholder(
        context.execution.assistantMessageId,
        "（本次回答已取消）"
      );
      return {
        kind: "cancelled",
        code: "execution_cancelled",
        message: "Durable execution was cancelled",
        checkpoint,
      };
    }

    const finalCheckpoint = checkpointWithOutput({
      checkpoint,
      text,
      reasoning,
      usage: completion.usage ?? streamedUsage,
      creditsConsumed: completion.creditsConsumed,
      intelligentUI: completion.intelligentUI,
    });
    await context.saveCheckpoint(finalCheckpoint);
    await persistCompletedUsage(
      { ...context.execution, checkpoint: finalCheckpoint },
      finalCheckpoint.output?.usage ?? null,
      recordUsage
    );
    await appendCompletionMarkers(context, finalCheckpoint);
    return { kind: "completed", checkpoint: finalCheckpoint };
  };
}

type WorkerGlobal = typeof globalThis & {
  __lumenAgentExecutionWorkers?: AgentExecutionWorker[];
};

async function projectResearchExecutionFailure(
  checkpoint: unknown,
  code: string,
  message: string
): Promise<void> {
  const request = (checkpoint as AgentCheckpoint | null | undefined)?.request;
  if (request?.executionKind !== "research" || !request.researchRunId) return;
  try {
    await projectResearchRunExecutionFailure({
      runId: request.researchRunId,
      code,
      message,
      now: new Date(),
    });
  } catch (error) {
    logger.error("Failed to project research run execution failure", {
      runId: request.researchRunId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function startAgentExecutionWorker() {
  const globalWorker = globalThis as WorkerGlobal;
  if (globalWorker.__lumenAgentExecutionWorkers?.some((worker) => worker.isRunning)) {
    return { started: false, workerId: "existing-process-worker" };
  }

  const retryPolicy = new AgentExecutionRetryPolicy({
    maxAttempts: 3,
    baseDelayMs: 1_000,
    maxDelayMs: 30_000,
  });
  const workerId = `${hostname()}:${process.pid}:${randomUUID()}`;
  const workers = (["chat", "background"] as const).map((queue) => {
    const store = new PrismaAgentExecutionStore(prisma, {
      queue,
      autoResumeLegacyApprovals: true,
      onExecutionFailed: ({ checkpoint, code, message }) =>
        projectResearchExecutionFailure(checkpoint, code, message),
    });
    const runner = new AgentExecutionRunner({
      store,
      handler: createDurableAgentExecutionHandler({
        recoverTool: async (context, id) => (await import("./recover-legacy-tool")).recoverLegacyTool(context, id),
      }),
      retryPolicy,
      hooks: {
        onTerminalFailure: ({ execution, code, message }) =>
          projectResearchExecutionFailure(execution.checkpoint, code, message),
        onTerminal: ({ execution }) =>
          settleQuotaReservation(
            `chat:${execution.userId}:${execution.clientRunKey}`
          ).then(() => undefined),
      },
    });
    return new AgentExecutionWorker({
      workerId: `${workerId}:${queue}`, store, runner, retryPolicy,
      leaseMs: 30_000, heartbeatMs: 2_000,
      pollIntervalMs: queue === "chat" ? 250 : 1_000,
      maintenanceIntervalMs: 5_000,
    });
  });
  globalWorker.__lumenAgentExecutionWorkers = workers;
  for (const worker of workers) {
    void worker.start().catch((error) => {
      logger.error("Agent execution worker stopped unexpectedly", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return { started: true, workerId };
}

export type DurableCompletion = AgentCompletion;
export type DurableEventPayload = Prisma.InputJsonValue;
