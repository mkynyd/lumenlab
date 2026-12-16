# 架构总览

> 面向开发者与自托管维护者，介绍 LumenLab 的整体架构、请求流转与核心目录。

## 技术栈

LumenLab 是一个基于 Next.js 16 App Router 的在线 AI 学习工作台：

- **前端框架**：Next.js 16 App Router、React 19、TypeScript、Tailwind CSS 4
- **数据库**：PostgreSQL + pgvector，使用 Prisma 7 作为 ORM
- **缓存**：Redis 可选；Redis 不可用时核心功能会降级到内存或数据库
- **AI 调用**：阿里云百炼统一提供 DeepSeek V4.1 Flash（默认主力）、Qwen3.8 Flash（快速/OCR/后台）、Qwen4 Max（旗舰/长文档/成果物）与 Deep Research 专属 Kimi K3.1 Pro；`qwen3.8-omni-flash` 预留
- **Provider 层**：项目自有百炼 Responses Adapter，统一 Function Calling、思考档位、结构化输出与缓存用量；火山与旧 DeepSeek 仅历史兼容
- **部署**：生产使用 Next.js standalone + systemd + Nginx，PostgreSQL / Redis 绑定本机环回；本地依赖也可用 Docker Compose 启动

## 应用路由结构

| 路由分组 | 路径示例 | 说明 |
|---|---|---|
| `(auth)` | `/login`、`/register` | 邮箱或手机号注册登录、密码重置 |
| `(chat)` | `/chat`、`/projects`、`/learning`、`/research`、`/papers`、`/tools` | 工作台中的对话、项目、学习、研究、排版与转换 |
| `/docs` | `/docs` | 静态文档站点 |
| `/api/*` | `/api/chat`、`/api/agent/*`、`/api/skills/catalog` | 服务端 API |

## 核心目录

```
src/
├── app/api/                  # Next.js API Routes（HTTP 鉴权、限流、请求/响应适配）
│   └── chat/                 # 薄聊天 Route、请求映射器与 SSE 响应适配器
├── components/chat/          # 聊天界面、消息卡片、附件与工具执行过程区
├── components/project/       # 项目详情、文件列表、快捷任务、成果库
├── lib/chat/                 # 模型目录、会话偏好、历史压缩
├── lib/models/               # Model Registry、任务路由、执行档、计价、预算与 Usage Ledger
├── lib/rag/                  # 向量检索、全文检索、关键词检索、embedding
├── lib/agent/                # 与 HTTP 无关的 Agent Runtime 模块化单体
│   ├── runtime.ts            # AgentRuntime.run(input) 唯一业务编排入口
│   ├── context/              # ContextAssembler：项目与选中文件所有权校验
│   ├── adapters/             # ProviderAdapter：厂商协议、Tool 映射与 continuation
│   ├── loop/                 # AgentLoop：统一多轮工具循环、去重与停止条件
│   ├── tools/                # ToolRunner：Policy 校验、自动执行与审计状态机
│   ├── persistence/          # 对话与 ToolExecution 的 Prisma 适配器
│   ├── providers/            # 上游流标准化为内部 ProviderStreamEvent
│   ├── observability/        # shadow 模式的无副作用规划比较
│   ├── orchestrator.ts       # new 模式的确定性工具前奏规划
│   ├── skill-router.ts       # Skill 意图路由与任务画像推断
│   └── sources.ts            # AgentSource 聚合与持久化
├── lib/skills/               # .lumenlab/skills discovery、metadata migration、legacy compat
├── lib/tools/                # project files / artifact / web / arxiv / reference / export tools
├── lib/files/                # 项目文件上传解析、MinerU PDF / Office 与 direct-image
├── lib/document-pipeline/    # 文档解析器与统一 block 管线
├── lib/document-intelligence/# 页/对象结构、OOXML 与旧版 Office
├── lib/knowledge/            # 六操作遍历、覆盖判定与证据账本
├── lib/task-runtime/         # 任务图、节点级模型绑定与持久恢复
├── lib/artifacts/runtime/    # DOCX / LaTeX 成果物构建执行器
├── lib/verification/         # 成果物独立验证与修复建议
├── lib/jobs/                 # 后台任务分发
├── lib/study/                # 题集、扫描选题、后台核验与学习日程
├── lib/research/             # 持久化研究计划、来源、证据和报告
├── lib/paper/                # 文档版本、模板绑定与后台排版
├── lib/cache/                # 应用级缓存、导出缓存、实验开关、缓存指标
├── lib/export/               # Markdown / DOCX / PDF 导出与格式转换
└── lib/storage/              # 本地存储与七牛云对象存储抽象
```

## 典型请求流

以一次普通聊天请求为例，数据从浏览器到模型再回到客户端的完整路径如下。HTTP 层只负责协议适配，业务编排统一从 `AgentRuntime.run(input)` 进入：

```
浏览器
  │  POST /api/chat  (SSE)
  ▼
src/app/api/chat/route.ts
  ├─ auth() 身份验证
  ├─ checkRateLimit() 用户级速率限制
  ├─ parseChatRequest() 解析并校验 JSON / multipart 与附件
  ├─ mapAgentRunInput() 映射为框架无关的 AgentRunInput
  ▼
AgentRuntime.run(input)
  ├─ ContextAssembler 校验项目、文件与用户边界
  ├─ Skill Router、系统提示词、检索上下文与模型路由（tasks → models）
  ├─ ProviderAdapter.startRound() 统一百炼 Responses 首轮调用
  ├─ new 模式可先运行确定性工具前奏
  ├─ AgentLoop 处理规范化 Tool call、去重、轮次与停止条件
  │        └─ ToolRunner 统一执行 Policy 校验 → 自动执行 handler → audit → persistence
  ├─ ProviderAdapter.continueRound() 构造厂商正确的后续轮 transcript
  ├─ ConversationPersistence 创建并异步完成 assistant Message
  └─ 返回 AgentRun（metadata、内部事件流、completion）
  ▼
response-stream.ts
  ├─ 把内部事件转换为既有 OpenAI-compatible SSE 与 event: agent
  ├─ 保留 X-Conversation-Id / X-Message-Id / X-Model-Provider
  └─ 浏览器 useChat 按原协议消费
```

`AgentRuntime` 不依赖 `NextRequest`、`NextResponse` 或供应商 SSE 文本格式；Provider 特有的工具名、Responses items 与 continuation transcript 只存在于 `ProviderAdapter` 边界内。活跃模型均走百炼 Responses Adapter，并在请求边界通过 `usageScope` 强制场景（Kimi 仅 `deep_research`）；旧 Pi POC 与火山经济版路径不再承接新请求。来源由 `src/lib/agent/sources.ts` 聚合去重，并通过 `ConversationPersistence` 写入同一条 `Message.sources` JSON 字段，前端来源展示协议保持不变。

## 智能界面管线

智能界面与正文共用一条 SSE 流，不额外开接口：

```
模型流
  ├─ 正文增量 ───────────────→ Markdown 实时渲染
  └─ :::lumen-ui v1 分组
        ├─ IntelligentUIAuthoring 逐行缓冲、分片解析
        ├─ 首个完整分组触发 prepare，客户端预加载渲染器
        ├─ readUIGroup / readUISurface 校验版本、变量、表达式与预算
        └─ 结束后写入 Message 的界面快照
                                   │
客户端 MessageUI ──────────────────┘
  ├─ 历史消息直接读快照
  ├─ 流式消息按 generation 订阅增量
  └─ Surface 渲染器按需加载；图表再按需加载
```

服务端是目录与预算的唯一权威：最多 8 组、64 节点、6 层，单组和整条快照都有字节上限。校验失败时回退为正文，不执行任意 HTML 或脚本。渲染器挂载后启动匿名 INP 采样，`POST /api/chat/metrics/inp` 只做尽力写入并始终返回 204；落地页与文档示例复用同一渲染器但关闭上报。

## Runtime 发布模式

`AGENT_RUNTIME_MODE` 控制迁移阶段，默认值固定为 `legacy`：

| 模式 | 行为 |
|---|---|
| `legacy` | 保持兼容路径与现有用户可见响应，不启用确定性工具前奏 |
| `shadow` | 仍以 legacy 响应为准；只比较 Skill、联网与工具规划决策并写日志，不发起额外模型调用、不执行候选工具 |
| `new` | 启用 Runtime 的确定性工具前奏、Skill 状态事件与统一 Tool loop |

三种模式共用相同的薄 Route、`AgentRuntime` 接口、Provider/SSE 适配边界和持久化合同。`AGENT_ORCHESTRATOR_ENABLED` 仅保留为旧部署的兼容映射，新的部署应使用 `AGENT_RUNTIME_MODE`。

## 部署模式与 API Key

系统支持两种 API Key 获取方式，由 `src/lib/config.ts` 中的 `USER_API_KEYS_ENABLED` 控制：

- **中央凭证模式**（默认）：每个 `User` 关联到一个 `CredentialProfile`，由 `ProviderCredential` 表集中保存各模型加密切片。适合管理员统一分发、用户无感知使用。
- **自托管模式**：开启 `USER_API_KEYS_ENABLED=1` 后，系统优先读取 `ApiKey` 表中该用户对应 provider 的密钥；未找到再回退中央凭证。自托管用户可通过 `POST /api/user/api-keys` 自行维护密钥，也可使用 `scripts/setup-api-key.ts` 初始化。

用户如需更换当前激活的注册码（即切换到另一组中央凭证），可调用 `POST /api/user/switch-code`。

## 文件解析流水线

项目资料解析由 `src/lib/files/parse-job.ts` 调度，实际解析走 `src/lib/document-pipeline` 多模态文档流水线：

| 文件类型 | 解析路径 |
|---|---|
| 文本、Markdown、CSV、代码 | 本地读取 UTF-8 文本 |
| 图片 | 保留原图，可补充视觉转写。按文件名称或用户选区读取原图和局部 |
| 项目 PDF（单份 50 MB） | 优先使用 MinerU，支持的文件可本地提取文字层 |
| Office / WPS / iWork | MinerU 解析 Markdown，图片保存为 `FileAssetResource` |

`FileImportBatch` 用账户、项目和请求标识确定批次。每份文件在同一批次内占一个唯一序号。`FileParseJob` 以租约和状态条件领取。停止时暂停队列，并让运行项在安全点交回。按服务端已提交的结果恢复，过期进程不能覆盖新结果。各批次可以独立推进。

可提取正文的资料在解析完成后写入 `DocumentParseRun` / `DocumentPage` / `DocumentObject`，刷新 `ProjectIndex`、创建 `DocumentChunk`，并在凭据可用时通过百炼 `qwen3-vl-embedding` 生成 1024 维向量。`direct-image` 保留原图供模型读取。聊天附件与学习扫描使用独立管线，见[资料与 RAG](../guides/files-and-rag.md)。

## Skill 与 Tool 注册

运行时从 bundled、managed、user、project 四层发现 Skill 包，按 `project > user > managed > bundled` 合并并把 override 写入 catalog 元数据。Bundled 位于 `.lumenlab/skills`；managed 位于 release tree 外的共享目录。读取 `SKILL.md` 和 `policy.json` 后转换为 `SkillMetadata`。Tool 元数据和 handler 在 `src/lib/tools/registry.ts` 注册，`PolicyEngine` 会在执行前统一检查 Skill allowlist、风险上限、scope、所有权和参数。

Managed updater 使用共享目录 manifest 与跨进程文件租约。远端候选经过隔离 staging、包校验、实际 policy diff 后，安全 instruction 更新才能原子 promotion；权限扩大进入 review，bundled/user/project 永不被覆盖。Promotion 后重新 discovery，无需重启。该状态无需数据库模型：共享目录的原子 manifest 同时提供当前指针、审核状态、历史版本和调度审计，文件租约提供同机多进程或共享卷多副本 arbitration。

Deep Research 的 `research-skills.ts` 只编译 methodology instruction。Run 的 `modelConfiguration` 锁定 Skill 元数据和 stage text；ReportSnapshot 仅复制元数据。该路径不向普通 Agent Skill runtime 传 `skillId`，也不参与 Tool permission 计算。

## 文档智能与成果物运行时

资料进入项目后不再只有一段 Markdown：

- `DocumentParseRun` 记录一次解析（解析器、页数、对象数、警告与报告）；`DocumentPage` / `DocumentObject` 保存页与对象级结构，供精确引用和局部重读。
- `lib/knowledge` 在页/对象索引上提供 toc / search / walk / coverage 六类只读操作，并把覆盖判定与证据写入 `KnowledgeCoverage` / `EvidenceRecord`，报告引用可回溯到页与对象。
- `lib/task-runtime` 把复杂任务表达为 `TaskGraphRun` / `TaskGraphNode`，节点可绑定不同任务路由；运行状态持久化，可恢复。
- `lib/artifacts/runtime` 生成 DOCX 与 LaTeX PDF，`lib/verification` 独立检查占位文本、公式、表格、页数与资源引用；未通过验证的产物不会标记为可交付。
- 对应迁移：`20261129093000_model_usage_ledger`、`20261129094500_document_intelligence`、`20261129113000_p3_p6_runtime`。

## 与其他文档的关联

- 模型如何选择：见 [任务路由](./task-router.md)
- 文档页/对象结构：见 [Document Intelligence](./document-intelligence.md)
- 资料覆盖与证据：见 [Knowledge Access](./knowledge-access.md)
- 长任务执行与恢复：见 [Task Runtime](./task-runtime.md)
- 成果物构建与验证：见 [Artifact Runtime](./artifact-runtime.md)、[Verification](./verification.md)
- Agent 策略校验与风险等级：见 [Policy Engine](./policy-engine.md)
- 缓存分层与指标：见 [缓存架构](./cache.md)
- 数据库表关系：见 [数据模型](./data-model.md)
