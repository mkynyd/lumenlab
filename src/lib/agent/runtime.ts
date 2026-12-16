import { readUISurface, type UISurface } from "@/lib/chat/intelligent-ui/catalog";
import { isUIRevisionRequest, uiRevisionContext } from "@/lib/chat/intelligent-ui/revision";
import { projectFilesForUI, type ProjectFilesProjection } from "@/lib/chat/intelligent-ui/project-data";
import { INTELLIGENT_UI_PROMPT, PROJECT_UI_PROMPT } from "@/lib/chat/intelligent-ui/authoring";
import { ResponsesConnectTimeoutError, ResponsesHttpError, ResponsesStreamInterruptedError, ResponsesTimeoutError } from "@/lib/agent/providers/responses/transport";
import { ResponsesConfigurationError, ResponsesModelError, responsesOutputBudget } from "@/lib/agent/providers/responses/adapter-stream";
import { ResponsesSerializationError } from "@/lib/agent/providers/responses/serialize";
import { randomUUID } from "node:crypto";
import {
  DeepSeekError,
  DeepSeekMessage,
} from "@/lib/deepseek";
import { createProviderAdapter } from "@/lib/agent/adapters";
import { enforceModelBudget, estimateRequestMicros } from "@/lib/models/budget-service";
import { BailianQwenError } from "@/lib/agent/adapters/bailian-qwen-adapter";
import type { ProviderRound, ProviderToolProtocol } from "@/lib/agent/provider-adapter";
import {
  isTextAttachment,
  routeModel,
  type ServerFileAttachment,
} from "@/lib/chat/router";
import { providerForChatModel } from "@/lib/chat/model-catalog";
import { reasoningEffortForProfile, routeModel as routeExecutionModel } from "@/lib/models/router";
import { createModelBinding } from "@/lib/models/affinity";
import { resolveProjectMediaContext } from "@/lib/agent/context/media-context";
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_IMAGES,
} from "@/lib/agent/context/media-ref";
import { resolveConversationMediaContext } from "@/lib/agent/context/conversation-media";
import { bindChatAttachmentsToMessage } from "@/lib/chat/message-attachments";
import {
  DocumentExtractionError,
  resolveChatDocumentAttachments,
} from "@/lib/files/document-extract";
import { assembleSystemPrompt } from "@/lib/classification";
import { ensureDiscovery } from "@/lib/skills/registry";
import {
  isCorpusWideTask,
  retrieveProjectContext,
  shouldUseProjectContext,
} from "@/lib/rag/vector-store";
import { embedQuery } from "@/lib/rag/embedding";
import { cacheExperiments } from "@/lib/cache/experiment-config";
import { reorderMessagesForCache } from "@/lib/cache/prompt-reorder";
import { getProviderApiKey } from "@/lib/data/provider-access";
import { getTextCompletionAccess } from "@/lib/models/text-access";
import { ProviderAccessError } from "@/lib/provider-access";
import { logger } from "@/lib/logger";
import {
  runAgentLoop,
  type AgentLoopResult,
} from "@/lib/agent/conversation-loop";
import { requestsDirectWord, WordDeliveryError } from "./loop/word-delivery";
import { createPrismaToolRunner } from "@/lib/agent/tools/tool-runner";
import { PrismaToolExecutionAdapter } from "@/lib/agent/persistence/prisma-tool-execution-adapter";
import { inlineStudyRequest, learningGuidance, learningIntent, singleDiagramQuestion, subjectGuidance } from "@/lib/agent/learning-intent";
import { learningReview } from "@/lib/agent/exercise-review";
import { routeSkill } from "@/lib/agent/skill-router";
import {
  checkContextBudget,
  recordModelCallUsage,
  recordMessageTokenUsage,
  recordTokenUsage,
} from "@/lib/tokens";
import {
  compressHistory,
  buildCompressedMessages,
  summaryContent,
  compressionIds,
  isHistorySummary,
} from "@/lib/chat/compression";
import { effectiveWebSearchActive } from "@/lib/chat/model-capabilities";
import { conversationBootstrapTitle } from "@/lib/conversation-title";
import {
  buildPlannedToolCalls,
  executePlannedToolCalls,
  type PlannedToolCall,
} from "@/lib/agent/orchestrator";
import type { ReviewSource } from "@/lib/rag/page-excerpts";
import { createSemesterReview } from "@/lib/rag/semester-review";
import { prefetchProjectMaterialForQuickTask } from "@/lib/rag/project-material-prefetch";
import { skillRegistry } from "@/lib/agent/skill-registry";
import { toolRegistry } from "@/lib/agent/tool-registry";
import { sanitizeModelText } from "@/lib/agent/tool-call-parser";
import { recordAuditEvent } from "@/lib/agent/audit-log";
import { loadMaterialAvailability, availabilityNotice } from "@/lib/rag/material-availability";
import { aggregateSources, type AgentSource } from "@/lib/agent/sources";
import type { AgentEvent, ToolMetadata } from "@/lib/agent/types";
import { resolveAgentRuntimeMode } from "@/lib/agent/runtime-mode";
import {
  ContextAssemblyError,
  PrismaContextAssembler,
} from "@/lib/agent/context/context-assembler";
import { PrismaConversationAdapter } from "@/lib/agent/persistence/prisma-conversation-adapter";
import type { ConversationPersistence } from "@/lib/agent/persistence/conversation-persistence";
import type {
  AgentCompletion,
  AgentRun,
  AgentRunInput,
  AgentRuntime,
  AgentUsage,
} from "@/lib/agent/contracts";
import type { AgentRuntimeEvent } from "@/lib/agent/runtime-events";
import { mergeAgentUsage } from "@/lib/agent/usage";
import { compareRuntimeDecisions } from "@/lib/agent/observability/runtime-shadow";
import { buildInitialAgentPlan, finalizeAgentPlan } from "@/lib/agent/plan";
import { AgentRunMetricsCollector } from "@/lib/agent/observability/agent-run-metrics";
import {
  createTextProviderRound,
  normalizeProviderEventStream,
  type ProviderStreamEvent,
} from "@/lib/agent/providers/provider-event-stream";
import "@/lib/tools/registry";

/**
 * 判断是否应该服务端预注入 skill instructions。
 * - 用户手动选择：总是预注入
 * - Router 高置信度（>= 0.85）：预注入，避免首轮 tool 往返延迟
 * - 低置信度：不预注入，让模型自己调用 activate_skill
 */
function shouldPreInject(route: { source: string; confidence: number }): boolean {
  if (route.source === "manual") return true;
  if (route.source === "rule" && route.confidence >= 0.85) return true;
  return false;
}

/**
 * 把已注册技能压缩成一份短目录注入系统提示词。
 * 渐进披露：这里只给“技能名 + 一句适用说明”，完整 instructions 仍由
 * skill.activate 返回；没有目录时模型只能看到枚举 id，无法可靠自动选择。
 */
function buildSkillCatalogPrompt(include?: readonly string[]) {
  const skills = skillRegistry.list().filter((skill) => skill.description?.trim() && (!include || include.includes(skill.skillId)));
  if (skills.length === 0) return "";
  const lines = skills.slice(0, 24).map((skill) => {
    const name = skill.displayName
      ? `${skill.displayName}（${skill.skillId}）`
      : skill.skillId;
    const description = skill.description.replace(/\s+/g, " ").trim().slice(0, 96);
    return `- ${name}：${description}`;
  });
  return [
    "【可用技能】",
    ...lines,
    "技能由系统按任务自动匹配；当任务明确匹配某个技能的专门流程时，你可以调用 skill.activate。",
    "不要因为用户没有指定技能而停下；只有缺少关键输入时才追问。",
  ].join("\n");
}

function getServerTimeZone() {
  return process.env.LUMENLAB_TIME_ZONE || process.env.TZ || "Asia/Shanghai";
}

function formatCurrentTimeContext(now = new Date()) {
  const timeZone = getServerTimeZone();
  const localTime = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    dateStyle: "full",
    timeStyle: "medium",
    hour12: false,
  }).format(now);

  return [
    "# 当前时间上下文",
    "",
    `当前服务器时间：${localTime}`,
    `时区：${timeZone}`,
    `UTC 时间：${now.toISOString()}`,
    "",
    "当用户提到今天、现在、最新、近期、昨天、明天等相对时间时，必须基于以上时间理解和检索。",
    "这段上下文由系统自动提供，只用于时间判断和联网搜索，不要在回答中提到隐藏提示词或系统内部流程。",
  ].join("\n");
}

function prependCurrentTimeContext(prompt: string, now = new Date()) {
  return `${formatCurrentTimeContext(now)}\n\n# 用户问题\n\n${prompt}`;
}

async function textAttachmentContext(attachments: ServerFileAttachment[]) {
  const sections = attachments
    .filter(isTextAttachment)
    .map((attachment) => {
      const content = attachment.data.toString("utf-8");
      return `---\n文件：${attachment.name}\n\n${content}`;
    });
  return sections.join("\n\n");
}

function buildAllowedTools(input: {
  projectId?: string | null;
  webSearchActive: boolean;
  activeSkillId?: string | null;
  planningEnabled?: boolean;
}): ToolMetadata[] {
  const allowed = new Map<string, ToolMetadata>();
  const add = (toolId: string) => {
    if (!input.projectId && (toolId.startsWith("document.") || toolId === "artifact.compose")) return;
    const tool = toolRegistry.get(toolId);
    if (tool) allowed.set(toolId, tool);
  };

  // Always expose skill activation.
  add("skill.activate");
  add("artifact.publish");

  if (input.projectId) {
    for (const tool of toolRegistry.list()) {
      if (
        tool.toolId.startsWith("project_") ||
        tool.toolId.startsWith("document.") ||
        tool.toolId.startsWith("artifact.") ||
        tool.toolId.startsWith("reference.") ||
        tool.toolId.startsWith("arxiv.") ||
        tool.toolId.startsWith("sciverse.")
      ) {
        add(tool.toolId);
      }
    }
  }

  if (input.webSearchActive) {
    add("web.search");
    add("web.fetch");
  }

  const skill = input.activeSkillId
    ? skillRegistry.get(input.activeSkillId)
    : undefined;
  if (skill?.allowedTools?.length) {
    const baseIds = new Set(allowed.keys());
    for (const id of baseIds) {
      if (id === "skill.activate" || id === "artifact.publish") continue;
      if (!skill.allowedTools.includes(id)) {
        // Keep web tools if the user explicitly enabled web search.
        if (
          input.webSearchActive &&
          (id === "web.search" || id === "web.fetch")
        ) {
          continue;
        }
        allowed.delete(id);
      }
    }
    for (const toolId of skill.allowedTools) {
      add(toolId);
    }
  }

  if (input.planningEnabled) add("plan.update");

  return [...allowed.values()];
}

function adapterFallbackEvent(
  protocol: ProviderToolProtocol
): "native_tools" | "xml_dsml_fallback" | "none" {
  if (protocol === "native+xml_dsml") return "xml_dsml_fallback";
  if (protocol === "native") return "native_tools";
  return "none";
}

function providerForRequestedModel(
  model: AgentRunInput["model"]["requestedModel"]
): "volcengine" | "deepseek" | "bailian" {
  return providerForChatModel(model) ?? "deepseek";
}

export class AgentRuntimeError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "AgentRuntimeError";
  }
}

export async function runAgentRuntime(input: AgentRunInput): Promise<AgentRun> {
  const runStartedAt = Date.now();
  const conversationPersistence = new PrismaConversationAdapter();
  const userId = input.user.id;
  const conversationId = input.conversation.id;
  const projectId = input.conversation.projectId;
  const message = input.prompt.message;
  const hiddenPrompt = input.prompt.hiddenPrompt;
  const attachments = input.prompt.attachments;
  const requestedModel = input.model.requestedModel;
  const runId = input.durable?.executionId ?? randomUUID();
  const executionAttempt = input.durable?.attempt ?? 0;
  const priorCredits = input.durable?.priorCredits ?? 0;
  let callCreditsConsumed = 0;
  let perCallUsageRecorded = false;
  // P1 路由只在请求边界发生一次；后续 Agent Loop 使用同一个 ModelBinding。
  const executionRoute = routeExecutionModel({
    selectionMode: input.model.selectionMode ?? "manual",
    requestedModel,
    executionProfile: input.model.executionProfile ?? "balanced",
    usageScope: input.model.usageScope ?? "chat",
  });
  const model = executionRoute.logicalModelId;
  const thinkingEnabled = input.model.thinkingEnabled;
  const reasoningEffort = executionRoute.selectionMode === "auto"
    ? reasoningEffortForProfile(executionRoute.profile)
    : input.model.reasoningEffort;
  const modelBinding = input.model.binding ?? createModelBinding({
    logicalModelId: model,
    affinityScopeId: `run:${runId}`,
    thinkingEnabled,
    reasoningEffort,
  });
  const runMetrics = new AgentRunMetricsCollector({
    runId,
    model,
    provider: providerForRequestedModel(model),
    startedAt: runStartedAt,
  });
  let runMetricRecorded = false;
  const recordRunMetricOnce = async (
    status: AgentCompletion["status"] | "failed",
    resolvedConversationId = conversationId
  ) => {
    if (runMetricRecorded) return;
    runMetricRecorded = true;
    await recordAuditEvent({
      userId,
      conversationId: resolvedConversationId,
      eventType: "agent_run_finished",
      severity: status === "completed" ? "info" : status === "failed" ? "error" : "warn",
      payload: { ...runMetrics.finish(status) },
    });
  };
  const skipProjectMaterials = input.capabilities.isQuickTask && input.capabilities.materialScope === "none";
  const selectedFileIds = skipProjectMaterials ? [] : input.capabilities.selectedFileIds;
  const mode = input.capabilities.mode;
  const manualSkillId = input.capabilities.manualSkillId;
  const skillOff = input.capabilities.skillOff;
  const isQuickTask = input.capabilities.isQuickTask;
  const materialScope = input.capabilities.materialScope;
  try {
  // 实时事件出口:所有 operational 事件和模型增量在发生时立即写入,
  // HTTP 适配层可以在模型生成期间就流式转发,而不是等整次运行结束再回放。
  // 用对象属性保存 controller:TS 对"仅闭包内赋值的变量"会窄化为 never,
  // 属性访问不受该分析影响。
  const outboundState: {
    controller: ReadableStreamDefaultController<AgentRuntimeEvent> | null;
  } = { controller: null };
  const outbound = new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      outboundState.controller = controller;
    },
  });
  const emitRuntimeEvent = (event: AgentRuntimeEvent) => {
    outboundState.controller?.enqueue(event);
  };
  // 手工 async iterator 包装:项目 lib 未启用 ReadableStream 的 Symbol.asyncIterator 类型,
  // 但运行时(Node 18+)原生支持,这里用 Reader 实现同等的契约。
  const outboundEvents: AsyncIterable<AgentRuntimeEvent> = {
    [Symbol.asyncIterator]() {
      const reader = outbound.getReader();
      return {
        next: () => reader.read(),
        return: async () => {
          await reader.cancel().catch(() => {});
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  // 任务 03.7：PDF/DOCX 附件在进入路由与适配器前完成本地文本提取/扫描页
  // 渲染；文本型文档内联进提示词，扫描件替换为页面图片交给最终多模态模型。
  let effectiveAttachments = attachments;
  let documentSections: string[] = [];
  try {
    const resolved = await resolveChatDocumentAttachments(attachments);
    effectiveAttachments = resolved.attachments;
    documentSections = resolved.textSections;
  } catch (error) {
    if (error instanceof DocumentExtractionError) {
      throw new AgentRuntimeError(400, error.message);
    }
    throw error;
  }
  const attachmentText = [
    await textAttachmentContext(effectiveAttachments),
    ...documentSections,
  ].filter(Boolean).join("\n\n");
  let effectivePrompt = [
    hiddenPrompt || message,
    attachmentText,
  ].filter(Boolean).join("\n\n");

  // 4. 校验项目与文件上下文
  let resourceContext;
  try {
    resourceContext = await new PrismaContextAssembler().assemble({
      userId,
      ...(projectId ? { projectId } : {}),
      selectedFileIds,
    });
  } catch (error) {
    if (error instanceof ContextAssemblyError) {
      throw new AgentRuntimeError(error.status, error.message);
    }
    throw error;
  }
  const {
    project,
    selectedFiles,
    selectedFileIds: uniqueFileIds,
  } = resourceContext;

  // 确保 Skill discovery 已完成；catalog / instructions / activate_skill enum 都依赖 skillRegistry。
  await ensureDiscovery();

  const agentRuntimeMode = resolveAgentRuntimeMode();
  const agentOrchestratorEnabled = agentRuntimeMode === "new";
  const manualWebSearchActive = effectiveWebSearchActive(
    model,
    input.capabilities.webSearchActive
  );
  let webSearchActive = manualWebSearchActive;
  const projectMode = mode || project?.type || "general";

  let systemPrompt = "";

  let reviewSources: ReviewSource[] = [];
  let completePageContext = false;
  let retrievedContext = "";
  let contextNotice: string | null = null;
  let retrievalSources: AgentSource[] = [];
  let imageSources: AgentSource[] = [];
  let namedImage: string | undefined;
  let projectRetrievalAttempted = false;
  let scopeSummary = "";
  const teachingRequest = isQuickTask ? (hiddenPrompt || message) : message;
  const intent = input.isolatedTurn ? null : learningIntent(teachingRequest);
  let directLookup = false;
  let quickTaskMaterialContext = "";
  let quickTaskMaterialSources: AgentSource[] = [];
  const projectMaterialQuickTask = Boolean(
    project && isQuickTask && materialScope !== "none"
  );

  // 任务 05.3—05.5：项目图片按引用直接进入本次请求——选中必达，未选时
  // 按文件名/描述匹配少量候选，整库快捷任务显式覆盖说明；不调用任何
  // 独立图像解析。图片 Buffer 只在请求内存在，持久化归 08。
  if (project && !skipProjectMaterials) {
    try {
      const uploads = effectiveAttachments.filter(item => item.mimeType.startsWith("image/"));
      const projectMedia = await resolveProjectMediaContext({
        userId,
        projectId: project.id,
        selectedFiles,
        maxCount: Math.max(0, MAX_MEDIA_IMAGES - uploads.length),
        maxBytes: Math.max(0, MAX_MEDIA_BYTES - uploads.reduce((sum, item) => sum + item.size, 0)),
        prompt: message,
        // isolatedTurn 不触发按名匹配的项目图片：Research 阶段的视觉输入只来自
        // 显式传入的附件（visual evidence），通用匹配只会把无关图片字节带进终审。
        includeProjectImages: !input.isolatedTurn && shouldUseProjectContext(
          effectivePrompt,
          uniqueFileIds,
          isQuickTask
        ),
        wholeCorpus:
          !input.isolatedTurn && projectMaterialQuickTask && materialScope === "project-corpus",
      });
      imageSources = projectMedia.sources;
      namedImage = projectMedia.namedImage;
      if (projectMedia.attachments.length > 0) {
        effectiveAttachments = [...effectiveAttachments, ...projectMedia.attachments];
      }
      if (projectMedia.coverageNote) {
        effectivePrompt = `${effectivePrompt}\n\n【项目图片覆盖说明】${projectMedia.coverageNote}`;
      }
    } catch (error) {
      logger.warn("project media context failed", { error: String(error) });
    }
  }

  if (projectMaterialQuickTask && project) {
    const prefetch = await prefetchProjectMaterialForQuickTask({
      userId,
      projectId: project.id,
      selectedFileIds: uniqueFileIds,
      attachedImageIds: imageSources.flatMap(source => source.fileId ? [source.fileId] : []),
      prompt: effectivePrompt,
    });
    if (prefetch.status !== "ok") {
      throw new AgentRuntimeError(400, prefetch.message);
    }
    reviewSources = prefetch.reviewSources ?? [];
    quickTaskMaterialContext = prefetch.context;
    quickTaskMaterialSources = prefetch.sources.map((source) => ({
      type: "project_file" as const,
      title: source.title,
      fileId: source.fileAssetId,
      snippet: source.snippet,
      metadata: {
        mode: "quick-task-prefetch",
        coverage: source.coverage,
        excerptFileCount: prefetch.excerptFileCount,
        unreadFileCount: prefetch.unreadFileCount,
        selectedOnly: prefetch.selectedOnly,
        readableFileCount: prefetch.readableFileCount,
        totalCandidateFileCount: prefetch.totalCandidateFileCount,
      },
    }));
    logger.debug("quick task material prefetch", {
      projectId: project.id,
      selectedOnly: prefetch.selectedOnly,
      readableFileCount: prefetch.readableFileCount,
      totalCandidateFileCount: prefetch.totalCandidateFileCount,
    });
  }

  if (project && !isQuickTask && !input.isolatedTurn) {
    const simpleTurn = !input.durable?.continuationMessages?.length && !manualWebSearchActive &&
      !manualSkillId && !hiddenPrompt && message.length <= 200;
    const plainRequest = simpleTurn && !effectiveAttachments.length;
    const inlineStudy = plainRequest && inlineStudyRequest(intent, message);
    if (simpleTurn && namedImage && effectiveAttachments.length === 1 &&
        !intent && singleDiagramQuestion(message, namedImage)) {
      directLookup = true;
      projectRetrievalAttempted = true;
    } else if (inlineStudy || shouldUseProjectContext(effectivePrompt, uniqueFileIds, isQuickTask)) {
      projectRetrievalAttempted = true;
      const scope = await loadMaterialAvailability(userId, project.id, uniqueFileIds);
      scopeSummary = `${scope.selected ? "已选" : "项目"}资料可读 ${scope.ready}/${scope.total} 份。`;
      const retrieval = await retrieveProjectContext({
        userId,
        projectId: project.id,
        selectedFileIds: uniqueFileIds,
        query: effectivePrompt,
        maxChars: isCorpusWideTask(effectivePrompt) ? 180_000 : 60_000,
        forceProjectContext: inlineStudy,
        ...(inlineStudy && { preferCompleteText: true }),
        loadQueryEmbedding: async () => {
          try {
            const bailianKey = await getProviderApiKey(userId, "bailian");
            return await embedQuery(effectivePrompt, bailianKey, { userId, projectId: project.id });
          } catch {
            return undefined;
          }
        },
      });
      const simpleLookup = !intent &&
        (["complete_location_lookup", "exact_phrase_location"].includes(retrieval.debug.path) || retrieval.debug.strategy === "table_comparison") &&
        !/生成|整理|导入|下载|导出|保存|绘[制图]|作图|画[一幅图]|[柱折饼]状?图|图表|解释|分析|推导|练习|出题|对比|联网|搜索网页|更新|创建|删除|重命名|总结|报告|实验|word|docx|excel|ppt|xlsx|latex|pdf\s*文件/i.test(message);
      directLookup = plainRequest && (simpleLookup || (inlineStudy && retrieval.debug.path === "complete_study_text"));
      reviewSources = retrieval.reviewSources ?? [];
      completePageContext = !retrieval.truncated && reviewSources.length > 0 &&
        reviewSources.length === retrieval.debug.candidateFileCount;
      retrievedContext = retrieval.context;
      contextNotice = [
        availabilityNotice(scope),
        retrieval.notice,
        retrieval.truncated ? "资料有节选或省略，不能声称已逐页读完。" : null,
      ].filter(Boolean).join(" ") || null;
      retrievalSources = retrieval.sources.map((source) => ({
        type: "project_file" as const,
        title: source.title,
        fileId: source.fileAssetId,
        snippet: source.snippet,
        ...(source.metadata && { metadata: source.metadata }),
      }));
      logger.debug("project context retrieval", { debug: retrieval.debug });
    }
  }

  const preflightRoute = !conversationId
    ? routeModel(null, effectiveAttachments, { requestedModel: model })
    : null;
  let preflightApiKey: string | null = null;
  if (preflightRoute) {
    try {
      preflightApiKey = await getProviderApiKey(userId, preflightRoute.provider);
    } catch (error) {
      throw new AgentRuntimeError(
        403,
        error instanceof ProviderAccessError
          ? error.message
          : "服务密钥暂时不可用"
      );
    }
  }

  // 6. 获取或创建对话
  let conversation;
  if (conversationId) {
    conversation = await conversationPersistence.findOwnedConversation({
      conversationId,
      userId,
    });
    if (!conversation) {
      throw new AgentRuntimeError(404, "对话不存在");
    }
    if (projectId && conversation.projectId !== projectId) {
      throw new AgentRuntimeError(400, "该对话不属于当前项目");
    }
    if (
      conversation.model !== model ||
      conversation.thinkingEnabled !== thinkingEnabled
    ) {
      conversation = await conversationPersistence.updateModelPreferences({
        conversationId: conversation.id,
        model,
        thinkingEnabled,
      });
    }
  } else {
    conversation = await conversationPersistence.createConversation({
      userId,
      // 先用首条消息/附件生成确定性标题，避免会话一创建就显示“新对话”；
      // 首轮回答结束后，标题接口再在后台精修，失败时保留这条标题。
      title: conversationBootstrapTitle(message, effectiveAttachments),
      model,
      thinkingEnabled,
      ...(project?.id ? { projectId: project.id } : {}),
    });
  }

  const skillRoute = routeSkill({
    message,
    hiddenPrompt,
    projectId: project?.id,
    selectedFileIds: uniqueFileIds,
    selectedFiles: selectedFiles.map((file) => ({
      id: file.id,
      name: file.originalName,
      mimeType: file.mimeType,
    })),
    webSearchActive: manualWebSearchActive,
    manualSkillId: manualSkillId || null,
    skillOff: skillOff || false,
    skillDisabled: isQuickTask
      ? true
      : conversation.skillDisabled || false,
    isQuickTask: isQuickTask || false,
  });
  webSearchActive =
    manualWebSearchActive ||
    (agentOrchestratorEnabled && skillRoute.webAccessRecommended);
  if (webSearchActive || skillRoute.source === "manual" && skillRoute.activeSkillId) directLookup = false;
  const planningEnabled =
    !directLookup && agentOrchestratorEnabled &&
    (skillRoute.profile === "research" || skillRoute.profile === "workflow");
  if (webSearchActive) {
    effectivePrompt = prependCurrentTimeContext(effectivePrompt);
  }

  try {
    systemPrompt = await assembleSystemPrompt({
      webSearchActive,
      projectId: project?.id,
      userId,
      mode: projectMode,
    });
  } catch (err) {
    // Graceful fallback: if UserRole tables aren't migrated yet or any
    // classification infra fails, use the old prompt system.
    logger.error("assembleSystemPrompt failed, falling back", { error: String(err) });
    const { getGlobalPrompt, getModePrompt } = await import("@/lib/ai/prompts");
    systemPrompt = getGlobalPrompt(webSearchActive);
    if (project) {
      systemPrompt = `${systemPrompt}\n\n${getModePrompt(projectMode)}`;
    }
  }

  const exercise = learningReview(intent, teachingRequest);
  const uiMessageId = input.durable?.intelligentUI && !input.isolatedTurn && !exercise?.hidden
    ? input.durable.assistantMessageId : undefined;
  if (uiMessageId) {
    systemPrompt += `\n\n${INTELLIGENT_UI_PROMPT}`;
    if (project) systemPrompt += `\n${PROJECT_UI_PROMPT}`;
  }
  let uiProjectFiles: ProjectFilesProjection | undefined;
  const uiRevisionSources: UISurface[] = [];
  if (uiMessageId && isUIRevisionRequest(message)) {
    const rows = await conversationPersistence.loadRecentUIRevisions(conversation.id, [uiMessageId]).catch((error) => {
      logger.warn("intelligent UI revision context unavailable", { errorName: error instanceof Error ? error.name : "unknown" });
      return [];
    });
    let budget = 32 * 1024;
    for (const { metadata } of rows) {
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
      const surface = readUISurface(metadata.intelligentUI);
      if (!surface) continue;
      budget -= new TextEncoder().encode(JSON.stringify(surface)).length;
      if (budget < 0) break;
      uiRevisionSources.push(surface);
    }
    if (uiRevisionSources.length) systemPrompt += `\n\n${uiRevisionContext(uiRevisionSources)}`;
  }

  if (project && hiddenPrompt) {
    systemPrompt = `${systemPrompt}\n\n【快捷任务指令】\n${hiddenPrompt}`;
  }

  // Skill 预注入（渐进披露优化）:
  // 低置信度时不强行选技能，但先给模型一份短目录，让它自己调用
  // skill.activate；高置信度或手动选择才在首轮前直接注入完整 instructions。
  if (!input.isolatedTurn && !skillOff && !conversation.skillDisabled && !isQuickTask && !directLookup) {
    const shortlist = intent ? [skillRoute.activeSkillId, "docx", "pdf", "xlsx", "pptx"].filter((id): id is string => !!id) : undefined;
    const skillCatalog = buildSkillCatalogPrompt(shortlist);
    if (skillCatalog) systemPrompt = `${systemPrompt}\n\n${skillCatalog}`;
  }
  if (skillRoute.activeSkillId && shouldPreInject(skillRoute)) {
    const activeSkill = skillRegistry.get(skillRoute.activeSkillId);
    if (activeSkill?.instructions) {
      systemPrompt = `${systemPrompt}\n\n<skill_content name="${activeSkill.skillId}">\n${activeSkill.instructions}\n</skill_content>`;
    }
  }
  if (!input.isolatedTurn) {
    const instruction = [subjectGuidance(teachingRequest), learningGuidance(intent, teachingRequest)].filter(Boolean).join("\n");
    if (instruction) systemPrompt += "\n\n" + instruction;
  }
  if (planningEnabled) {
    systemPrompt = `${systemPrompt}\n\n【任务计划】系统已发布本次任务的简短公开计划。仅在阶段发生变化时调用 plan.update，更新 1–6 条用户可见步骤；不要写入分析过程、隐藏提示或敏感内容，也不要附加 reason。步骤标题只能使用：明确研究问题与边界、明确交付目标与约束、收集可核验的资料、比较证据并形成结论、核验引用与不确定性、准备所需资料与操作、执行并记录关键结果、检查结果与下一步。计划交给执行时不应留待定项：每步须有可验证的完成判据；可查证的事实先探索再问，偏好类问题早问并给 2–4 个互斥选项与推荐默认。`;
  }
  if (agentOrchestratorEnabled) {
    systemPrompt = `${systemPrompt}\n\n【工具恢复】若工具结果包含 recoveryOfExecutionId，且你决定自动恢复该失败操作，请在下一次工具调用附带同名 recoveryOfExecutionId 字段。该字段只用于关联失败与恢复，不会传给工具处理器。`;
  }

  // 任务 05：附件不再触发强制路由；modelLock 只读兼容旧会话，新会话不写锁。
  const semesterReview = project && reviewSources.length && intent !== "practice" && intent !== "first_hint" ? createSemesterReview({
    userId, projectId: project.id, conversationId: conversation.id, agentExecutionId: input.durable?.executionId,
  }, [message, hiddenPrompt].filter(Boolean).join("\n"), reviewSources) : undefined;
  if (semesterReview) systemPrompt += "\n\n" + semesterReview.checklist;

  const modelRoute = routeModel(conversation, effectiveAttachments, {
    requestedModel: model,
  });
  runMetrics.setRoute({ model, provider: modelRoute.provider });

  // Build the active tool allowlist from the real tool registry.
  // isolatedTurn（Research 结构化阶段）：prompt 合同明确「不联网，不调用工具」，
  // 且项目工具 schema/前奏检索只会污染阶段输出并烧预算——工具面置空。
  const activeTools = input.isolatedTurn || directLookup
    ? []
    : isQuickTask
    ? buildAllowedTools({
        projectId: undefined,
        webSearchActive,
        activeSkillId: null,
        planningEnabled: false,
      }).filter((tool) => tool.toolId === "web.search" || tool.toolId === "web.fetch" || tool.toolId === "artifact.publish")
    : buildAllowedTools({
        projectId: project?.id,
        webSearchActive,
        activeSkillId: skillRoute.activeSkillId,
        planningEnabled,
      });

  if (activeTools.length > 0) {
    systemPrompt += "\n\n【工具执行】直接执行合法操作，不向用户请求批准。只有工具确认成功后才能说操作已完成。";
  }
  // If the complete set of numbered pages is already here, asking a second
  // writer to work from condensed window digests loses short formula conditions.
  const directReview = semesterReview && completePageContext && /docx|word/i.test(message) &&
    !/latex|排版模板|模拟卷|任务预算/i.test(message) &&
    activeTools.some(tool => tool.toolId === "artifact.publish");
  const directWord = Boolean(directReview && requestsDirectWord(message));
  const longReview = Boolean(semesterReview?.longReview && !directReview);
  if (longReview) {
    systemPrompt += "\n\n【整学期长文】按已识别的章节总数均匀安排篇幅，先确保最后一章也有足够空间。除用户另有长度要求外，全篇约两万字以内，合并重复例题，保留定义、公式、关键前提和一个典型解法。按节要求出处时文件名与页码要配对，不连写多个文件共用一个页码。";
  }
  const roundTools = directWord ? activeTools.filter(tool => tool.toolId === "artifact.publish") : activeTools;
  if (directWord) {
    systemPrompt += "\n\n【复习文档】当前已提供本轮全部文件的可读页文。只调用一次 artifact.publish，format 为 docx，content 为完整 Markdown。按实际章节逐节写核心定义、公式、条件、例题步骤和易错点，控制在约 2 万字内。合并重复内容，出处简短，保留公式结构。不要在聊天中重复正文。";
  } else if (directReview) {
    systemPrompt += "\n\n【复习文档】当前已提供本轮全部文件的可读页文。直接按章逐节整理完整 Markdown，用 artifact.publish 一次发布 Word，保留标题层级与公式条件。不将原页压缩为摘要交给其他撰写者。发布成功后仅简述交付。";
  } else if (activeTools.some((tool) => tool.toolId === "artifact.compose")) {
    systemPrompt += "\n\n【资料成果】用户明确请求从项目资料生成手册、模拟卷或长报告时，调用 artifact.compose。保留题量、答案解析、版式、指定章节和预算等要求；明确要求 LaTeX 时选择 latex-pdf。工具已返回下载链接后直接交付，不再重复调用文件工具。";
  }
  if (activeTools.some((tool) => tool.toolId === "document.walk")) {
    systemPrompt += "\n\n【文档读取】查询定位用 document.search；要求读全时先在内部核对文件范围，再用 document.toc、document.walk 和 document.read 按页或对象继续。枚举和检索命中不能代替正文阅读。只有具体页缺失必要图形、文本或公式时才调用 document.visual，并为每次调用指定页或对象。";
  }
  if (!directReview && activeTools.some((tool) => tool.toolId === "artifact.publish")) {
    systemPrompt += "\n\n【文件交付】用户要求生成、保存、导出或下载具体文件时，使用适合任务的成果物工具。已有完整 Markdown 正文时调用 artifact.publish；若用户要求根据项目资料生成长文档，优先用可用的 artifact.compose。不要先把完整文档重复发到聊天。按用户指定的格式交付；要文档文件但未指定格式时用 docx。Excel 每个有数据的表加标题及表头；PowerPoint 每主题一个二级标题，写要点而非长段。文件名不带扩展名。涉及上传资料时保留来源（文件名及可用页码），按用户要求决定正文是否显示。资料无法读取或覆盖不全时如实指出。成功后简述交付内容，系统会显示下载按钮；最终没有可下载文件时必须说明。";
  }

  if (agentRuntimeMode === "shadow") {
    const candidateWebSearchActive =
      manualWebSearchActive || skillRoute.webAccessRecommended;
    const candidatePlan = buildPlannedToolCalls({
      prompt: effectivePrompt,
      profile: skillRoute.profile,
      projectId: project?.id,
      selectedFileIds: uniqueFileIds,
      webAccessRecommended: candidateWebSearchActive,
    });
    logger.info("agent runtime shadow comparison", {
      runtimeMode: agentRuntimeMode,
      ...compareRuntimeDecisions({
        legacy: {
          skillId: conversation.activeSkillId,
          webSearchActive,
          plannedToolIds: [],
        },
        candidate: {
          skillId: skillRoute.activeSkillId,
          webSearchActive: candidateWebSearchActive,
          plannedToolIds: candidatePlan.map((call) => call.name),
        },
      }),
    });
  }

  let publicPlan: ReturnType<typeof buildInitialAgentPlan> = null;
  const discoveredSources: AgentSource[] = [];
  const emitAgentEvent = (event: AgentEvent) => {
    if (event.type === "tool_source_discovered") discoveredSources.push(event.source);
    emitRuntimeEvent(event);
    if (event.type === "plan_updated") publicPlan = event.plan;
    runMetrics.observeAgentEvent(event);
  };
  let retrievalExplanationEmitted = false;
  const explainRetrieval = (sourceCount: number, sourceLabel = "项目资料") => {
    if (retrievalExplanationEmitted) return;
    retrievalExplanationEmitted = true;
    emitAgentEvent({
      type: "capability_explained",
      capability: "retrieval",
      title: sourceCount ? "已检索资料" : "未找到相关来源",
      reason: scopeSummary || `本次检索范围为${sourceLabel}。`,
      detail:
        sourceCount > 0
          ? `已纳入 ${sourceCount} 条可引用来源。`
          : "没有找到可核验的来源；回答会明确这一限制。",
    });
  };
  const toolRunner = createPrismaToolRunner();
  const sessionApprovals = await new PrismaToolExecutionAdapter()
    .loadSessionApprovals({
      userId,
      conversationId: conversation.id,
    });

  if (agentOrchestratorEnabled) {
    const initialPlan = buildInitialAgentPlan({
      profile: skillRoute.profile,
      prompt: effectivePrompt,
    });
    if (initialPlan) {
      publicPlan = initialPlan;
      emitAgentEvent({ type: "plan_updated", plan: initialPlan, source: "runtime" });
    }
    if (skillRoute.suggestions.length > 0) {
      emitAgentEvent({
        type: "skill_suggested",
        suggestions: skillRoute.suggestions,
      });
    }
    const skillData = {
      activeSkillId: skillRoute.activeSkillId,
      activeSkillVersion: skillRoute.activeSkillId ? skillRegistry.get(skillRoute.activeSkillId)?.version ?? "1.0.0" : null,
      activeSkillSource: skillRoute.activeSkillId ? skillRoute.source : null,
      activeSkillStatus: skillRoute.activeSkillId ? skillRoute.status : null,
      skillDisabled: skillOff === true ? true : manualSkillId ? false : undefined,
    };

    if (skillRoute.activeSkillId) {
      const skill = skillRegistry.get(skillRoute.activeSkillId);
      const skillVersion = skill?.version ?? "1.0.0";
      conversation = await conversationPersistence.updateSkillState({
        conversationId: conversation.id,
        ...skillData,
      });
      await conversationPersistence.recordSkillActivation({
        conversationId: conversation.id,
        skillId: skillRoute.activeSkillId,
        version: skillVersion,
        source: skillRoute.source,
        statusAtActivation: skillRoute.status,
        confidence: skillRoute.confidence,
        reason: skillRoute.reason,
        missingInfo: skillRoute.missingInfo,
      });
      emitAgentEvent({
        type: "skill_activated",
        skillId: skillRoute.activeSkillId,
        version: skillVersion,
        status: skillRoute.status === "none" ? undefined : skillRoute.status,
        reason: skillRoute.reason,
      });
      emitAgentEvent({
        type: "capability_explained",
        capability: "skill",
        title: "已选择任务能力",
        reason: skillRoute.reason,
        detail: `已启用 ${skill?.displayName ?? skillRoute.activeSkillId}。`,
      });
    } else if (conversation.activeSkillId || skillOff === true) {
      const deactivatedSkillId = conversation.activeSkillId;
      conversation = await conversationPersistence.updateSkillState({
        conversationId: conversation.id,
        ...skillData,
      });
      if (deactivatedSkillId) {
        await conversationPersistence.deactivateSkill({
          conversationId: conversation.id,
          skillId: deactivatedSkillId,
        });
        emitAgentEvent({ type: "skill_deactivated", skillId: deactivatedSkillId });
      }
    }
  }

  if (webSearchActive) {
    emitAgentEvent({
      type: "web_access_enabled",
      mode: "auto",
      reason: "联网能力已默认开放，模型按需检索",
    });
  }

  let apiKey = preflightRoute?.provider === modelRoute.provider
    ? preflightApiKey
    : null;
  if (!apiKey) {
    try {
      apiKey = await getProviderApiKey(userId, modelRoute.provider);
    } catch (error) {
      throw new AgentRuntimeError(
        403,
        error instanceof ProviderAccessError
          ? error.message
          : "服务密钥暂时不可用"
      );
    }
  }

  // 7. 获取对话历史
  // isolatedTurn（Research 结构化阶段等一次性调用）：prompt 自包含，模型上下文
  // 只含 system + 本轮，不重放历史——历史重放会把之前每次阶段调用的 prompt 与
  // JSON 输出全部重发，是研究执行链路 token 消耗的大头。消息仍照常落库。
  const history = input.isolatedTurn
    ? []
    : await conversationPersistence.loadHistory(
        conversation.id,
        input.durable
          ? [input.durable.userMessageId, input.durable.assistantMessageId]
          : []
      );

  // 9. 保存用户消息
  if (!input.durable) {
    const userMessage = await conversationPersistence.createUserMessage({
      conversationId: conversation.id,
      content: message,
    });
    // 任务 08.3：本轮图片附件已在上传阶段落库（pending），这里绑定到用户消息。
    if (input.clientRunKey && input.prompt.attachments.length > 0) {
      await bindChatAttachmentsToMessage({
        userId,
        clientRunKey: input.clientRunKey,
        messageId: userMessage.id,
      });
    }
  }

  // 任务 08.6：历史图片按资源 ID 重新鉴权，在剩余预算内随本次请求重新携带，
  // 让"接着上次那张图继续问"不需要重新上传；不会无限回传全部历史图片。
  // isolatedTurn 没有历史可回传，且阶段调用不应触发按名匹配的历史图片。
  const currentImageAttachments = effectiveAttachments.filter((attachment) =>
    attachment.mimeType.startsWith("image/")
  );
  const historyMedia = input.isolatedTurn || (directLookup && namedImage)
    ? { attachments: [], note: null as string | null }
    : await resolveConversationMediaContext({
        history,
        prompt: message,
        maxCount: Math.max(0, MAX_MEDIA_IMAGES - currentImageAttachments.length),
        maxBytes: Math.max(
          0,
          MAX_MEDIA_BYTES -
            currentImageAttachments.reduce((total, item) => total + item.size, 0)
        ),
      });
  if (historyMedia.attachments.length > 0) {
    effectiveAttachments = [
      ...effectiveAttachments,
      ...historyMedia.attachments,
    ];
  }
  if (historyMedia.note) {
    effectivePrompt = `${effectivePrompt}\n\n【历史图片说明】${historyMedia.note}`;
  }

  let orchestratorToolContext = "";
  const preludeAttemptedCalls: Array<{
    toolId: string;
    arguments: Record<string, unknown>;
  }> = [...(input.durable?.completedToolCalls ?? [])];
  const preludePendingExecutionIds: string[] = [];
  const initialSources = aggregateSources([
    ...retrievalSources, ...quickTaskMaterialSources, ...imageSources,
  ], Infinity);
  if (initialSources.length) emitAgentEvent({ type: "sources_updated", sources: initialSources });
  if (projectMaterialQuickTask || projectRetrievalAttempted) explainRetrieval(initialSources.length);
  if (agentOrchestratorEnabled && !isQuickTask && !input.isolatedTurn && !directLookup) {
    // A resumed v2 turn already contains the approved tool call and its durable
    // output. Re-running the deterministic prelude here could repeat a side
    // effect before the provider even sees that output.
    // isolatedTurn（Research 阶段）不做 planned-calls 前奏：阶段 prompt 自包含，
    // 前奏检索只会注入与阶段无关的项目/网页上下文并烧预算。
    const plannedCalls = input.durable?.continuationMessages?.length
      ? []
      : buildPlannedToolCalls({
          prompt: effectivePrompt,
          profile: skillRoute.profile,
          projectId: project?.id,
          selectedFileIds: uniqueFileIds,
          webAccessRecommended: webSearchActive,
        }).filter((call) => !retrievedContext ||
          (call.name !== "project_files.read" && call.name !== "project_rag.search"));

    if (plannedCalls.length > 0) {
      const toolRun = await executePlannedToolCalls({
        profile: skillRoute.profile,
        plannedCalls,
        runTool: async (call: PlannedToolCall) => {
          if (input.signal.aborted) {
            return { status: "failed", error: "request_cancelled" };
          }
          const result = await toolRunner.run(
            {
              call: { id: call.id, toolId: call.name, arguments: call.input },
              context: {
                userId,
                conversationId: conversation.id,
                projectId: project?.id,
                selectedFileIds: uniqueFileIds,
                skillId: skillRoute.activeSkillId ?? undefined,
                webSearchActive,
                runId,
                agentExecutionId: input.durable?.executionId,
                signal: input.signal,
                sessionApprovals,
              },
            },
            emitAgentEvent
          );
          if (result.status === "succeeded") {
            return { status: "succeeded", summary: result.summary };
          }
          if (result.status === "pending_approval") {
            return {
              status: "pending_approval",
              executionId: result.executionId,
            };
          }
          return {
            status: "failed",
            error: result.error,
          };
        },
      });
      if (uiMessageId && project) {
        const list = toolRun.results.find(({ call, status }) => status === "succeeded" &&
          call.name === "project_files.list" && (call.input.projectId === undefined || call.input.projectId === project.id));
        uiProjectFiles = projectFilesForUI(list?.summary);
      }
      preludePendingExecutionIds.push(...toolRun.pendingExecutionIds);
      orchestratorToolContext = toolRun.contextMessage;
      preludeAttemptedCalls.push(
        ...toolRun.results.map((item) => ({
            toolId: item.call.name,
            arguments: item.call.input,
          }))
      );
      // Persisted tool results can be replayed without a new discovery event.
      discoveredSources.push(...toolRun.sources);
      if (toolRun.sources.length || plannedCalls.some((call) => call.name === "project_rag.search")) {
        explainRetrieval(toolRun.sources.length,
          toolRun.sources.some((source) => source.type === "project_file") ? "项目资料" : "联网资料");
      }
      if (toolRun.stopReason && process.env.AGENT_DEBUG_EVENTS === "1") {
        emitAgentEvent({
          type: "tool_loop_stop_reason",
          reason: toolRun.stopReason,
        });
      }
    }
  }

  // 10. 构建 DeepSeek 消息数组（system prompt 在最前）
  const materialContext = quickTaskMaterialContext
    ? `# 项目资料\n\n${quickTaskMaterialContext}`
    : "";
  const toolContext = [materialContext, orchestratorToolContext]
    .filter(Boolean)
    .join("\n\n");
  const userPromptWithTools = toolContext
    ? `${toolContext}\n\n# 用户问题\n\n${effectivePrompt}`
    : effectivePrompt;
  const promptWithNotice = contextNotice
    ? `${userPromptWithTools}\n\n[系统提示：${contextNotice}]`
    : userPromptWithTools;
  const contextualUserMessage = retrievedContext
    ? `# 项目资料\n\n${retrievedContext}\n\n# 用户问题\n\n${promptWithNotice}`
    : promptWithNotice;

  const currentTurnMessages: DeepSeekMessage[] = input.durable
    ?.continuationMessages?.length
    ? [
        { role: "user", content: contextualUserMessage },
        ...input.durable.continuationMessages,
      ]
    : [{ role: "user", content: contextualUserMessage }];
  function withHistory(past: Pick<DeepSeekMessage, "role" | "content">[]) {
    const preamble = { role: "system", content: systemPrompt };
    const previous = past.map(({ role, content }) => ({ role, content }));
    if (cacheExperiments.adaptivePromptOrdering.enabled && !input.durable?.continuationMessages?.length) {
      return reorderMessagesForCache(
        [preamble, ...previous, { role: "user", content: promptWithNotice }] as { role: string; content: string }[],
        systemPrompt, retrievedContext, cacheExperiments.adaptivePromptOrdering
      ) as DeepSeekMessage[];
    }
    return [preamble, ...previous, ...currentTurnMessages];
  }

  let messages = withHistory([...history.filter(isHistorySummary), ...history.filter(m => !isHistorySummary(m))]);

  // 上下文窗口预算检查与自动压缩
  const budgetCheck = checkContextBudget(messages);
  if (budgetCheck.status === "warn") {
    emitAgentEvent({
      type: "context_budget_warning",
      tokens: budgetCheck.tokens,
      budget: budgetCheck.budget,
      ratio: budgetCheck.ratio,
    });
  }

  if (budgetCheck.status === "compress" || budgetCheck.status === "overflow") {
    try {
      const messageIds = compressionIds(history);
      const compressionResult = messageIds.length ? await compressHistory({
        apiKey: (await getTextCompletionAccess(userId)).apiKey,
        usageScope: { userId, conversationId: conversation.id, projectId: project?.id },
        messages: history,
      }) : null;
      if (compressionResult) {
        await conversationPersistence.createContextSummary({
          conversationId: conversation.id,
          content: summaryContent(compressionResult.summary),
          compressedCount: compressionResult.compressedCount,
          messageIds,
        });
        messages = withHistory(buildCompressedMessages(history, compressionResult.summary));
        const reCheck = checkContextBudget(messages);
        emitAgentEvent({
          type: "context_budget_compressed",
          tokens: reCheck.tokens,
          budget: reCheck.budget,
          ratio: reCheck.ratio,
          compressedCount: compressionResult.compressedCount,
        });
        if (reCheck.status === "overflow") {
          emitAgentEvent({
            type: "context_budget_overflow",
            tokens: reCheck.tokens,
            budget: reCheck.budget,
            ratio: reCheck.ratio,
          });
          throw new AgentRuntimeError(
            400,
            "上下文过长，请新建对话或输入 /compact 压缩历史"
          );
        }
      } else if (budgetCheck.status === "overflow") {
        emitAgentEvent({ type: "context_budget_overflow", tokens: budgetCheck.tokens, budget: budgetCheck.budget, ratio: budgetCheck.ratio });
        throw new AgentRuntimeError(400, "本轮内容超过上下文上限，请缩小资料范围或分段提问");
      }
    } catch (err) {
      if (err instanceof AgentRuntimeError) throw err;
      logger.error("上下文压缩失败", { conversationId: conversation.id });
      if (budgetCheck.status === "overflow") {
        emitAgentEvent({
          type: "context_budget_overflow",
          tokens: budgetCheck.tokens,
          budget: budgetCheck.budget,
          ratio: budgetCheck.ratio,
        });
        throw new AgentRuntimeError(
          400,
          "上下文过长，请新建对话或输入 /compact 压缩历史"
        );
      }
    }
  }

  const routedMessages = messages;

  // 11. 调用模型
  let streamResult: ProviderRound;
  let adapter: ReturnType<typeof createProviderAdapter> | undefined;
  try {
    adapter = createProviderAdapter(modelRoute.provider, apiKey, undefined, modelBinding);
    const budgetDecision = await enforceModelBudget({
      userId,
      estimatedMicros: estimateRequestMicros({
        model,
        ...((directWord || longReview) && { maxOutputTokens: responsesOutputBudget({ model, thinkingEnabled, reasoningEffort, directWord, longReview }) }),
        inputText: routedMessages.map((message) => String(message.content ?? "")).join("\n"),
      }),
    });
    if (budgetDecision && !budgetDecision.allowed) {
      throw new AgentRuntimeError(
        402,
        "本月/本日模型预算已用尽，请联系管理员调整预算后再试"
      );
    }
    if (preludePendingExecutionIds.length > 0) {
      streamResult = createTextProviderRound(
        routedMessages,
        "等待用户批准工具操作后继续。"
      );
    } else {
      // Emit for every run so the client can show actual model use without
      // exposing provider internals or pretending a preset model matrix.
      emitAgentEvent({
        type: "model_adapter_selected",
        selectionMode: executionRoute.selectionMode,
        executionProfile: executionRoute.profile,
        provider: modelRoute.provider,
        model,
        fallback: adapterFallbackEvent(adapter.toolProtocol(activeTools)),
      });
      streamResult = await adapter.startRound({
        model,
        messages: routedMessages,
        thinkingEnabled,
        reasoningEffort,
        activeTools: roundTools,
        ...(directWord && { directWord }),
        ...(longReview && { longReview }),
        attachments: effectiveAttachments,
        signal: input.signal,
      });
    }
  } catch (err) {
    // 未映射错误统一兜底为 502 之前，先把原始错误类型落日志：生产上
    // ECONNRESET/超时类失败被吞进兜底文案，无法区分供应商故障与本地网络问题。
    logger.warn("provider startRound failed", {
      model,
      provider: modelRoute.provider,
      errorName: err instanceof Error ? err.name : typeof err,
      errorMessage: err instanceof Error ? err.message : String(err),
      errorCause: err instanceof Error && err.cause ? (err.cause instanceof Error ? err.cause.message : String(err.cause)) : undefined,
    });
    throw (
      mapProviderError(err) ??
      new AgentRuntimeError(502, "无法连接模型服务，请稍后重试")
    );
  }

  // 11.5 Runtime-owned provider/tool loop.
  if (!adapter) {
    throw new Error("Provider adapter was not initialized");
  }

  // 提前创建助手消息占位,让 metadata.messageId 在 SSE 响应头可用。
  const assistantMessage = input.durable
    ? { id: input.durable.assistantMessageId }
    : await conversationPersistence.createAssistantMessage({
        conversationId: conversation.id,
        sources: [],
      });

  // 14. 首次对话更新标题(与模型生成并行,不阻塞流)。
  if (!conversationId) {
    conversationPersistence
      .updateTitle({
        conversationId: conversation.id,
        title: message.slice(0, 100).replace(/\n/g, " "),
      })
      .catch(() => {});
  }

  // 模型请求已发起(startRound 完成),run 立即返回:
  // loop + 持久化移到后台执行,模型增量经 onModelEvent / outbound 实时送达,
  // 前端不必等整次生成结束才看到内容。
  let resolveCompletion!: (value: AgentCompletion) => void;
  let rejectCompletion!: (reason?: unknown) => void;
  const completion = new Promise<AgentCompletion>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  void completion.catch((error) => {
    logger.error("保存助手消息失败", { error: String(error) });
  });

  void (async () => {
    try {
      const forwardModelEvent = (value: ProviderStreamEvent) => {
        runMetrics.observeProviderEvent(value);
        if (value.type === "usage") {
          emitRuntimeEvent({ type: "usage", usage: normalizeUsage(value.usage) });
        } else {
          emitRuntimeEvent(value);
        }
      };
      if (preludePendingExecutionIds.length === 0) {
        emitRuntimeEvent({
          type: "model_started",
          provider: modelRoute.provider,
          model,
        });
      }

      let loopResult: AgentLoopResult;
      if (preludePendingExecutionIds.length > 0) {
        loopResult = {
          status: "awaiting_approval",
          finalRound: streamResult,
          pendingExecutionIds: preludePendingExecutionIds,
          stopReason: "approval_required",
          usage: null,
        };
      } else {
        try {
          loopResult = await runAgentLoop({
            provider: adapter,
            initialRound: streamResult,
            model,
            thinkingEnabled,
            reasoningEffort,
            activeTools: roundTools,
            ...(directWord && { directWord }),
            ...(exercise?.hidden && { withholdSolutions: true }),
            ...(longReview && { longReview }),
            ...(semesterReview?.reviewTableOnly && { reviewTableOnly: true }),
            messages: streamResult.requestMessages,
            context: {
              userId,
              conversationId: conversation.id,
              projectId: project?.id,
              selectedFileIds: uniqueFileIds,
              skillId: skillRoute.activeSkillId ?? undefined,
              webSearchActive,
              runId,
              agentExecutionId: input.durable?.executionId,
              ...(semesterReview && { reviewDraft: semesterReview.reviewDraft }),
              ...(exercise && { reviewDraft: exercise.reviewDraft }),
              sessionApprovals,
            },
            signal: input.signal,
            toolRunner,
            emit: emitAgentEvent,
            audit: recordAuditEvent,
            preAttemptedCalls: preludeAttemptedCalls,
            onModelEvent: forwardModelEvent,
            onRoundUsage: async ({ round, usage }) => {
              const hit = usage.prompt_cache_hit_tokens ?? 0;
              const miss = Math.max(
                usage.prompt_cache_miss_tokens ?? 0,
                usage.prompt_tokens - hit,
                0
              );
              const recorded = await recordModelCallUsage({
                userId,
                conversationId: conversation.id,
                projectId: project?.id,
                messageId: assistantMessage.id,
                model,
                provider: adapter.provider,
                inputCacheHitTokens: hit,
                inputCacheMissTokens: miss,
                outputTokens: usage.completion_tokens,
                totalTokens: usage.total_tokens,
                // 峰谷档按回合开始时间冻结，恢复执行也不重算。
                requestStartedAt: input.durable?.requestStartedAt ?? new Date(runStartedAt),
                agentExecutionId: input.durable?.executionId,
                callRole: "main",
                modelBinding,
                callKey: `${runId}:${executionAttempt}:${round}:main`,
              });
              callCreditsConsumed += recorded.credits;
              perCallUsageRecorded = true;
            },
            ...(uiMessageId ? { intelligentUI: {
              surfaceId: uiMessageId,
              projectFiles: uiProjectFiles,
              revisionSources: uiRevisionSources,
              allowRepair: async (prompt) => {
                const decision = await enforceModelBudget({ userId, estimatedMicros: estimateRequestMicros({ model, inputText: prompt }) });
                return decision?.allowed !== false;
              },
              onPreview: (round, groups, reset, prepare) => {
                if (groups.length > 0) runMetrics.observeIntelligentUIPreview();
                emitRuntimeEvent({ type: "ui_preview", round, groups, reset, prepare });
              },
            } } : {}),
          });
        } catch (error) {
          if (directWord && !input.signal.aborted) {
            // This is after response headers. A replay could bill the same
            // long generation twice, or duplicate an already committed file.
            throw new AgentRuntimeError(422, error instanceof WordDeliveryError
              ? error.message : "Word 文档生成中断，未获得完整下载结果。请检查成果列表后按章节生成。");
          }
          const mapped = mapProviderError(error);
          if (mapped) throw mapped;
          throw error;
        }
      }
      streamResult = loopResult.finalRound;
      if (publicPlan) {
        emitAgentEvent({
          type: "plan_updated",
          plan: finalizeAgentPlan(publicPlan, loopResult.status),
          source: "runtime",
        });
      }
      if (loopResult.stopReason && process.env.AGENT_DEBUG_EVENTS === "1") {
        emitAgentEvent({
          type: "tool_loop_stop_reason",
          reason: loopResult.stopReason,
        });
      }

      const messageSources = aggregateSources([...initialSources, ...discoveredSources], Infinity);
      if (messageSources.length > initialSources.length) {
        emitAgentEvent({ type: "sources_updated", sources: messageSources });
      }
      const persistAndComplete = (events: ReadableStream<ProviderStreamEvent>) =>
        accumulateAndSaveEvents(
          observeProviderEvents(events, runMetrics),
          conversation.id,
          assistantMessage.id,
          userId,
          model,
          modelRoute.provider,
          streamResult.getUsage,
          messageSources,
          loopResult.status,
          conversationPersistence,
          Boolean(input.durable),
          !input.durable,
          input.durable?.priorUsage ?? null,
          loopResult.usage ?? null,
          // 峰谷计费档按请求开始时间冻结
          new Date(runStartedAt),
          modelBinding,
          streamResult.getTruncationReason?.() ?? null,
          priorCredits + callCreditsConsumed,
          perCallUsageRecorded
        )
          .then(async (result) => {
            runMetrics.recordUsage(result.usage);
            await recordRunMetricOnce(result.status, conversation.id);
            resolveCompletion({
              ...result,
              creditsConsumed: priorCredits + callCreditsConsumed,
              modelBinding,
              ...(loopResult.intelligentUI ? { intelligentUI: loopResult.intelligentUI } : {}),
            });
          })
          .catch(async (error) => {
            await recordRunMetricOnce("failed", conversation.id);
            rejectCompletion(error);
          });

      if (preludePendingExecutionIds.length > 0) {
        // 等待审批的静态文本轮没有经过 runAgentLoop,内容尚未转发:
        // tee 后一路径持久化,另一路径实时转发给前端。
        const [clientStream, persistenceStream] = streamResult.events.tee();
        void persistAndComplete(persistenceStream);
        const reader = clientStream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            forwardModelEvent(value);
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        // loop 已通过 onModelEvent 把各轮增量实时转发给前端;
        // 这里只消费 finalRound 用于持久化,不再重复转发。
        void persistAndComplete(streamResult.events);
      }

      emitRuntimeEvent({
        type: "completed",
        conversationId: conversation.id,
        messageId: assistantMessage.id,
      });
      outboundState.controller?.close();
    } catch (error) {
      logger.error("agent runtime background execution failed", {
        error: String(error),
      });
      try {
        outboundState.controller?.error(error);
      } catch {
        // outbound 已关闭,忽略。
      }
      rejectCompletion(error);
    }
  })();

  const metadata: AgentRun["metadata"] = {
    conversationId: conversation.id,
    messageId: assistantMessage.id,
    provider: modelRoute.provider,
    model,
    runtimeMode: agentRuntimeMode,
    runtimeVersion: "1",
    toolProtocol: adapter.toolProtocol(activeTools),
    ...(input.durable
      ? { agentExecutionId: input.durable.executionId }
      : {}),
  };

  return {
    metadata,
    events: outboundEvents,
    completion,
  };
  } catch (error) {
    await recordRunMetricOnce("failed");
    throw error;
  }
}

export class DefaultAgentRuntime implements AgentRuntime {
  run(input: AgentRunInput): Promise<AgentRun> {
    return runAgentRuntime(input);
  }
}

export const agentRuntime: AgentRuntime = new DefaultAgentRuntime();

function mapProviderError(error: unknown): AgentRuntimeError | null {
  if (error instanceof ResponsesConfigurationError) {
    return new AgentRuntimeError(error.status, error.message);
  }
  if (error instanceof ResponsesHttpError) {
    return new AgentRuntimeError(error.status >= 400 && error.status < 500 ? error.status : 502, error.message, { responsesStatus: error.status });
  }
  if (error instanceof ResponsesTimeoutError) {
    return new AgentRuntimeError(504, "模型服务响应超时，请稍后重试", { reason: "timeout", timeoutMs: error.timeoutMs });
  }
  if (error instanceof ResponsesConnectTimeoutError) {
    return new AgentRuntimeError(504, "模型服务连接超时，请稍后重试", { reason: "connect_timeout", timeoutMs: error.timeoutMs });
  }
  if (error instanceof ResponsesStreamInterruptedError) {
    return new AgentRuntimeError(502, error.reason === "eof_without_terminal" ? "模型服务连接中断，请稍后重试" : "无法连接模型服务，请稍后重试", { reason: error.reason });
  }
  if (error instanceof ResponsesModelError || error instanceof ResponsesSerializationError) {
    return new AgentRuntimeError(400, error.message);
  }
  if (error instanceof BailianQwenError) {
    const status =
      error.status >= 400 && error.status < 500 ? error.status : 502;
    return new AgentRuntimeError(status, error.message, {
      bailianStatus: error.status,
    });
  }
  if (error instanceof DeepSeekError) {
    // 4xx are request-side errors; network/5xx failures map to bad gateway.
    const status =
      error.status >= 400 && error.status < 500 ? error.status : 502;
    return new AgentRuntimeError(status, error.message, {
      deepseekStatus: error.status,
    });
  }
  return null;
}

function observeProviderEvents(
  stream: ReadableStream<ProviderStreamEvent>,
  metrics: AgentRunMetricsCollector
): ReadableStream<ProviderStreamEvent> {
  return new ReadableStream<ProviderStreamEvent>({
    async start(controller) {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          metrics.observeProviderEvent(value);
          controller.enqueue(value);
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      } finally {
        reader.releaseLock();
      }
    },
    async cancel(reason) {
      await stream.cancel(reason).catch(() => {});
    },
  });
}

function normalizeUsage(usage: {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
}): AgentUsage {
  return {
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
    promptCacheHitTokens: usage.prompt_cache_hit_tokens,
    promptCacheMissTokens: usage.prompt_cache_miss_tokens,
  };
}

export async function accumulateAndSave(
  stream: ReadableStream<Uint8Array>,
  conversationId: string,
  messageId: string,
  userId: string,
  model: AgentRunInput["model"]["requestedModel"],
  provider: AgentCompletion["provider"],
  getUsage: () => {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  } | null,
  sources: AgentSource[] = [],
  completionStatus: AgentCompletion["status"] = "completed",
  persistence: ConversationPersistence = new PrismaConversationAdapter(),
  options: {
    preserveEmptyMessage?: boolean;
    persistTokenUsage?: boolean;
    priorUsage?: AgentUsage | null;
    loopUsage?: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      prompt_cache_hit_tokens?: number;
      prompt_cache_miss_tokens?: number;
    } | null;
    /** 请求开始时间；DeepSeek 峰谷计费档按它冻结 */
    requestStartedAt?: Date | null;
    /** 已逐次入账的信用点合计；仅在 perCallUsageRecorded 时生效 */
    creditsConsumed?: number;
    perCallUsageRecorded?: boolean;
  } = {}
): Promise<AgentCompletion> {
  return accumulateAndSaveEvents(
    normalizeProviderEventStream(stream),
    conversationId,
    messageId,
    userId,
    model,
    provider,
    getUsage,
    sources,
    completionStatus,
    persistence,
    options.preserveEmptyMessage ?? false,
    options.persistTokenUsage ?? true,
    options.priorUsage ?? null,
    options.loopUsage ?? null,
    options.requestStartedAt ?? null,
    null,
    null,
    options.creditsConsumed ?? 0,
    options.perCallUsageRecorded ?? false
  );
}

async function accumulateAndSaveEvents(
  stream: ReadableStream<ProviderStreamEvent>,
  conversationId: string,
  messageId: string,
  userId: string,
  model: AgentRunInput["model"]["requestedModel"],
  provider: AgentCompletion["provider"],
  getUsage: () => {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  } | null,
  sources: AgentSource[],
  completionStatus: AgentCompletion["status"],
  persistence: ConversationPersistence,
  preserveEmptyMessage = false,
  persistTokenUsage = true,
  priorUsage: AgentUsage | null = null,
  loopUsage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  } | null = null,
  requestStartedAt: Date | null = null,
  binding: unknown = null,
  truncationReason: string | null = null,
  creditsConsumed = 0,
  perCallUsageRecorded = false
): Promise<AgentCompletion> {
  const reader = stream.getReader();
  let fullContent = "";
  let fullReasoning = "";
  let completionUsage: AgentUsage | null = null;
  let streamError: unknown;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      if (value.type === "text_delta") fullContent += value.text;
      if (value.type === "reasoning_delta") fullReasoning += value.text;
    }
  } catch (error) {
    streamError = error;
  } finally {
    reader.releaseLock();
  }

  // loopUsage 是 runAgentLoop 逐轮累计的全部轮次用量;仅在未经过
  // 工具循环(或循环未产出用量)时回退到最后一轮的 getUsage()。
  const usage = loopUsage ?? getUsage();
  if (usage) {
    const promptTokens = usage?.prompt_tokens ?? 0;
    const completionTokens = usage?.completion_tokens ?? 0;
    const hitTokens = usage?.prompt_cache_hit_tokens ?? 0;
    const missTokens = Math.max(
      usage?.prompt_cache_miss_tokens ?? 0,
      promptTokens - hitTokens,
      0
    );
    completionUsage = {
      promptTokens,
      completionTokens,
      totalTokens: usage?.total_tokens ?? promptTokens + completionTokens,
      promptCacheHitTokens: hitTokens,
      promptCacheMissTokens: missTokens,
    };
  }
  const persistedUsage = mergeAgentUsage(priorUsage, completionUsage);

  if (fullContent || fullReasoning) {

    await persistence.completeAssistantMessage({
      messageId,
      content: sanitizeModelText(fullContent) || "（模型未输出正文）",
      reasoningContent: sanitizeModelText(fullReasoning) || null,
      tokenCount: persistedUsage?.totalTokens ?? null,
      provider,
      cacheHitTokens: persistedUsage?.promptCacheHitTokens || null,
      cacheMissTokens: persistedUsage?.promptCacheMissTokens || null,
      sources,
      ...(truncationReason ? { metadata: { outputTruncated: truncationReason } } : {}),
    });

    if (persistTokenUsage && completionUsage) {
      const usageInput = {
        userId,
        conversationId,
        messageId,
        model,
        provider,
        inputCacheHitTokens: completionUsage.promptCacheHitTokens ?? 0,
        inputCacheMissTokens: completionUsage.promptCacheMissTokens ?? 0,
        outputTokens: completionUsage.completionTokens,
        totalTokens: completionUsage.totalTokens,
        modelBinding: binding,
        // 峰谷计费档按请求开始时间冻结；缺省时按低谷计价（见 credits.ts）
        ...(requestStartedAt ? { requestStartedAt } : {}),
      };
      const writeUsage = perCallUsageRecorded
        ? recordMessageTokenUsage({ ...usageInput, creditsConsumed })
        : recordTokenUsage(usageInput);
      await writeUsage.catch((err) => {
        logger.error("Token 用量记录失败", { error: String(err) });
      });
    }
  } else if (preserveEmptyMessage) {
    await persistence.completeAssistantMessage({
      messageId,
      content: "（模型未输出正文）",
      reasoningContent: null,
      tokenCount: persistedUsage?.totalTokens ?? null,
      provider,
      cacheHitTokens: persistedUsage?.promptCacheHitTokens || null,
      cacheMissTokens: persistedUsage?.promptCacheMissTokens || null,
      sources,
      ...(truncationReason ? { metadata: { outputTruncated: truncationReason } } : {}),
    });
  } else {
    await persistence.deleteMessage(messageId).catch(() => {});
  }

  await persistence.touchConversation(conversationId).catch(() => {});

  if (streamError) throw streamError;

  return {
    status: completionStatus,
    conversationId,
    messageId,
    provider,
    model,
    usage: completionUsage,
    sources,
  };
}
