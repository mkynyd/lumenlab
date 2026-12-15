import type { AgentAuditPayload } from "../audit-log";
import type {
  AgentContext,
  AgentEvent,
  ApprovalScope,
  PolicyDecision,
  SkillMetadata,
  ToolMetadata,
} from "../types";
import { extractSourcesFromToolResult } from "../sources";
import type { ToolExecutionPersistence } from "../persistence/tool-execution-persistence";
import type { ExecutedTool, ToolExecutionContext } from "../tool-executor";
import { toolRegistry } from "../tool-registry";
import { skillRegistry } from "../skill-registry";
import { evaluatePolicy, signAndAttachToken } from "../policy-engine";
import { executeTool } from "../tool-executor";
import { recordAuditEvent } from "../audit-log";
import { PrismaToolExecutionAdapter } from "../persistence/prisma-tool-execution-adapter";
import { PrismaUserScopeAdapter } from "../persistence/prisma-user-scope-adapter";
import "@/lib/skills/registry";
import "@/lib/tools/registry";

export interface ToolInvocationRequest {
  call: {
    id: string;
    toolId: string;
    arguments: Record<string, unknown>;
  };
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
    signal?: AbortSignal;
    sessionApprovals: Map<string, ApprovalScope>;
  };
}

export type ToolRunResult =
  | {
      status: "succeeded";
      executionId: string;
      summary: Record<string, unknown>;
    }
  | { status: "failed"; executionId: string; code: string; error: string }
  | { status: "blocked"; executionId: string; code: string; error: string }
  | { status: "pending_approval"; executionId: string };

interface IssuedApproval {
  token: string;
  expiresAt: Date;
}

export interface ToolRunnerDependencies {
  resolveTool(toolId: string): ToolMetadata | undefined;
  resolveSkill(skillId: string): SkillMetadata | undefined;
  evaluatePolicy(context: AgentContext): Promise<PolicyDecision>;
  loadUserScopes(userId: string): Promise<string[]>;
  issueApproval(input: {
    userId: string;
    conversationId: string;
    toolId: string;
    arguments: Record<string, unknown>;
    requestId: string;
  }): Promise<IssuedApproval>;
  persistence: ToolExecutionPersistence;
  execute(
    toolId: string,
    context: ToolExecutionContext,
    args: Record<string, unknown>
  ): Promise<ExecutedTool>;
  audit(event: AgentAuditPayload): Promise<void>;
}

const DEFAULT_TOOL_TIMEOUT_MS = 120_000;

function mergeAbortSignals(
  base: AbortSignal | undefined,
  extra: AbortSignal
): AbortSignal {
  if (!base) return extra;
  if (base.aborted) return base;
  const controller = new AbortController();
  const abort = () => controller.abort();
  base.addEventListener("abort", abort, { once: true });
  extra.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

export interface ToolRunner {
  run(
    request: ToolInvocationRequest,
    emit: (event: AgentEvent) => void
  ): Promise<ToolRunResult>;
}

export function createToolRunner(dependencies: ToolRunnerDependencies): ToolRunner {
  return {
    async run(request, emit) {
      const tool = dependencies.resolveTool(request.call.toolId);
      if (!tool) {
        const error = `未注册工具: ${request.call.toolId}`;
        emit({
          type: "tool_failed",
          executionId: request.call.id,
          errorCode: "TOOL_NOT_REGISTERED",
          error,
        });
        return {
          status: "failed",
          executionId: request.call.id,
          code: "TOOL_NOT_REGISTERED",
          error,
        };
      }

      const skill = request.context.skillId
        ? dependencies.resolveSkill(request.context.skillId)
        : undefined;
      const policyContext = await buildAgentContext(
        request,
        tool,
        skill,
        dependencies.loadUserScopes
      );
      const decision = await dependencies.evaluatePolicy(policyContext);
      const execution = await dependencies.persistence.propose({
        userId: request.context.userId,
        conversationId: request.context.conversationId,
        skillId: request.context.skillId,
        skillVersion: skill?.version,
        tool,
        arguments: request.call.arguments,
        riskLevel: tool.riskLevel,
        contextSnapshot: {
          ...(request.context.projectId
            ? { projectId: request.context.projectId }
            : {}),
          ...(request.context.selectedFileIds
            ? { selectedFileIds: [...request.context.selectedFileIds] }
            : {}),
          ...(request.context.runId ? { runId: request.context.runId } : {}),
          ...(request.context.webSearchActive === true ? { webSearchActive: true } : {}),
        },
        ...(request.context.agentExecutionId
          ? {
              agentExecutionId: request.context.agentExecutionId,
              providerToolCallId: request.call.id,
            }
          : {}),
      });
      const resumed = resumePersistedToolExecution(execution, tool.toolId, emit, request.context.signal);
      if (resumed) return resumed;
      await audit(dependencies, request, execution.id, "tool_proposed", "info", {
        riskLevel: tool.riskLevel,
      });
      emit({
        type: "tool_proposed",
        executionId: execution.id,
        preview: decision.sanitizedPreview,
      });

      if (decision.decision === "deny") {
        const error = {
          code: decision.reasonCode,
          message: decision.sanitizedPreview.summary,
        };
        await dependencies.persistence.markBlocked(execution.id, error);
        await audit(dependencies, request, execution.id, "tool_blocked", "warn", error);
        emit({
          type: "tool_blocked",
          executionId: execution.id,
          reasonCode: error.code,
          reason: error.message,
        });
        return {
          status: "blocked",
          executionId: execution.id,
          code: error.code,
          error: error.message,
        };
      }

      if (request.context.signal?.aborted) {
        return failAborted(dependencies, request, execution.id, emit);
      }

      if (decision.decision === "require_approval") {
        const approval = await dependencies.issueApproval({
          userId: request.context.userId,
          conversationId: request.context.conversationId,
          toolId: tool.toolId,
          arguments: request.call.arguments,
          requestId: execution.id,
        });
        await dependencies.persistence.markPendingApproval(execution.id, {
          expiresAt: approval.expiresAt,
          approvalSnapshot: decision,
        });
        await audit(
          dependencies,
          request,
          execution.id,
          "approval_required",
          "info",
          { expiresAt: approval.expiresAt.toISOString() }
        );
        emit({
          type: "capability_explained",
          capability: "approval",
          title: "需要你的确认",
          reason: decision.sanitizedPreview.summary,
          detail: "该操作会在你确认后才执行；你可以批准一次、在允许时批准本会话，或拒绝。",
        });
        emit({
          type: "approval_required",
          executionId: execution.id,
          preview: decision.sanitizedPreview,
          token: approval.token,
          expiresAt: approval.expiresAt.getTime(),
          canApproveSession:
            decision.riskLevel === "L1" || decision.riskLevel === "L2",
        });
        return { status: "pending_approval", executionId: execution.id };
      }

      await dependencies.persistence.markExecuting(execution.id);
      await audit(dependencies, request, execution.id, "tool_started", "info", {});
      emit({ type: "tool_started", executionId: execution.id });
      if (request.context.signal?.aborted) {
        return failAborted(dependencies, request, execution.id, emit);
      }

      // 工具统一硬超时:任何工具挂死都不会无限阻塞循环。
      // 超时信号与请求取消信号合并传入,工具 handler 负责响应 abort 自行收尾。
      const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(
        () => timeoutController.abort(),
        timeoutMs
      );
      const executeSignal = mergeAbortSignals(
        request.context.signal,
        timeoutController.signal
      );
      let executed: ExecutedTool;
      try {
        executed = await dependencies.execute(
          tool.toolId,
          {
            userId: request.context.userId,
            conversationId: request.context.conversationId,
            projectId: request.context.projectId,
            selectedFileIds: request.context.selectedFileIds,
            ...(request.context.agentExecutionId ? { agentExecutionId: request.context.agentExecutionId } : {}),
            toolExecutionId: execution.id,
            ...(tool.toolId === "artifact.publish" && request.context.reviewDraft && { reviewDraft: request.context.reviewDraft }),
            signal: executeSignal,
          },
          request.call.arguments
        );
      } catch (error) {
        // 工具 handler 抛错(如超时/取消导致的 abort)也折叠为结构化失败,
        // 不允许裸异常打断工具循环。
        executed = {
          ok: false,
          errorCode: "HANDLER_THREW",
          errorMessage:
            error instanceof Error ? error.message : "工具执行异常",
        };
      } finally {
        clearTimeout(timeoutTimer);
      }
      const timedOut =
        timeoutController.signal.aborted && !request.context.signal?.aborted;

      if (!executed.ok) {
        const error = timedOut
          ? {
              code: "TOOL_TIMEOUT",
              message: `工具执行超过 ${Math.round(timeoutMs / 1000)} 秒，已中止`,
            }
          : {
              code: executed.errorCode ?? "HANDLER_ERROR",
              message: executed.errorMessage ?? "工具执行失败",
            };
        await dependencies.persistence.markFailed(execution.id, error);
        await audit(dependencies, request, execution.id, "tool_failed", "error", error);
        emit({
          type: "tool_failed",
          executionId: execution.id,
          errorCode: error.code,
          error: error.message,
        });
        return {
          status: "failed",
          executionId: execution.id,
          code: error.code,
          error: error.message,
        };
      }

      const summary = executed.result ?? {};
      await dependencies.persistence.markSucceeded(execution.id, summary);
      emitToolSources(tool.toolId, execution.id, summary, emit, request.context.signal);
      await audit(dependencies, request, execution.id, "tool_completed", "info", {
        resultSummary: summary,
      });
      emit({ type: "tool_completed", executionId: execution.id, resultSummary: summary });
      return { status: "succeeded", executionId: execution.id, summary };
    },
  };
}

function emitToolSources(
  toolId: string,
  executionId: string,
  summary: Record<string, unknown>,
  emit: (event: AgentEvent) => void,
  signal?: AbortSignal
) {
  if (signal?.aborted) return;
  const sources = extractSourcesFromToolResult(toolId, summary);
  sources.forEach((source, index) => {
    emit({ type: "tool_source_discovered", executionId, source, index, total: sources.length });
  });
}

function resumePersistedToolExecution(
  execution: Awaited<
    ReturnType<ToolExecutionPersistence["propose"]>
  >,
  toolId: string,
  emit: (event: AgentEvent) => void,
  signal?: AbortSignal
): ToolRunResult | null {
  if (!execution.status || execution.status === "proposed") return null;
  if (execution.status === "succeeded") {
    const summary = execution.resultSummary ?? {};
    emitToolSources(toolId, execution.id, summary, emit, signal);
    emit({
      type: "tool_completed",
      executionId: execution.id,
      resultSummary: summary,
    });
    return {
      status: "succeeded",
      executionId: execution.id,
      summary,
    };
  }
  if (execution.status === "pending_approval") {
    return {
      status: "pending_approval",
      executionId: execution.id,
    };
  }
  const error = execution.errorSummary ?? {
    code: "TOOL_EXECUTION_ALREADY_TERMINAL",
    message: `工具执行已处于 ${execution.status} 状态`,
  };
  emit({
    type: "tool_failed",
    executionId: execution.id,
    errorCode: error.code,
    error: error.message,
  });
  return {
    status: execution.status === "blocked" ? "blocked" : "failed",
    executionId: execution.id,
    code: error.code,
    error: error.message,
  };
}

async function failAborted(
  dependencies: ToolRunnerDependencies,
  request: ToolInvocationRequest,
  executionId: string,
  emit: (event: AgentEvent) => void
): Promise<ToolRunResult> {
  const error = {
    code: "REQUEST_ABORTED",
    message: "请求已取消，工具未执行",
  };
  await dependencies.persistence.markFailed(executionId, error);
  await audit(
    dependencies,
    request,
    executionId,
    "tool_failed",
    "warn",
    error
  );
  emit({
    type: "tool_failed",
    executionId,
    errorCode: error.code,
    error: error.message,
  });
  return {
    status: "failed",
    executionId,
    code: error.code,
    error: error.message,
  };
}

export function createPrismaToolRunner(): ToolRunner {
  const userScopes = new PrismaUserScopeAdapter();
  return createToolRunner({
    resolveTool: (toolId) => toolRegistry.get(toolId),
    resolveSkill: (skillId) => skillRegistry.get(skillId),
    evaluatePolicy,
    loadUserScopes: (userId) => userScopes.load(userId),
    issueApproval: signAndAttachToken,
    persistence: new PrismaToolExecutionAdapter(),
    execute: executeTool,
    audit: recordAuditEvent,
  });
}

async function buildAgentContext(
  request: ToolInvocationRequest,
  tool: ToolMetadata,
  skill: SkillMetadata | undefined,
  loadUserScopes: (userId: string) => Promise<string[]>
): Promise<AgentContext> {
  const scopes = await loadUserScopes(request.context.userId);
  return {
    user: { id: request.context.userId, scopes },
    workspace: { id: request.context.projectId ?? "default", policies: [] },
    conversation: {
      id: request.context.conversationId,
      activeSkill:
        request.context.skillId && skill
          ? { skillId: request.context.skillId, version: skill.version }
          : undefined,
      sessionApprovals: request.context.sessionApprovals,
    },
    skill,
    webSearchActive: request.context.webSearchActive,
    tool,
    arguments: request.call.arguments,
    resourceContext: {
      projectId: request.context.projectId,
      selectedFileIds: request.context.selectedFileIds,
    },
  };
}

function audit(
  dependencies: ToolRunnerDependencies,
  request: ToolInvocationRequest,
  executionId: string,
  eventType: AgentAuditPayload["eventType"],
  severity: AgentAuditPayload["severity"],
  payload: Record<string, unknown>
) {
  return dependencies.audit({
    userId: request.context.userId,
    conversationId: request.context.conversationId,
    toolExecutionId: executionId,
    skillId: request.context.skillId,
    toolId: request.call.toolId,
    eventType,
    severity,
    payload,
  });
}
