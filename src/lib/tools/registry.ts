/**
 * 内置工具注册
 *
 * 集中声明 Tool 元数据 + 把 handler 挂到 Tool Executor。
 * 任何模块只需 `import "@/lib/tools/registry";` 即可触发注册（副作用导入）。
 *
 * 风险等级（与 plan 对齐）：
 *   L1 — project_files.list / read、artifact.list、web.search、web.fetch、
 *         arxiv.search、arxiv.read、arxiv.fetch、sciverse.search、
 *         sciverse.semantic_search、sciverse.read、reference.list、reference.format
 *   L2 — artifact.save、reference.add、reference.attach
 *   L3 — project_files.delete、artifact.export_docx
 */

import type { ToolMetadata } from "../agent/types";
import { toolRegistry } from "../agent/tool-registry";
import { registerToolHandler, type ToolHandler } from "../agent/tool-executor";
import { listProjectFiles } from "./project-files/list";
import { readProjectFile } from "./project-files/read";
import { deleteProjectFile } from "./project-files/delete";
import { saveArtifact } from "./artifacts/save";
import { listArtifacts } from "./artifacts/list";
import { webSearch } from "./web/search";
import { webFetch } from "./web/fetch";
import { ragSearch } from "./knowledge/project-rag";
import { compactDocumentSearchResult } from "@/lib/knowledge/compact-search";
import { runKnowledgeOperation } from "@/lib/knowledge/service";
import { inspectDocumentVisual } from "@/lib/document-intelligence/visual-evidence";
import { buildArtifact } from "@/lib/artifacts/runtime/build-service";
import { publishVerifiedBuild } from "@/lib/artifacts/runtime/delivery";
import { findVerifiedBuild, readVerifiedBuild, type ArtifactKind } from "@/lib/artifacts/runtime/manifest";
import { composeDocument, type DocumentTaskFormat } from "@/lib/task-runtime/document-generation";
import { verifyArtifact } from "@/lib/verification/artifact-verifier";
import { arxivSearch } from "./arxiv/search";
import { arxivRead } from "./arxiv/abstract";
import { arxivFetch } from "./arxiv/fetch";
import { sciversePaperRelations, sciverseRead, sciverseResource, sciverseSearch, sciverseSemanticSearch } from "./sciverse/handlers";
import {
  addReference,
  listReferences,
  attachReferenceToArtifact,
  formatAttachedReferences,
} from "./reference/manage";
import { isArtifactDownloadFormat } from "@/lib/artifacts/download";
import { publishArtifact } from "./artifact-export/publish";
import { exportArtifactAsDocx } from "./artifact-export/docx";
import { activateSkill, buildActivateSkillEnum } from "../agent/skill-activate-handler";
import { parsePlanUpdate } from "../agent/plan";

const TOOLS: ToolMetadata[] = [
  {
    toolId: "plan.update",
    name: "更新任务计划",
    description: "更新研究或工作流任务的简短公开计划状态，不执行外部操作。",
    inputSchema: {
      type: "object",
      properties: {
        steps: { type: "array" },
        currentStepId: { type: "string" },
      },
      required: ["steps", "currentStepId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L0",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "project_files.list",
    name: "列出项目资料",
    description: "列出项目中的所有资料文件。",
    inputSchema: {
      type: "object",
      properties: { projectId: { type: "string" } },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "project_files.read",
    name: "读取项目资料",
    description:
      "读取已解析项目资料的文本内容。长文档默认只返回开头一部分；返回的 nextOffset 不为 null 时，可传 offset=nextOffset 继续读取后续内容。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        fileId: { type: "string" },
        maxChars: { type: "integer" },
        offset: { type: "integer" },
      },
      required: ["fileId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "project_files.delete",
    name: "删除项目资料",
    description: "删除项目中的一份资料（不可恢复）。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        fileId: { type: "string" },
      },
      required: ["projectId", "fileId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L3",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: false,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "verbose",
    requiredScopes: ["project.write"],
  },
  {
    toolId: "artifact.publish",
    timeoutMs: 180_000,
    name: "生成下载文件",
    description: "根据用户要求直接交付一份完整的文件，并返回真实文件名与下载链接。每次调用发布一个文件。用 Markdown 写完整正文；Excel 用带表头的 GFM 表格（每表一个工作表，上一标题作为工作表名），PPT 用二级标题分主题、简短列表写每页正文。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 150, description: "文件名，不含扩展名" },
        format: { type: "string", enum: ["docx", "pdf", "markdown", "xlsx", "pptx"] },
        content: { type: "string", minLength: 1, maxLength: 300000, description: "可直接使用的完整 Markdown 正文" },
      },
      required: ["title", "format", "content"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "artifact.save",
    name: "保存成果",
    description: "把当前对话产出的 Markdown 存为可复用的成果。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        conversationId: { type: "string" },
        messageId: { type: "string" },
        title: { type: "string" },
        type: { type: "string" },
        format: { type: "string" },
        content: { type: "string" },
      },
      required: ["title", "content"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "artifact.list",
    name: "列出成果",
    description: "列出当前项目 / 对话下的成果。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        conversationId: { type: "string" },
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["artifact.read"],
  },
  {
    toolId: "project_rag.search",
    name: "项目知识检索",
    description: "在已解析的项目资料中按关键词检索最相关的段落。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        query: { type: "string" },
        maxResults: { type: "integer" },
      },
      required: ["query"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.toc",
    name: "文档目录",
    description: "按页列出已解析文档的页数、对象数、字符数与空页原因。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        fromPage: { type: "integer" }, toPage: { type: "integer" }, maxChars: { type: "integer" }
      },
      required: ['file'],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.read",
    name: "按页读取",
    description: "按页或对象序号读取原文；maxChars 为硬性字符预算，超出时 truncated=true。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        fromPage: { type: "integer" }, toPage: { type: "integer" },
        fromOrdinal: { type: "integer" }, toOrdinal: { type: "integer" },
        maxChars: { type: "integer" }
      },
      required: ['file'],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.search",
    name: "结构内检索",
    description: "在页/对象级别检索并返回页码、对象 id 与摘录；省略 file 时检索整个项目。",
    inputSchema: {
      type: "object",
      properties: {
        rerank: { type: "boolean", description: "需要区分语义相近的匹配时启用百炼精排" },
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        query: { type: "string" }, limit: { type: "integer" }
      },
      required: ['query'],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.locate",
    name: "定位对象",
    description: "按 objectId、blockId 或 ordinal 定位对象及其所在页。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        objectId: { type: "string" }, blockId: { type: "string" }, ordinal: { type: "integer" }
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.objects",
    name: "对象清单",
    description: "按类型统计并抽样列出文本、标题、公式、图片、表格等对象。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        objectType: { type: "string" }, limit: { type: "integer" }
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.condition",
    name: "结构条件查询",
    description: "按类型、文本包含、最小长度、页码或空页筛选对象/页。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 id 或原始文件名；跨文件检索时省略" },
        projectId: { type: "string" },
        taskId: { type: "string", description: "长任务 id；提供时写入覆盖与证据台账" },
        objectType: { type: "string" }, textIncludes: { type: "string" }, minChars: { type: "integer" },
        emptyPage: { type: "boolean" }, fromPage: { type: "integer" }
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.walk",
    name: "遍历文档对象",
    description: "按顺序分页列举文档对象坐标。用 nextOrdinal 续读；需要正文时调用 document.read。枚举不代表读过正文。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "文件 ID 或项目内文件名" },
        fromOrdinal: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["file"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
  },
  {
    toolId: "document.visual",
    name: "读取文档图像",
    description: "核对项目原图（第 1 页）、文档一页或嵌入图片。看不清局部时可传 region，保留全图并放大该区域。已随消息提供且清晰的图片无需重读。",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string" },
        page: { type: "integer", minimum: 1 },
        objectId: { type: "string" },
        region: {
          type: "object", description: "仅在需要局部放大时填写。以左上角为原点，x、y、宽、高均为占整图的百分数。",
          properties: {
            x: { type: "number", minimum: 0, maximum: 99 }, y: { type: "number", minimum: 0, maximum: 99 },
            width: { type: "number", minimum: 1, maximum: 100 }, height: { type: "number", minimum: 1, maximum: 100 },
          },
          required: ["x", "y", "width", "height"], additionalProperties: false,
        },
        query: { type: "string", minLength: 1, maxLength: 500 },
      },
      required: ["fileId", "query"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "low",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["project.read"],
    timeoutMs: 120_000,
  },
  {
    toolId: "artifact.compose",
    name: "生成并复核资料成果",
    description: "基于项目内选定资料，完成长篇手册、试卷或报告生成、独立复核、编译和发布。一次调用交付一份可下载文件。版式、出题范围、答案解析、图和留白要求原样写入 goal。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 150 },
        goal: { type: "string", minLength: 1, maxLength: 8000 },
        format: { type: "string", enum: ["latex-pdf", "pdf", "docx", "pptx"] },
        headings: { type: "array", maxItems: 24, items: { type: "string", maxLength: 100 } },
        maxOutputTokens: { type: "integer", minimum: 512, maximum: 12000 },
        budgetMicros: { type: "integer", minimum: 1, maximum: 2000000, description: "任务总金额上限，微元" },
      },
      required: ["title", "goal", "format"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "medium",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["project.read", "artifact.write"],
    timeoutMs: 480_000,
  },
  {
    toolId: "artifact.build",
    name: "构建产物",
    description: "按结构化内容或 LaTeX 源构建 PDF/DOCX/PPTX，构建后立即独立验证；验证不通过则不记录为可交付产物。",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["latex-pdf", "docx", "pptx"] },
        title: { type: "string" },
        subtitle: { type: "string" },
        sections: { type: "array", items: { type: "object" } },
        latexSource: { type: "string", description: "kind=latex-pdf 时的完整 .tex 源" },
        figures: {
          type: "array", maxItems: 12, items: { type: "object" },
          description: "可选坐标图。每项为 {kind: line 或 stem, points: [[x,y], ...]}。在 LaTeX 源加载 TikZ，并用 \\input{figure-1.tex} 等引用。",
        },
        requirement: { type: "object", description: "minPages / minChars / expectedSections / requiredTerms" },
        projectId: { type: "string" },
        taskId: { type: "string" },
        timeoutMs: { type: "integer" }
      },
      required: ['kind', 'title'],
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
    timeoutMs: 100_000,
  },
  {
    toolId: "artifact.verify",
    name: "验证产物",
    description: "独立读取产物字节，检查页数、可提取文本、空页、占位内容与预期章节；返回 findings 与修复动作。",
    inputSchema: {
      type: "object",
      properties: {
        buildId: { type: "string", description: "由构建工具返回的成果物 ID" },
        requirement: { type: "object" }
      },
      required: ["buildId"],
      additionalProperties: false,
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "web.search",
    name: "联网检索",
    description: [
      "LumenLab 的统一联网搜索能力，平台自有搜索栈（AnySearch 优先，Bing RSS 与 DuckDuckGo 兜底），与当前对话模型无关。",
      "返回标题、摘要与原始 URL 来源；需要阅读网页全文时再调用 web.fetch。",
      "可选 tag 用于选择 AnySearch 能力：general.general、academic.search、academic.preprint、academic.dataset、code.snippet 可直接使用；code.doc 需同时给出 params.library，academic.citation 需 params.id，security.vuln 需 params.type 与 params.value。",
      "不确定 tag 时请省略，让 AnySearch 自行路由；不要猜测不存在的 tag。zone 仅在明确需要特定区域资料时提供（cn 或 intl），中文问题也可能需要国际资料。",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索查询，一句话表达一个意图" },
        maxResults: { type: "integer", description: "返回条数，服务端限制为 1-10" },
        tag: { type: "string", description: "可选能力标签（如 academic.search）；不确定时省略" },
        zone: { type: "string", enum: ["cn", "intl"], description: "可选区域偏好；不确定时省略" },
        language: { type: "string", description: "可选结果语言，例如 zh-CN、en" },
        params: { type: "object", description: "可选能力参数对象，例如 {\"library\":\"react\"}；不确定时省略" },
      },
      required: ["query"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "web.fetch",
    name: "抓取网页",
    description: "抓取公开网页（仅允许白名单域名，由 WEB_FETCH_ALLOWLIST 配置）。",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: [],
  },
  {
    toolId: "arxiv.search",
    name: "arXiv 搜索",
    description: "用关键词在 arXiv 检索论文（标题 / 摘要 / 作者）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        maxResults: { type: "integer" },
      },
      required: ["query"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "arxiv.read",
    name: "arXiv 论文元数据",
    description: "拉取单篇 arXiv 论文的标题 / 作者 / 摘要。",
    inputSchema: {
      type: "object",
      properties: { arxivId: { type: "string" } },
      required: ["arxivId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "arxiv.fetch",
    name: "arXiv 页面抓取",
    description: "抓取 arxiv.org 公开页面（abs / pdf）。",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: [],
  },
  {
    toolId: "sciverse.search",
    name: "Sciverse 论文元数据检索",
    description: [
      "Search the Sciverse academic paper corpus by structured metadata and BM25 keywords: DOI, title, author, journal, publication year, subjects. ",
      "Every result carries a uniqueId (stable metadata identifier, always present) and optionally a docId (full-text content hash, present only when full text exists). ",
      "Metadata in the result does not mean the full text is readable: only papers with isContentAccessible=true can be opened via sciverse.read with their docId. ",
      "Use sciverse.semantic_search for natural-language research questions instead of keyword queries.",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "BM25 keyword query over title/abstract/venue; omit for pure structured filtering" },
        titleContains: { type: "string", description: "Word that must appear in the title" },
        abstractContains: { type: "string", description: "Word that must appear in the abstract" },
        authors: { type: "array", items: { type: "string" }, description: "Author names; any match counts" },
        journals: { type: "array", items: { type: "string" }, description: "Normalized venue names; any match counts" },
        subjects: { type: "array", items: { type: "string" }, description: "Subject categories such as \"computer science\"" },
        yearFrom: { type: "integer", description: "Earliest publication year (inclusive)" },
        yearTo: { type: "integer", description: "Latest publication year (inclusive)" },
        freshnessBoost: { type: "string", enum: ["NONE", "MILD", "STRONG"], description: "Recency soft-weighting; only effective with query" },
        impactBoost: { type: "string", enum: ["NONE", "MILD", "STRONG"], description: "Citation-impact soft-weighting; only effective with query" },
        languageAffinity: { type: "string", enum: ["NONE", "MILD", "STRONG"], description: "Language soft-weighting inferred from the query; only effective with query" },
        sortByYear: { type: "string", enum: ["auto", "desc", "asc", "none"], description: "Year sorting; never combined with query (relevance ranking is kept)" },
        page: { type: "integer", description: "Page number starting at 1" },
        pageSize: { type: "integer", description: "Results per page, clamped to 1-25, default 10" },
        filterIntent: {
          type: "object",
          description: [
            "High-level structured filter intent resolved by the server against the live Sciverse field catalog. ",
            "You never provide field names, operators or raw query JSON — only these semantic keys. ",
            "Unknown keys are rejected; keys the current catalog cannot serve are dropped (never sent upstream) and reported back in advancedFilters.dropped. ",
          ].join(""),
          properties: {
            openAccess: { type: "boolean", description: "Restrict to (or exclude) open-access records" },
            oaStatus: { type: "array", items: { type: "string", enum: ["gold", "hybrid", "bronze", "green", "closed", "diamond"] }, description: "Open-access status" },
            venueTypes: { type: "array", items: { type: "string", enum: ["journal", "conference", "repository", "book series", "ebook platform", "metadata", "other"] }, description: "Publication venue type" },
            publicationTypes: { type: "array", items: { type: "string" }, description: "Work type such as article / review / preprint / conference" },
            resourceTypes: { type: "array", items: { type: "string", enum: ["paper", "ebook"] }, description: "Metadata source type" },
            languages: { type: "array", items: { type: "string" }, description: "Language codes such as en, zh" },
            publishers: { type: "array", items: { type: "string" }, description: "Publisher names" },
            keywords: { type: "array", items: { type: "string" }, description: "Fuzzy keyword match on the paper keyword list" },
            doi: { type: "string", description: "Exact DOI match (server normalizes the value)" },
            citedBy: { type: "string", description: "Reverse citation lookup: papers citing this unique_id (unbounded-citation escape hatch)" },
            topPercentile: { type: "string", enum: ["top_1_percent", "top_10_percent"], description: "Citation percentile band" },
            citationCountMin: { type: "integer" },
            citationCountMax: { type: "integer" },
            influentialCitationCountMin: { type: "integer" },
            influentialCitationCountMax: { type: "integer" },
            fwciMin: { type: "number", description: "Field-Weighted Citation Impact lower bound" },
            fwciMax: { type: "number" },
            referenceCountMin: { type: "integer" },
            referenceCountMax: { type: "integer" },
            publishedFrom: { type: "string", description: "Publication date lower bound, YYYY[-MM[-DD]]" },
            publishedTo: { type: "string", description: "Publication date upper bound, YYYY[-MM[-DD]]" },
          },
        },
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "sciverse.semantic_search",
    name: "Sciverse 段落级证据检索",
    description: [
      "Retrieve passage-level evidence chunks for a natural-language research question from the Sciverse full-text corpus. ",
      "Filters are SOFT semantics (except docIds): chunks whose metadata is missing may not be excluded, so never treat soft-filter results as an absolute coverage guarantee. ",
      "To strictly scope the corpus, first call sciverse.search to collect doc_id values, then pass them as filters.docIds — docIds is the only hard constraint. ",
      "An explicit empty docIds array means an empty corpus and returns zero hits; it does not fall back to a global search. ",
      "Each hit carries docId and offset; call sciverse.read(docId, offset) to read the original text around the evidence.",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural-language research question, 1-4096 characters" },
        topK: { type: "integer", description: "Max hits, clamped to 1-100, default 10" },
        mode: { type: "string", enum: ["fast", "balanced", "quality"], description: "fast = keyword-only recall; balanced (default) = hybrid; quality = LLM query rewrite + hybrid (slower)" },
        sourceTypes: { type: "array", items: { type: "string", enum: ["web", "pdf"] }, description: "Restrict chunk source types" },
        filters: {
          type: "object",
          description: "Soft filters (except docIds, which is a hard scope). Missing chunk metadata is not excluded by soft filters.",
          properties: {
            lang: { type: "string", description: "Language code such as en or zh" },
            author: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
            venue: { type: "string", description: "Normalized venue name" },
            venueType: { type: "string", description: "journal / conference / repository / ..." },
            yearFrom: { type: "integer" },
            yearTo: { type: "integer" },
            dateFrom: { type: "string", description: "YYYY[-MM[-DD]]" },
            dateTo: { type: "string", description: "YYYY[-MM[-DD]]" },
            citationCountMin: { type: "integer" },
            citationCountMax: { type: "integer" },
            influentialCitationCountMin: { type: "integer" },
            influentialCitationCountMax: { type: "integer" },
            topicDomain: { type: "string", enum: ["Physical Sciences", "Social Sciences", "Health Sciences", "Life Sciences"] },
            primaryTopic: { type: "string" },
            docIds: {
              type: "array",
              items: { type: "string" },
              description: "HARD scope: restrict retrieval to these doc_id values (from sciverse.search). An explicit empty array returns zero hits.",
            },
          },
        },
      },
      required: ["query"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "sciverse.read",
    name: "Sciverse 原文片段读取",
    description: [
      "Read a bounded slice of a paper's full text by docId (from sciverse.search or sciverse.semantic_search). ",
      "This is a bounded slice read (offset/limit in Unicode code points), not a whole-paper download: read around the evidence offset, then page forward with nextOffset while more is true. ",
      "Only works for papers whose isContentAccessible is true; otherwise expect SCIVERSE_CONTENT_UNAVAILABLE.",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        docId: { type: "string", description: "Full-text content hash from sciverse.search / sciverse.semantic_search" },
        offset: { type: "integer", description: "Start position in Unicode code points, default 0" },
        limit: { type: "integer", description: "Max code points to read, clamped to 1-4000, default 1200" },
      },
      required: ["docId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "sciverse.paper_relations",
    name: "Sciverse 论文引用关系查询",
    description: [
      "List the paper-to-paper scholarly relations of ONE known paper (by its uniqueId from sciverse.search): ",
      "references = works this paper cites (trace origins); citations = later works citing it (verification, follow-ups, corrections); related_works = thematic neighborhood (weakest signal). ",
      "Results are paper identifiers (id + idType + title), NOT evidence: a relation only proves the citation link exists, never that the target supports any claim. ",
      "To use a target as evidence, resolve it via sciverse.search / sciverse.semantic_search and read it with sciverse.read. ",
      "Pagination is bounded: page 1-20, pageSize clamped to 1-50 (default 10); do not crawl all pages of highly-cited papers.",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        uniqueId: { type: "string", description: "Seed paper unique_id (e.g. paper:10.1038/xxx); doc_id is NOT accepted" },
        relation: { type: "string", enum: ["references", "citations", "related_works"], description: "references = cited by the paper; citations = later papers citing it; related_works = thematic neighbors" },
        page: { type: "integer", description: "Page number starting at 1, clamped to 1-20" },
        pageSize: { type: "integer", description: "Items per page, clamped to 1-50, default 10" },
      },
      required: ["uniqueId", "relation"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "sciverse.resource",
    name: "Sciverse 论文图表资源读取",
    description: [
      "Fetch one figure/table image embedded in a paper, by the relative path reported in sciverse.read's `resources[].fileName`. ",
      "Use it only when the answer depends on a specific measurement or comparison that lives in a figure or table and the body text is not enough. ",
      "Returns bounded image bytes (base64) plus mimeType/byteLength; oversized or non-image resources return metadata with dataIncluded=false. ",
      "Arbitrary URLs, absolute paths and filesystem paths are rejected. ",
    ].join(""),
    inputSchema: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "Relative resource path from sciverse.read resources[].fileName (never an absolute path or URL)" },
        docId: { type: "string", description: "Optional doc_id the resource was discovered in, for provenance" },
      },
      required: ["fileName"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: true,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: true,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
  {
    toolId: "reference.add",
    name: "新增参考文献",
    description: "把一条文献（DOI / arxivId / 手动字段）存入引用库。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        doi: { type: "string" },
        arxivId: { type: "string" },
        title: { type: "string" },
        authors: { type: "array", items: { type: "string" } },
        year: { type: "integer" },
        venue: { type: "string" },
        url: { type: "string" },
      },
      required: ["title"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "reference.list",
    name: "列出参考文献",
    description: "按项目 / 对话列出已存引用。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        conversationId: { type: "string" },
      },
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["artifact.read"],
  },
  {
    toolId: "reference.attach",
    name: "挂载引用到成果",
    description: "把已有文献绑定到某条 artifact，可指定 inline 标记与样式。",
    inputSchema: {
      type: "object",
      properties: {
        artifactId: { type: "string" },
        referenceId: { type: "string" },
        format: {
          type: "string",
          enum: ["apa", "mla", "chicago", "gbt7714", "ieee", "harvard"],
        },
        inlineMarker: { type: "string" },
      },
      required: ["artifactId", "referenceId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L2",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "reference.format",
    name: "格式化引用",
    description: "把一个 artifact 上挂的引用按指定样式渲染为 inline + 参考文献条目。",
    inputSchema: {
      type: "object",
      properties: {
        artifactId: { type: "string" },
        format: {
          type: "string",
          enum: ["apa", "mla", "chicago", "gbt7714", "ieee", "harvard"],
        },
      },
      required: ["artifactId", "format"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: ["artifact.read"],
  },
  {
    toolId: "artifact.export_docx",
    name: "导出成果为 Word",
    description: "把已保存的 Markdown 成果生成 Word 文件，返回可直接提供给用户的 downloadUrl 下载链接，通过权限校验后自动执行。",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        artifactId: { type: "string" },
      },
      required: ["artifactId"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L3",
    isReadOnly: false,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: ["artifact.write"],
  },
  {
    toolId: "skill.activate",
    name: "activate_skill",
    description: "激活一个技能以获取详细的工作指令。系统会按任务自动选择技能；当任务明确匹配某个技能的专门流程时调用此工具，不要询问用户选择哪个技能。",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          enum: [],
          description: "要激活的技能名称",
        },
      },
      required: ["name"],
    },
    outputSchema: { type: "object" },
    riskLevel: "L1",
    isReadOnly: true,
    hasExternalSideEffect: false,
    isReversible: true,
    containsSensitiveData: false,
    requiresNetwork: false,
    estimatedCost: "free",
    defaultApprovalMode: "auto",
    allowedSkillIds: [],
    auditLevel: "minimal",
    requiredScopes: [],
  },
];

let registered = false;

export function refreshActivateSkillSchema(): void {
  const activateTool = toolRegistry.get("skill.activate");
  if (!activateTool) return;
  const skillIds = buildActivateSkillEnum();
  (activateTool.inputSchema as Record<string, unknown>).properties = {
    name: {
      type: "string",
      enum: skillIds,
      description: "要激活的技能名称",
    },
  };
}

export function registerBuiltinTools(): void {
  if (registered) return;
  registered = true;

  for (const tool of TOOLS.filter((item) => !toolRegistry.has(item.toolId))) {
    toolRegistry.register(tool);
  }

  const projectScope = (current: string | undefined, requested: unknown) => {
    // Some adapters emit an empty string for an omitted optional property.
    if (!current || (requested !== undefined && requested !== "" && requested !== current)) {
      throw new Error("只能读取当前项目的资料");
    }
    return current;
  };
  registerToolHandler("project_files.list", async (ctx, args) => {
    return listProjectFiles(
      ctx.userId,
      projectScope(ctx.projectId, args.projectId),
      ctx.selectedFileIds
    );
  });
  registerToolHandler("project_files.read", async (ctx, args) => {
    if (ctx.selectedFileIds?.length && !ctx.selectedFileIds.includes(String(args.fileId))) {
      throw new Error("只能读取选中的资料");
    }
    return readProjectFile(
      ctx.userId,
      projectScope(ctx.projectId, args.projectId),
      String(args.fileId),
      args.maxChars ? Number(args.maxChars) : 8000,
      args.offset ? Number(args.offset) : 0
    );
  });
  registerToolHandler("project_files.delete", async (ctx, args) => {
    return deleteProjectFile(
      ctx.userId,
      String(args.projectId),
      String(args.fileId)
    );
  });
  registerToolHandler("artifact.publish", async (ctx, args) => {
    if (!isArtifactDownloadFormat(args.format)) throw new Error("不支持的文件格式");
    return publishArtifact(ctx, {
      title: String(args.title ?? ""),
      content: String(args.content ?? ""),
      format: args.format,
    });
  });
  registerToolHandler("artifact.save", async (ctx, args) => {
    return saveArtifact(ctx.userId, ctx.projectId, ctx.conversationId, undefined, {
      title: String(args.title ?? "未命名成果"),
      type: args.type ? String(args.type) : undefined,
      format: args.format ? String(args.format) : undefined,
      content: String(args.content ?? ""),
    });
  });
  registerToolHandler("artifact.list", async (ctx, args) => {
    return listArtifacts(
      ctx.userId,
      args.projectId ? String(args.projectId) : ctx.projectId,
      args.conversationId ? String(args.conversationId) : ctx.conversationId
    );
  });
  registerToolHandler("project_rag.search", async (ctx, args) => {
    return ragSearch(
      ctx.userId,
      projectScope(ctx.projectId, args.projectId),
      String(args.query ?? ""),
      args.maxResults ? Number(args.maxResults) : 5,
      ctx.selectedFileIds
    );
  });

  const knowledgeHandler = (operation: Parameters<typeof runKnowledgeOperation>[0]["request"]["operation"]): ToolHandler =>
    async (ctx, args) => {
      if (!ctx.projectId) throw new Error("请在项目中读取资料");
      const limit = operation === "document.search"
        ? Math.min(24, Math.max(1, Math.floor(numberArg(args.limit) ?? 8)))
        : numberArg(args.limit);
      const result = await runKnowledgeOperation({
        userId: ctx.userId,
        request: {
          operation,
          file: args.file ? String(args.file) : undefined,
          projectId: ctx.projectId,
          taskId: ctx.agentExecutionId,
          selectedFileIds: ctx.selectedFileIds,
          rerank: args.rerank === true,
          signal: ctx.signal,
          fromPage: numberArg(args.fromPage),
          toPage: numberArg(args.toPage),
          fromOrdinal: numberArg(args.fromOrdinal),
          toOrdinal: numberArg(args.toOrdinal),
          maxChars: Math.min(numberArg(args.maxChars) ?? 3000, 3000),
          query: args.query ? String(args.query) : undefined,
          limit,
          objectId: args.objectId ? String(args.objectId) : undefined,
          blockId: args.blockId ? String(args.blockId) : undefined,
          ordinal: numberArg(args.ordinal),
          objectType: args.objectType ? String(args.objectType) : undefined,
          textIncludes: args.textIncludes ? String(args.textIncludes) : undefined,
          minChars: numberArg(args.minChars),
          emptyPage: typeof args.emptyPage === "boolean" ? args.emptyPage : undefined,
        },
      });
      return operation === "document.search" ? compactDocumentSearchResult(result, limit) : result;
    };
  registerToolHandler("document.toc", knowledgeHandler("document.toc"));
  registerToolHandler("document.read", knowledgeHandler("document.read"));
  registerToolHandler("document.search", knowledgeHandler("document.search"));
  registerToolHandler("document.locate", knowledgeHandler("document.locate"));
  registerToolHandler("document.objects", knowledgeHandler("document.objects"));
  registerToolHandler("document.condition", knowledgeHandler("document.condition"));
  registerToolHandler("document.walk", knowledgeHandler("document.walk"));
  registerToolHandler("document.visual", async (ctx, args) => inspectDocumentVisual(ctx, {
    fileId: String(args.fileId ?? ""), page: numberArg(args.page), objectId: args.objectId ? String(args.objectId) : undefined,
    query: String(args.query ?? ""), region: args.region,
  }));

  registerToolHandler("artifact.compose", async (ctx, args) => {
    return composeDocument(ctx, {
      title: String(args.title ?? ""), goal: String(args.goal ?? ""), format: String(args.format) as DocumentTaskFormat,
      headings: Array.isArray(args.headings) ? args.headings.map(String) : undefined,
      maxOutputTokens: numberArg(args.maxOutputTokens), budgetMicros: numberArg(args.budgetMicros),
    });
  });
  registerToolHandler("artifact.build", async (ctx, args) => {
    const requirement = typeof args.requirement === "object" && args.requirement !== null
      ? (args.requirement as { minPages?: number; minChars?: number; expectedSections?: string[]; requiredTerms?: string[] })
      : undefined;
    const outcome = await buildArtifact({
      buildId: ctx.toolExecutionId ? `build-${ctx.toolExecutionId}` : undefined,
      userId: ctx.userId,
      projectId: ctx.projectId,
      taskId: ctx.agentExecutionId,
      kind: String(args.kind) as "latex-pdf" | "docx" | "pptx",
      spec: {
        title: String(args.title ?? "未命名产物"),
        subtitle: args.subtitle ? String(args.subtitle) : undefined,
        sections: Array.isArray(args.sections) ? (args.sections as never[]) : [],
      },
      latexSource: args.latexSource ? String(args.latexSource) : undefined,
      figures: args.figures,
      requirement,
      timeoutMs: Math.max(1_000, Math.min(75_000, numberArg(args.timeoutMs) ?? 75_000)),
      signal: ctx.signal,
    });
    if (!outcome.recorded) return { ...outcome };
    return {
      ...outcome,
      ...await publishVerifiedBuild(ctx, {
        buildId: outcome.recorded.buildId, title: String(args.title ?? "未命名产物"),
        content: `# ${String(args.title ?? "未命名产物")}`,
      }),
    };
  });
  registerToolHandler("artifact.verify", async (ctx, args) => {
    const build = await findVerifiedBuild(ctx.userId, String(args.buildId ?? ""));
    if (!build || build.build.projectId !== (ctx.projectId ?? null)) throw new Error("成果物不存在");
    return (await verifyArtifact({
      buffer: await readVerifiedBuild(build),
      kind: build.build.kind as ArtifactKind,
      requirement: typeof args.requirement === "object" && args.requirement !== null
        ? (args.requirement as { minPages?: number; minChars?: number; expectedSections?: string[]; requiredTerms?: string[] })
        : undefined,
    })) as unknown as Record<string, unknown>;
  });
  registerToolHandler("web.search", async (ctx, args) => {
    return webSearch(ctx, String(args.query ?? ""), {
      maxResults: args.maxResults ? Number(args.maxResults) : undefined,
      tag: args.tag ? String(args.tag) : undefined,
      zone: args.zone === "cn" || args.zone === "intl" ? args.zone : undefined,
      language: args.language ? String(args.language) : undefined,
      params: args.params && typeof args.params === "object" && !Array.isArray(args.params) ? (args.params as Record<string, unknown>) : undefined,
    });
  });
  registerToolHandler("web.fetch", async (_ctx, args) => {
    return webFetch(String(args.url ?? ""));
  });
  registerToolHandler("arxiv.search", async (ctx, args) => {
    return arxivSearch(String(args.query ?? ""), args.maxResults ? Number(args.maxResults) : 5, { signal: ctx.signal });
  });
  registerToolHandler("arxiv.read", async (_ctx, args) => {
    return arxivRead(String(args.arxivId ?? ""));
  });
  registerToolHandler("arxiv.fetch", async (_ctx, args) => {
    return arxivFetch(String(args.url ?? ""));
  });
  registerToolHandler("sciverse.search", async (ctx, args) => {
    return sciverseSearch(ctx, args);
  });
  registerToolHandler("sciverse.semantic_search", async (ctx, args) => {
    return sciverseSemanticSearch(ctx, args);
  });
  registerToolHandler("sciverse.read", async (ctx, args) => {
    return sciverseRead(ctx, args);
  });
  registerToolHandler("sciverse.paper_relations", async (ctx, args) => {
    return sciversePaperRelations(ctx, args);
  });
  registerToolHandler("sciverse.resource", async (ctx, args) => {
    return sciverseResource(ctx, args);
  });
  registerToolHandler("reference.add", async (ctx, args) => {
    const projectId = (args.projectId as string | undefined) ?? ctx.projectId;
    return addReference(ctx.userId, projectId, {
      doi: args.doi ? String(args.doi) : undefined,
      arxivId: args.arxivId ? String(args.arxivId) : undefined,
      title: String(args.title ?? ""),
      authors: Array.isArray(args.authors)
        ? (args.authors as unknown[]).filter((a): a is string => typeof a === "string")
        : undefined,
      year: args.year ? Number(args.year) : undefined,
      venue: args.venue ? String(args.venue) : undefined,
      url: args.url ? String(args.url) : undefined,
    });
  });
  registerToolHandler("reference.list", async (ctx, args) => {
    return listReferences(
      ctx.userId,
      args.projectId ? String(args.projectId) : ctx.projectId,
      args.conversationId ? String(args.conversationId) : ctx.conversationId
    );
  });
  registerToolHandler("reference.attach", async (ctx, args) => {
    return attachReferenceToArtifact(
      ctx.userId,
      String(args.artifactId ?? ""),
      String(args.referenceId ?? ""),
      {
        format: args.format ? String(args.format) : undefined,
        inlineMarker: args.inlineMarker ? String(args.inlineMarker) : undefined,
      }
    );
  });
  registerToolHandler("reference.format", async (ctx, args) => {
    return formatAttachedReferences(
      ctx.userId,
      String(args.artifactId ?? ""),
      String(args.format ?? "apa")
    );
  });
  registerToolHandler("artifact.export_docx", async (ctx, args) => {
    return exportArtifactAsDocx(
      ctx.userId,
      String(args.artifactId ?? "")
    );
  });
  registerToolHandler("skill.activate", async (_ctx, args) => {
    return activateSkill(String(args.name ?? ""));
  });
  registerToolHandler("plan.update", async (_ctx, args) => ({
    ...parsePlanUpdate(args),
  }));
  // Discovery may not have run at module-load time; ensureDiscovery refreshes
  // this schema again after it replaces the skill registry.
  refreshActivateSkillSchema();
}

// 模块副作用注册：导入即生效
registerBuiltinTools();

function numberArg(value: unknown): number | undefined {
  const num = typeof value === "string" ? Number(value) : typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(num) ? num : undefined;
}
