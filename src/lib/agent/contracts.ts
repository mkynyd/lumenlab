import type { ModelBinding } from "@/lib/models/affinity";
import type { ServerFileAttachment } from "@/lib/chat/router";
import type { MediaRef } from "./context/media-ref";
import type { DeepSeekMessage } from "@/lib/deepseek";
import type { CatalogModelId, ReasoningEffortLevel } from "@/lib/chat/model-catalog";
import type { ProjectType } from "@/lib/quick-actions";
import type { AgentSource } from "./sources";
import type { AgentRuntimeEvent } from "./runtime-events";
import type { AgentRuntimeMode } from "./runtime-mode";
import type { UISurface } from "@/lib/chat/intelligent-ui/catalog";

export type ProviderName = "volcengine" | "deepseek" | "minimax" | "bailian";
/**
 * 目录已知的全部模型 ID（活跃 + 历史别名）。
 * 新请求在 sendMessageSchema 层已限定为活跃模型；历史别名保留给
 * 存量 durable checkpoint 恢复与历史记录展示。
 */
export type AgentModel = CatalogModelId;
export type MaterialScope = "project-corpus" | "none";

export interface AgentRunInput {
  user: { id: string };
  conversation: {
    id?: string;
    projectId?: string;
  };
  prompt: {
    message: string;
    hiddenPrompt?: string;
    attachments: ServerFileAttachment[];
    /**
     * 任务 08.7：本轮附件的平台资源引用（不含字节）。进入 Checkpoint 后，
     * Worker 恢复时按资源 ID 重新鉴权读取，不依赖浏览器 File 对象。
     */
    mediaRefs?: MediaRef[];
  };
  model: {
    requestedModel: AgentModel;
    /** P1 混合交互：auto = 执行模式路由；manual = 锁定主 Agent 逻辑模型。 */
    selectionMode?: "auto" | "manual";
    executionProfile?: "fast" | "balanced" | "deep";
    thinkingEnabled: boolean;
    reasoningEffort: ReasoningEffortLevel;
    /** 调用场景，用于强制内部模型（如 Kimi）不溢出到普通业务；缺省 chat。 */
    usageScope?: "chat" | "background" | "deep_research";
    /** 本次请求的模型绑定（在安全边界创建，运行中不变）。 */
    binding?: import("@/lib/models/affinity").ModelBinding;
  };
  capabilities: {
    webSearchActive: boolean;
    manualSkillId?: string;
    skillOff: boolean;
    selectedFileIds: string[];
    mode?: ProjectType;
    isQuickTask: boolean;
    materialScope?: MaterialScope;
  };
  durable?: {
    executionId: string;
    /** Original request time, including across queue delays and retries. */
    requestStartedAt?: Date;
    /** 执行尝试序号；同一执行的每次领取递增，用于逐次入账幂等键。 */
    attempt?: number;
    /** 恢复执行前已逐次入账的信用点，用于消息级汇总。 */
    priorCredits?: number;
    userMessageId: string;
    assistantMessageId: string;
    priorUsage?: AgentUsage;
    intelligentUI?: boolean;
    /** Structured current-turn transcript restored from Checkpoint v2. */
    continuationMessages?: DeepSeekMessage[];
    /** Recovery-only guard for tool calls whose outcomes are already durable. */
    completedToolCalls?: Array<{
      toolId: string;
      arguments: Record<string, unknown>;
    }>;
  };
  /**
   * 任务 08.3：本轮幂等键。消息落库后据此把已上传的图片附件绑定到该消息；
   * 重复提交（同一键）复用同一批附件行与对象，不重复用户消息或计费。
   */
  clientRunKey?: string;
  /**
   * 一次性结构化调用（Research 阶段、标题生成等）：不落对话历史上下文，
   * 模型只收到 system prompt + 本轮 prompt。用户/助手消息仍照常持久化，
   * 但后续调用不再重放本条历史——Research 每个阶段 prompt 自包含，
   * 重放完整历史是 token 浪费的主要来源（生产实测占阶段调用 80%+）。
   */
  isolatedTurn?: boolean;
  signal: AbortSignal;
}

export interface AgentUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptCacheHitTokens?: number;
  promptCacheMissTokens?: number;
}

export interface AgentCompletion {
  status: "completed" | "awaiting_approval" | "cancelled";
  conversationId: string;
  messageId: string;
  provider: ProviderName;
  model: AgentModel;
  usage: AgentUsage | null;
  /** 本轮已逐次入账的信用点合计；仅用于消息级汇总，不重复扣额。 */
  creditsConsumed?: number;
  /** Frozen binding for this continuous loop; persisted by callers. */
  modelBinding?: ModelBinding;
  sources: AgentSource[];
  intelligentUI?: { surface: UISurface; round: number };
}

export interface AgentRun {
  /** Available before streaming so the HTTP adapter can preserve response headers. */
  metadata: {
    conversationId: string;
    messageId: string;
    provider: ProviderName;
    model: AgentModel;
    runtimeMode: AgentRuntimeMode;
    runtimeVersion: string;
    toolProtocol: "native" | "native+xml_dsml" | "none";
    agentExecutionId?: string;
  };
  events: AsyncIterable<AgentRuntimeEvent>;
  completion: Promise<AgentCompletion>;
}

export interface AgentRuntime {
  run(input: AgentRunInput): Promise<AgentRun>;
}
