"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { logger } from "@/lib/logger";
import { ProjectSidebar } from "@/components/project/project-sidebar";
import { QuickTaskBar, type QuickTaskSendInput } from "@/components/chat/quick-task-bar";
import { ChatInput } from "@/components/chat/chat-input";
import { ChatBottomOverlay } from "@/components/chat/chat-bottom-overlay";
import {
  BUILTIN_SKILL_OPTIONS,
  type SkillSelectorValue,
} from "@/components/chat/skill-selector";
import { VirtualMessageList } from "@/components/chat/virtual-message-list";
import { ContextRing } from "@/components/chat/context-ring";
import { NotificationBell } from "@/components/notifications/notification-bell";
import {
  SidebarCollapse,
  SidebarExpand,
  WarningTriangle,
} from "iconoir-react";
import { LoadingIndicator } from "@/components/workbench/loading-indicator";
import {
  useChat,
  type SendMessageInput,
} from "@/lib/hooks/use-chat";
import type { FileAttachment } from "@/lib/chat/router";
import type {
  FileSelectionIntent,
  ProjectFile,
} from "@/components/project/file-list";
import { FileDetailDialog } from "@/components/files/file-detail-dialog";
import type { ProjectType } from "@/components/chat/quick-task-bar";
import { ArtifactLibrary } from "@/components/artifact/artifact-library";
import { VectorLibraryView } from "@/components/vector-library/vector-library-view";
import { useProject } from "@/lib/hooks/use-projects";
import {
  conversationQueryOptions,
  useDeleteConversation,
} from "@/lib/hooks/use-conversations";
import { useSaveArtifact } from "@/lib/hooks/use-artifacts";
import { errorMessage } from "@/lib/api/client";
import { queryKeys } from "@/lib/query-keys";
import { toChatMessages } from "@/lib/chat/project-conversation-state";

// Empty-state quick prompts: tailored to project type. Project page is where
// context is loaded (files already uploaded), so these prompts are framed as
// "do this with my material" — they don't fit the chat route, which is generic
// (no project context, no uploaded files).
const SUGGESTED_PROMPTS: Record<ProjectType, string[]> = {
  review: [
    "梳理这份资料的章节结构与核心论点",
    "用通俗的话解释最关键的 3 个概念",
    "出 5 道判断题检验我的理解",
    "总结高频考点并按优先级排序",
  ],
  experiment: [
    "总结这份实验报告的研究目的和方法",
    "列出数据中的关键变量和异常点",
    "解释实验结论并指出可能的局限",
    "基于结果生成实验报告大纲",
  ],
  coding: [
    "解释这段代码的整体结构和依赖",
    "找出可能存在的 bug 和边界问题",
    "为这个模块生成文档与使用示例",
    "把这段代码改写成可读的函数注释",
  ],
  general: [
    "梳理这份资料的核心结构",
    "用通俗的话解释最关键的 3 个概念",
    "出 5 道题检验我的理解",
    "总结重点并标注优先级",
  ],
};

/**
 * 从文件详情页的「询问关于此文件的问题」跳进来时，把文件与问题预填好。
 * 单独拆一个组件是因为 useSearchParams 必须待在 Suspense 边界里。
 *
 * 回调是内联的、每次渲染都会变，所以用 ref 记住已经应用过的参数组合：
 * 否则 effect 会反复 setState 直到 React 报「Maximum update depth exceeded」。
 * 只应用一次也顺便保证用户手改输入框后不会被再一次覆盖。
 */
function IncomingFileContext({
  onFile,
  onQuestion,
}: {
  onFile: (fileId: string) => void;
  onQuestion: (question: string) => void;
}) {
  const searchParams = useSearchParams();
  const fileId = searchParams.get("file");
  const question = searchParams.get("q");
  const appliedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!fileId && !question) return;
    const key = `${fileId ?? ""}|${question ?? ""}`;
    if (appliedKey.current === key) return;
    appliedKey.current = key;
    if (fileId) onFile(fileId);
    if (question) onQuestion(question);
  }, [fileId, question, onFile, onQuestion]);

  return null;
}

export default function ProjectDetailPage() {
  const params = useParams();
  const projectId = params.id as string;
  const queryClient = useQueryClient();
  const projectQuery = useProject(projectId);
  const saveArtifactMutation = useSaveArtifact(projectId);
  const deleteConversationMutation = useDeleteConversation();
  const project = projectQuery.data || null;
  const refetchProject = projectQuery.refetch;
  const isLoading = projectQuery.isPending;
  const [desktopProjectSidebarOpen, setDesktopProjectSidebarOpen] =
    useState(true);
  const [mobileProjectSidebarOpen, setMobileProjectSidebarOpen] =
    useState(false);
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [fileMessage, setFileMessage] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<ProjectFile | null>(null);
  const [showArtifacts, setShowArtifacts] = useState(false);
  const [showVectorLibrary, setShowVectorLibrary] = useState(false);
  const [artifactRefreshKey, setArtifactRefreshKey] = useState(0);
  const selectedFileIdList = useMemo(
    () => Array.from(selectedFileIds),
    [selectedFileIds]
  );

  // Chat state
  const [chatInputValue, setChatInputValue] = useState("");
  const [chatAttachments, setChatAttachments] = useState<FileAttachment[]>([]);
  const [userSkillValue, setUserSkillValue] =
    useState<SkillSelectorValue>("auto");
  const [pendingMessageQueue, setPendingMessageQueue] = useState<
    SendMessageInput[]
  >([]);
  const drainingQueueRef = useRef(false);
  const lastSelectedFileIndexRef = useRef<number | null>(null);
  const {
    messages,
    intelligentUIStream,
    isStreaming,
    error,
    usage,
    model,
    availableModels,
    modelBlockedReason,
    reasoningEffort,
    setModel,
    setReasoningEffort,
    sendMessage,
    abort,
    clearError,
    newConversation,
    loadConversation,
    conversationId,
    agentSession,
  } = useChat({
    initialConversationId: undefined,
    initialMessages: [],
    model: project?.defaultModel ?? undefined,
    modelLoading: !project,
    thinkingEnabled: project?.thinkingEnabled ?? true,
    projectId,
    selectedFileIds: selectedFileIdList,
    mode: (project?.type as ProjectType | undefined) ?? "general",
  });
  const onIntelligentDraft = useCallback((text: string) => {
    setChatInputValue((current) => current.trim() ? `${current}\n${text}` : text);
  }, []);
  const hasParsingFiles = Boolean(
    project?.files.some((file) => file.status === "parsing")
  );
  const recoverIntelligentUI = messages.some((message) => message.isStreaming && message.intelligentUIStreaming);
  const hasBackgroundPendingMessage = messages.some(
    (message) =>
      message.role === "assistant" &&
      message.isStreaming &&
      message.streamingSource === "background"
  );
  const emptyForegroundPersistedMessageKey = messages
    .filter(
      (message) =>
        message.role === "assistant" &&
        message.isStreaming &&
        message.streamingSource === "foreground" &&
        !message.id.startsWith("assistant-") &&
        !message.content.trim() &&
        !message.reasoningContent?.trim()
    )
    .map((message) => message.id)
    .join("|");
  const [stalledForegroundMessageKey, setStalledForegroundMessageKey] =
    useState<string | null>(null);
  const shouldPollPendingConversation =
    hasBackgroundPendingMessage ||
    (Boolean(emptyForegroundPersistedMessageKey) &&
      stalledForegroundMessageKey === emptyForegroundPersistedMessageKey);
  const skillValue: SkillSelectorValue = useMemo(() => {
    if (userSkillValue !== "auto") return userSkillValue;
    if (agentSession.activeSkill) {
      return agentSession.activeSkill.skillId as SkillSelectorValue;
    }
    return "auto";
  }, [userSkillValue, agentSession.activeSkill]);
  const activeSkillLabel = useMemo(() => {
    const activeSkillId = agentSession.activeSkill?.skillId;
    if (!activeSkillId) return null;
    return (
      BUILTIN_SKILL_OPTIONS.find((option) => option.value === activeSkillId)
        ?.label ?? activeSkillId
    );
  }, [agentSession.activeSkill?.skillId]);

  function withSkillSelection(input: SendMessageInput): SendMessageInput {
    if (input.isQuickTask && input.materialScope !== "none") {
      return { ...input, skillOff: true, materialScope: "project-corpus" };
    }
    if (skillValue === "off") {
      return { ...input, skillOff: true };
    }
    if (skillValue !== "auto") {
      return { ...input, manualSkillId: skillValue };
    }
    return input;
  }

  useEffect(() => {
    fetch("/api/files/cleanup-stale", { method: "POST" })
      .then(() => refetchProject())
      .catch(() => {});
  }, [projectId, refetchProject]);

  useEffect(() => {
    if (!hasParsingFiles) return;
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.projects.detail(projectId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.projects.files(projectId),
      });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasParsingFiles, projectId, queryClient]);

  useEffect(() => {
    if (
      hasParsingFiles ||
      isStreaming ||
      pendingMessageQueue.length === 0 ||
      drainingQueueRef.current
    ) {
      return;
    }

    drainingQueueRef.current = true;
    const queue = [...pendingMessageQueue];
    setPendingMessageQueue([]);
    void (async () => {
      for (const item of queue) {
        await sendMessage(item);
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.projects.detail(projectId),
      });
      drainingQueueRef.current = false;
    })().catch((err) => {
      setFileMessage(err instanceof Error ? err.message : "队列消息发送失败");
      drainingQueueRef.current = false;
    });
  }, [
    hasParsingFiles,
    isStreaming,
    pendingMessageQueue,
    projectId,
    queryClient,
    sendMessage,
  ]);

  useEffect(() => {
    if (!emptyForegroundPersistedMessageKey) return;

    const timer = window.setTimeout(() => {
      setStalledForegroundMessageKey(emptyForegroundPersistedMessageKey);
    }, 12000);

    return () => window.clearTimeout(timer);
  }, [emptyForegroundPersistedMessageKey]);

  useEffect(() => {
    if (!conversationId || !shouldPollPendingConversation || recoverIntelligentUI) return;

    const activeConversationId = conversationId;
    let cancelled = false;
    async function refreshPendingConversation() {
      try {
        const conversation = await queryClient.fetchQuery(
          conversationQueryOptions(activeConversationId)
        );
        if (cancelled || conversation.projectId !== projectId) return;

        const nextMessages = toChatMessages(conversation.messages);
        loadConversation(conversation.id, nextMessages, {
          model: conversation.model,
          thinkingEnabled: conversation.thinkingEnabled ?? true,
        });

        if (!nextMessages.some((message) => message.isStreaming)) {
          await queryClient.invalidateQueries({
            queryKey: queryKeys.projects.detail(projectId),
          });
          await queryClient.invalidateQueries({
            queryKey: queryKeys.conversations.all,
          });
        }
      } catch {
        // Keep the background placeholder visible; the next tick can recover.
      }
    }

    void refreshPendingConversation();
    const timer = window.setInterval(() => {
      void refreshPendingConversation();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    conversationId,
    loadConversation,
    projectId,
    queryClient,
    shouldPollPendingConversation,
    recoverIntelligentUI,
  ]);

  function handleFileToggle(id: string, intent: FileSelectionIntent) {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      const orderedFiles = project?.files || [];
      if (intent.range && lastSelectedFileIndexRef.current !== null) {
        const start = Math.min(lastSelectedFileIndexRef.current, intent.index);
        const end = Math.max(lastSelectedFileIndexRef.current, intent.index);
        for (const file of orderedFiles.slice(start, end + 1)) {
          next.add(file.id);
        }
      } else {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      lastSelectedFileIndexRef.current = intent.index;
      return next;
    });
  }

  function handleSelectAllFiles() {
    setSelectedFileIds(new Set((project?.files || []).map((file) => file.id)));
  }

  function handleClearFileSelection() {
    setSelectedFileIds(new Set());
    lastSelectedFileIndexRef.current = null;
  }

  async function runBatchAction(
    action: "delete" | "reparse" | "export",
    explicitFileIds?: string[]
  ) {
    const fileIds = explicitFileIds || Array.from(selectedFileIds);
    if (fileIds.length === 0) return;

    if (action === "export") {
      // 与资料页共用同一个导出接口：zip 里每份资料一个目录，正文 .md 和同
      // 相对路径的图片一起打包，没有解析正文的文件会在说明文件里列出来。
      const res = await fetch("/api/files/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileIds }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setFileMessage(errorMessage(data, "导出失败，请稍后重试"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "资料导出.zip";
      link.click();
      URL.revokeObjectURL(url);
      return;
    }

    const res = await fetch(`/api/projects/${projectId}/files/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, fileIds }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFileMessage(data.error || "批量操作失败");
      return;
    }
    if (action === "delete") {
      setSelectedFileIds(new Set());
    }
    await projectQuery.refetch();
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projects.files(projectId),
    });
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projects.all,
    });
  }

  async function handleBatchReparseFailed() {
    const fileIds = (project?.files || [])
      .filter((file) => file.status === "failed")
      .map((file) => file.id);
    await runBatchAction("reparse", fileIds);
  }

  async function handleFileAction(
    action: "delete" | "reparse" | "download" | "preview",
    fileId: string
  ) {
    if (action === "preview") {
      const file = project?.files.find((item) => item.id === fileId) || null;
      if (file) setPreviewFile(file);
      return;
    }
    if (action === "download") {
      const res = await fetch(`/api/files/${fileId}/download`);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setFileMessage(data?.error || "文件下载失败");
        return;
      }
      const contentType = res.headers.get("Content-Type") || "";
      if (contentType.includes("application/json")) {
        const data = await res.json();
        if (data.url) {
          window.open(data.url, "_blank", "noopener,noreferrer");
          return;
        }
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const file = project?.files.find((item) => item.id === fileId);
      link.href = url;
      link.download = file?.originalName || "download";
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    await runBatchAction(action, [fileId]);
  }

  async function saveArtifact(input: {
    messageId: string;
    title: string;
    type: string;
    content: string;
  }) {
    await saveArtifactMutation.mutateAsync({
      ...input,
      conversationId,
    });
    setArtifactRefreshKey((value) => value + 1);
    setFileMessage("已保存到成果库");
  }

  async function sendOrQueue(input: SendMessageInput) {
    if (hasParsingFiles) {
      setPendingMessageQueue((current) => [
        ...current,
        { ...input, selectedFileIds: selectedFileIdList },
      ]);
      setFileMessage("文件解析中，请稍候...");
      return;
    }
    const sent = await sendMessage(input);
    if (sent === false) return false;
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projects.detail(projectId),
    });
    await queryClient.invalidateQueries({
      queryKey: queryKeys.conversations.all,
    });
  }

  async function handleSend(content: string, attachments: FileAttachment[], onAccepted?: () => void) {
    return sendOrQueue(withSkillSelection({ content, attachments, onAccepted: () => {
      setChatInputValue((current) => current === content ? "" : current);
      setChatAttachments((current) => current === attachments ? [] : current);
      onAccepted?.();
    } }));
  }

  async function handleQuickTaskSend(input: QuickTaskSendInput) {
    setChatInputValue("");
    const materialScope = input.materialScope ?? "project-corpus";
    // 快捷任务依赖项目已解析资料，无可用资料时直接前置拦截，
    // 避免请求进入后端后在 durable 执行中空转重试。
    if (materialScope !== "none") {
      const hasReadableMaterial = (project?.files ?? []).some(
        (file) => file.status === "parsed" || file.status === "partial"
      );
      if (!hasReadableMaterial) {
        setFileMessage(
          "当前项目还没有可读取的资料，请先上传资料并等待解析完成后再试。"
        );
        return;
      }
    }
    await sendOrQueue(
      withSkillSelection({
        content: input.label,
        hiddenPrompt: input.prompt,
        isQuickTask: true,
        materialScope,
      })
    );
  }

  async function handleSuggestedPromptSend(content: string) {
    await sendOrQueue(
      withSkillSelection({ content, attachments: chatAttachments })
    );
  }

  async function handleConversationSelect(nextConversationId: string) {
    if (nextConversationId === conversationId) return;

    try {
      const conversation = await queryClient.fetchQuery(
        conversationQueryOptions(nextConversationId)
      );
      if (conversation.projectId !== projectId) {
        throw new Error("该对话不属于当前项目");
      }

      loadConversation(
        conversation.id,
        toChatMessages(conversation.messages),
        {
          model: conversation.model,
          thinkingEnabled: conversation.thinkingEnabled ?? true,
        }
      );
      setChatInputValue("");
      setChatAttachments([]);
      // Upgrade legacy prompt-derived titles lazily when the conversation is
      // opened; this avoids a bulk background request for every project row.
      void fetch(`/api/conversations/${conversation.id}/title`, { method: "POST" })
        .then((response) => {
          if (response.ok) return projectQuery.refetch();
        })
        .catch(() => {});
    } catch (err) {
      logger.error("加载项目对话失败", {
        error: err instanceof Error ? err.message : "未知错误",
      });
    }
  }

  function handleNewConversation() {
    newConversation();
    setChatInputValue("");
    setChatAttachments([]);
  }

  async function handleConversationDelete(id: string) {
    await deleteConversationMutation.mutateAsync(id);
    if (conversationId === id) {
      handleNewConversation();
    }
    await queryClient.invalidateQueries({
      queryKey: queryKeys.projects.detail(projectId),
    });
  }

  function toggleProjectSidebar() {
    if (window.matchMedia("(min-width: 768px)").matches) {
      setDesktopProjectSidebarOpen((current) => !current);
      return;
    }

    setMobileProjectSidebarOpen((current) => !current);
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <LoadingIndicator
          size="lg"
          orb="breathing"
          label="加载项目工作台"
          detail="正在读取资料索引"
        />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center px-4">
        <h2 className="text-base font-medium text-[var(--color-text-primary)] mb-1">
          项目不存在
        </h2>
        <p className="text-sm text-[var(--color-text-secondary)]">
          该项目可能已被删除或无访问权限
        </p>
      </div>
    );
  }

  const projectType = project.type as ProjectType;
  const projectModeLabel =
    projectType === "experiment"
      ? "实验工作台"
      : projectType === "review"
        ? "资料复习"
        : projectType === "coding"
          ? "代码项目"
          : "通用模式";
  const contextHint =
    selectedFileIds.size > 0
      ? `当前上下文：${selectedFileIds.size} 个已选文件`
      : project.files.length > 0
        ? "项目资料按问题自动匹配"
        : "等待上传资料后构建项目上下文";
  return (
    <div className="project-workbench relative flex h-full min-h-0 overflow-hidden">
      <button
        type="button"
        className={cn(
          "absolute inset-0 z-20 bg-[var(--color-overlay)] transition-opacity duration-300 ease-out md:hidden motion-reduce:transition-none",
          mobileProjectSidebarOpen
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0"
        )}
        onClick={() => setMobileProjectSidebarOpen(false)}
        aria-label="关闭项目侧边栏遮罩"
        aria-hidden={!mobileProjectSidebarOpen}
        tabIndex={mobileProjectSidebarOpen ? 0 : -1}
      />

      {/* 左侧项目侧栏 */}
      <div
        aria-label="项目资料侧边栏"
        className={cn(
          "absolute inset-y-0 left-0 z-30 w-[min(22rem,calc(100vw-2rem))] overflow-hidden shadow-[var(--shadow-panel)]",
          "bg-[var(--color-surface)] md:w-[280px] md:shadow-none",
          "transition-[transform,width,visibility] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          mobileProjectSidebarOpen
            ? "visible translate-x-0"
            : "invisible -translate-x-full",
          "md:static md:z-auto md:translate-x-0 md:transition-[width] md:duration-300 md:ease-[cubic-bezier(0.16,1,0.3,1)]",
          desktopProjectSidebarOpen
            ? "md:visible md:w-[280px]"
            : "md:invisible md:w-0"
        )}
      >
        <div
          className={cn(
            "h-full w-full transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
            desktopProjectSidebarOpen
              ? "md:translate-x-0"
              : "md:-translate-x-full"
          )}
        >
          <ProjectSidebar
            project={project}
            selectedFileIds={selectedFileIds}
            onFileToggle={handleFileToggle}
            onSelectAllFiles={handleSelectAllFiles}
            onClearFileSelection={handleClearFileSelection}
            onFileUploaded={() => void projectQuery.refetch()}
            onBatchDelete={() => void runBatchAction("delete")}
            onBatchReparse={() => void runBatchAction("reparse")}
            onBatchReparseFailed={() => void handleBatchReparseFailed()}
            onBatchExport={() => void runBatchAction("export")}
            onFileAction={(action, fileId) => void handleFileAction(action, fileId)}
            onNewConversation={handleNewConversation}
            onConversationSelect={handleConversationSelect}
            onConversationDelete={(id) => void handleConversationDelete(id)}
            activeConversationId={conversationId}
            onShowArtifacts={() => setShowArtifacts(true)}
            onShowVectorLibrary={() => setShowVectorLibrary(true)}
          />
        </div>
      </div>

      {/* 右侧工作区 */}
      <div className="flex-1 flex flex-col min-w-0 bg-[var(--color-bg)]">
        <header className="shrink-0 bg-[var(--color-panel)] px-3 py-2 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              onClick={toggleProjectSidebar}
              className={cn(
                "inline-flex size-11 shrink-0 items-center justify-center rounded-full md:size-8",
                "text-[var(--color-text-tertiary)] hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-project-surface-hover)]",
                "transition-[background-color,color,transform] duration-200 ease-[cubic-bezier(0.26,1.24,0.42,1)] active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100"
              )}
              aria-label="切换项目侧边栏"
            >
              <span className="md:hidden">
                {mobileProjectSidebarOpen ? (
                  <SidebarCollapse width={16} height={16} strokeWidth={1.8} />
                ) : (
                  <SidebarExpand width={16} height={16} strokeWidth={1.8} />
                )}
              </span>
              <span className="hidden md:inline">
                {desktopProjectSidebarOpen ? (
                  <SidebarCollapse width={16} height={16} strokeWidth={1.8} />
                ) : (
                  <SidebarExpand width={16} height={16} strokeWidth={1.8} />
                )}
              </span>
            </button>
            <div
              className={cn(
                "flex min-w-0 max-w-[16rem] items-center gap-2",
                desktopProjectSidebarOpen && "md:hidden"
              )}
            >
              <span className="truncate text-sm font-semibold leading-none text-[var(--color-text-primary)]">
                {project.name}
              </span>
              <span className="hidden shrink-0 text-[11px] text-[var(--color-text-tertiary)] lg:inline">
                {projectModeLabel}
              </span>
              {activeSkillLabel && (
                <span
                  className={cn(
                    "hidden shrink-0 text-[11px] font-medium text-[var(--color-accent)] xl:inline",
                    agentSession.activeSkill?.status === "awaiting_context" &&
                      "text-[var(--color-warning)]"
                  )}
                >
                  {activeSkillLabel}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1" />
            {usage && (
              <div className="hidden shrink-0 sm:block">
                <ContextRing used={usage.totalTokens} />
              </div>
            )}
            {/* 移动端不提供通知入口；md 以下由 CSS 直接隐藏，避免水合前后闪一下。 */}
            <div className="hidden shrink-0 md:block">
              <NotificationBell size="sm" />
            </div>
          </div>
        </header>

        {/* 消息区域 */}
        <div className="relative flex min-h-0 flex-1 flex-col">
        {messages.length === 0 ? (
          <div className="flex-1 overflow-y-auto">
            <div className="flex h-full flex-col items-center justify-center px-4 text-center">
              <h2 className="mb-1 text-base font-medium text-[var(--color-text-primary)]">
                {project.files.length === 0 ? "添加第一份资料" : "向项目资料提问"}
              </h2>
              {selectedFileIds.size > 0 && (
                <p className="max-w-md text-sm leading-relaxed text-[var(--color-text-secondary)]">
                  已选择 {selectedFileIds.size} 个文件，输入问题或选择快捷任务即可开始
                </p>
              )}
              {project.files.length === 0 ? (
                <p className="mt-1 max-w-md text-sm leading-relaxed text-[var(--color-text-secondary)]">
                  从左侧上传 PDF、Office、图片或文本，之后会按问题匹配相关内容。
                </p>
              ) : (
                <div className="mt-4 flex w-full max-w-xl flex-wrap items-center justify-center gap-1">
                  {SUGGESTED_PROMPTS[projectType].map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void handleSuggestedPromptSend(prompt)}
                      className={cn(
                        "rounded-[var(--radius-md)] px-2.5 py-1.5 text-xs",
                        "text-[var(--color-text-secondary)]",
                        "hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)]",
                        "focus-visible:bg-[var(--color-accent-soft)] focus-visible:text-[var(--color-text-primary)]",
                        "transition-colors duration-150"
                      )}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <VirtualMessageList
            messages={messages}
            intelligentUIStream={intelligentUIStream}
            onIntelligentDraft={onIntelligentDraft}
            onSaveArtifact={saveArtifact}
          />
        )}

        <ChatBottomOverlay>
        {/* 错误提示 */}
        {error && (
          <div
            className={cn(
              "flex items-center gap-2 px-4 py-2.5 mx-4 mb-2 rounded-2xl",
              "bg-[var(--color-error-muted)]",
              "text-sm text-[var(--color-error)]"
            )}
          >
	            <WarningTriangle width={14} height={14} strokeWidth={2} className="shrink-0" />
            <span className="flex-1">{error}</span>
            <button
              onClick={clearError}
              className="rounded-md px-1.5 py-0.5 text-xs text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-error-muted)] focus-visible:text-[var(--color-error)]"
            >
              关闭
            </button>
          </div>
        )}
        {fileMessage && (
          <div className="mx-4 mb-2 flex items-center justify-between gap-3 rounded-2xl bg-[var(--color-panel)] px-4 py-2.5 text-xs text-[var(--color-text-secondary)]">
            <span>{fileMessage}</span>
            <button
              onClick={() => setFileMessage(null)}
              className="rounded-md px-1.5 py-0.5 text-[var(--color-text-tertiary)] hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-project-surface-hover)]"
            >
              关闭
            </button>
          </div>
        )}

        <div className="mx-auto w-full max-w-[48rem] shrink-0 px-3 pt-2 sm:px-4">
          <QuickTaskBar
            projectType={projectType}
            actions={project.quickActions}
            onSend={(input) => void handleQuickTaskSend(input)}
            disabled={isStreaming}
          />
        </div>

        <ChatInput
          blockedReason={modelBlockedReason}
          onSend={handleSend}
          onStop={abort}
          isStreaming={isStreaming}
          disabled={hasParsingFiles}
          value={chatInputValue}
          onValueChange={setChatInputValue}
          attachments={chatAttachments}
          onAttachmentsChange={setChatAttachments}
          contextHint={contextHint}
          model={model}
          onModelChange={setModel}
          availableModels={availableModels}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={setReasoningEffort}
          skillValue={skillValue}
          onSkillChange={setUserSkillValue}
        />
        </ChatBottomOverlay>
        </div>
      </div>
      {showArtifacts && (
        <ArtifactLibrary
          projectId={projectId}
          refreshKey={artifactRefreshKey}
          onClose={() => setShowArtifacts(false)}
        />
      )}
      {showVectorLibrary && (
        <VectorLibraryView
          projectId={projectId}
          projectName={project?.name ?? ""}
          onClose={() => setShowVectorLibrary(false)}
          onReparseFile={(fileId) => void handleFileAction("reparse", fileId)}
        />
      )}
      <Suspense fallback={null}>
        <IncomingFileContext
          onFile={(fileId) => setSelectedFileIds(new Set([fileId]))}
          onQuestion={setChatInputValue}
        />
      </Suspense>
      {previewFile && (
        <FileDetailDialog
          file={{
            ...previewFile,
            projectId,
            projectName: project?.name ?? null,
          }}
          onClose={() => setPreviewFile(null)}
          onChanged={() => {
            void projectQuery.refetch();
            void queryClient.invalidateQueries({ queryKey: ["files"] });
          }}
        />
      )}
    </div>
  );
}
