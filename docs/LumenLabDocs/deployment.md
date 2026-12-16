# 部署

> 本文档面向 LumenLab 的部署与运维人员，介绍通用的自托管方式。普通用户请阅读 [快速开始](./getting-started.md)。

## 自托管准备

### 1. 准备环境

- Node.js 20+
- PostgreSQL 16 + pgvector
- Redis 7（多实例和生产建议启用，短信验证码发送必需）
- DeepSeek / MinerU / Bailian 中与你要使用的能力对应的凭据
- 腾讯云 SES 邮件服务凭据（注册邮箱验证与密码重置邮件；未配置时本地开发回退为控制台 dry-run）
- 生产文件存储建议使用七牛云 Kodo；开发环境可回退到本地存储

复制配置并按 [配置参考](./reference/configuration.md) 填写：

```bash
cp .env.example .env
npm ci
npx prisma generate
npx prisma migrate deploy
```

### 学习扫描与文档导出依赖

- 项目 PDF 和 Office/WPS/iWork 使用 MinerU，图片直通所选模型。
- 学习扫描预览的 Word/PPT/ODT/ODP 需要主机安装 LibreOffice。可通过 `STUDY_OFFICE_BINARY` 指定 `soffice` 路径；图片/PDF 使用 Sharp、PDF.js、canvas 及随构建复制的 CMap、字体、WASM 和 worker。
- DOCX 默认使用 Pandoc，缺失时回退 JS；需要保持公式和图表时应安装 Pandoc，并提供可用的 Chromium。`DOCX_EXPORT_ENGINE=legacy` 可显式选择备用路径。
- PDF 打印与图表渲染通过 `CHROMIUM_EXECUTABLE_PATH` 指定 Chromium。Word 使用仓库内 OFL 中文字体，字体会嵌入导出文件。
- 当前学习 API 使用独立 Study Worker，Node instrumentation 启动任务处理和临时素材清理。旧 `LEARNING_LOOP_ROLLOUT` 已移除。
- 学习扫描原件30MB、最多80页，临时预览2小时过期。提交或取消后清除预览，只长期保留所选题目和必要素材。

### 2. 选择账号与凭据模式

中央管理模式需要另行部署的管理端发布注册码和加密凭据快照；主应用只接收并校验加密同步结果，不持有管理端凭据。

单机自托管可开启用户 API Key 模式，并用种子脚本创建本地账号。`DEV_USER_PASSWORD` 必须显式设置，种子脚本不提供默认密码。还需在应用的 `.env` 配置 `USER_API_KEYS_ENABLED=1`，让后续聊天读取种子脚本写入的用户级密钥。

```bash
USER_API_KEYS_ENABLED=1 \
DEV_USER_EMAIL=dev@example.com \
DEV_USER_PASSWORD='replace-with-a-strong-password' \
DEV_DEEPSEEK_API_KEY='sk-...' \
npx tsx --env-file=.env scripts/seed-dev-access.ts
```

还可提供 `DEV_MINERU_API_KEY`、`DEV_BAILIAN_API_KEY`。已有用户可使用 `npx tsx --env-file=.env scripts/setup-api-key.ts --email=... --provider=... --key=...` 单独写入凭据。

能力与 provider 的最小关系：

| 能力 | 需要的 provider |
|---|---|
| 全部聊天模型（DeepSeek / Qwen3.8 Flash / Qwen4 Max） | `bailian` + `BAILIAN_WORKSPACE_ID` |
| PDF、Office/WPS/iWork 与 `/tools` PDF 转 Markdown | `mineru` |
| 向量检索 | `bailian`，缺失时降级为关键词检索 |
| Deep Research（Kimi K3.1 Pro，内部） | 同上，无独立 Key；仅研究工作流可调用 |

### 3. 启动

开发环境：

```bash
npm run dev
```

生产环境先构建再启动：

```bash
npm run build
npm start
```

## 生产部署

生产部署由三部分组成：环境变量、反向代理和进程管理。

### 环境变量

- 按 [配置参考](./reference/configuration.md) 在服务器上准备 `.env`，`AUTH_URL` 必须与最终对外访问的域名一致。
- `.env` 只放在服务器上，不要提交到仓库。

### 反向代理

使用 Nginx、Caddy 或任意反向代理，把 HTTPS 流量转发到应用监听的本机端口（默认 `127.0.0.1:3000`）：

- SSE 流式输出需要关闭代理缓冲（Nginx 为 `proxy_buffering off`）。
- 上传限制建议不低于 400MB，以覆盖应用的 300MB 批量上传和 multipart 开销。
- 可将 `/_next/static` 交给反向代理直接提供，减轻 Node 进程压力。

### 进程管理

使用 systemd、pm2 或 Docker 守护 Node 进程，并配置异常退出自动重启。应用暴露 `/api/health` 健康检查端点，可用于进程管理器与反向代理的存活探测。

通过 `npm run build` 生成 standalone 输出，同时检查 PDF.js worker 和随版本交付的内置技能。把 `.next/static` 与 `public` 一并复制到运行目录。由服务环境注入配置，按需挂载独立数据目录。内置技能优先读发布包中的 `.next/bundled-skills`，项目、用户和托管技能仍按既有优先级生效。

## 发布前检查

```bash
npm run lint
npx tsc --noEmit
npm test -- --run
npx prisma validate
npx prisma migrate status
npm run build
git diff --check
```

部署后检查 `/api/health`、登录注册、SSE 流式聊天、文件上传与导出，并确认日志中没有泄露 API Key、同步密钥或 RSA 私钥。

### 生产诊断（live diagnostics）

`scripts/` 下有三个正式诊断入口，统一输出 `[PASS] / [WARN] / [FAIL]` 并以退出码报告结果（0 通过，2 存在 correctness failure）。任何会真实调用外部服务或创建 Research Run 的脚本都必须显式设置 `LUMENLAB_LIVE_SMOKE=1`，否则只打印用途并退出：

```bash
# 检索通道冒烟：web.search(AnySearch) + Sciverse search/semantic/read；可选 arXiv、
# 论文引用关系（--with-paper-relations）与 Sciverse 全文证据链严格模式
#（--with-advanced-filters 验证 catalog-aware filterIntent；--with-resource 在有限窗口内验证图表资源；
#  --require-sciverse-content 验证全文 chunk 链路（以 doc_id 存在为门槛，因为上游
#  meta-search 的 is_content_accessible 在生产恒为 false）；窗口内没有带 doc_id 的论文
#  或没有图表引用时记 WARN 跳过，不无限搜索）
LUMENLAB_LIVE_SMOKE=1 npx tsx --tsconfig scripts/tsconfig.json --env-file=.env scripts/search-providers-smoke.ts \
  --with-arxiv --with-paper-relations --with-advanced-filters --with-resource --require-sciverse-content

# 有界 E2E：以 quick 预算创建并执行一个 Research Run（消耗真实模型额度）。
# 需在 package.json 为 "type":"module" 的运行树执行（生产 build 树）；
# 本地等价入口：RESEARCH_FULL_RUN_E2E=1 RESEARCH_E2E_USER_ID=<id> npm run test:research-run
LUMENLAB_LIVE_SMOKE=1 SMOKE_USER_ID=<existing user id> SMOKE_BUDGET_PROFILE=deep \
  npx tsx --tsconfig scripts/tsconfig.json --env-file=.env scripts/research-e2e-smoke.ts
#（SMOKE_BUDGET_PROFILE 默认 quick；deep 才会触发 citation graph 与图表视觉证据，
#  并相应放大等待窗口；SMOKE_QUESTION / SMOKE_DOMAIN_PROFILE 可覆盖默认值）

# 只读结构验证：Run 状态与细分阶段、Evidence/Claim 幂等键、locator/provenance、Citation Graph 边、
# visual observation（若发生）、advanced filter provenance、统一 metrics/accounting、citationMap、
# canonical source 去重、durable lease 与残留 task
npx tsx --tsconfig scripts/tsconfig.json --env-file=.env scripts/research-e2e-verify.ts --run <runId>
```

诊断脚本不打印 Token、完整研究 query、原始 Evidence 全文、用户 Prompt、模型隐藏推理或 raw provider response；detail 一律截断。
