"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, List } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BranchDialog } from "./branch-dialog";
import { MessageBubble } from "@/components/chat/message-bubble";
import type { ChatUIStream } from "@/lib/chat/intelligent-ui/client-state";
import type { ChatMessage } from "@/lib/hooks/use-chat";

type SaveArtifact = (input: {
  messageId: string;
  title: string;
  type: string;
  content: string;
}) => Promise<void>;

type SkillFollowUp = (skillId: string) => void;

export function splitStreamingMessage(messages: ChatMessage[]) {
  const last = messages.at(-1);
  if (last?.isStreaming) {
    return {
      completed: messages.slice(0, -1),
      streaming: last,
    };
  }
  return { completed: messages, streaming: undefined };
}

const Bubble = memo(function Bubble({
  message,
  onBranch,
  onSaveArtifact,
  onSkillFollowUp,
  intelligentUIStream,
  onIntelligentDraft,
}: {
  message: ChatMessage;
  onBranch?: (messageId: string, trigger: HTMLElement) => void;
  onSaveArtifact?: SaveArtifact;
  onSkillFollowUp?: SkillFollowUp;
  intelligentUIStream?: ChatUIStream;
  onIntelligentDraft?: (text: string) => void;
}) {
  return (
    <MessageBubble
      id={message.id}
      onBranch={message.role === "assistant" ? onBranch : undefined}
      role={message.role}
      content={message.content}
      reasoningContent={message.reasoningContent}
      tokenCount={message.tokenCount ?? undefined}
      sources={message.sources}
      attachments={message.attachments}
      isStreaming={message.isStreaming}
      activeToolId={message.activeToolId}
      toolsUsed={message.toolsUsed}
      process={message.process}
      artifactDownloads={message.artifactDownloads}
      intelligentUI={message.intelligentUI}
      intelligentUIStream={message.role === "assistant" && (message.isStreaming || message.intelligentUI) ? intelligentUIStream : undefined}
      onIntelligentDraft={message.role === "assistant" ? onIntelligentDraft : undefined}
      onSaveArtifact={
        message.role === "assistant" ? onSaveArtifact : undefined
      }
      onSkillFollowUp={
        message.role === "assistant" ? onSkillFollowUp : undefined
      }
    />
  );
});

/** 显示「滚动到底部」按钮的阈值：离底部超过这个距离就提示用户。 */
const AT_BOTTOM_THRESHOLD = 64;
/**
 * 继续跟随流式输出的阈值：必须真正贴底（几像素以内）才跟随。
 * 用户向上滚一点点就立刻停止跟随，不再被新内容拉回底部。
 */
const FOLLOW_BOTTOM_THRESHOLD = 4;

export function VirtualMessageList({
  conversationId,
  messages,
  onSaveArtifact,
  onSkillFollowUp,
  intelligentUIStream,
  onIntelligentDraft,
  floatingNavInset = false,
}: {
  messages: ChatMessage[];
  conversationId?: string;
  onSaveArtifact?: SaveArtifact;
  onSkillFollowUp?: SkillFollowUp;
  intelligentUIStream?: ChatUIStream;
  onIntelligentDraft?: (text: string) => void;
  /** 聊天路由移动端顶部无固定栏：落位 padding 放进滚动内容，滚走后正文铺到视口顶。 */
  floatingNavInset?: boolean;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState<{ messageId: string; trigger: HTMLElement }>();
  const openBranch = useCallback((messageId: string, trigger: HTMLElement) => setPoint({ messageId, trigger }), []);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const jumpTarget = useRef<number | null>(null);
  const questions = floatingNavInset ? messages.filter((message) => message.role === "user") : [];
  const lastMessage = messages.at(-1);
  const lastContent = lastMessage?.content ?? "";
  const userAtBottomRef = useRef(true);
  const prevMsgCountRef = useRef(messages.length);
  const [pinned, setPinned] = useState(false);
  const pinnedRef = useRef(false);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = parentRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant",
    });
  }, []);

  // 用户主动滚动/触摸时立即解除跟随，不等 scroll 事件；重新贴底后才恢复跟随。
  // 这样流式输出不会把用户刚滑上去的阅读位置一行一行推回底部。
  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    // 换行和视口缩放可能先触发浏览器的滚动校正，再触发 ResizeObserver。
    // 在尺寸同步前保留原有跟随状态，滚轮、触摸和键盘依然立即解除跟随。
    let width = el.clientWidth;
    let height = el.clientHeight;
    const resized = () => width !== el.clientWidth || height !== el.clientHeight;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      width = el.clientWidth;
      height = el.clientHeight;
      if (userAtBottomRef.current) scrollToBottom(false);
    });
    observer?.observe(el);
    // 输入区增高只改变列表的底部 padding，需观察 border-box。
    if (contentRef.current) observer?.observe(contentRef.current, { box: "border-box" });

    const release = () => {
      userAtBottomRef.current = false;
    };
    const handleScroll = () => {
      if (observer && userAtBottomRef.current && resized()) return;
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      userAtBottomRef.current = distance <= FOLLOW_BOTTOM_THRESHOLD;
      const nextPinned = distance > AT_BOTTOM_THRESHOLD;
      if (pinnedRef.current !== nextPinned) {
        pinnedRef.current = nextPinned;
        setPinned(nextPinned);
      }
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    el.addEventListener("wheel", release, { passive: true });
    el.addEventListener("touchmove", release, { passive: true });
    el.addEventListener("keydown", release);
    return () => {
      observer?.disconnect();
      el.removeEventListener("scroll", handleScroll);
      el.removeEventListener("wheel", release);
      el.removeEventListener("touchmove", release);
      el.removeEventListener("keydown", release);
    };
  }, [scrollToBottom]);

  // 只有用户仍贴着底部时才跟随内容增长；用户主动滚动后完全不干预位置。
  useLayoutEffect(() => {
    const msgCountChanged = messages.length !== prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;

    if (messages.length === 0) return;

    if (msgCountChanged) {
      userAtBottomRef.current = true;
      if (pinnedRef.current) {
        pinnedRef.current = false;
        setPinned(false);
      }
      scrollToBottom(false);
      return;
    }

    if (userAtBottomRef.current) {
      scrollToBottom(false);
    }
  }, [lastContent, messages.length, scrollToBottom]);

  // Initial scroll to bottom on mount
  useLayoutEffect(() => {
    if (messages.length > 0) {
      scrollToBottom(false);
    }
    // Only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {point && conversationId && onIntelligentDraft && messages.some(item => item.id === point.messageId) && (
        <BranchDialog {...point} key={point.messageId} conversationId={conversationId}
          onClose={() => setPoint(undefined)} onDraft={onIntelligentDraft} />
      )}
      {questions.length > 1 && (
        <DropdownMenu modal={false} open={outlineOpen} onOpenChange={setOutlineOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="对话目录"
              title="对话目录"
              className="absolute right-3 top-3 z-10 flex size-11 items-center justify-center rounded-full bg-[var(--color-panel)] text-[var(--color-text-secondary)] shadow-[var(--shadow-pill)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-accent-soft)] focus-visible:outline-none! data-[state=open]:text-[var(--color-accent)] md:right-[4.5rem] md:size-9 md:rounded-xl"
            >
              <List size={18} strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            collisionPadding={12}
            className="max-h-[min(60dvh,var(--radix-dropdown-menu-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))]"
            onCloseAutoFocus={(event) => {
              const index = jumpTarget.current;
              jumpTarget.current = null;
              if (index === null) return;
              const target = contentRef.current?.querySelectorAll<HTMLElement>(":scope > [data-question]")[index];
              if (!target) return;
              event.preventDefault();
              target.focus({ preventScroll: true });
              target.scrollIntoView({ block: "start", behavior: "instant" });
              const el = parentRef.current;
              if (el) userAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_BOTTOM_THRESHOLD;
            }}
          >
            <DropdownMenuLabel>对话目录</DropdownMenuLabel>
            {outlineOpen && questions.map(({ id, content, attachments }, index) => (
              <DropdownMenuItem
                key={id}
                className="min-h-11 cursor-pointer md:min-h-10"
                onSelect={() => { jumpTarget.current = index; }}
              >
                <span className="min-w-5 shrink-0 text-xs tabular-nums text-[var(--color-text-secondary)]">{index + 1}</span>
                <span className="line-clamp-2 min-w-0 wrap-anywhere">{content.trim() || attachments?.[0]?.name || "附件"}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <div ref={parentRef} className={`min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-[var(--color-bg)]${floatingNavInset ? " pt-16 min-[1280px]:pt-3" : ""}`}>
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm font-medium text-[var(--color-text-primary)]">
              开始一段对话
            </p>
            <p className="max-w-sm text-xs leading-5 text-[var(--color-text-tertiary)]">
              在下方输入你的问题或任务，AI 会结合当前项目资料给出回答。附件、快捷任务和上下文都从这里发起。
            </p>
          </div>
        ) : null}
        <div ref={contentRef} className="w-full pb-[calc(var(--chat-dock-height,7rem)+1rem)]">
          {messages.map((message) => {
            const bubble = (
              <Bubble
                key={message.id}
                message={message}
                onBranch={conversationId && onIntelligentDraft ? openBranch : undefined}
                onSaveArtifact={onSaveArtifact}
                onSkillFollowUp={onSkillFollowUp}
                intelligentUIStream={intelligentUIStream}
                onIntelligentDraft={onIntelligentDraft}
              />
            );
            if (!floatingNavInset || message.role !== "user") return bubble;
            return (
              <div
                key={message.id}
                tabIndex={-1}
                className="scroll-mt-16 outline-none"
                data-question=""
              >
                {bubble}
              </div>
            );
          })}
        </div>
      </div>
      {pinned && (
        <button
          onClick={() => {
            scrollToBottom(true);
            pinnedRef.current = false;
            setPinned(false);
            userAtBottomRef.current = true;
          }}
          className="absolute bottom-[calc(var(--chat-dock-height,7rem)+0.5rem)] left-1/2 z-20 flex size-10 -translate-x-1/2 items-center justify-center rounded-full bg-[var(--color-control)] text-[var(--color-text-secondary)] shadow-[var(--shadow-lift)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-accent-soft)] focus-visible:outline-none! motion-reduce:transition-none"
          aria-label="滚动到底部"
        >
          <ArrowDown size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
