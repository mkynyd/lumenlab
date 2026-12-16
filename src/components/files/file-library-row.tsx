"use client";

import Link from "next/link";
import {
  Download,
  Eye,
  Folder,
  MoreHoriz,
  Refresh,
  Trash,
} from "iconoir-react";
import { FileKindIcon } from "@/components/files/file-kind-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { FileLibraryItem } from "@/lib/api/types";
import { cn } from "@/lib/utils";

/**
 * 状态用扁平低饱和色块 + 文字表达：颜色只是辅助，文字本身说明状态，
 * 因此不依赖颜色也能读懂。「索引不完整」与「解析失败」是两回事，
 * 不合并成一个状态。
 */
type StatusTone = "neutral" | "progress" | "warning" | "error";

interface StatusView {
  label: string;
  tone: StatusTone;
  hint?: string;
}

const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  neutral:
    "bg-[var(--color-project-control)] text-[var(--color-text-secondary)]",
  progress: "bg-[var(--color-accent-soft)] text-[var(--color-accent)]",
  warning:
    "bg-[var(--color-warning-muted)] text-[var(--color-warning)]",
  error: "bg-[var(--color-error-muted)] text-[var(--color-error)]",
};

function statusView(file: FileLibraryItem): StatusView {
  if (file.status === "stored") return { label: "仅原件", tone: "neutral", hint: "视频不参与项目检索" };
  if (file.status === "paused") return { label: "已暂停", tone: "neutral", hint: "在所属项目继续导入" };
  if (file.status === "failed") {
    return { label: "解析失败", tone: "error" };
  }
  if (file.status === "parsing" || file.status === "uploaded") {
    return { label: "解析中", tone: "progress" };
  }
  if (file.status === "partial" || file.status === "parsed_partial") {
    return { label: "部分可读", tone: "warning", hint: "部分内容未识别，请核对原件" };
  }
  if (file.warningCount > 0) {
    return {
      label: "有警告",
      tone: "warning",
      hint: `解析过程有 ${file.warningCount} 条提醒，展开详情可核对`,
    };
  }
  if (
    file.embeddingStatus === "missing" ||
    file.embeddingStatus === "partial"
  ) {
    return {
      label: "索引不完整",
      tone: "warning",
      hint: "向量索引不完整，检索精度可能受影响",
    };
  }
  return { label: "已解析", tone: "neutral" };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatUpdated(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const dayNumber = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / 86_400_000;
  const days = dayNumber(new Date()) - dayNumber(date);
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  if (days > 1 && days < 7) return `${days} 天前`;
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(
    date.getDate()
  ).padStart(2, "0")}`;
}

/** 命中词高亮：用低饱和色块而不是浏览器默认的黄底。 */
function Highlight({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim();
  if (!needle) return <>{text}</>;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-[3px] bg-[var(--color-accent-soft)] px-0.5 text-[var(--color-text-primary)]">
        {text.slice(index, index + needle.length)}
      </mark>
      {text.slice(index + needle.length)}
    </>
  );
}

export interface FileLibraryRowProps {
  file: FileLibraryItem;
  query?: string;
  onPreview: (file: FileLibraryItem) => void;
  onReparse: (file: FileLibraryItem) => void;
  onDelete: (file: FileLibraryItem) => void;
  retrying?: boolean;
  retryError?: string;
  mobileSelecting?: boolean;
  selected?: boolean;
  onSelectedChange?: (file: FileLibraryItem, selected: boolean) => void;
}

export function FileLibraryRow({
  file,
  query,
  onPreview,
  onReparse,
  onDelete,
  retrying, retryError,
  selected = false,
  mobileSelecting = false,
  onSelectedChange,
}: FileLibraryRowProps) {
  const status = statusView(file);
  const failed = file.status === "failed" || !!file.parseError;
  const snippet = file.matchKind === "content" ? file.snippet : null;

  return (
    <div
      role="listitem"
      className={cn(
        "group relative flex items-center gap-1.5 rounded-[var(--radius-md)] px-0 py-2.5 sm:gap-3 sm:px-3",
        "transition-colors duration-150 hover:bg-[var(--color-project-surface-hover)] focus-within:bg-[var(--color-project-surface-hover)]",
        selected && "bg-[var(--color-accent-soft)]"
      )}
    >
      {onSelectedChange && (
        <label className={cn("shrink-0 items-center justify-center sm:flex", mobileSelecting ? "flex min-h-11 min-w-11" : "hidden")}>
          <input
            type="checkbox"
            checked={selected}
            onChange={(event) => onSelectedChange(file, event.target.checked)}
            aria-label={`选择 ${file.originalName}`}
            className={cn("size-4 accent-[var(--color-accent)]", !selected && !mobileSelecting && "row-control")}
          />
        </label>
      )}

      {/* 文件名是打开详情的按钮；项目名独立成链接，避免按钮嵌套链接，
          同时让「所属项目」在列表上下文一次点击直达（R-3.3 / R-3.5）。 */}
      <span className={cn("flex size-5 shrink-0 items-center justify-center opacity-65 sm:size-7", mobileSelecting && "max-sm:hidden")} aria-hidden>
        <FileKindIcon mimeType={file.mimeType} originalName={file.originalName} size={16} />
      </span>

      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onPreview(file)}
          title={file.originalName}
          className="block w-full [overflow-wrap:anywhere] sm:truncate rounded-[var(--radius-sm)] text-left text-sm font-medium text-[var(--color-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
        >
          <Highlight text={file.originalName} query={query} />
        </button>
        <p className="mt-1 flex min-w-0 items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
          {file.projectId && file.projectName ? (
            <Link
              href={`/projects/${file.projectId}`}
              className="truncate transition-colors hover:text-[var(--color-text-primary)]"
            >
              <Highlight text={file.projectName} query={file.matchKind === "project" ? query : undefined} />
            </Link>
          ) : (
            <span className="truncate">未归属项目</span>
          )}
          {file.category && (
            <>
              <span aria-hidden className="hidden sm:inline">
                ·
              </span>
              <span className="hidden truncate sm:inline">{file.category}</span>
            </>
          )}
          <span aria-hidden className="hidden sm:inline">
            ·
          </span>
          <span className="hidden shrink-0 tabular-nums sm:inline">
            {formatSize(file.size)}
          </span>
        </p>
        <p className="mt-0.5 text-[11px] tabular-nums text-[var(--color-text-tertiary)] sm:hidden">
          {formatSize(file.size)} · {formatUpdated(file.updatedAt)}
        </p>
        {retryError && <p role="alert" className="mt-1 text-xs text-[var(--color-error)]">{retryError}</p>}
        {!retryError && failed && !retrying && (
          <p className="mt-1 text-xs leading-relaxed text-[var(--color-error)] [overflow-wrap:anywhere]">
            {file.status === "failed" && <><span>解析失败</span> · </>}{file.parseError || "请核对原件后重试"}
          </p>
        )}
        {snippet && (
          <p className="mt-0.5 line-clamp-1 text-xs text-[var(--color-text-tertiary)]">
            {snippet}
          </p>
        )}
      </div>

      {file.status === "paused" && file.projectId ? (
        <Link className="inline-flex min-h-11 min-w-11 shrink-0 flex-col items-center justify-center rounded-md px-1 text-xs leading-5 sm:flex-row sm:gap-2 text-[var(--color-accent)] hover:bg-[var(--color-project-surface-hover)]"
          href={`/projects/${file.projectId}?imports=1`} aria-label={`已暂停，返回项目继续导入 ${file.originalName}`}>
          <span className="text-[var(--color-text-secondary)]">已暂停</span><span>继续</span>
        </Link>
      ) : failed ? (
        <Button variant="ghost" size="sm" className="min-h-11 shrink-0 text-xs text-[var(--color-accent)]"
          aria-label={`重试 ${file.originalName}`} disabled={retrying} onClick={() => onReparse(file)}>{retrying ? "重试中" : "重试"}</Button>
      ) : <span
        className={cn(
          "shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-5",
          STATUS_TONE_CLASS[status.tone]
        )}
        title={status.hint}
      >
        {status.label}
      </span>}

      <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums text-[var(--color-text-tertiary)] sm:block">
        {formatUpdated(file.updatedAt)}
      </span>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${file.originalName} 的更多操作`}
            className="size-11 shrink-0 text-[var(--color-text-tertiary)] sm:size-8 row-control transition-opacity"
          >
            <MoreHoriz width={16} height={16} strokeWidth={1.8} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={() => onPreview(file)}>
            <Eye width={15} height={15} strokeWidth={1.8} />
            查看
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={`/api/files/${file.id}/content?download=1`} download>
              <Download width={15} height={15} strokeWidth={1.8} />
              下载原件
            </a>
          </DropdownMenuItem>
          {file.projectId && (
            <DropdownMenuItem asChild>
              <Link href={`/projects/${file.projectId}`}>
                <Folder width={15} height={15} strokeWidth={1.8} />
                进入所属项目
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={retrying || file.status === "stored" || file.status === "parsing" || file.status === "paused"} onSelect={() => onReparse(file)}>
            <Refresh width={15} height={15} strokeWidth={1.8} />
            重新解析
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => onDelete(file)}
            className="text-[var(--color-error)] focus:text-[var(--color-error)]"
          >
            <Trash width={15} height={15} strokeWidth={1.8} />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
