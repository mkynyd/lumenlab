/**
 * 聊天模型目录（任务 01.1 结构化模型目录，P1 Provider Registry 的公开视图）。
 *
 * 目录是逻辑模型与用户可见选择的唯一事实来源：
 * - 活跃模型（enabled: true）才能用于新请求，见 ALL_CHAT_MODELS；
 * - 历史别名（enabled: false）仅保留映射与展示标签，用于渲染历史消息、
 *   读取历史 TokenUsage/账单；新请求不得再使用历史 wire 模型。
 * 供应商 wire ID、能力、上下文、输出、推理映射与价格版本集中在
 * `src/lib/models/registry.ts` 与 `src/lib/models/pricing.ts`，业务代码不散落硬编码。
 */

export type ModelInputType = "text" | "image" | "video" | "audio";

export type ChatModelProvider = "volcengine" | "bailian" | "deepseek" | "minimax";

export const REASONING_EFFORT_LEVELS = ["low", "high", "max"] as const;
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];

export type ModelProtocol = "responses";
export type ModelUsageScope = "chat" | "background" | "deep_research";
export type ServiceTier = "standard" | "flex" | "batch";
export type ModelCapability =
  | "text_generation"
  | "vision"
  | "video"
  | "audio"
  | "tool_calling"
  | "structured_output"
  | "reasoning"
  | "prefix_cache"
  | "explicit_cache";

export type ModelCatalogEntry = {
  /** 平台内部逻辑模型 ID（消息、TokenUsage、账单中的标识） */
  id: string;
  /** 供应商 wire ID（发往上游的 model 字段） */
  wireId: string;
  provider: ChatModelProvider;
  /** UI 展示标签（保持简短，避免选择器换行） */
  displayName: string;
  /** 供应商展示名 */
  vendor: string;
  /** 模型选择器详情栏完整名；缺省时用 displayName */
  detailName?: string;
  /** 官方口径的 1–2 句简介（来源见各条目注释） */
  description: string;
  /** 详情栏输入类型展示文案 */
  inputLabel?: string;
  /** 支持的输入类型 */
  inputTypes: readonly ModelInputType[];
  /** 能力集合；不得只按供应商或模型名称推断 */
  capabilities: readonly ModelCapability[];
  /** 接口协议 */
  protocol: ModelProtocol;
  /** 供应商实际支持的服务等级 */
  serviceTiers: readonly ServiceTier[];
  /** 上下文窗口（tokens） */
  contextWindowTokens: number;
  /** 单次最大输出（tokens） */
  maxOutputTokens: number;
  /** 平台默认输出预算；仍受 maxOutputTokens 约束 */
  defaultOutputTokens: number;
  /** 内部 reasoningEffort → 供应商 effort 值；[] 表示不支持思考调节 */
  reasoningEffort: Partial<Record<ReasoningEffortLevel, string>> | null;
  /** true = 活跃（新请求可用）；false = 历史别名（仅展示与历史结算） */
  enabled: boolean;
  /** 生命周期；legacy 仅保留历史读取，reserved 为未接入预留 */
  lifecycleStatus: "active" | "legacy" | "reserved";
  /** 允许的业务场景；Deep Research 专属模型不会出现在普通路由中 */
  usageScopes?: readonly ModelUsageScope[];
  /** 是否允许用户在选择器中主动选择 */
  userSelectable?: boolean;
  /** 仅系统内部可调用（例如 Deep Research） */
  internalOnly?: boolean;
  /** 计费规则版本：供应商价格或平台权重调整时递增 */
  billingVersion: string;
};

/** 当前计费与模型目录版本（2026-11-29 百炼统一接入） */
export const MODEL_BILLING_VERSION = "2026-11-29" as const;

/** 平台默认主力模型：DeepSeek V4.1 Flash（百炼阿里直供）。 */
export const DEEPSEEK_CHAT_MODEL = "deepseek-flash" as const;
/** 快速响应与轻量后台任务模型。 */
export const QWEN_CHAT_MODEL = "qwen3.8-flash" as const;
/** 平台旗舰模型：复杂视觉、长文档、Agent 与成果物生成。 */
export const QWEN4_MAX_CHAT_MODEL = "qwen4-max" as const;
/** Deep Research 专属内部模型，不对用户暴露。 */
export const KIMI_RESEARCH_MODEL = "kimi-k3.1-pro" as const;
/** 预留：音频/视频课程理解，暂未正式接入。 */
export const QWEN_OMNI_MODEL = "qwen3.8-omni-flash" as const;

/** 面向用户可选的三个模型。 */
export const USER_SELECTABLE_CHAT_MODELS = [
  DEEPSEEK_CHAT_MODEL,
  QWEN_CHAT_MODEL,
  QWEN4_MAX_CHAT_MODEL,
] as const;

/** 仅供系统内部任务使用、禁止用户选择的模型。 */
export const INTERNAL_CHAT_MODELS = [KIMI_RESEARCH_MODEL] as const;

export const ALL_CHAT_MODELS = [
  ...USER_SELECTABLE_CHAT_MODELS,
  ...INTERNAL_CHAT_MODELS,
] as const;

export type ChatModel = (typeof ALL_CHAT_MODELS)[number];

/** 用户选择器与普通聊天请求的默认模型。 */
export const DEFAULT_CHAT_MODEL = DEEPSEEK_CHAT_MODEL;

/** 历史默认列表；保留给旧客户端/测试的兼容视图，实际以 USER_SELECTABLE 为准。 */
export const DEFAULT_CHAT_MODELS = USER_SELECTABLE_CHAT_MODELS;

/**
 * 历史别名：保留 ID → 供应商/标签的映射，保证历史消息与账单可展示、
 * 存量 v1 checkpoint 可解析；新请求由 sendMessageSchema 拒绝。
 */
export const LEGACY_CHAT_MODELS = [
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-v4-pro",
  "qwen3.7-plus",
  "qwen3.8-max",
  "seed-evolving",
  "seed-2.1-lite",
  "minimax-m3",
  "minimax-m3.1",
] as const;

export type LegacyChatModel = (typeof LEGACY_CHAT_MODELS)[number];

/** 暂不接入、也不允许选择的预留模型。 */
export const RESERVED_CHAT_MODELS = [QWEN_OMNI_MODEL] as const;

export type CatalogModelId = ChatModel | LegacyChatModel | (typeof RESERVED_CHAT_MODELS)[number];

export const MODEL_CATALOG_ENTRIES: readonly ModelCatalogEntry[] = [
  {
    id: "deepseek-flash",
    wireId: "deepseek-v4.1-flash-1214",
    provider: "bailian",
    displayName: "DeepSeek V4.1 Flash",
    vendor: "阿里云百炼",
    detailName: "DeepSeek V4.1 Flash 1214",
    description: "平台默认主力模型。552B MoE 轻量旗舰，原生图文理解，1M 上下文、384K 输出，适合通用对话、深度思考、数学推理、编程、RAG 与 LaTeX。",
    inputLabel: "文本 · 图片",
    inputTypes: ["text", "image"],
    capabilities: ["text_generation", "vision", "tool_calling", "structured_output", "reasoning", "prefix_cache"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 393_216,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "max" },
    enabled: true,
    lifecycleStatus: "active",
    usageScopes: ["chat", "background", "deep_research"],
    userSelectable: true,
    billingVersion: MODEL_BILLING_VERSION,
  },
  {
    id: "qwen3.8-flash",
    wireId: "qwen3.8-flash",
    provider: "bailian",
    displayName: "Qwen3.8-Flash",
    vendor: "阿里云百炼",
    description: "快速响应与轻量任务模型，负责快速对话、OCR、公式识别、基础视觉理解、标题、意图识别与低成本后台任务。",
    inputLabel: "文本 · 图片 · 视频",
    inputTypes: ["text", "image", "video"],
    capabilities: ["text_generation", "vision", "video", "tool_calling", "structured_output", "reasoning", "prefix_cache"],
    protocol: "responses",
    serviceTiers: ["standard", "batch"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 131_072,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "xhigh" },
    enabled: true,
    lifecycleStatus: "active",
    usageScopes: ["chat", "background", "deep_research"],
    userSelectable: true,
    billingVersion: MODEL_BILLING_VERSION,
  },
  {
    id: "qwen4-max",
    wireId: "qwen4-max",
    provider: "bailian",
    displayName: "Qwen4-Max",
    vendor: "阿里云百炼",
    description: "平台旗舰模型，负责复杂图表理解、课件分析、长文档、复杂 Agent 任务，以及 PDF/Word/PPT 成果物生成与质量验收。",
    inputLabel: "文本 · 图片 · 视频",
    inputTypes: ["text", "image", "video"],
    capabilities: ["text_generation", "vision", "video", "tool_calling", "structured_output", "reasoning", "prefix_cache"],
    protocol: "responses",
    serviceTiers: ["standard", "batch"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 131_072,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "xhigh" },
    enabled: true,
    lifecycleStatus: "active",
    usageScopes: ["chat", "background", "deep_research"],
    userSelectable: true,
    billingVersion: MODEL_BILLING_VERSION,
  },
  {
    id: "kimi-k3.1-pro",
    wireId: "kimi-k3.1-pro",
    provider: "bailian",
    displayName: "Kimi K3.1 Pro",
    vendor: "阿里云百炼",
    detailName: "Kimi K3.1 Pro（Deep Research 专属）",
    description: "Deep Research 工作流内部专属模型。1M 上下文，原生图文理解、函数调用、结构化输出与上下文缓存；不向普通对话开放。",
    inputLabel: "文本 · 图片",
    inputTypes: ["text", "image"],
    capabilities: ["text_generation", "vision", "tool_calling", "structured_output", "reasoning", "prefix_cache"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 1_048_576,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "max" },
    enabled: true,
    lifecycleStatus: "active",
    usageScopes: ["deep_research"],
    userSelectable: false,
    internalOnly: true,
    billingVersion: MODEL_BILLING_VERSION,
  },
  {
    id: "qwen3.8-omni-flash",
    wireId: "qwen3.8-omni-flash",
    provider: "bailian",
    displayName: "Qwen3.8-Omni-Flash",
    vendor: "阿里云百炼",
    description: "预留音频、视频课程理解与实时多模态能力，暂不正式接入。",
    inputLabel: "文本 · 图片 · 音频 · 视频",
    inputTypes: ["text", "image", "audio", "video"],
    capabilities: ["text_generation", "vision", "audio", "video", "reasoning"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 131_072,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "xhigh" },
    enabled: false,
    lifecycleStatus: "reserved",
    usageScopes: ["chat"],
    userSelectable: false,
    internalOnly: true,
    billingVersion: "reserved",
  },
  {
    id: "qwen3.8-max",
    wireId: "qwen3.8-max",
    provider: "bailian",
    displayName: "Qwen3.8-Max",
    vendor: "阿里云百炼",
    description: "历史通义千问 Qwen3.8-Max，新请求已迁移至 Qwen4-Max，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image", "video"],
    capabilities: ["text_generation", "vision", "video", "tool_calling", "structured_output", "reasoning", "prefix_cache"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 131_072,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "xhigh" },
    enabled: false,
    lifecycleStatus: "legacy",
    usageScopes: ["chat"],
    userSelectable: false,
    billingVersion: "legacy",
  },
  {
    id: "seed-evolving",
    wireId: "doubao-seed-evolving",
    provider: "volcengine",
    displayName: "Seed-Evolving",
    vendor: "火山方舟",
    description: "历史火山方舟模型，已停用，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image", "video"],
    capabilities: ["text_generation", "vision", "video", "tool_calling", "structured_output", "reasoning"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_024_000,
    maxOutputTokens: 256_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    usageScopes: ["chat"],
    userSelectable: false,
    billingVersion: "legacy",
  },
  {
    id: "seed-2.1-lite",
    wireId: "doubao-seed-2-1-lite-260915",
    provider: "volcengine",
    displayName: "Seed 2.1 Lite",
    vendor: "火山方舟",
    description: "历史火山方舟模型，已停用，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image", "audio"],
    capabilities: ["text_generation", "vision", "audio", "tool_calling", "structured_output", "reasoning"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_024_000,
    maxOutputTokens: 256_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { low: "low", high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    usageScopes: ["chat"],
    userSelectable: false,
    billingVersion: "legacy",
  },
  // —— 历史别名（enabled: false，仅历史展示与结算） ——
  {
    id: "deepseek-v4-flash",
    wireId: "deepseek-v4-flash",
    provider: "deepseek",
    displayName: "DeepSeek V4 Flash",
    vendor: "DeepSeek",
    description: "历史 DeepSeek V4 Flash 模型，官方已下线并路由到 V4.1 Flash，仅用于历史消息与账单展示。",
    inputTypes: ["text"],
    capabilities: ["text_generation"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 384_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "legacy",
  },
  {
    id: "deepseek-v4-flash-vision-exp",
    wireId: "deepseek-v4-flash-vision-exp",
    provider: "deepseek",
    displayName: "DeepSeek V4 Flash Vision",
    vendor: "DeepSeek",
    description: "历史 DeepSeek V4 Flash 视觉实验模型，官方已随 V4.1 Flash 发布下线，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image"],
    capabilities: ["text_generation", "vision"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 384_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "legacy",
  },
  {
    id: "deepseek-v4-pro",
    wireId: "deepseek-v4-pro",
    provider: "deepseek",
    displayName: "DeepSeek V4 Pro",
    vendor: "DeepSeek",
    description: "历史 DeepSeek V4 Pro 模型，官方已公布下线计划并由 V4.1 Flash 接管，仅用于历史消息与账单展示。",
    inputTypes: ["text"],
    capabilities: ["text_generation", "reasoning"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 384_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "legacy",
  },
  {
    id: "qwen3.7-plus",
    wireId: "qwen3.7-plus",
    provider: "bailian",
    displayName: "Qwen3.7-Plus",
    vendor: "阿里云百炼",
    description: "历史通义千问 Qwen3.7-Plus 模型，新请求已迁移至 Qwen3.8-Flash，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image", "video"],
    capabilities: ["text_generation", "vision", "video"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 32_000,
    defaultOutputTokens: 32_000,
    reasoningEffort: { high: "medium", max: "high" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "legacy",
  },
  {
    id: "minimax-m3",
    wireId: "MiniMax-M3",
    provider: "minimax",
    displayName: "MiniMax M3",
    vendor: "MiniMax",
    description: "已停用，仅用于历史消息与账单展示。",
    inputTypes: ["text", "image"],
    capabilities: ["text_generation", "vision"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 128_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { high: "medium", max: "high" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "legacy",
  },
  {
    id: "minimax-m3.1",
    wireId: "MiniMax-M3.1-Flash-Preview",
    provider: "minimax",
    displayName: "MiniMax M3.1",
    detailName: "MiniMax M3.1 Flash Preview",
    vendor: "MiniMax",
    description: "已停用，仅用于历史消息与账单展示。",
    inputLabel: "文本 · 图片",
    inputTypes: ["text", "image"],
    capabilities: ["text_generation", "vision"],
    protocol: "responses",
    serviceTiers: ["standard"],
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 128_000,
    defaultOutputTokens: 32_768,
    reasoningEffort: { high: "high", max: "max" },
    enabled: false,
    lifecycleStatus: "legacy",
    billingVersion: "2026-10-19",
  },
];

export const MODEL_CATALOG: Readonly<Record<CatalogModelId, ModelCatalogEntry>> =
  Object.fromEntries(
    MODEL_CATALOG_ENTRIES.map((entry) => [entry.id, entry])
  ) as Record<CatalogModelId, ModelCatalogEntry>;

export function getModelCatalogEntry(model: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG[model as CatalogModelId];
}

/** 逻辑 ID 或 wire ID → 目录条目。 */
export function findModelCatalogEntry(model: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG[model as CatalogModelId]
    ?? MODEL_CATALOG_ENTRIES.find((entry) => entry.wireId === model);
}

/**
 * 内部推理档位 → 供应商 effort 值；按模型能力表映射，找不到时原样透传。
 * 不允许在序列化层统一降档（DeepSeek 的 max、Qwen 的 xhigh 必须保留）。
 */
export function providerReasoningEffort(
  model: string,
  effort: ReasoningEffortLevel
): string {
  return findModelCatalogEntry(model)?.reasoningEffort?.[effort] ?? effort;
}

/** 目录中已知（活跃或历史别名） */
export function isKnownChatModel(model: string): boolean {
  return getModelCatalogEntry(model) !== undefined;
}

/** 活跃且可用于新请求（不含供应商灰度开关，开关见 isChatModelEnabled） */
export function isActiveChatModel(model: string): boolean {
  return getModelCatalogEntry(model)?.enabled === true;
}

export function providerForChatModel(
  model: string
): Exclude<ChatModelProvider, "minimax"> | undefined {
  const provider = getModelCatalogEntry(model)?.provider;
  return provider === "minimax" ? undefined : provider;
}

/** Resolve a stored legacy model to the active model that will actually be called. */
export function activeModelForStoredModel(model: CatalogModelId): ChatModel {
  if (
    model === "deepseek-v4-flash" ||
    model === "deepseek-v4-flash-vision-exp" ||
    model === "deepseek-v4-pro" ||
    model === "minimax-m3" ||
    model === "minimax-m3.1" ||
    model === "seed-evolving" ||
    model === "seed-2.1-lite" ||
    model === KIMI_RESEARCH_MODEL ||
    model === QWEN_OMNI_MODEL
  ) {
    return DEFAULT_CHAT_MODEL;
  }
  if (model === "qwen3.7-plus") return QWEN_CHAT_MODEL;
  if (model === "qwen3.8-max") return QWEN4_MAX_CHAT_MODEL;
  return model;
}

/** 历史消息/账单的展示标签；未知 ID 原样返回 */
export function chatModelLabel(model: string): string {
  return getModelCatalogEntry(model)?.displayName ?? model;
}

/** 模型是否处于活跃生命周期且供应商已接入。 */
export function isModelAvailable(model: string): boolean {
  const entry = getModelCatalogEntry(model);
  return Boolean(entry?.enabled && entry.provider !== "minimax" && entry.lifecycleStatus === "active");
}

/** 内部任务可用（包含 Kimi 等 internalOnly 模型）。 */
export function isChatModelEnabled(model: string): model is ChatModel {
  return isModelAvailable(model);
}

/** 用户可否在普通聊天中选择；Deep Research 专属模型永远为 false。 */
export function isUserSelectableChatModel(model: string): model is ChatModel {
  const entry = getModelCatalogEntry(model);
  return Boolean(entry?.enabled && entry.userSelectable && entry.lifecycleStatus === "active");
}

/** 面向用户模型选择器的列表：仅三个可选模型，顺序固定。 */
export function availableChatModels(): readonly ChatModel[] {
  return USER_SELECTABLE_CHAT_MODELS.filter((model) => isUserSelectableChatModel(model));
}

/** 场景是否允许调用该模型；Deep Research 模型禁止溢出到其他业务。 */
export function isModelAllowedForScope(
  model: string,
  scope: ModelUsageScope
): boolean {
  const entry = getModelCatalogEntry(model);
  if (!entry?.enabled) return false;
  const scopes = entry.usageScopes ?? [];
  if (entry.internalOnly && !scopes.includes(scope)) return false;
  return scopes.includes(scope);
}

/** Upgrade a saved preference without silently replacing unknown or unavailable choices. */
export function chatModelForPreference(model?: string | null): string {
  if (!model) return DEFAULT_CHAT_MODEL;
  return isKnownChatModel(model)
    ? activeModelForStoredModel(model as CatalogModelId)
    : model;
}
