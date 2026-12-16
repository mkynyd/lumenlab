"use client";

import { MessageUI } from "./intelligent-ui/message-ui";
import type { UISurface } from "@/lib/chat/intelligent-ui/catalog";
import type { ChatUIStream } from "@/lib/chat/intelligent-ui/client-state";
import { memo, useMemo, useRef, useState } from "react";
import { TaskList } from "iconoir-react";
import {
  GitBranch,
  GraduationCap,
  Lightbulb,
  Save,
} from "lucide-react";
import { ChatSources } from "./chat-sources";
import { Message, messageActionClass } from "@/components/ui/message";
import { ModelUsageDisclosure } from "./model-usage-disclosure";
import { MarkdownContent } from "@/components/markdown/markdown-content";
import { LoadingIndicator } from "@/components/workbench/loading-indicator";
import type { OrbState } from "thinking-orbs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectMenu } from "@/components/ui/select-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  isArtifactContentSavable,
  suggestArtifactTitle,
} from "@/lib/artifacts/content";
import { TableAnswer } from "./table-answer";
import { tableRefs } from "@/lib/files/table-citation";
import type { AgentSource } from "@/lib/agent/sources";
import type { ArtifactDownload } from "@/lib/artifacts/download";
import type { AssistantProcessTrace } from "@/lib/agent/assistant-process";
import { MessageDownloads } from "./message-downloads";
import { AssistantProcess } from "@/components/chat/assistant-process";
import { MessageAttachments } from "@/components/chat/message-attachments";
import type { ChatAttachmentDto } from "@/lib/chat/message-attachments";
import styles from "./message-bubble.module.css";

interface MessageBubbleProps {
  id?: string;
  role: "user" | "assistant" | "system";
  content: string;
  reasoningContent?: string | null;
  tokenCount?: number | null;
  sources?: AgentSource[] | null;
  /** 任务 08：用户消息的图片附件（缩略图 + 查看器）。 */
  attachments?: ChatAttachmentDto[];
  isStreaming?: boolean;
  /** 流式期间正在执行的工具 ID（映射为「正在搜索」等状态行） */
  activeToolId?: string | null;
  /** 本轮已完成的工具调用数，用于输出末尾的摘要行 */
  toolsUsed?: number;
  process?: AssistantProcessTrace;
  artifactDownloads?: ArtifactDownload[];
  onBranch?: (messageId: string, trigger: HTMLElement) => void;
  onSaveArtifact?: (input: {
    messageId: string;
    title: string;
    type: string;
    content: string;
  }) => Promise<void>;
  onSkillFollowUp?: (skillId: string) => void;
  intelligentUI?: UISurface;
  intelligentUIStream?: ChatUIStream;
  onIntelligentDraft?: (text: string) => void;
}

/** 工具 ID → 流式状态行（标签 + thinking-orbs 动画）；未列出的工具保持静默 */
const TOOL_STATUS: Record<string, { label: string; orb: OrbState }> = {
  "web.search": { label: "正在搜索", orb: "searching" },
  "web.fetch": { label: "正在读取网页", orb: "connecting" },
  "project_rag.search": { label: "正在检索资料", orb: "weaving" },
  "project_files.list": { label: "正在检索资料", orb: "weaving" },
  "project_files.read": { label: "正在读取资料", orb: "weaving" },
  "arxiv.search": { label: "正在检索论文", orb: "searching" },
  "arxiv.read": { label: "正在读取论文", orb: "connecting" },
  "arxiv.fetch": { label: "正在读取论文", orb: "connecting" },
  "sciverse.search": { label: "正在检索论文库", orb: "searching" },
  "sciverse.semantic_search": { label: "正在查找论文证据", orb: "searching" },
  "sciverse.read": { label: "正在阅读论文原文", orb: "connecting" },
  "sciverse.paper_relations": { label: "正在展开论文引用关系", orb: "searching" },
  "sciverse.resource": { label: "正在读取论文图表", orb: "connecting" },
};

const ARTIFACT_TYPES = [
  ["general", "通用成果"],
  ["experiment_report", "实验报告"],
  ["calculation", "计算过程"],
  ["error_analysis", "误差分析"],
  ["plot_code", "绘图代码"],
  ["review_outline", "复习提纲"],
  ["mock_exam", "模拟试题"],
  ["exam_coverage", "考点索引"],
  ["mistake_explanation", "错题解析"],
  ["quick_memory", "速记卡"],
  ["mermaid", "思维导图"],
  ["code_explanation", "代码说明"],
] as const;

const FOLLOW_UP_ACTIONS = [
  { skillId: "socratic-tutor", label: "引导我深入理解", icon: Lightbulb },
  { skillId: "exam-extract", label: "考点分析", icon: TaskList },
  { skillId: "exam-coach", label: "生成速记卡", icon: GraduationCap },
] as const;

function SkillFollowUpButtons({
  onSkillFollowUp,
}: {
  onSkillFollowUp?: (skillId: string) => void;
}) {
  if (!onSkillFollowUp) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {FOLLOW_UP_ACTIONS.map((action) => {
        const Icon = action.icon;
        return (
          <button
            key={action.skillId}
            type="button"
            onClick={() => onSkillFollowUp(action.skillId)}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-md)] bg-[var(--color-panel-muted)] px-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-interaction-hover)] hover:text-[var(--color-text-primary)]"
          >
            <Icon size={12} />
            {action.label}
          </button>
        );
      })}
    </div>
  );
}

function MessageBubbleComponent({
  id,
  role,
  content,
  reasoningContent,
  tokenCount,
  sources,
  attachments,
  isStreaming = false,
  activeToolId,
  toolsUsed,
  process,
  artifactDownloads,
  onSaveArtifact,
  onBranch,
  onSkillFollowUp,
  intelligentUI,
  intelligentUIStream,
  onIntelligentDraft,
}: MessageBubbleProps) {
  const [showSave, setShowSave] = useState(false);
  const [title, setTitle] = useState(() => suggestArtifactTitle(content));
  const [type, setType] = useState("general");
  const [saving, setSaving] = useState(false);
  const isUser = role === "user";
  const isAssistant = role === "assistant";
  const hasTable = useMemo(() => isAssistant && sources?.some(s => tableRefs(s).length), [isAssistant, sources]);
  const markdownRoot = useRef<HTMLDivElement>(null);
  const hasReasoning = Boolean(reasoningContent?.trim());
  const processRunning = isStreaming || process?.status === "running";
  const hasProcessDetails = Boolean(process?.plan || process?.tools.length);
  // 单一过程区：有推理、有工具/计划细节，或本轮仍在运行时渲染。
  // 无推理、无细节且不在流式等待时渲染空面板没有意义。
  const showProcess =
    isAssistant &&
    (hasReasoning || hasProcessDetails || (Boolean(process) && processRunning));
  const downloads = new Map(
    (artifactDownloads ?? []).map((file) => [file.downloadUrl, file] as const)
  );
  for (const tool of process?.tools ?? []) {
    if (tool.status === "completed" && tool.download && !downloads.has(tool.download.downloadUrl)) {
      downloads.set(tool.download.downloadUrl, tool.download);
    }
  }
  const canSaveArtifact =
    isAssistant && !isStreaming && isArtifactContentSavable(content);
  const toolStatus =
    isStreaming && activeToolId && !showProcess
      ? (TOOL_STATUS[activeToolId] ?? null)
      : null;
  const summaryParts: string[] = [];
  if (!isStreaming) {
    if (toolsUsed) summaryParts.push(`使用 ${toolsUsed} 个工具`);
  }

  if (!isUser && !isAssistant) return null;
  const canBranch = !!onBranch && !!id && !!content.trim() && (!process || process.status === "completed");
  const canShowSave = canSaveArtifact && Boolean(onSaveArtifact && id);

  async function saveArtifact() {
    if (!id || !onSaveArtifact) return;
    setSaving(true);
    try {
      await onSaveArtifact({ messageId: id, title, type, content });
      setShowSave(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={isUser ? "pt-3 md:pt-4" : "pb-3 pt-1 md:pb-4"}>
      <div className="composer-column">
        <Message
          role={isUser ? "user" : "assistant"}
          content={content}
          streaming={isStreaming}
          getCopyContent={intelligentUI ? async () => (await import("@/lib/chat/intelligent-ui/static-markdown")).materializeIntelligentUI(content, intelligentUI) : undefined}
          markdownRoot={markdownRoot}
          actions={isAssistant && !isStreaming && (canShowSave || canBranch || process?.modelUsage || sources?.length) ? (
            <>
              {canBranch && (
                <button
                  type="button"
                  onClick={event => onBranch(id, event.currentTarget)}
                  className={messageActionClass}
                  title="从这里分支讨论"
                  aria-label="从这里分支讨论"
                  aria-haspopup="dialog"
                >
                  <GitBranch size={17} aria-hidden />
                </button>
              )}
              {canShowSave && (
                <button
                  type="button"
                  onClick={() => setShowSave((current) => !current)}
                  className={messageActionClass}
                  title="保存为成果"
                  aria-label="保存为成果"
                  aria-expanded={showSave}
                >
                  <Save size={17} aria-hidden />
                </button>
              )}
              {process?.modelUsage && <ModelUsageDisclosure {...process.modelUsage} />}
              {sources && sources.length > 0 && <ChatSources sources={sources} />}
            </>
          ) : undefined}
        >
          {isAssistant && showProcess && (
            <AssistantProcess
              trace={process}
              reasoningContent={reasoningContent}
              isStreaming={isStreaming}
              hasResponse={Boolean(content)}
            />
          )}

          {isUser && attachments && attachments.length > 0 && (
            <MessageAttachments attachments={attachments} />
          )}

          <div
            ref={markdownRoot}
            hidden={isUser && !content.trim()}
            className={cn(
              "chat-message-text",
              isUser
                ? "w-fit max-w-[85%] rounded-[22px] bg-[var(--color-accent-soft)] px-4 py-2.5 sm:max-w-[70%]"
                : "w-full"
            )}
          >
            {content && hasTable && !isStreaming && sources ? (
              <TableAnswer content={content} sources={sources} className={cn(styles.prose, "message-bubble-wide")} />
            ) : content ? (
              <MarkdownContent
                className={cn(styles.prose, "message-bubble-wide")}
                content={content}
                isStreaming={isStreaming}
                intelligentUISlots={isAssistant}
              />
            ) : isStreaming && !showProcess ? (
              <div className="py-1">
                {toolStatus ? (
                  <LoadingIndicator size="sm" orb={toolStatus.orb} label={toolStatus.label} />
                ) : (
                  <LoadingIndicator
                    size="sm"
                    orb="working"
                    label="等待模型响应"
                    detail="正在建立输出流"
                  />
                )}
              </div>
            ) : null}
            {isStreaming && content && toolStatus && (
              <div className="py-1">
                <LoadingIndicator size="sm" orb={toolStatus.orb} label={toolStatus.label} />
              </div>
            )}
          </div>

          {isAssistant && id && (intelligentUI || intelligentUIStream) && (
            <MessageUI id={id} saved={intelligentUI} stream={intelligentUIStream} anchorRoot={markdownRoot} inlineMarkup={content.includes("```lumenui")} onDraft={onIntelligentDraft} />
          )}

          {isAssistant && !isStreaming && content && sources && sources.length > 0 && onSkillFollowUp && (
            <details>
              <summary className="cursor-pointer py-3 text-sm text-[var(--color-text-secondary)]">继续学习</summary>
              <SkillFollowUpButtons onSkillFollowUp={onSkillFollowUp} />
            </details>
          )}

          {isAssistant && downloads.size > 0 && <MessageDownloads files={[...downloads.values()]} />}

          {(summaryParts.length > 0 || tokenCount != null) && (
            <div className="mt-1 flex items-center gap-1.5 text-xs text-[var(--color-text-tertiary)]">
              {summaryParts.length > 0 && <span>{summaryParts.join(" · ")}</span>}
              {summaryParts.length > 0 && tokenCount != null && (
                <span aria-hidden>·</span>
              )}
              {tokenCount != null && (
                <span className="font-mono">
                  {tokenCount.toLocaleString()} tokens
                </span>
              )}
            </div>
          )}
        </Message>
        {canShowSave && showSave && (
          <div className="mt-2 flex flex-wrap items-center gap-2 pt-1">
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="min-w-40 text-xs"
              maxLength={150}
              aria-label="成果标题"
            />
            <SelectMenu
              value={type}
              placeholder="成果类型"
              ariaLabel="成果类型"
              options={ARTIFACT_TYPES.map(([value, label]) => ({
                value,
                label,
              }))}
              onChange={setType}
              className="w-36"
            />
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={saving || !title.trim()}
              onClick={saveArtifact}
            >
              {saving && <Spinner data-icon="inline-start" />}
              {saving ? "保存中" : "保存"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export const MessageBubble = memo(
  MessageBubbleComponent,
  (previous, next) => {
    if (previous.id !== next.id || previous.role !== next.role || previous.isStreaming !== next.isStreaming ||
        previous.intelligentUI !== next.intelligentUI || previous.intelligentUIStream !== next.intelligentUIStream ||
        previous.onIntelligentDraft !== next.onIntelligentDraft) {
      return false;
    }
    if (next.isStreaming) {
      return (
        previous.content === next.content &&
        previous.reasoningContent === next.reasoningContent &&
        previous.activeToolId === next.activeToolId &&
        previous.artifactDownloads === next.artifactDownloads &&
        previous.process === next.process
      );
    }
    return (
      previous.content === next.content &&
      previous.reasoningContent === next.reasoningContent &&
      previous.tokenCount === next.tokenCount &&
      previous.sources === next.sources &&
      previous.attachments === next.attachments &&
      previous.toolsUsed === next.toolsUsed &&
      previous.process === next.process &&
      previous.artifactDownloads === next.artifactDownloads &&
      previous.onBranch === next.onBranch &&
      previous.onSaveArtifact === next.onSaveArtifact &&
      previous.onSkillFollowUp === next.onSkillFollowUp
    );
  }
);
