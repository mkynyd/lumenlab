"use client";

import { useState } from "react";
import { FileKindIcon } from "@/components/files/file-kind-icon";
import { cn } from "@/lib/utils";
import {
  CubeScan,
  Download,
  Eye,
  NavArrowRight,
  Trash,
} from "iconoir-react";
import { FILE_CATEGORIES } from "@/lib/file-categories";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { ProjectFile } from "@/lib/api/types";
import { importFileLabel, pageProgress } from "@/lib/files/import-status";
import { ImportControls } from "./import-controls";

export type { ProjectFile } from "@/lib/api/types";

function fileInfo(file: ProjectFile) {
  const bytes = file.size;
  const size = bytes < 1024 ? `${bytes} B`
    : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  const date = new Date(file.createdAt);
  if (!Number.isFinite(date.getTime())) return size;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${size} · ${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function Filename({ name }: { name: string }) {
  const split = name.lastIndexOf(".");
  return (
    <span className="block text-[13px] font-medium leading-[1.4] [overflow-wrap:anywhere]" title={name}>
      {split > 0 ? <>{name.slice(0, split)}<span className="whitespace-nowrap">{name.slice(split)}</span></> : name}
    </span>
  );
}

export interface FileSelectionIntent {
  range: boolean;
  additive: boolean;
  index: number;
}

interface FileListProps {
  projectId?: string;
  files: ProjectFile[];
  selectedIds: Set<string>;
  onToggle: (id: string, intent: FileSelectionIntent) => void;
  onFileAction?: (action: "delete" | "reparse" | "download" | "preview", file: ProjectFile) => void;
  defaultGroupsCollapsed?: boolean;
  searchQuery?: string;
  onClearSearch?: () => void;
  className?: string;
}

export function middleEllipsis(value: string, maxCharacters = 18) {
  const characters = Array.from(value);
  if (characters.length <= maxCharacters) return value;

  const visibleCharacters = Math.max(2, maxCharacters - 1);
  const prefixLength = Math.ceil(visibleCharacters * 0.55);
  const suffixLength = visibleCharacters - prefixLength;
  return `${characters.slice(0, prefixLength).join("")}…${characters
    .slice(-suffixLength)
    .join("")}`;
}

function categoryLabel(file: ProjectFile) {
  if (file.category && (file.categoryConfidence ?? 1) >= 0.7) {
    return file.category;
  }
  return "未分类";
}

function groupedFiles(files: ProjectFile[]) {
  const order = [...FILE_CATEGORIES, "未分类"];
  return order
    .map((category) => ({
      category,
      files: files.filter((file) => categoryLabel(file) === category),
    }))
    .filter((group) => group.files.length > 0);
}

export function FileList({
  projectId,
  files,
  selectedIds,
  onToggle,
  onFileAction,
  defaultGroupsCollapsed = false,
  searchQuery = "",
  onClearSearch,
  className,
}: FileListProps) {
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<ProjectFile | null>(null);

  const indexById = new Map(files.map((file, index) => [file.id, index]));
  const activeIds = new Set(files.flatMap(f => f.importBatchId && (f.status === "parsing" || f.status === "paused") ? [f.importBatchId] : []));
  const batches = new Map<string, ProjectFile[]>();
  for (const file of files) {
    const id = file.importBatchId;
    if (!projectId || !id || !activeIds.has(id)) continue;
    if (!batches.has(id)) batches.set(id, []);
    batches.get(id)!.push(file);
  }
  const filteredFiles = searchQuery.trim()
    ? files.filter((file) =>
        file.originalName.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : files;

  if (files.length === 0) {
    return null;
  }

  if (filteredFiles.length === 0) {
    return (
      <div className={cn("px-2 py-2", className)}>
        <p className="text-xs text-[var(--color-text-tertiary)]">
          没有匹配「{searchQuery.trim()}」的资料
        </p>
        {onClearSearch && (
          <button
            type="button"
            onClick={onClearSearch}
            className="mt-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium text-[var(--color-text-secondary)] transition-colors duration-150 hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:bg-[var(--color-project-surface-hover)] focus-visible:text-[var(--color-text-primary)]"
          >
            清除搜索
          </button>
        )}
      </div>
    );
  }

  function isGroupOpen(category: string) {
    return defaultGroupsCollapsed ? openGroups.has(category) : !openGroups.has(category);
  }

  function setGroupOpen(category: string, open: boolean) {
    setOpenGroups((current) => {
      const next = new Set(current);
      const shouldStore = defaultGroupsCollapsed ? open : !open;
      if (shouldStore) next.add(category);
      else next.delete(category);
      return next;
    });
  }

  function renderFile(file: ProjectFile, index: number) {
    const selected = selectedIds.has(file.id);
    const pages = pageProgress(file);
    const error = file.processingMetadata?.parseError;
    const failed = file.status === "failed" || (file.parseJob?.status === "failed" && !!error);
    const label = importFileLabel(file);
    const incomplete = file.processingMetadata?.embeddingStatus === "missing" || file.processingMetadata?.embeddingStatus === "partial";

    const row = (
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`选择文件 ${file.originalName}`}
        onClick={(event) =>
          onToggle(file.id, {
            range: event.shiftKey,
            additive: event.metaKey || event.ctrlKey,
            index,
          })
        }
        className={cn(
          "flex min-h-11 w-full min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left",
          "transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:bg-[var(--color-project-surface-hover)] focus-visible:text-[var(--color-text-primary)]",
          selected
            ? "bg-[var(--color-project-surface-active)] text-[var(--color-text-primary)] font-semibold"
            : "text-[var(--color-text-secondary)] hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)]"
        )}
      >
        <span className="mt-0.5 shrink-0 opacity-60" aria-hidden>
          <FileKindIcon mimeType={file.mimeType} originalName={file.originalName} size={14} />
        </span>
        <span className="block min-w-0 flex-1">
          <Filename name={file.originalName} />
          <span className="mt-1 block text-[11px] font-normal leading-4 tabular-nums text-[var(--color-text-tertiary)]">
            {fileInfo(file)}
          </span>
          {file.status === "stored" && (
            <span className="mt-1 block text-xs leading-relaxed text-[var(--color-text-secondary)]">
              视频不参与资料检索，可在对话中添加视频附件。
            </span>
          )}
          {failed && (
            <span className="mt-1 block text-xs font-medium leading-relaxed text-[var(--color-error)] [overflow-wrap:anywhere]">
              {typeof error === "string" && error ? error : "解析失败，请重试"}
            </span>
          )}
          {pages?.total && (
            <progress aria-label={`${file.originalName} 解析进度`} max={pages.total} value={pages.current}
              className="mt-1.5 block h-1 w-full appearance-none overflow-hidden rounded-full bg-[var(--color-project-control)] [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-[var(--color-accent)] [&::-moz-progress-bar]:bg-[var(--color-accent)]" />
          )}
        </span>
        {!failed && (
          <span className="shrink-0 text-right text-[11px] font-normal leading-[18px] tabular-nums text-[var(--color-text-secondary)]"
            title={incomplete ? "向量索引不完整，仍可读取已有内容" : undefined}>
            {label}
            {pages && (
              <span className="mt-1 block leading-4">
                <span className="inline-block" style={{ minWidth: `${String(pages.total ?? pages.current).length}ch` }}>{pages.current}</span>
                {pages.total !== null && `/${pages.total}`} 页
              </span>
            )}
          </span>
        )}
      </button>
    );

    return (
      <div key={file.id} className="flex min-w-0 items-start gap-1">
      <ContextMenu>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent className="min-w-32">
          <ContextMenuItem
            className="justify-start text-left"
            onSelect={() => onFileAction?.("preview", file)}
          >
            <Eye strokeWidth={2} />
            查看
          </ContextMenuItem>
          <ContextMenuItem
            className="justify-start text-left"
            onSelect={() => onFileAction?.("download", file)}
          >
            <Download strokeWidth={2} />
            下载原件
          </ContextMenuItem>
          <ContextMenuItem
            className="justify-start text-left"
            disabled={file.status === "stored" || file.status === "paused" || file.status === "parsing"}
            onSelect={() => onFileAction?.("reparse", file)}
          >
            <CubeScan strokeWidth={2} />
            重新解析
          </ContextMenuItem>
          <ContextMenuItem
            variant="destructive"
            className="justify-start text-left"
            onSelect={() => setDeleteTarget(file)}
          >
            <Trash strokeWidth={2} />
            删除
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {failed && onFileAction && (
        <button type="button" aria-label={`重试 ${file.originalName}`}
          onClick={() => onFileAction("reparse", file)}
          className="min-h-11 min-w-11 shrink-0 rounded-md text-xs font-medium text-[var(--color-accent)] hover:bg-[var(--color-project-surface-hover)] focus-visible:bg-[var(--color-accent-soft)] focus-visible:outline-none">
          重试
        </button>
      )}
      </div>
    );
  }

  return (
    <>
      <div className={cn("flex flex-col gap-1", className)}>
        {projectId && Array.from(batches, ([batchId, batch]) => {
          const visible = batch.filter(file => !searchQuery.trim() || file.originalName.toLowerCase().includes(searchQuery.trim().toLowerCase()));
          if (!visible.length) return null;
          return (
            <section key={batchId} aria-label={`导入资料 ${batch[0].originalName}`} className="mb-4 min-w-0 pt-1">
              <ImportControls projectId={projectId} batchId={batchId} files={batch} />
              {visible.map(file => renderFile(file, indexById.get(file.id)!))}
            </section>
          );
        })}
        {groupedFiles(filteredFiles.filter(file => !file.importBatchId || !batches.has(file.importBatchId))).map((group) => {
          const open = isGroupOpen(group.category);
          const fileCount = group.files.length;
          return (
            <Collapsible
              key={group.category}
              open={open}
              onOpenChange={(nextOpen) => setGroupOpen(group.category, nextOpen)}
              className="flex flex-col gap-1"
            >
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  className="flex h-7 w-full items-center justify-between rounded-[var(--radius-sm)] px-2 text-xs font-medium text-[var(--color-text-tertiary)] hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:bg-[var(--color-project-surface-hover)] focus-visible:text-[var(--color-text-primary)]"
                  aria-expanded={open}
                >
                  <span className="inline-flex items-center gap-1">
                    <NavArrowRight
                      width={12}
                      height={12}
                      className={cn(
                        "transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
                        open && "rotate-90"
                      )}
                    />
                    {group.category}
                  </span>
                  <span className="font-mono">{group.files.length}</span>
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="min-h-0 overflow-hidden pt-1">
                  <div className="flex flex-col gap-1">
                    {group.files.map((file, i) => {
                      const delay = open
                        ? `${Math.min(i, 6) * 25}ms`
                        : `${Math.min(fileCount - 1 - i, 6) * 20}ms`;
                      return (
                        <div
                          key={file.id}
                          style={{ transitionDelay: delay }}
                          className={cn(
                            "collapsible-item",
                            open ? "opacity-100" : "opacity-0"
                          )}
                        >
                          {renderFile(file, indexById.get(file.id)!)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除文件</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除「{deleteTarget?.originalName}」吗？文件内容、解析结果和索引记录将无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (deleteTarget) {
                  onFileAction?.("delete", deleteTarget);
                  setDeleteTarget(null);
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
