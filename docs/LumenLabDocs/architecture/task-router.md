# 任务路由

> 面向开发者与自托管维护者，介绍 LumenLab 如何按任务选择百炼模型，以及 Tool / Skill 在不同模型上的分发策略。

## 单一事实源

- 模型目录：`src/lib/chat/model-catalog.ts`（逻辑 ID、wire ID、能力、上下文/输出上限、场景、可选权限、推理档映射、生命周期）。
- 能力投影：`src/lib/models/registry.ts`（Deployment 与 `isProviderAllowed`，只允许 `bailian`）。
- 任务路由：`src/lib/models/task-routing.ts`（`TASK_ROUTES`、`modelForTask`、`reasoningEffortForTask`）。
- 执行档路由：`src/lib/models/router.ts`（`fast` / `balanced` / `deep` 的初始候选由 `quick_chat` / `general_chat` / `complex_agent` 派生）。
- 计价与用量：`src/lib/models/pricing.ts`、`src/lib/models/usage-ledger.ts`、`src/lib/tokens/credits.ts`。

业务模块不得硬编码模型 ID；需要模型时从任务表取。

## 模型分工

| 逻辑 ID | wire ID | 角色 | 主要任务 |
|---|---|---|---|
| `deepseek-flash` | `deepseek-v4.1-flash-1214` | 默认主力 | 通用对话、深度思考、数学推理、编程、专业课问答、RAG、LaTeX 生成与修复、学习主解与裁决 |
| `qwen3.8-flash` | `qwen3.8-flash` | 快速/轻量 | 快速对话、OCR、公式识别、基础视觉、自动标题、意图识别、后台任务 |
| `qwen4-max` | `qwen4-max` | 旗舰 | 复杂图表、课件分析、长文档、复杂 Agent、PDF/Word/PPT 成果物生成与质量验收、学习第二解 |
| `kimi-k3.1-pro` | `kimi-k3.1-pro` | Deep Research 专属 | 研究计划、取证、评估、综合、核验；`internalOnly`，不进选择器、不接受用户参数 |
| `qwen3.8-omni-flash` | `qwen3.8-omni-flash` | 预留 | 音视频课程理解与实时多模态；`enabled:false`，暂不接入 |

## 用户选择与系统调度

1. 用户选择器只提供三款公开模型；`GET /api/chat/models` 也只返回它们，Kimi 与 Omni 永不出现。
2. 手动选择只绑定主 Agent（`ModelBinding` 在一个连续 Agent Loop 内冻结）；后台任务（标题、意图、压缩、RAG 索引、论文排版、学习双解）始终走任务表，用户选择不覆盖。
3. 自动模式按 Execution Profile 选初始候选：快速 → Qwen3.8 Flash，均衡 → DeepSeek，深度 → Qwen4 Max；运行中不逐轮切模。
4. 历史 ID 在发起新请求前升级：`deepseek-v4-*` / `minimax-*` → `deepseek-flash`，`qwen3.7-plus` → `qwen3.8-flash`，`qwen3.8-max` → `qwen4-max`；未知 ID 明确失败。

## 场景强制

`AgentRuntime` 的 `model.usageScope` 缺省为 `chat`；`routeModel()` 会校验目录里的 `usageScopes`。Deep Research 阶段显式传 `deep_research`，论文排版传 `background`。Kimi 在任何其他场景都会被拒绝，既不能由 HTTP 请求指定（schema 只接受三款公开模型），也不能被内部调用误用。

## 推理档位

用户选择（low / high / max）经目录的 `reasoningEffort` 映射到供应商值后发送：DeepSeek `max → max`、Qwen `max → xhigh`、Kimi `max → max`；序列化层不再统一降档。目录之外的模型原样透传并明确记录。

## Preflight API Key 校验

在创建新对话前，`AgentRuntime` 会调用 `getProviderApiKey(userId, provider)`：

- 若系统处于自托管模式（`USER_API_KEYS_ENABLED=1`），优先查找 `ApiKey` 表中该 provider 的密钥。
- 否则使用中央凭证模式，通过 `CredentialProfile` / `ProviderCredential` 获取对应 provider 的加密切片。
- 若目标 provider 无可用密钥，直接返回 `403`，不会创建空对话。

## 历史消息与思考过程

当前所有 provider 共用同一条 Responses 消息组装路径。`src/lib/agent/providers/responses/adapter-stream.ts` 的 `prepareResponsesMessages()` 会从历史消息中统一删除 `reasoning_content`，只保留正文与当前回合的媒体引用，因此跨模型切换时不再需要按 provider 压缩历史。

普通会话的上下文长度由 `src/lib/chat/compression.ts` 的会话压缩负责，与模型路由相互独立。

## Skill Router

`src/lib/agent/skill-router.ts` 由 `AgentRuntime` 调用，根据用户输入、隐藏快捷任务提示、手动 Skill、历史 active Skill、项目上下文、选中文件和联网意图返回：

- `activeSkillId`：当前激活的 Skill。
- `status`：`none` / `active` / `awaiting_context`。
- `source`：手动选择、规则命中或无 Skill。
- `profile`：`simple` / `rag` / `research` / `workflow`。
- `webAccessRecommended`：是否建议启用联网。
- `suggestions`：可在前端展示的替代 Skill。

路由优先级：

1. 手动选择 Skill 或手动关闭 Skill。
2. `.lumenlab/skills/*/policy.json` 中的 `triggers.include/exclude`。
3. 兼容旧行为的硬编码关键词 fallback。
4. 无命中时保持通用对话。

## Tool 分发

不同模型的 Tool 协议差异被限制在 `src/lib/agent/adapters/`。`AgentLoop` 只接收统一的 `NormalizedToolCall`，不会解析厂商原生 block、工具别名或 fallback 标记。

### DeepSeek

- `DeepSeekAdapter` 把内部 `web.search` 映射为 `web_search`，其余 Tool ID 使用可逆编码满足 Responses 名称限制；返回时全部还原为内部 Tool ID。
- 所有活跃 Tool 都以原生 `function_call` / `function_call_output` items 续接并按 call_id 区分，不再注入或解析 XML/DSML。
- `new` 模式还可在首轮模型回答前执行确定性工具前奏，如 `project_files.read`、`project_rag.search`、`web.fetch`；前奏和模型触发调用共用 `ToolRunner` 与去重记录。

### Qwen3.8-Flash

- `BailianQwenAdapter` 使用百炼 compatible-mode Responses，文本增量、reasoning、usage 和 Tool call 都规范化为 Runtime 内部事件；DeepSeek V4.1 Flash、Qwen3.8 Flash、Qwen4 Max、Kimi 共用这条路径。
- 图片使用 data URL；视频附件只在目录声明 `video` 能力的活跃模型上由 `src/lib/agent/adapters/bailian-qwen-native.ts` 委托 DashScope 原生端点处理，其它模型返回明确错误，不回落到已退役的 `qwen3.7-plus`。

### Provider Adapter 选择

- `src/lib/agent/adapters/index.ts` 的 `resolveProviderAdapterLayer()` 只区分 `responses`（默认）、`legacy` 与 `pi`。
- `legacy` 只是项目自有 Adapter 的配置别名，与 `responses` 走同一条实现。
- `pi` / `pi-ai` 已不可用于当前活跃模型：命中该配置会直接抛出配置错误，不会静默降级。

### 统一 Tool loop

`src/lib/agent/loop/agent-loop.ts` 负责 allowlist、跨前奏去重、无进展检测、最多轮次、取消信号和 Provider continuation；具体 Policy 校验、执行、审计与 `ToolExecution` 状态转换由 `ToolRunner` 负责。校验通过后自动执行，结果按原生 Tool 协议反馈给模型。历史等待任务通过兼容接口恢复并继续原任务。

### 百炼 Embedding

- RAG 入口在 `src/lib/rag/embedding.ts`，调用 `embedQuery()` 把查询文本转成 1024 维向量。
- 聊天与向量检索都使用 `bailian` provider 凭据，但调用不同端点：聊天由 `BailianQwenAdapter` 发往工作空间 `/compatible-mode/v1`，embedding 使用独立的向量接口。
- embedding 失败时系统降级为纯关键词检索，不会阻塞普通对话；百炼聊天凭据不可用时，三款公开模型从服务端模型目录隐藏并返回原因。

## 相关文档

- Provider 适配边界：见 `src/lib/agent/provider-adapter.ts` 与 `src/lib/agent/adapters/`
- Tool 调用的策略校验与执行：见 [Policy Engine](./policy-engine.md)

### 2026-12-15 模型修订

新请求保持逻辑名 `deepseek-flash`，通过百炼 Responses 发送 `deepseek-v4.1-flash-1214`。已绑定的任务按其实际修订号入账，旧版 1017 的定价记录仍保留。北京地域 1214 模型的供应商成本按[百炼价目表](https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash)分时，东八区每天 08:00 至 22:00 为忙时，其他时间为闲时。平台用户信用点的规则保持不变。诊断时核对调用账本中的 providerModelId、endpointId 和 pricingVersion，不能只看逻辑名。
