import { WordDeliveryError } from "./word-delivery";
import { readArtifactDownload } from "@/lib/artifacts/download";
import { logger } from "@/lib/logger";
import type { ReasoningEffortLevel } from "@/lib/chat/model-catalog";
import { projectFilesForUI, type ProjectFilesProjection } from "@/lib/chat/intelligent-ui/project-data";
import { IntelligentUIAuthoring, UI_REPAIR_PROMPT, applyUIRepair, type AuthoringUpdate } from "@/lib/chat/intelligent-ui/authoring";
import type { UIGroup, UISurface } from "@/lib/chat/intelligent-ui/catalog";
import { sanitizeModelText } from "../tool-call-parser";
import { toolResultProducedNewContent } from "../orchestrator";
import { materializePlanUpdate, parsePlanUpdate } from "../plan";
import type {
  AdapterUsage,
  NormalizedToolCall,
  ProviderAdapter,
  ProviderRound,
  ProviderToolResult,
} from "../provider-adapter";
import type { ProviderStreamEvent } from "../providers/provider-event-stream";
import type { AgentAuditPayload } from "../audit-log";
import type { AgentEvent, ApprovalScope, ToolMetadata } from "../types";
import type { ToolRunner } from "../tools/tool-runner";
import type { DeepSeekMessage } from "@/lib/deepseek";

export interface AgentLoopInput {
  directWord?: boolean;
  /** Avoid exposing an answer through process text during a self-test. */
  withholdSolutions?: boolean;
  longReview?: boolean;
  reviewTableOnly?: boolean;
  provider: ProviderAdapter;
  initialRound: ProviderRound;
  model: string;
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffortLevel;
  activeTools: ToolMetadata[];
  messages: DeepSeekMessage[];
  context: {
    userId: string;
    conversationId: string;
    projectId?: string;
    selectedFileIds?: string[];
    skillId?: string;
    webSearchActive?: boolean;
    runId?: string;
    agentExecutionId?: string;
    reviewDraft?: (draft: string, signal: AbortSignal) => Promise<string>;
    sessionApprovals: Map<string, ApprovalScope>;
  };
  signal: AbortSignal;
  toolRunner: ToolRunner;
  emit(event: AgentEvent): void;
  audit(event: AgentAuditPayload): Promise<void>;
  preAttemptedCalls?: Array<{
    toolId: string;
    arguments: Record<string, unknown>;
  }>;
  maxRounds?: number;
  /**
   * Real-time model event hook. bufferRound must buffer each round so tool
   * calls can be parsed, but the same events are forwarded here as they
   * arrive so the HTTP stream can relay deltas while the model is still
   * generating instead of replaying everything after the round completes.
   */
  onModelEvent?: (event: ProviderStreamEvent) => void;
  /**
   * 每一轮实际模型调用结束后回调，用于逐次入账。回调失败不阻断回答，
   * 由调用方记录日志并继续；同一次调用由调用方按 round 生成幂等键。
   */
  onRoundUsage?: (input: {
    round: number;
    usage: AdapterUsage;
  }) => Promise<number | void>;
  intelligentUI?: {
    surfaceId: string;
    projectFiles?: ProjectFilesProjection;
    revisionSources?: readonly UISurface[];
    allowRepair?(prompt: string): Promise<boolean>;
    onPreview(round: number, groups: UIGroup[], reset: boolean, prepare?: boolean): void;
  };
}

export interface AgentLoopResult {
  status: "completed" | "awaiting_approval" | "cancelled";
  finalRound: ProviderRound;
  pendingExecutionIds: string[];
  stopReason: string | null;
  /** 全部轮次（含初始轮与所有续跑轮）累计的 token 用量。 */
  usage: AdapterUsage | null;
  intelligentUI?: { surface: UISurface; round: number };
}

export async function runAgentLoop(input: AgentLoopInput): Promise<AgentLoopResult> {
  const review = input.context.reviewDraft;
  if (!review && !input.directWord) return driveAgentLoop(input);

  // Only the final, UI-parsed text can be reviewed. Keep reasoning, usage and
  // tool progress live. Never forward a draft that differs from saved history.
  const result = await driveAgentLoop({
    ...input,
    onModelEvent(event) {
      if (event.type !== "text_delta" && !(input.withholdSolutions && event.type === "reasoning_delta")) {
        input.onModelEvent?.(event);
      }
    },
  });
  if (result.status === "cancelled") return result;
  if (input.signal.aborted) return cancelled(result.finalRound, result.usage ?? null);
  if (input.directWord && result.status === "completed" && result.stopReason !== "word_published") {
    throw new WordDeliveryError(!!result.finalRound.getTruncationReason?.());
  }
  const round = result.finalRound;
  const events: ProviderStreamEvent[] = [];
  const reader = round.events.getReader();
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text_delta") text += value.text;
      else if (!input.withholdSolutions || value.type !== "reasoning_delta") events.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const draft = sanitizeModelText(text);
  let answer = draft;
  if (review && !input.directWord && (result.status === "completed" || input.withholdSolutions)) {
    if (input.withholdSolutions || !round.getTruncationReason?.()) {
      answer = await review(draft, input.signal);
    } else if (input.longReview) {
      // Keep the available text. Do not silently retry a billed long answer
      // or mark a partial response as reviewed.
      answer = ["本次输出已截断，复习资料未生成完整。", draft].filter(Boolean).join("\n\n");
    }
  }
  if (input.signal.aborted) return cancelled(round, result.usage ?? null);
  if (answer) {
    const delta = { type: "text_delta", text: answer } as const;
    const usage = events.findIndex(event => event.type === "usage");
    events.splice(usage < 0 ? events.length : usage, 0, delta);
    input.onModelEvent?.(delta);
  }
  return { ...result, finalRound: {
    ...round, events: replay(events), getRawContent: () => answer,
    ...(input.withholdSolutions && { getRawReasoning: () => "" }),
  } };
}

async function driveAgentLoop(input: AgentLoopInput): Promise<AgentLoopResult> {
  const allowedToolNames = new Set(input.activeTools.map((tool) => tool.toolId));
  const preludeKeys = new Set(
    (input.preAttemptedCalls ?? []).map(
      (call) => `${call.toolId}:${stableStringify(call.arguments)}`
    )
  );
  const executedKeys = new Set<string>();
  const maxRounds = input.maxRounds ?? 8;
  let roundResult = input.initialRound;
  let messages = input.initialRound.requestMessages;
  let previousRoundProducedNewContent = true;
  const failedExecutionIds = new Set<string>();
  let loopUsage: AdapterUsage | null = null;
  // Providers may report usage before a malformed terminal event or cancellation.
  // Meter every stream exactly once, including UI repair and forced final rounds.
  const readMeteredRound = async (
    request: ProviderRound, round: number,
    read: (request: ProviderRound, round: number) => Promise<ProviderRound>,
  ) => {
    try {
      return await read(request, round);
    } finally {
      const usage = request.getUsage();
      if (usage) {
        loopUsage = mergeAdapterUsage(loopUsage, usage);
        try {
          await input.onRoundUsage?.({ round, usage });
        } catch {
          // 计量失败不能中断回答，缺失由对账脚本暴露。
        }
      }
    }
  };

  let roundUI: AgentLoopResult["intelligentUI"];
  let preparedUI = false;
  let uiParser: IntelligentUIAuthoring | undefined;
  let projectFiles = input.intelligentUI?.projectFiles;
  const bufferModelRound = async (providerRound: ProviderRound, round: number) => {
    const ui = input.intelligentUI;
    const parser = uiParser = ui ? new IntelligentUIAuthoring(projectFiles, ui.revisionSources) : undefined;
    const buffered = await bufferRound(providerRound, input.signal, input.onModelEvent, parser,
      (update) => {
        const prepare = update.prepare && !preparedUI;
        if (prepare || update.groups.length > 0) preparedUI = true;
        if (prepare || update.reset || update.groups.length > 0) ui?.onPreview(round, update.groups, update.reset, prepare);
      });
    const surface = ui && parser?.snapshot(ui.surfaceId);
    const diagnostics = parser?.diagnostics();
    if (diagnostics) {
      const log = surface && diagnostics.droppedGroups === 0 ? logger.info : logger.warn;
      log("intelligent UI round compiled", {
        executionId: input.context.agentExecutionId,
        round,
        ...diagnostics,
        validatedGroups: surface?.groups.length ?? 0,
      });
    }
    roundUI = surface ? { surface, round } : undefined;
    return buffered;
  };

  for (let round = 0; round < maxRounds; round += 1) {
    if (input.signal.aborted) {
      void roundResult.events.cancel("request aborted").catch(() => {});
      return cancelled(roundResult, loopUsage);
    }

    try {
      roundResult = await readMeteredRound(roundResult, round, bufferModelRound);
    } catch (error) {
      if (input.signal.aborted || isAbortError(error)) {
        return cancelled(roundResult, loopUsage);
      }
      throw error;
    }
    const normalizedCalls = roundResult.getToolCalls();
    if (input.directWord && (roundResult.getTruncationReason?.() || normalizedCalls.length !== 1 ||
        normalizedCalls[0].name !== "artifact.publish" || normalizedCalls[0].input.format !== "docx")) {
      throw new WordDeliveryError(!!roundResult.getTruncationReason?.());
    }
    const executable: NormalizedToolCall[] = [];
    const scheduledKeys = new Set(executedKeys);

    for (const call of normalizedCalls) {
      if (!allowedToolNames.has(call.name)) {
        await blockLoopCall(input, call, "NOT_IN_ALLOWLIST", `Tool ${call.name} 不在当前允许列表中`);
        continue;
      }
      const key = toolCallKey(call);
      if (scheduledKeys.has(key) || preludeKeys.has(`${call.name}:${stableStringify(call.input)}`)) {
        await blockLoopCall(input, call, "DUPLICATE_CALL", `Tool ${call.name} 重复调用已被阻断`);
        continue;
      }
      scheduledKeys.add(key);
      executable.push(call);
    }

    if (executable.length === 0) {
      const ui = input.intelligentUI;
      const candidates = uiParser?.repairCandidates() ?? [];
      if (ui?.allowRepair && candidates.length) {
        const prompt = JSON.stringify(candidates).slice(0, 16000);
        try {
          if (await ui.allowRepair(UI_REPAIR_PROMPT + "\n" + prompt)) {
            const repairRound = round + 1;
            const repairSignal = AbortSignal.any([input.signal, AbortSignal.timeout(25_000)]);
            const request = await input.provider.startRound({
              model: input.model, messages: [{ role: "system", content: UI_REPAIR_PROMPT }, { role: "user", content: prompt }],
              thinkingEnabled: false, reasoningEffort: input.reasoningEffort, activeTools: [], attachments: [], signal: repairSignal,
            });
            await readMeteredRound(request, repairRound, r => bufferRound(r, repairSignal));
            const original = roundUI?.surface.groups ?? [];
            const repaired = applyUIRepair(request.getRawContent(), original, candidates, ui.surfaceId, projectFiles);
            logger.info("intelligent UI repair completed", { executionId: input.context.agentExecutionId, repaired: Boolean(repaired) });
            if (repaired) {
              const existing = new Set(original.map(({ id }) => id));
              const suffix = repaired.groups.filter(({ id }) => !existing.has(id))
                .map(({ id }) => "\n\n```lumenui\n" + id + "\n```\n").join("");
              roundResult = appendRoundText(roundResult, suffix, input.onModelEvent);
              roundUI = { surface: repaired, round: repairRound };
              ui.onPreview(repairRound, repaired.groups, false);
            }
          }
        } catch (error) {
          if (input.signal.aborted) return cancelled(roundResult, loopUsage);
          logger.warn("intelligent UI repair unavailable", { executionId: input.context.agentExecutionId, errorName: error instanceof Error ? error.name : "unknown" });
        }
      }
      const diagnostics = uiParser?.diagnostics();
      if (!roundUI && diagnostics?.declaration && (diagnostics.rejection || diagnostics.droppedGroups)) {
        roundResult = appendRoundText(roundResult, "\n\n> 这次图示未能生成，正文步骤可继续阅读。\n", input.onModelEvent);
      }
      return {
        status: "completed",
        finalRound: roundResult,
        pendingExecutionIds: [],
        stopReason: previousRoundProducedNewContent ? null : "no_progress",
        usage: loopUsage,
        ...(roundUI && { intelligentUI: roundUI }),
      };
    }

    if (roundUI) input.intelligentUI?.onPreview(round, [], true);
    const toolResults: ProviderToolResult[] = [];
    let roundProducedNewContent = false;
    for (const call of executable) {
      if (input.signal.aborted) return cancelled(roundResult, loopUsage);
      executedKeys.add(toolCallKey(call));
      const recoveryOfExecutionId =
        typeof call.input.recoveryOfExecutionId === "string"
          ? call.input.recoveryOfExecutionId
          : undefined;
      const toolArguments = { ...call.input };
      delete toolArguments.recoveryOfExecutionId;
      const result = await input.toolRunner.run(
        {
          call: { id: call.id, toolId: call.name, arguments: toolArguments },
          context: { ...input.context, signal: input.signal },
        },
        input.emit
      );

      if (input.signal.aborted) return cancelled(roundResult, loopUsage);

      const isDeclaredRecovery = Boolean(
        recoveryOfExecutionId && failedExecutionIds.has(recoveryOfExecutionId)
      );
      if (isDeclaredRecovery) {
        input.emit({
          type: "tool_recovery_attempted",
          failedExecutionId: recoveryOfExecutionId!,
          recoveryExecutionId: result.executionId,
        });
      }

      if (result.status === "pending_approval") {
        return {
          status: "awaiting_approval",
          finalRound: sanitizePendingRound(roundResult),
          pendingExecutionIds: [result.executionId],
          stopReason: "approval_required",
          usage: loopUsage,
        };
      }

      if (input.directWord) {
        const receipt = result.status === "succeeded" ? readArtifactDownload(result.summary) : undefined;
        if (receipt?.format !== "docx") {
          throw new WordDeliveryError(!!roundResult.getTruncationReason?.());
        }
        // The tool's own verified result is sufficient. Never feed a long
        // manuscript back to the model merely to generate a download link.
        const answer = `[下载 Word 文档](${receipt.downloadUrl})`;
        return {
          status: "completed", pendingExecutionIds: [], stopReason: "word_published", usage: loopUsage,
          finalRound: replaceRoundEvents(roundResult, answer, sanitizeModelText(roundResult.getRawReasoning())),
        };
      }
      if (result.status === "succeeded") {
        if (input.intelligentUI && input.context.projectId && call.name === "project_files.list" &&
            (call.input.projectId === undefined || call.input.projectId === input.context.projectId)) {
          projectFiles = projectFilesForUI(result.summary);
        }
        if (call.name === "plan.update") {
          input.emit({
            type: "plan_updated",
            plan: materializePlanUpdate(parsePlanUpdate(result.summary)),
            source: "tool",
          });
        }
        toolResults.push({
          toolUseId: call.id,
          content: summarizeToolResultForModel(result.summary),
        });
        roundProducedNewContent ||= toolResultProducedNewContent(result.summary);
      } else {
        if (result.status === "failed") {
          failedExecutionIds.add(result.executionId);
        }
        toolResults.push({
          toolUseId: call.id,
          content: summarizeToolResultForModel({
            status: "failed",
            recoveryOfExecutionId: result.executionId,
            error: result.error,
          }),
        });
      }
    }

    const rawContent = roundResult.getRawContent();
    const noProgress = !roundProducedNewContent && !previousRoundProducedNewContent;
    const atRoundLimit = round === maxRounds - 1;
    const stopInstruction = input.reviewTableOnly && (noProgress || atRoundLimit)
      ? formatTableStop(noProgress)
      : noProgress
        ? formatWrapUpInstruction("连续两轮工具调用未产生新信息")
        : atRoundLimit
          ? formatRoundLimitInstruction()
          : undefined;

    roundResult = await input.provider.continueRound({
      model: input.model,
      messages,
      thinkingEnabled: input.thinkingEnabled,
      reasoningEffort: input.reasoningEffort,
      activeTools: input.activeTools,
      ...(input.longReview && { longReview: true }),
      attachments: [],
      toolCalls: executable,
      toolResults,
      rawContent,
      stopInstruction,
      signal: input.signal,
    });
    messages = roundResult.requestMessages;

    if (stopInstruction) {
      // 这一轮由 continueRound 产生、尚未经过 bufferRound,内容还没实时转发。
      // 缓冲并转发后再返回,保持"每一轮内容都实时送达"的契约。
      try {
        roundResult = await readMeteredRound(roundResult, round + 1, bufferModelRound);
      } catch (error) {
        if (input.signal.aborted || isAbortError(error)) return cancelled(roundResult, loopUsage);
        throw error;
      }
      return {
        status: "completed",
        finalRound: roundResult,
        pendingExecutionIds: [],
        stopReason: noProgress ? "no_progress" : "round_limit",
        usage: loopUsage,
        ...(roundUI && { intelligentUI: roundUI }),
      };
    }
    previousRoundProducedNewContent = roundProducedNewContent;
  }

  return {
    status: "completed",
    finalRound: roundResult,
    pendingExecutionIds: [],
    stopReason: "round_limit",
    usage: loopUsage,
  };
}

function cancelled(
  finalRound: ProviderRound,
  usage: AdapterUsage | null
): AgentLoopResult {
  return {
    status: "cancelled",
    finalRound: replaceRoundEvents(finalRound, "", ""),
    pendingExecutionIds: [],
    stopReason: "cancelled",
    usage,
  };
}

async function blockLoopCall(
  input: AgentLoopInput,
  call: NormalizedToolCall,
  reasonCode: string,
  reason: string
) {
  const executionId = call.id.startsWith("parsed-")
    ? `${reasonCode === "DUPLICATE_CALL" ? "dup" : "blocked"}-${call.name}`
    : call.id;
  await input.audit({
    userId: input.context.userId,
    conversationId: input.context.conversationId,
    toolId: call.name,
    eventType: "tool_blocked",
    severity: "warn",
    payload: {
      reason:
        reasonCode === "DUPLICATE_CALL"
          ? "duplicate_call"
          : "not_in_allowlist",
      reasonCode,
      input: call.input,
      source: call.source,
    },
  });
  input.emit({
    type: "tool_blocked",
    executionId,
    reasonCode,
    reason,
  });
}

async function bufferRound(
  round: ProviderRound,
  signal: AbortSignal,
  forward?: (event: ProviderStreamEvent) => void,
  parser?: IntelligentUIAuthoring,
  onUI?: (update: AuthoringUpdate) => void,
): Promise<ProviderRound> {
  const reader = round.events.getReader();
  const events: ProviderStreamEvent[] = [];
  const cancel = () => {
    void reader.cancel("request aborted").catch(() => {});
  };
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  // 转发时做全量清洗 + 增量切片(与 deepseek 传输层一致):工具调用标记
  // 只有在完整闭合时才能被移除,增量文本必须按"清洗后全文"切片,否则
  // 用户会在流式过程中看到 <tool_calls> 之类的原始标记。
  let rawText = "";
  let cleanedTextStreamed = "";
  let rawReasoning = "";
  let cleanedReasoningStreamed = "";
  const forwardCleaned = (event: ProviderStreamEvent) => {
    if (event.type === "text_delta") {
      rawText += event.text;
      const cleaned = sanitizeModelText(rawText);
      const delta = cleaned.slice(cleanedTextStreamed.length);
      cleanedTextStreamed = cleaned;
      if (delta) forward?.({ type: "text_delta", text: delta });
    } else if (event.type === "reasoning_delta") {
      rawReasoning += event.text;
      const cleaned = sanitizeModelText(rawReasoning);
      const delta = cleaned.slice(cleanedReasoningStreamed.length);
      cleanedReasoningStreamed = cleaned;
      if (delta) forward?.({ type: "reasoning_delta", text: delta });
    } else {
      forward?.(event);
    }
  };
  const emit = (event: ProviderStreamEvent) => {
    events.push(event);
    forwardCleaned(event);
  };
  const publish = (update: AuthoringUpdate) => {
    if (update.text) emit({ type: "text_delta", text: update.text });
    onUI?.(update);
  };
  try {
    while (true) {
      if (signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.type === "text_delta" && parser) {
        publish(parser.push(value.text));
      } else if (value) {
        emit(value);
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  if (signal.aborted) throw abortError();
  if (parser) publish(parser.finish());
  return { ...round, events: replay(events) };
}

function appendRoundText(round: ProviderRound, text: string, forward?: AgentLoopInput["onModelEvent"]): ProviderRound {
  if (!text) return round;
  const delta: ProviderStreamEvent = { type: "text_delta", text };
  forward?.(delta);
  return { ...round, events: round.events.pipeThrough(new TransformStream<ProviderStreamEvent, ProviderStreamEvent>({
    transform(event, controller) { controller.enqueue(event); },
    flush(controller) { controller.enqueue(delta); },
  })) };
}

function replay(events: ProviderStreamEvent[]) {
  return new ReadableStream<ProviderStreamEvent>({
    start(controller) {
      for (const event of events) controller.enqueue(event);
      controller.close();
    },
  });
}

function sanitizePendingRound(round: ProviderRound): ProviderRound {
  const content =
    sanitizeModelText(round.getRawContent()) || "等待用户批准工具操作后继续。";
  const reasoning = sanitizeModelText(round.getRawReasoning());
  return replaceRoundEvents(round, content, reasoning);
}

function replaceRoundEvents(
  round: ProviderRound,
  content: string,
  reasoning: string
): ProviderRound {
  const events = new ReadableStream<ProviderStreamEvent>({
    start(controller) {
      if (reasoning) {
        controller.enqueue({ type: "reasoning_delta", text: reasoning });
      }
      if (content) {
        controller.enqueue({ type: "text_delta", text: content });
      }
      controller.close();
    },
  });
  return {
    ...round,
    events,
    getRawContent: () => content,
    getRawReasoning: () => reasoning,
    getToolCalls: () => [],
  };
}

function abortError() {
  return new DOMException("The operation was aborted", "AbortError");
}

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

function toolCallKey(call: NormalizedToolCall) {
  return call.source === "native" ? `native:${call.id}` : `fallback:${call.name}:${stableStringify(call.input)}`;
}

const MAX_TOOL_RESULT_CHARS = 16_000;

/** 工具结果注入模型前截断,与 prelude(orchestrator)保持同一预算,防止长工具循环撑爆上下文。 */
function summarizeToolResultForModel(summary: Record<string, unknown>): string {
  const json = JSON.stringify(summary);
  if (json.length <= MAX_TOOL_RESULT_CHARS) return json;
  return (
    json.slice(0, MAX_TOOL_RESULT_CHARS) +
    "\n…（工具结果过长已截断，请基于已有部分继续）"
  );
}

function mergeAdapterUsage(
  total: AdapterUsage | null,
  next: AdapterUsage
): AdapterUsage {
  if (!total) return { ...next };
  return {
    prompt_tokens: total.prompt_tokens + next.prompt_tokens,
    completion_tokens: total.completion_tokens + next.completion_tokens,
    total_tokens: total.total_tokens + next.total_tokens,
    prompt_cache_hit_tokens:
      (total.prompt_cache_hit_tokens ?? 0) + (next.prompt_cache_hit_tokens ?? 0),
    prompt_cache_miss_tokens:
      (total.prompt_cache_miss_tokens ?? 0) + (next.prompt_cache_miss_tokens ?? 0),
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

// A prose status report would invalidate a table-only response. Keep the
// cause of missing evidence in the affected cell, never claim it was checked.
function formatTableStop(noProgress: boolean) {
  return [
    noProgress ? "连续两轮工具调用未产生新信息。" : "已达到工具调用上限。",
    "不要再调用新工具。基于已取得的带页码资料，只输出用户要求的四列 Markdown 表格，不加前言或尾注。",
    "不能完成或未取得证据的条目，在对应行写未核实并简述阻断原因。不得虚构文件名、页码、原句或声称全部核对完成。",
  ].join("\n");
}

function formatWrapUpInstruction(reason: string) {
  return [
    `工具循环因以下原因提前终止：${reason}。`,
    "请基于已经获得的工具结果，直接输出最终回答：",
    "1. 当前已完成结果；",
    "2. 未完成项（如果有）；",
    "3. 被阻断或重复调用的原因（如果有）。",
    "不要再调用新工具。",
  ].join("\n");
}

function formatRoundLimitInstruction() {
  return [
    "已达到工具调用上限。请基于已经获得的工具结果，输出最终回答：",
    "1. 当前已完成结果；",
    "2. 未完成项（如果有）；",
    "3. 被阻断、重复调用或导致无法继续的原因（如果有）。",
    "不要再调用新工具。",
  ].join("\n");
}
