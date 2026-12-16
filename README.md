# LumenLab

面向学习、研究与课程项目的 AI 工作台。用户上传课件、论文、实验数据、代码和笔记后，通过 Skill Router 与受控 Agent 获得基于真实资料的回答，并把有价值的内容保存为可导出的成果。

![Next.js 16](https://img.shields.io/badge/Next.js-16-black?logo=next.js)
![TypeScript 5](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript)
![PostgreSQL + pgvector](https://img.shields.io/badge/PostgreSQL-16-pgvector?logo=postgresql)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react)
[![CI](https://github.com/mkynyd/lumenlab/actions/workflows/ci.yml/badge.svg)](https://github.com/mkynyd/lumenlab/actions/workflows/ci.yml)

[在线体验](https://lab.mkynstudio.top) · [在线文档](https://lab.mkynstudio.top/docs)

## 目录

- [项目简介](#项目简介)
- [核心特性](#核心特性)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [架构设计](#架构设计)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [部署](#部署)
- [贡献](#贡献)

## 项目简介

LumenLab 围绕“项目”组织学习资料、对话、Agent 任务和可导出成果，适用于课程学习、考试复习、论文阅读写作、实验与代码项目。

- 通过 Skill Router 自动识别学习场景，在项目资料、论文、考试、代码和文档任务之间切换合适的 Skill。
- 通过受控的 Agent 模式让模型以 Skill 绑定 + Tool 调用的方式完成多步任务，所有工具通过服务端 Policy Engine 校验后自动执行。
- 上传课件、PDF、Office 文档、图片、代码和笔记后，系统自动解析、分块、索引，并在回答底部展示来源。
- 直接在普通聊天或项目中生成 Word、PDF、Excel、PowerPoint 或 Markdown；文件出现在本轮回答末尾，刷新后仍可下载。Word 文件包含嵌入的 Noto 中文字体。

### 目标用户

需要整理课程资料、论文、实验数据、代码和复习材料的学生、教师与自主学习者。桌面端适合持续项目工作，移动端用于查看、轻量输入与文件下载。

## 核心特性

### Skill Router 与任务画像

上传文件或输入问题后，系统通过 Skill Router 识别论文阅读、论文写作、考点分析、复习教练、代码阅读、文档处理、图表规范、AI 痕迹去除等学习场景。路由结果会决定当前 Skill、任务画像、是否建议联网，以及可使用的 Tool 范围。

### 项目化资料管理

- 按实验、复习、编程、通用四种类型创建项目，每个项目可配置独立的系统提示词和默认模型。
- 一次最多上传 50 份，总计 300 MB，每份最多 50 MB。服务器收齐后按选择顺序处理，同一批次可停止、刷新和继续。失败项可单独重试。项目中的视频仅保存原件，不参与检索。
- 按当前可读取份数提问。问到能唯一定位的 PDF 表格极值时，点击答案中的数字可回看所在页、行名、表头和单位。
- 在对话中勾选项目文件作为上下文，AI 回答基于真实资料。
- 项目对话可按页或对象读取资料。请求手册、模拟卷或长报告时，任务按资料清点、生成、独立核对、构建和交付执行。成果库保存验证通过的原始文件。

### 智能界面与可视化

- 普通提问遇到报文往返、状态变化、数值趋势和变量联动会就地生成图示，正文补充结论与原因。
- 教学图支持上一步和下一步、矩阵内容、代码高亮、散点与对数趋势。数据集可在同一份回复的多个分组里复用，图表可附数据来源、样本量和统计口径。
- 服务端给出到字段的校验回执，并在预算允许时修复一次。开发时可运行 `npm run diag:smart-ui < reply.md` 检查已有回复。
- 在同一对话里可通过自然语言局部修改历史图示或回退。复制带图回复、保存项目成果及导出时，静态正文保留证据、步骤和数据。
- `CHAT_INTELLIGENT_UI_ENABLED` 控制生成与持久化，`CHAT_INTELLIGENT_UI_RENDER` 控制渲染；已渲染面板匿名采样生产 INP。
- 文档中的可交互示例与落地页共用真实组件，但关闭 INP 上报，不计入聊天样本。

### 对话与搜索

- 在普通或项目对话的完整回复下选择「从这里分支讨论」。历史正文和引用复制到该条为止，项目资料仍受原项目权限限制。附件、成果、工具任务和用量记录留在原对话。分别讨论后勾选 2 至 4 路，生成一份可编辑的比较草稿。草稿保留分支内的提问和已完成的回复，不会自动发送。过长时标明省略范围。
- 输入 `/compact` 或 `/compact 保留失败测试和下一步` 可以压缩较早的历史。最近六轮原样保留，原消息仍可回看。
- 新对话页可继续最近的项目和普通对话。点选示例会填入草稿，可编辑后再发送。
- 普通对话里有两次或更多提问时，可从右上角的对话目录返回某个问题。向上翻阅后，点击输入框上方的向下箭头回到最新回复。
- 最近对话行末的更多菜单提供重命名和删除，桌面也支持右键操作。
- 从侧边栏搜索入口或 `Command/Ctrl + K` 打开，可直接打开最近 6 条对话，或输入关键词检索当前账号的普通对话、图片、文档和项目。
- 对话覆盖标题与消息正文；资料复用文件中心索引，覆盖文件名、项目、分类、已解析正文、分块与摘要关键词。
- 支持类型筛选、方向键选择与 Enter 打开；资料结果直接进入统一可信预览页。

### 题集、错题本与学习日程

- 题集按学段、学科、专业和考试分类；创建时可上传考试大纲或填写知识范围。
- 上传图片、PDF、Word、PPT后框选错题；支持多个区域、跨页续题、插图与完整长文。Markdown支持选择原文片段，保留公式。
- 完整文档只用于临时预览，提交、取消或过期后清除。长期保存所选题目的裁片、文字与解析。
- 后台展示真实进度：完整识别、题库匹配、联网检索、DeepSeek 和可用的 Qwen 独立解析，由 DeepSeek 核验。Qwen 停用时由 DeepSeek 完成识别、提取和两次独立解析，结果保留待人工核对状态。
- 题库只展示人工核验发布的资料，附来源和授权；没有预置完整考试题库。发布格式见[学习模块运行说明](docs/study-workspace.md)。
- 导入图片、Excel、ICS、PDF课表，确认学期起点与各节课钟点后入日历；支持学校补课与不可用时段。
- 作业可手工输入或从老师要求提取后确认。日历高亮截止日期，任务按截止时间排序。
- 根据明确空闲时段、课程、已有安排与2026年官方放假安排生成规划预览，确认后保存；无法按期完成的任务明确列出。
- 学习助手按需展开，帮助讨论范围和细节，主操作仍通过组件与确认预览完成。

旧学习目标、知识地图、诊断、掌握度和资料包功能及数据表已移除。数据库迁移会删除这些旧记录；普通聊天、项目资料和成果保持独立。

### Deep Research

- 发起研究时，上传原件并确认解析结果后再创建运行。同一页面重试同一请求会复用已保存的项目、文件、研究区与运行。每份附件分别显示上传、解析、可检索、部分可读或失败原因。

- 在聊天式输入框输入研究问题即可发起，可上传文件（自动归入关联项目并进入证据链）、选择研究领域与强度；研究阶段统一使用 Kimi K3.1 Pro，不提供指挥模型选择器。发送后系统生成计划，并在所选预算内自动执行。
- 研究运行按 Planner → Retrieval / Source Triage → Evaluator → Claim / Verifier → Report Architect / Writer / Auditor 的 durable 阶段执行，复用 AgentExecution 租约、checkpoint 与事件回放，报告冻结为不可变快照。
- 每个 Run 默认加载 `deep-research-core`，并按 Research Brief 选择 `literature-review` 或 `paper-reader` 的相关方法论章节。它们只作为低优先级的 compiled methodology 注入 structured prompt；Research 保持 `skillOff: true`、不向 ToolRunner 传 `skillId`，不会改变工具、联网、scope、风险、审批、预算或 Evidence 边界。Run 创建时锁定 Skill version/content hash，ReportSnapshot 仅记录可审计元数据。
- 检索分三条并列通道：Web（web.search/web.fetch）、学术（Sciverse 主通道，OpenAlex/Crossref/Semantic Scholar/PubMed 为回退，arXiv 为专项来源）、项目资料（project_rag/project_files）；评估发现证据缺口时，沿核心论文的引用关系（sciverse.paper_relations）做有界的 Citation Graph 扩展；学术检索支持 catalog-aware 高级筛选，图表视觉证据按需在硬预算内启用（sciverse.resource + research.visual_evaluator）。
- Sciverse 证据按论文 docId 硬范围做段落级语义检索，再在命中位置读取有界原文切片；证据以 chunk 级 locator（docId/chunkId/offset/pageNo）和 provenance 落库，快照元数据明确记录读取范围，不冒充全文。
- 系统证据带确定性幂等键，任务重跑或租约恢复不会产生重复 Evidence；对象存储短暂失败时保留有界摘录并标注 rawContentPersisted=false。
- 报告引用表可从 Evidence 追溯到来源快照与 canonical source（标题、DOI、canonical URL、provider、locator）。
- 评估发现证据缺口时，系统沿核心论文的引用/被引/相关工作做有界扩展（quick 最多 1 篇种子 × 1 种关系 × 1 页）；引用边持久化为 `ResearchSourceRelation` 且幂等，只证明引用关系存在，目标论文仍需走正常读取链路才能成为证据。

### 受控 Agent 模式

入口处的 Skill Router 先识别用户意图，从 bundled catalog 中选择普通 Agent Skill；用户也可手动切换或关闭 Skill。Deep Research 使用独立的服务器端方法论编译路径，不走普通 Skill 激活与审批链。普通 Agent 后续统一进入 `AgentRuntime`：DeepSeek 与 Qwen 均通过 Responses 原生 Function Calling 接入；工具名在 adapter 边界做可逆编码，两条路径共享同一套工具循环、Policy、自动执行、审计与结构化事件。

服务端 Policy Engine 校验所有 `tool_use` 的权限、允许列表、资源归属、参数和显式禁用策略，通过后直接执行。

- L1 自动执行：项目资料读取、Artifact 列表、项目 RAG、网页检索、arXiv 与 Sciverse 只读检索、引用格式化、Skill 激活。
- L2 自动执行：保存 Artifact、新增或挂载参考文献。
- 保存、导出、引用和已授权的资料操作通过服务端校验后自动执行，风险级别继续用于审计和 Skill 能力上限。
- Scope、项目/资料归属、参数、Skill 工具允许列表和显式 block 继续生效；历史 ask_first / ask_each 设置不再暂停任务。
- 存量等待任务在打开对话时自动恢复，旧批准/拒绝接口仅保留兼容。
- 启用持久执行时，聊天任务使用 `AgentExecution`、租约 Worker、递增事件序号与 checkpoint；客户端可续传、查询、取消或重试自己的任务。


### 内置 Skills

当前 `.lumenlab/skills` 提供 14 个 bundled Skill：

| 分类 | Skill | 典型用途 | 风险上限 |
|------|-------|----------|----------|
| academic | deep-research-core | Deep Research 默认研究方法论 | L1（无 Tool） |
| academic | paper-reader | 论文速读、精读、多论文对比 | L3 |
| academic | paper-writer | 论文初稿、报告结构、引用组织 | L2 |
| academic | literature-review | 文献综述、研究现状、方法对比 | L2 |
| academic | figure-style | 科学图表规范、图表反模式检查 | L2 |
| academic | humanizer-zh | 中文文本润色、去 AI 痕迹 | L2 |
| exam | exam-extract | 考点抽取、考试范围 triage | L2 |
| exam | exam-coach | 复习计划、速记卡、自测题 | L2 |
| coding | code-reader | 代码解释、结构分析、调用路径 | L2 |
| document | pdf | PDF 阅读、提取、整理 | L2 |
| document | docx | Word 文档草稿与结构化处理 | L3 |
| document | pptx | 课程展示、答辩、讲稿大纲 | L3 |
| document | xlsx | 表格设计、数据统计、公式说明 | L2 |
| learning | socratic-tutor | 苏格拉底式启发辅导 | L2 |

每个 Skill 由 `SKILL.md` 和 `policy.json` 组成，包含工具白名单、风险上限、默认审批策略、必需 scopes、输入输出契约、数据处理策略和触发词。

动态 Skill 按 `project > user > managed > bundled` 合并，同 ID override 在 catalog 中可观察。生产 managed 版本存放在 `LUMENLAB_MANAGED_SKILLS_DIR` 的共享目录，更新器每天检查一次并加入 0–60 分钟 jitter；候选先隔离 staging、校验并比较 policy，再决定自动 promotion 或 `review_required`。Bundled、user 与 project Skill 均不会被后台覆盖，更新失败不会改变 current；managed Skill 保留 previous 供原子 rollback，并在 promotion 后无重启刷新 discovery cache。

### 内置 Tools

| 风险 | Tool |
|------|------|
| L1 自动执行 | `project_files.list`、`project_files.read`、`artifact.list`、`project_rag.search`、`web.search`、`web.fetch`、`arxiv.search`、`arxiv.read`、`arxiv.fetch`、`sciverse.search`、`sciverse.semantic_search`、`sciverse.read`、`sciverse.paper_relations`、`sciverse.resource`、`reference.list`、`reference.format`、`skill.activate` |
| L2 自动执行 | `artifact.save`、`reference.add`、`reference.attach` |
| L3 自动执行 | `project_files.delete`、`artifact.export_docx` |

`web.search` 是平台统一的联网搜索能力，调用链固定为 `AnySearch → Bing RSS → DuckDuckGo`，与对话模型供应商无关；AnySearch 结果只做结构校验、URL 校验与规范化去重，Bing/DuckDuckGo 仍保留查询词相关性闸门。`web.search` 与 `web.fetch` 走 host 白名单与 SSRF 校验，IPv4、IPv6 和 IPv4-mapped IPv6 都会先排除非公网地址；`web.fetch` 的实际连接会固定到已验证 DNS 地址，每次重定向都重新解析与固定，阻断 DNS rebinding。抓取设置 8 秒超时和 1.5MB body 上限。项目与成果 Tool 还会检查持久化的 `User.scopes`，空权限集合按无权限处理，不会回退到默认全集。所有 Tool 在执行前都要做跨租户预检和参数校验，`artifact.save` 的 handler 会再次确认目标项目归属。历史待审批记录在兼容恢复前会重新检查当前 Tool/Skill、scope、原始参数与资源归属，并原子领取执行。

### SSE Agent 事件流

Agent 事件以 `event: agent` 行的形式注入到 `/api/chat` 的 SSE 流。

事件类型：

- `skill_activated` / `skill_suggested` / `skill_deactivated` — Skill 状态变化。
- `web_access_enabled` — 当前请求启用联网。
- `model_adapter_selected` — 当前实际使用的 provider（统一为百炼 Responses；旧 DeepSeek 仅迁移兼容）。
- `approval_required` — 历史任务兼容事件，新工具调用通过服务端校验后自动执行。
- `tool_started` / `tool_completed` / `tool_failed` — 工具执行生命周期。

调试事件（如 `profile_changed`、`tool_loop_stop_reason`）仅在 `AGENT_DEBUG_EVENTS=1` 时发送，不默认入库。

前端把工具开始、完成和失败事件折叠到聊天过程区。文件渲染完成后显示在本轮答案末尾；后台自动处理仍可继续的旧等待任务，并重新校验权限、参数与归属。

对话底部、工具过程和研究活动默认只显示最多三个来源图标。展开可查看文件名或网页链接。系统按实际提供的正文片段、图片和工具命中去重保存来源，单纯列出文件不会计入已读。长列表分批传输，刷新后可从消息重新打开。

### 多模型流式对话

- 新普通会话默认「自动 · 均衡」；手动模式新对话仍默认 DeepSeek V4.1 Flash（`deepseek-flash`）。已有会话保留自身选择，已有项目的新对话继承项目默认；历史模型在发起新请求时升级到活跃模型，历史账单不改写。
- 生产生成式供应商统一为阿里云百炼（OpenAI 兼容 Responses API），配置 `BAILIAN_WORKSPACE_ID` 与百炼 Key 即可。用户选择器只提供 DeepSeek V4.1 Flash（`deepseek-flash`，默认主力）、Qwen3.8 Flash（`qwen3.8-flash`，快速/OCR/标题/意图）与 Qwen4 Max（`qwen4-max`，旗舰/长文档/复杂 Agent/成果物）。`kimi-k3.1-pro` 仅限 Deep Research 内部调用，不出现在选择器、也不接受请求参数指定；`qwen3.8-omni-flash` 预留未接入。任务分工集中在 `src/lib/models/task-routing.ts`，用户手动选择不会覆盖标题、意图、索引、论文排版等后台任务路由。
- 自动模式三档为快速 / 均衡 / 深度（Execution Profile），手动模式三档为所选模型的推理强度。一个连续 Agent Loop 冻结 ModelBinding，不因峰谷价格逐轮切模；手动主模型不被静默替换。每次主调用写 `ModelUsageRecord`，价格版本与峰谷档按请求开始时间冻结，无价格时标记 unknown。
- 活跃聊天模型统一使用百炼 Responses，平台管理历史、工具策略校验和调用结果；原生图片在当前工具回合间保留。
- PDF/DOCX 聊天输入先提取正文，扫描 PDF 转为有数量上限的页图；视频附件只在目录声明视频能力的活跃模型上走 DashScope 原生端点，未知模型明确拒绝，不会回落到退役模型。独立文档解析保留。聊天图片附件会持久化并在历史回合中重新鉴权渲染，支持缩略图网格与大图查看器。
- `AGENT_PROVIDER_ADAPTER=responses` 为默认配置，`legacy` 为兼容别名；旧 Pi POC 不用于当前活跃模型。各供应商可独立暂停，暂停后请求返回 503。
- SSE 流式输出，Markdown / KaTeX / Mermaid / 代码高亮实时渲染。
- 集中式 API Key 管理：用户不需要自行申请 Key，由管理员通过注册码体系统一配置。

### 学期复习与资料核对

- 整理讲义、从讲义出题、校对现有题目、只指出第一处分歧分别处理。常规单选题会检查题量、题号、选项与答案对应关系。检查只覆盖结构，请另行核对每道题的知识点与推导。可明确要求「先不给答案」。
- 基于多份项目课件整理复习资料时，系统从实际提供的资料中提取章节线索。生成后再按本轮文件及解析版本读取原页，定位错名、缺页、跨页拼接和漏章。只有能定位原文且通过独立复核的局部修订会写入对话或发布的 Word、Markdown、PDF。用户要求原样导出时跳过改稿。
- 含较多公式的全学期长稿按小节边界分段复核。系统从本节引用的页码中优先读取相关原文，检查适用范围和推导步骤。对可识别的有理式尝试代入数值寻找反例。抽查通过不能证明恒等式成立，审校仍可能漏错。页内例题被误写成文件名时，仅在原页标题与位置能唯一对应时纠正。
- 核对有上下文、时间与额度限制，无法保证每条结论正确。来源默认在对话底部折叠，按要求才逐节标注。视觉补读和审校通过任务模型路由与用量账本计量。
- 历史项目可用 `npx tsx scripts/backfill-document-structure.ts --preview --limit 20` 预演补建页与对象。指定 `--project-id` 或 `--file-id` 缩小范围。确认预演结果后以 `--apply --batch NAME --limit 20` 执行，以 `--rollback --batch NAME --limit 20` 回退同批未变动版本。对旧摘要 PDF 启用 `--verify-legacy-pdf` 还需 Linux、bubblewrap 和 pdftotext。保留源文件、原正文、分块与向量，页结构不完整时保留缺口。

### 文档解析与转换

- 项目资料上传支持 PDF、Office/WPS/iWork 文档、图片、文本和代码文件，单次最多 50 个文件，单文件 50MB。
- 项目 PDF 和 Office/WPS/iWork 文档优先走 MinerU。支持的文件可在服务器提取文字层或使用本地转换。文本和代码本地解析。项目图片保留原图，并在额度和资源允许时尝试文字转写。扫描 PDF 与部分课件嵌图也可按页补读，转写结果标为需核对。
- 独立 `/tools` 文档转换继续使用 MinerU Precision，将 PDF 转为含公式、表格和图片的 Markdown。
- 在线预览完整渲染结果，下载含 Markdown、图片目录、样式 PDF 和 DOCX 的 ZIP 包，并可保存到项目资料。

项目资料、聊天附件和学习选题使用独立的数据管线。项目资料长期保存原文件与解析结果；聊天图片绑定消息并在读取时校验归属；学习扫描只长期保留选中的题目素材。详见[资料与 RAG](docs/LumenLabDocs/guides/files-and-rag.md)。

### RAG 检索与资料图谱

- 勾选文件时仅在选中范围内读取项目资料。未勾选时结合项目索引、关键词和向量检索，精确词可补查目录推荐范围外的正文。项目搜索在授权范围内排序后再限制条数。
- 一次导入的文件共用时间戳，列表、文件工具、完整正文与快捷任务按批次内的上传顺序读取。手动选择顺序和相关性排名另行处理。
- 询问哪份讲义写了带引号的原词时，若可读资料超过直接加载范围，先查正文。单份匹配且全文完整、可放入预算时，直接提供该文件与原词附近的引文。多份匹配、正文过长或不完整时保留常规检索。
- 整学期复习任务优先装入相关段落，余量按文件分配，长文件从开头、中间和末尾采样。来源表示进入上下文的资料，不能据此推断逐页通读。
- 向量检索使用阿里云百炼 `qwen3-vl-embedding` 1024 维嵌入；未配置或失败时自动降级为关键词检索。
- 项目侧边栏提供资料图谱，按 topic / file / chunk 展示项目资料关系，便于定位解析质量和知识结构。

### Artifact 成果库

- 对话中的优质回答可保存为 Artifact，服务端成果类型枚举共 13 种，对话内的保存菜单提供其中 12 种常用类型。
- 一键导出 Markdown、DOCX、PDF，以 Markdown 为唯一源，AST 级转换保证格式一致。
- 导出结果通过 Redis 缓存，重复下载即时返回。

### 注册码与集中认证

- 登录与注册采用响应式双栏界面：桌面端在表单旁提供可手动切换的产品能力介绍，移动端聚焦认证流程；注册密码步骤会实时展示强度等级与逐项安全建议。
- 用户可选择邮箱或中国大陆手机号，先通过验证码证明身份，再设置账户密码。邮箱也支持一次性验证链接。日常登录使用“邮箱或手机号 + 密码”；设置「账号安全」可绑定另一种身份，两种身份共享同一个账户和密码。注册码在注册后于设置「服务访问」页绑定，用于切换密钥组。
- 注册码由独立部署的管理端生成和发布，主应用只接收加密同步快照。
- API Key 集中加密存储，用户无法查看明文。
- 同步协议使用 RSA-OAEP + AES-256-GCM + HMAC 防篡改和重放。

## 技术栈

| 类别 | 技术 |
|------|------|
| 框架 | Next.js 16.2 (App Router, Turbopack, Standalone 输出) |
| 语言 | TypeScript 5, React 19 |
| 数据库 | PostgreSQL 16 + pgvector 0.8 |
| ORM | Prisma 7.8 |
| AI 调用 | ProviderAdapter：阿里云百炼 Responses 兼容 Function Calling（单一生产供应商）；旧 DeepSeek / 火山仅历史兼容 |
| 缓存 | Redis 7 + TanStack Query + React `cache()` |
| 认证 | NextAuth.js v5 (Credentials Provider, JWT) |
| 样式 | Tailwind CSS 4 |
| 虚拟化 | TanStack Virtual |
| 文件解析 | MinerU Precision, PDF.js, @napi-rs/canvas, LibreOffice（学习扫描预览 Office） |
| 文档导出 | Pandoc（DOCX 默认）, docx（备用）, sharp, Playwright/Chromium, unified/remark |
| 存储 | 七牛云 Kodo 私有对象存储 (生产), 本地文件系统 (开发降级) |
| 加密 | AES-256-GCM, bcrypt, RSA-OAEP, HMAC-SHA256 |
| 验证 | Zod 4 |
| 测试 | Vitest, Testing Library |

## 项目结构

```
src/
├── app/                                # Next.js App Router
│   ├── (auth)/                         # 登录、注册页面
│   │   ├── login/page.tsx
│   │   └── register/page.tsx
│   ├── (chat)/                         # 主应用壳层
│   │   ├── layout.tsx                  # 全局侧边栏布局
│   │   ├── learning/page.tsx           # 题集、错题本与学习日程
│   │   ├── chat/page.tsx               # 普通聊天
│   │   ├── chat/[id]/page.tsx          # 历史对话
│   │   ├── projects/page.tsx           # 项目列表
│   │   ├── projects/new/page.tsx       # 新建项目
│   │   ├── projects/[id]/page.tsx      # 项目工作台
│   │   ├── settings/page.tsx           # 用户设置
│   │   └── tools/page.tsx              # 文档工具
│   └── api/                            # REST API
│       ├── chat/                        # 薄 HTTP/SSE 适配层
│       │   ├── route.ts                # Auth、限流、错误映射与 Runtime 调用
│       │   ├── request-mapper.ts       # JSON/multipart → AgentRunInput
│       │   └── response-stream.ts      # AgentEvent → 兼容 SSE
│       ├── agent/
│       │   ├── approve/route.ts        # 一次性审批令牌兑换
│       │   ├── reject/route.ts         # 显式拒绝待执行 ToolExecution
│       │   └── executions/             # 状态、事件续传、取消与重试
│       ├── auth/[...nextauth]/         # NextAuth 认证路由
│       ├── auth/register/              # 邮箱/手机号验证注册
│       ├── projects/                   # 项目 CRUD
│       ├── conversations/              # 对话管理
│       ├── search/                     # 账号级全局搜索
│       ├── files/                      # 文件上传、解析、下载、增强
│       ├── artifacts/                  # 成果库 CRUD 与导出
│       ├── tools/                      # PDF 转换、图片导出
│       ├── internal/registration-sync/ # 管理端同步端点
│       ├── user/switch-code/           # 用户切换注册码
│       ├── health/                     # 健康检查
│       └── metrics/cache/              # 缓存指标
├── lib/
│   ├── search/                         # 全局搜索聚合与结果合同
│   ├── deepseek.ts                     # DeepSeek Responses 非流式兼容封装
│   ├── agent/                          # Agent 模式核心
│   │   ├── contracts.ts                # AgentRuntime / AgentRun 输入输出合同
│   │   ├── runtime.ts                  # 唯一 Runtime 编排入口
│   │   ├── runtime-events.ts           # 结构化 Runtime 事件
│   │   ├── runtime-mode.ts             # legacy / shadow / new 显式策略
│   │   ├── context/                    # 项目/文件归属与视觉上下文组装
│   │   ├── adapters/                   # Provider Adapter（百炼 Responses 兼容；旧 DeepSeek / 火山迁移兼容）
│   │   ├── providers/                  # Provider delta/usage 规范化
│   │   ├── loop/agent-loop.ts          # 唯一模型工具循环
│   │   ├── tools/tool-runner.ts        # Policy/审批/执行/审计状态机
│   │   ├── persistence/                # Conversation / ToolExecution Adapter
│   │   ├── observability/              # shadow 决策差异
│   │   ├── executions/                 # 持久任务、Worker、checkpoint 与事件回放
│   │   ├── types.ts                    # RiskLevel / ToolMetadata / SkillMetadata / ...
│   │   ├── tool-registry.ts            # 工具注册中心
│   │   ├── skill-registry.ts           # Skill 注册中心
│   │   ├── policy-engine.ts            # L0–L4 策略 + 范围 + 风险上限 + 参数校验
│   │   ├── approval-token.ts           # 一次性 sha256 令牌
│   │   ├── tool-executor.ts            # 处理器分发
│   │   ├── event-stream.ts             # AgentEvent ↔ SSE 序列化
│   │   ├── conversation-loop.ts        # agent-loop 兼容导出
│   │   ├── preview-builder.ts          # 脱敏 ToolCallPreview
│   │   └── audit-log.ts                # AgentAuditLog 写入器
│   ├── study/                           # 选题、临时素材生命周期、解析核验与日程规划
│   │   ├── contracts.ts                # 公开/私有 DTO 与领域枚举
│   │   ├── services/                   # Goal/Scope/Map/Practice/Review 服务
│   │   ├── policy/                     # 证据、进度、复习、错题与 freshness 政策
│   │   ├── grading/                    # 确定性与结构化判分
│   │   ├── freshness/                  # 资料变化适配器
│   │   └── evals/                      # Golden fixtures 与安全门禁
│   ├── skills/                         # 多来源 Skill discovery、迁移与 Managed updater
│   │   ├── discovery.ts                # 读取并校验 SKILL.md + policy.json
│   │   ├── layers.ts                   # project > user > managed > bundled precedence
│   │   ├── managed-updater.ts          # staging / security diff / promotion / rollback
│   │   ├── managed-service.ts          # CLI、API、scheduler 共享装配
│   │   ├── update-scheduler.ts         # 24h+jitter 调度与共享租约
│   │   ├── migration.ts                # DiscoveredSkill → SkillMetadata
│   │   └── registry.ts                 # Skill 注册与元数据装配
│   ├── tools/                          # 内置 Tool 实现
│   │   ├── project-files/              # list / read / delete
│   │   ├── artifacts/                  # save / list
│   │   ├── web/                        # search / fetch (白名单 + 超时)
│   │   ├── knowledge/                  # project_rag.search
│   │   ├── shared/sanitize.ts          # 跨租户预检
│   │   └── registry.ts                 # Tool + handler 总装
│   ├── chat/
│   │   ├── router.ts                   # 模型路由（显式选择 > 旧 modelLock > 默认模型）
│   │   ├── model-catalog.ts            # 活跃/历史模型目录与计费版本
│   │   ├── compression.ts              # 会话历史自动压缩
│   │   └── project-conversation-state.ts
│   ├── rag/                            # 文档分块 + 关键词 + 向量 + 项目索引
│   ├── files/                          # 解析任务、M3.1 文档流水线
│   ├── parse/                          # MinerU 文本解析（独立 /tools 流程）
│   ├── export/                         # Markdown → DOCX / PDF / ZIP
│   ├── storage/object-storage.ts       # 七牛云 Kodo 对象存储
│   ├── registration-code.ts            # 注册码摘要与校验
│   ├── registration-sync.ts            # 同步载荷校验
│   ├── registration-sync-crypto.ts     # 同步加密 (RSA + AES + HMAC)
│   ├── provider-access.ts              # 集中式 API Key 解析
│   ├── crypto.ts                       # AES-256-GCM 加解密
│   ├── cache/                          # 缓存模块 (导出缓存、指标、实验)
│   ├── redis.ts                        # Redis 连接与健康检查
│   ├── db.ts                           # Prisma 客户端
│   ├── auth.ts / auth.config.ts        # NextAuth 配置
│   ├── hooks/                          # TanStack Query Hooks
│   ├── data/                           # 服务端数据访问层 (React cache)
│   └── validators.ts                   # Zod 校验
├── components/
│   ├── chat/                           # 聊天组件
│   │   ├── agent-timeline.tsx          # Agent 事件时间线
│   │   ├── approval-card.tsx           # 历史审批组件，常规过程区使用自动执行状态
│   │   ├── tool-call-card.tsx          # 工具调用卡片
│   │   ├── skill-badge.tsx             # Skill 标签
│   │   ├── model-selector.tsx
│   │   └── ...
│   ├── project/                        # 项目组件 (侧边栏、文件上传、快捷任务)
│   ├── artifact/                       # 成果库组件
│   ├── settings/                       # 设置面板 (API Key、缓存指标)
│   ├── landing/                        # 匿名营销页 (LandingSurface)
│   ├── markdown/                       # 共享 Markdown / KaTeX / Mermaid 渲染
│   ├── tools/                          # PDF 转换客户端
│   ├── workbench/                      # 交互点阵背景 + Spotlight 卡片
│   └── layout/                         # 布局组件 (导航栏、侧边栏)
└── prisma/
    ├── schema.prisma                   # 数据模型
    └── migrations/                     # 数据库迁移

.lumenlab/
└── skills/                             # 内置 Agent Skill 包
    ├── academic/                       # paper-reader / paper-writer / literature-review / ...
    ├── coding/                         # code-reader
    ├── document/                       # pdf / docx / pptx / xlsx
    ├── exam/                           # exam-extract / exam-coach
    └── learning/                       # socratic-tutor
```

## 架构设计

### 核心数据流

普通聊天：

```
用户输入 → /api/chat HTTP Adapter（Auth / 限流 / 请求映射）
         → AgentRuntime.run(AgentRunInput)
         → ContextAssembler + ConversationPersistence
         → Skill Router / RAG / 确定性 prelude
         → ProviderAdapter（百炼 Responses 兼容 Function Calling）
         → Agent Loop（规范化调用、Policy、ToolRunner、continuation）
         → 结构化 AgentEvent
         → SSE Adapter（保持既有 data/event 格式与响应头）
         → 前端实时渲染 Markdown / 来源 / 时间线
         → ConversationPersistence 异步完成 Message
         → 可选保存为 Artifact → 导出 MD/DOCX/PDF
```

Agent 聊天：

```
Runtime prelude 规划工具，或 ProviderAdapter 规范化模型 tool_use
  → AgentEvent: tool_proposed
  → policy-engine 校验：Tool 注册、scope、Skill 允许列表与风险上限、归属、参数、显式 block
  ├─ blocked → AgentEvent: tool_blocked
  └─ allow   → ToolRunner 自动执行 handler
  → AgentEvent: tool_started / tool_progress / tool_completed / tool_failed
  → AgentAuditLog 与 ToolExecution 保存脱敏事件及执行状态

历史 pending_approval → 加载对话时调用兼容恢复接口
  → 重新校验当前权限和原始参数 → 原子领取 → 继续原任务

```

`AGENT_RUNTIME_MODE` 在开发和生产中使用同一默认值 `legacy`。`shadow` 只比较 Skill、联网和预规划工具等无副作用决策并记录结构化差异；`new` 启用 Runtime-owned Skill 状态与确定性 prelude。旧 `AGENT_ORCHESTRATOR_ENABLED=0/1` 仅作为未配置新变量时的兼容桥。

### 四层缓存

| 层 | 实现 | 策略 |
|---|------|------|
| 客户端状态 | TanStack Query | 30s stale, 5min GC, 精确失效 |
| 请求去重 | React `cache()` 数据层 | 单次 request 内 DB 查询去重 |
| 应用缓存 | Redis + 内存降级 | 滑动窗口限流, 导出缓存 1h TTL |
| 外部 API | 百炼上下文缓存与用量统计 | 缓存实验默认关闭 |

### Agent 数据模型

| 模型 | 用途 |
|------|------|
| `User.scopes` | 当前用户可授予 Agent 的精确权限集合；新用户默认拥有 project/artifact 的 read/write，持久化空数组表示全部撤销。 |
| `SkillPackage` | 声明式 Skill 包（skillId + version, 允许工具, 风险上限, 必需 scopes, 契约, 数据处理策略）。`(skillId, version)` 唯一。 |
| `ConversationSkill` | 单次对话中的 Skill 激活日志。 |
| `ToolDefinition` | 声明式 Tool 包（风险等级, 副作用标记, 默认审批模式, 审计级别, 允许的 Skill ID）。 |
| `ToolExecution` | 每次 tool_use 一行：标准化参数、sha256 `argumentsHash`、状态、审批快照、scope、执行上下文、时间戳、结果/错误摘要；一次性令牌哈希单独保存在绑定的 `ApprovalToken`。 |
| `ApprovalToken` | 历史审批兼容令牌，只存 sha256；兼容恢复仍校验原始参数、权限和执行归属。 |
| `AgentAuditLog` | `tool_proposed` / `tool_blocked` / `approval_required` / `approval_granted` / `tool_started` / `tool_completed` / `tool_failed` / `user_rejected` / `token_consumed` 等事件。 |
| `UserToolPreference` | 用户级 Tool 偏好；显式 `block` 生效，历史 `ask_first` / `ask_each` 不再暂停执行。 |

### 安全模型

```
请求 → NextAuth JWT 中间件 (proxy.ts)
     → 路由层 userId 归属校验
     → 数据层 projectId / conversationId 关联校验
     → Agent 层 User.scopes + policy-engine 校验 + ToolRunner 自动执行与审计
     → 密码 bcrypt 哈希, API Key AES-256-GCM 加密（16-byte auth tag）
     → 同步协议: RSA-OAEP + AES-256-GCM（16-byte auth tag）+ HMAC + nonce 防重放
```

## 快速开始

### 前提条件

- Node.js 20+
- PostgreSQL 16 + pgvector
- Redis 7
- 中央模式：由独立部署的管理端发布的注册码与密钥组
- 自托管模式：通过 `scripts/seed-dev-access.ts` 初始化账号与用户 API Key

本地基础设施（PostgreSQL 与 Redis）由 docker compose 管理，`npm run dev` 不会自动拉起它们，请先启动：

```bash
docker compose up -d
```

查看健康状态：`docker compose ps`。跳过容器方案时，需自行提供与 `.env` 中 `DATABASE_URL`、`REDIS_URL` 匹配的服务。

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

需要配置的核心变量：

| 变量 | 说明 |
|------|------|
| `DATABASE_URL` | PostgreSQL 连接串 |
| `REDIS_URL` | Redis 连接串（可选，离线时降级至内存） |
| `AUTH_SECRET` | 生成命令: `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | 64 位 hex, 生成命令: `openssl rand -hex 32` |
| `REGISTRATION_CODE_PEPPER` | 注册码加盐, 与管理端的 FINGERPRINT_SECRET 独立 |
| `REGISTRATION_SYNC_SECRET` | 与管理端共享的同步密钥 |
| `REGISTRATION_SYNC_PRIVATE_KEY_BASE64` | RSA 私钥 (PEM base64) |
| `AGENT_RUNTIME_MODE` | `legacy` / `shadow` / `new`，默认 `legacy` |
| `AGENT_DURABLE_EXECUTION_ENABLED` | 持久 Agent Worker 与事件恢复开关，默认 `false` |
| `CHAT_INTELLIGENT_UI_ENABLED` | 持久聊天的交互式回答试用开关，默认 `0` |
| `CHAT_INTELLIGENT_UI_RENDER` | 显示已校验的交互内容，默认 `1`。设为 `0` 时显示文字正文 |
| `AGENT_PROVIDER_ADAPTER` | 默认 `responses`；兼容 `legacy` 别名，拒绝旧 `pi` / `pi-ai` 配置 |
| `AGENT_RESPONSES_BAILIAN_ENABLED` | 默认启用；设为 `false` 暂停百炼并返回 503，不自动切换协议 |
| `ANYSEARCH_API_KEY` | 平台级联网搜索基础设施密钥（仅服务端读取）。`web.search` 优先走 AnySearch，再回退 Bing RSS 与 DuckDuckGo；留空则跳过 AnySearch，本地开发仍可搜索 |
| `SCIVERSE_API_TOKEN` | 平台级学术检索基础设施密钥（仅服务端读取）。`sciverse.search` / `sciverse.semantic_search` / `sciverse.read` / `sciverse.paper_relations` / `sciverse.resource` 直连 Sciverse API（`sciverse.search` 的高层 filterIntent 由服务器按 `/meta-catalog` 校验后编译，目录不可用时降级为基础检索）；留空则这些工具返回 `SCIVERSE_NOT_CONFIGURED`，不影响其他工具 |
| `BAILIAN_WORKSPACE_ID` | 百炼业务空间 ID，聊天与 Embedding 必填 |
| `QINIU_ACCESS_KEY` / `QINIU_SECRET_KEY` | 七牛云 Kodo 密钥（生产必填） |
| `QINIU_BUCKET` | Kodo 空间名 |
| `AUTH_URL` | 生产环境填写实际访问域名，如 `https://app.example.com` |

### 3. 初始化数据库

```bash
npx prisma migrate deploy
```

### 4. 启动开发服务器

```bash
npm run dev
```

打开 `http://localhost:3000`。中央模式使用邮箱或大陆手机号验证注册；自托管开发模式可使用以下命令创建本地账号与凭据，并将 `USER_API_KEYS_ENABLED=1` 写入本地环境配置，让应用读取用户级密钥。

```bash
USER_API_KEYS_ENABLED=1 \
DEV_USER_EMAIL=dev@example.com \
DEV_USER_PASSWORD='replace-with-a-strong-password' \
DEV_DEEPSEEK_API_KEY='sk-...' \
npx tsx --env-file=.env scripts/seed-dev-access.ts
```

`DEV_USER_PASSWORD` 必须显式设置。项目 PDF 与 Office 文档解析需要 MinerU 凭据，详见[部署文档](docs/LumenLabDocs/deployment.md)。

## 使用指南

### 创建项目

1. 点击侧边栏「新建项目」。
2. 选择项目类型（实验、复习、编程、通用）。
3. 可选设置默认模型和系统提示词。

### 上传资料

1. 进入项目，在侧边栏上传文件（PNG、JPEG、WebP、PDF、Office/WPS/iWork、TXT、MD、CSV、代码等）。
2. 等服务器收齐文件。上传显示传输百分比，解析按实际页数或阶段显示。已经可读的资料可以立即提问。
3. 单次最多 50 个文件，单文件上限 50MB，总大小上限 300MB。
4. 停止时以服务端完成的记录为准。第 4 份未提交时继续剩余 7 份，恰好已提交时继续 6 份。尚未上传成功的文件需先重试上传。

### 开始对话

1. 在项目聊天区输入问题，或选择快捷任务。
2. 勾选「选择文件」指定对话上下文，一次最多选择 500 份已上传资料。整学期复习可直接要求按项目全部课件整理，核对出处时可要求标注文件名和页码。
3. 可选启用深度推理模式获得慢思考。
4. AI 回答基于项目资料，不确定内容标注 `[需补充]`。

### 使用学习功能

1. 从主导航进入「学习」，创建题集与第一本错题本，填写学科和考试范围。
2. 上传试卷后框选需要保存的错题，绑定全部选项、长文与插图；或从题库多选题目。
3. 查看后台进度，在题目详情中展开答案与解析，检查待校对题目。
4. 在「学习日程」导入课表并确认时间，录入或提取截止任务。
5. 添加明确空闲时段，预览规划并确认加入日历；按学校通知添加补课或移除停课。

### 使用 Agent 模式

1. 普通 Agent 的 Skill Router 会在 bundled catalog 中选择合适能力；Deep Research 单独编译研究方法论。用户仍可手动切换或关闭普通 Skill。
2. 模型需要调用 Tool 时，Agent 事件流会把工具调用以时间线方式展示在对话中。
3. 所有 Tool 在服务端校验注册信息、scope、Skill 允许范围、资源归属和参数，通过后自动执行；显式禁用的操作会被阻止。
4. 工具结果会交回模型继续生成。后台自动处理仍可继续的旧等待任务，生成的文件随原消息保存。

### 保存成果

1. 满意的回答可保存为 Artifact（对话内置 12 种常用成果类型）。
2. 成果库中可导出为 Markdown、DOCX 或 PDF。

### 转换 PDF 文档

1. 侧边栏进入「文档」，上传 PDF。
2. 等待 MinerU 逐页解析，在线预览公式、表格和图片。
3. 下载完整 ZIP 包，或保存到项目作为资料。

## 部署

`npm run build` 会校验独立运行包，移除打包阶段复制到包内的环境文件、上传原件与开发资料。运行时单独提供环境配置和数据目录。14 个内置技能随版本打包，托管、个人及项目覆盖仍独立加载。PDF.js worker、导出字体和参考文档也在构建后检查。

生产部署采用 Next.js standalone + 反向代理 + 进程管理（如 systemd / Docker）的常见结构，发布走 CI 门禁与自动化脚本。环境变量、数据库迁移、反向代理与进程管理的自托管步骤见[部署文档](docs/LumenLabDocs/deployment.md)。

### CI 门禁

push 到 `main` 触发 `.github/workflows/ci.yml`：Linux 全量验证（`npm ci`、Prisma generate、lint、tsc、测试、migrate、build、lockfile 不可变检查）加 macOS lockfile 一致性检查。

### 数据库迁移

```bash
npx prisma migrate deploy
```

手动检查：

```bash
npx prisma migrate status
```

## 贡献

### 开发约定

- `npm test` 运行测试 (Vitest)。
- `npm run lint` 代码风格检查。
- 遵循项目现有的代码组织模式。
- API Key 等敏感信息禁止硬编码。
- 新增 Agent Tool 时在 `src/lib/tools/registry.ts` 注册并补测试；新增 Skill 时在 `.lumenlab/skills/<category>/<skill>/` 提供 `SKILL.md` 与 `policy.json`。

### 手机号认证配置

短信使用 `@alicloud/dypnsapi20170525@2.0.0` 的 `SendSmsVerifyCode`，endpoint 固定为 `dypnsapi.aliyuncs.com`。LumenLab 自行生成、保存验证码 Hash 并完成校验；短信验证码仅用于注册和绑定，不用于登录或找回密码。

- 配置 `ALIYUN_SMS_SIGN_NAME`、`ALIYUN_SMS_TEMPLATE_CODE_REGISTER`、`ALIYUN_SMS_TEMPLATE_CODE_BIND_IDENTITY`；模板变量为实际验证码 `code` 和分钟数 `min`。`ALIYUN_SMS_SCHEME_NAME` 可选。
- 使用 Alibaba 默认 Credential chain。可配置工作负载角色，或 `ALIBABA_CLOUD_ACCESS_KEY_ID` / `ALIBABA_CLOUD_ACCESS_KEY_SECRET`；临时凭据另需 `ALIBABA_CLOUD_SECURITY_TOKEN`。应用 RAM 最小权限为 `dypns:SendSmsVerifyCode`、Resource `*`，不需要 `CheckSmsVerifyCode` 权限。
- 邮箱绑定复用腾讯 SES，另配置验证码专用 `SES_TEMPLATE_BIND_IDENTITY`，模板见 `assets/ses-templates/bind-identity.html`；原邮箱注册/重设密码模板不变。
- SMS code 有效期 5 分钟，邮箱 code 15 分钟，Ticket 15 分钟；同目标/用途 60 秒重发间隔、每号码 10 次/24 小时、每 IP 5 次/10 分钟。必须配置共享 `REDIS_URL`，Redis 不可用时短信暂停发送。
- 本阶段不支持换绑、解绑、国际号码和短信找回密码。部署前需启用阿里云号码认证服务并配置可用签名/模板；自动测试使用注入的 mock，不发送真实短信。
