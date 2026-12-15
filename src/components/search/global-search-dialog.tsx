"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  ChatLines,
  Folder,
  MediaImage,
  Search,
  Xmark,
} from "iconoir-react";
import { FileKindIcon } from "@/components/files/file-kind-icon";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConversations } from "@/lib/hooks/use-conversations";
import { useGlobalSearch } from "@/lib/hooks/use-global-search";
import type {
  GlobalSearchResult,
  GlobalSearchResultType,
} from "@/lib/search/global-search";
import { cn } from "@/lib/utils";

type SearchTab = "all" | GlobalSearchResultType;

const TABS: Array<{ id: SearchTab; label: string }> = [
  { id: "all", label: "全部" },
  { id: "conversation", label: "对话" },
  { id: "image", label: "图片" },
  { id: "document", label: "文档" },
  { id: "project", label: "项目" },
];

const TYPE_LABEL: Record<GlobalSearchResultType, string> = {
  conversation: "对话",
  image: "图片",
  document: "文档",
  project: "项目",
};

function optionId(result: GlobalSearchResult) {
  return `global-search-result-${result.type}-${result.id}`;
}

function resultIcon(result: GlobalSearchResult) {
  if (result.type === "conversation") {
    return <ChatLines width={20} height={20} strokeWidth={1.8} />;
  }
  if (result.type === "project") {
    return <Folder width={20} height={20} strokeWidth={1.8} />;
  }
  if (result.type === "image") {
    return <MediaImage width={20} height={20} strokeWidth={1.8} />;
  }
  return (
    <FileKindIcon
      mimeType={result.mimeType || "application/octet-stream"}
      originalName={result.title}
      size={20}
    />
  );
}

function formatResultDate(value: string) {
  const date = new Date(value);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDifference = Math.round(
    (startToday.getTime() - startDate.getTime()) / 86_400_000
  );
  if (dayDifference === 0) return "今天";
  if (dayDifference === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark className="bg-transparent font-semibold text-inherit">
        {text.slice(index, index + query.length)}
      </mark>
      {text.slice(index + query.length)}
    </>
  );
}

export function GlobalSearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeTab, setActiveTab] = useState<SearchTab>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmedQuery = query.trim();
  const showRecent = !trimmedQuery;
  const waiting = !showRecent && trimmedQuery !== debouncedQuery;
  const history = useConversations();
  const search = useGlobalSearch(debouncedQuery, open && !showRecent && !waiting);
  const source = showRecent ? history : search;
  const loading = waiting || source.isLoading;
  const failed = !loading && source.isError && !source.data;

  useEffect(() => {
    if (!open || !trimmedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(trimmedQuery), 180);
    return () => window.clearTimeout(timer);
  }, [open, trimmedQuery]);

  const results = useMemo<GlobalSearchResult[]>(() => {
    if (showRecent) {
      // /api/conversations 已按更新时间倒序，和侧栏共用同一份缓存。
      return (history.data ?? []).slice(0, 6).map(({ id, title, updatedAt }) => ({
        id,
        type: "conversation",
        title,
        subtitle: null,
        snippet: null,
        href: `/chat/${id}`,
        updatedAt,
      }));
    }
    // 防抖期间旧结果不可见，也不能被回车选中。
    if (waiting || search.data?.query !== trimmedQuery) return [];
    const all = search.data.results;
    return activeTab === "all"
      ? all.slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      : all.filter((result) => result.type === activeTab);
  }, [showRecent, history.data, waiting, search.data, trimmedQuery, activeTab]);
  const selectedIndex = Math.min(activeIndex, Math.max(results.length - 1, 0));
  const selected = results[selectedIndex];

  function changeQuery(value: string) {
    setQuery(value);
    setActiveIndex(0);
    if (!value.trim()) {
      setDebouncedQuery("");
      setActiveTab("all");
    }
  }

  function openResult(result: GlobalSearchResult) {
    opener.current = null;
    onOpenChange(false);
    router.push(result.href);
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !selected) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown"
        ? Math.min(selectedIndex + 1, results.length - 1)
        : Math.max(selectedIndex - 1, 0);
      setActiveIndex(next);
      document.getElementById(optionId(results[next]))?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      openResult(selected);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "bottom-0 left-0 top-auto flex max-h-[min(82dvh,42rem)] max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-b-none rounded-t-[22px] bg-[var(--color-panel)] p-0 sm:max-w-none",
          "md:bottom-auto md:left-1/2 md:top-[15dvh] md:max-h-[min(72dvh,42rem)] md:max-w-[44rem] md:-translate-x-1/2 md:rounded-[22px]",
          "[&_button:focus-visible]:outline-none!",
          showRecent ? "h-auto" : "h-[min(82dvh,42rem)] md:h-auto"
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus({ preventScroll: true });
          changeQuery("");
        }}
      >
        <DialogTitle className="sr-only">全局搜索</DialogTitle>
        <DialogDescription className="sr-only">
          搜索你的对话、图片、文档和项目
        </DialogDescription>

        <div className="group flex h-16 shrink-0 items-center gap-2 pl-5 pr-2 sm:gap-3 sm:pl-6 sm:pr-4">
          <Search
            width={21}
            height={21}
            strokeWidth={1.8}
            className="shrink-0 text-[var(--color-text-tertiary)] group-has-[input:focus-visible]:text-[var(--color-accent)]"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索对话、资料和项目"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-label="全局搜索"
            aria-controls="global-search-results"
            aria-activedescendant={selected ? optionId(selected) : undefined}
            className="min-w-0 flex-1 bg-transparent text-base text-[var(--color-text-primary)] caret-[var(--color-accent)] outline-none! placeholder:text-[var(--color-text-secondary)]"
          />
          {trimmedQuery && (
            <button
              type="button"
              onClick={() => {
                changeQuery("");
                inputRef.current?.focus();
              }}
              className="h-11 shrink-0 rounded-md px-2.5 text-sm text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-accent-soft)] md:h-9"
            >
              清除
            </button>
          )}
          <DialogClose asChild>
            <button
              type="button"
              className="flex size-11 shrink-0 items-center justify-center rounded-md text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-accent-soft)] md:size-9"
              aria-label="关闭全局搜索"
            >
              <Xmark width={20} height={20} strokeWidth={2} />
            </button>
          </DialogClose>
        </div>

        {showRecent ? (
          <h2 className="shrink-0 px-5 pb-2 pt-1 text-sm text-[var(--color-text-secondary)] sm:px-6">
            最近对话
          </h2>
        ) : (
          <div
            className="flex shrink-0 gap-1 overflow-x-auto px-3 pb-2"
            role="tablist"
            aria-label="搜索类型"
          >
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => {
                  setActiveTab(tab.id);
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                className={cn(
                  "h-11 flex-1 whitespace-nowrap rounded-md px-2 text-sm transition-colors focus-visible:bg-[var(--color-accent-soft)] focus-visible:text-[var(--color-accent)] md:h-9 md:flex-none md:px-4",
                  activeTab === tab.id
                    ? "bg-[var(--color-interaction-active)] font-medium text-[var(--color-text-primary)]"
                    : "text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        <div
          key={`${trimmedQuery}:${activeTab}`}
          id="global-search-results"
          role="listbox"
          aria-label={showRecent ? "最近对话" : "搜索结果"}
          aria-busy={Boolean(loading)}
          className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-3"
        >
          {loading ? (
            <div role="status" className="space-y-6 p-4">
              <span className="sr-only">{showRecent ? "正在加载最近对话" : "正在搜索"}</span>
              <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
              <Skeleton className="h-4 w-1/2 motion-reduce:animate-none" />
              <Skeleton className="h-4 w-3/4 motion-reduce:animate-none" />
            </div>
          ) : failed ? (
            <div className="flex h-28 items-center justify-center gap-2" role="status">
              <p className="text-sm text-[var(--color-text-secondary)]">
                {showRecent ? "最近对话加载失败" : "搜索暂时不可用"}
              </p>
              <button
                type="button"
                onClick={() => void source.refetch()}
                className="rounded-md px-3 py-3 text-sm font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] focus-visible:bg-[var(--color-accent-soft)]"
              >
                重试
              </button>
            </div>
          ) : results.length === 0 ? (
            <p role="status" className="flex min-h-28 items-center justify-center px-4 py-6 text-center text-sm text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
              {showRecent ? "暂无最近对话" : `没有找到“${trimmedQuery}”`}
            </p>
          ) : (
            results.map((result, index) => (
              <button
                key={optionId(result)}
                id={optionId(result)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === selectedIndex}
                onPointerMove={() => setActiveIndex(index)}
                onClick={() => openResult(result)}
                className={cn(
                  "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors",
                  index === selectedIndex
                    ? "bg-[var(--color-interaction-active)]"
                    : "hover:bg-[var(--color-surface-hover)]"
                )}
              >
                <span className="shrink-0 text-[var(--color-text-secondary)]">
                  {resultIcon(result)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-[var(--color-text-primary)]">
                    {showRecent ? result.title : <HighlightedText text={result.title} query={trimmedQuery} />}
                  </span>
                  {!showRecent && (
                    <span className="mt-0.5 block truncate text-xs text-[var(--color-text-secondary)]">
                      {result.snippet ? (
                        <HighlightedText text={result.snippet} query={trimmedQuery} />
                      ) : (
                        result.subtitle || TYPE_LABEL[result.type]
                      )}
                    </span>
                  )}
                </span>
                <time dateTime={result.updatedAt} className="shrink-0 text-xs tabular-nums text-[var(--color-text-secondary)]">
                  {formatResultDate(result.updatedAt)}
                </time>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
