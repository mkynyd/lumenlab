"use client";

import { FilterDisclosure } from "@/components/ui/filter-disclosure";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CloudUpload, Page, Search, Filter } from "iconoir-react";
import { libraryHref } from "@/lib/files/library-navigation";
import { Button } from "@/components/ui/button";
import { FileUploadDialog } from "@/components/files/file-upload-dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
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
  Select,
  FilterSelectContent,
  SelectItem,
  FilterSelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FileLibraryRow } from "@/components/files/file-library-row";
import { FILE_CATEGORIES } from "@/lib/file-categories";
import {
  fileLibrarySearchKey,
  useDeleteLibraryFile,
  useFileLibrary,
  useReparseLibraryFile,
  type FileLibraryFilters,
} from "@/lib/hooks/use-file-library";
import { useProjects } from "@/lib/hooks/use-projects";
import { errorMessage } from "@/lib/api/client";
import type {
  FileLibraryItem,
  FileLibraryMimeGroup,
  FileLibrarySort,
  FileLibraryStatus,
} from "@/lib/api/types";

const MIME_GROUP_LABELS: Record<FileLibraryMimeGroup, string> = {
  document: "文档",
  image: "图片",
  video: "视频",
  text: "文本",
  data: "数据",
  code: "代码",
};

const STATUS_LABELS: Record<FileLibraryStatus, string> = {
  stored: "仅原件",
  partial: "部分可读",
  paused: "已暂停",
  parsing: "解析中",
  parsed: "已解析",
  warning: "有警告",
  "index-incomplete": "索引不完整",
  failed: "解析失败",
};

const SORT_LABELS: Record<FileLibrarySort, string> = {
  relevance: "相关度",
  recent: "最近更新",
  name: "文件名",
};

const SEARCH_DEBOUNCE_MS = 200;
const ALL = "__all__";
const EMPTY_SELECTION: ReadonlySet<string> = new Set<string>();

function isMimeGroup(value: string | null): value is FileLibraryMimeGroup {
  return value !== null && value in MIME_GROUP_LABELS;
}

function isStatus(value: string | null): value is FileLibraryStatus {
  return value !== null && value in STATUS_LABELS;
}

function isSort(value: string | null): value is FileLibrarySort {
  return value !== null && value in SORT_LABELS;
}

export function FileLibraryView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const scrollArea = useRef<HTMLDivElement>(null);

  const urlQuery = searchParams.get("q") ?? "";
  const projectId = searchParams.get("projectId") ?? undefined;
  const category = searchParams.get("category") ?? undefined;
  const mimeGroupParam = searchParams.get("mimeGroup");
  const statusParam = searchParams.get("status");
  const sortParam = searchParams.get("sort");
  const mimeGroup = isMimeGroup(mimeGroupParam) ? mimeGroupParam : undefined;
  const status = isStatus(statusParam) ? statusParam : undefined;
  const explicitSort = isSort(sortParam) ? sortParam : undefined;
  // 没手动选过排序时：有关键词按相关度，否则按最近更新。
  const effectiveSort: FileLibrarySort =
    explicitSort ?? (urlQuery.trim() ? "relevance" : "recent");

  const [searchInput, setSearchInput] = useState(urlQuery);
  const [deleteTarget, setDeleteTarget] = useState<FileLibraryItem | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // URL 是筛选的真源：返回键或外部跳转会同步回输入框。这是「外部值变了就调整
  // state」的场景，放在渲染期比较即可，不必用 effect 多跑一轮级联渲染。
  const [syncedUrlQuery, setSyncedUrlQuery] = useState(urlQuery);
  if (syncedUrlQuery !== urlQuery) {
    setSyncedUrlQuery(urlQuery);
    setSearchInput(urlQuery);
  }

  const [mobileSelectionKey, setMobileSelectionKey] = useState<string | null>(null);

  const updateParams = useCallback(
    (patch: Record<string, string | undefined>) => {
      setMobileSelectionKey(null);
      const params = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) params.set(key, value);
        else params.delete(key);
      }
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  useEffect(() => {
    if (searchInput === urlQuery) return;
    const timer = setTimeout(() => {
      updateParams({ q: searchInput.trim() || undefined });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, urlQuery, updateParams]);

  const filters = useMemo<FileLibraryFilters>(
    () => ({
      q: urlQuery || undefined,
      projectId,
      category,
      mimeGroup,
      status,
      sort: effectiveSort,
    }),
    [urlQuery, projectId, category, mimeGroup, status, effectiveSort]
  );

  const query = useFileLibrary(filters);
  const files = useMemo(
    () => query.data?.pages.flatMap((page) => page.files) ?? [],
    [query.data]
  );
  const restoreOffset = Number(searchParams.get("offset"));
  useEffect(() => {
    const container = scrollArea.current;
    if (!container || !query.data || !Number.isSafeInteger(restoreOffset) || restoreOffset <= 0) return;
    container.scrollTop = restoreOffset;
    router.replace(libraryHref(new URLSearchParams(searchParams)), { scroll: false });
  }, [query.data, restoreOffset, router, searchParams]);

  const projectsQuery = useProjects();
  const deleteMutation = useDeleteLibraryFile();
  const reparseMutation = useReparseLibraryFile();

  // 选择与筛选条件绑定：条件一变旧集合自动作废，避免批量删除连带删掉屏幕上
  // 已经看不到的文件，同时不需要在 effect 里清空 state。
  const filterKey = fileLibrarySearchKey(filters);
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({
    key: filterKey,
    ids: new Set<string>(),
  });
  const mobileSelecting = mobileSelectionKey === filterKey;
  const selectedIds =
    selection.key === filterKey ? selection.ids : EMPTY_SELECTION;

  function toggleSelected(file: FileLibraryItem, selected: boolean) {
    setSelection((current) => {
      const ids = new Set(
        current.key === filterKey ? current.ids : EMPTY_SELECTION
      );
      if (selected) ids.add(file.id);
      else ids.delete(file.id);
      return { key: filterKey, ids };
    });
  }

  const hasActiveFilters = Boolean(
    urlQuery || projectId || category || mimeGroup || status || explicitSort
  );

  function clearFilters() {
    setMobileSelectionKey(null);
    setSearchInput("");
    router.replace(pathname, { scroll: false });
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    await deleteMutation.mutateAsync(deleteTarget.id).catch(() => {});
    setDeleteTarget(null);
  }

  /**
   * 批量导出走同源 POST，拿到 zip 后用 blob 下载：不把文件 id 拼进 GET URL，
   * 也避免批量选择多时超出 URL 长度。
   */
  async function exportSelected() {
    if (selectedIds.size === 0 || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const response = await fetch("/api/files/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileIds: [...selectedIds] }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(errorMessage(payload, "导出失败，请稍后重试"));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "资料导出.zip";
      link.click();
      URL.revokeObjectURL(url);
    } catch (exportFailure) {
      setExportError(
        exportFailure instanceof Error ? exportFailure.message : "导出失败，请稍后重试"
      );
    } finally {
      setExporting(false);
    }
  }

  async function confirmBatchDelete() {
    const ids = [...selectedIds];
    setBatchDeleteOpen(false);
    for (const id of ids) {
      await deleteMutation.mutateAsync(id).catch(() => {});
    }
    setSelection({ key: filterKey, ids: new Set<string>() });
  }

  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilterCount = [projectId, category, mimeGroup, status].filter(
    Boolean
  ).length;

  /**
   * 筛选控件在桌面横向排列、在移动端收进底部抽屉，两处共用同一份 JSX，
   * 只把宽度策略交给调用方，避免出现两套筛选逻辑。
   */
  function projectFilter(triggerClassName: string) {
    return (
        <Select
          value={projectId ?? ALL}
          onValueChange={(value) =>
            updateParams({ projectId: value === ALL ? undefined : value })
          }
        >
          <FilterSelectTrigger className={triggerClassName} aria-label="按项目筛选">
            <SelectValue placeholder="全部项目" />
          </FilterSelectTrigger>
          <FilterSelectContent className="w-80">
            <SelectItem value={ALL}>全部项目</SelectItem>
            {(projectsQuery.data ?? []).map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>
    );
  }
  function renderFilterSelects(triggerClassName: string, inlineSort = false) {
    return (
      <>

        <Select
          value={category ?? ALL}
          onValueChange={(value) =>
            updateParams({ category: value === ALL ? undefined : value })
          }
        >
          <FilterSelectTrigger className={triggerClassName} aria-label="按分类筛选">
            <SelectValue placeholder="全部分类" />
          </FilterSelectTrigger>
          <FilterSelectContent>
            <SelectItem value={ALL}>全部分类</SelectItem>
            {FILE_CATEGORIES.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        <Select
          value={mimeGroup ?? ALL}
          onValueChange={(value) =>
            updateParams({ mimeGroup: value === ALL ? undefined : value })
          }
        >
          <FilterSelectTrigger className={triggerClassName} aria-label="按类型筛选">
            <SelectValue placeholder="全部类型" />
          </FilterSelectTrigger>
          <FilterSelectContent>
            <SelectItem value={ALL}>全部类型</SelectItem>
            {Object.entries(MIME_GROUP_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        <Select
          value={status ?? ALL}
          onValueChange={(value) =>
            updateParams({ status: value === ALL ? undefined : value })
          }
        >
          <FilterSelectTrigger className={triggerClassName} aria-label="按状态筛选">
            <SelectValue placeholder="全部状态" />
          </FilterSelectTrigger>
          <FilterSelectContent>
            <SelectItem value={ALL}>全部状态</SelectItem>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </FilterSelectContent>
        </Select>

        {inlineSort ? <fieldset>
          <legend className="mb-1 text-sm">排序方式</legend>
          <div className="flex flex-wrap gap-1">
            {Object.entries({ relevance: "相关度", recent: "最近更新", name: "文件名" }).map(([value, label]) =>
              <button key={value} disabled={value === "relevance" && !urlQuery.trim()} aria-pressed={effectiveSort === value} onClick={() => updateParams({ sort: value })} className="min-h-11 rounded-lg px-3 text-sm aria-pressed:bg-[var(--color-interaction-selected)] disabled:opacity-50">{label}</button>
            )}
          </div>
        </fieldset> : <Select
          value={effectiveSort}
          onValueChange={(value) => updateParams({ sort: value })}
        >
          <FilterSelectTrigger className={triggerClassName} aria-label="排序方式">
            <SelectValue />
          </FilterSelectTrigger>
          <FilterSelectContent>
            <SelectItem value="relevance" disabled={!urlQuery.trim()}>
              相关度
            </SelectItem>
            <SelectItem value="recent">最近更新</SelectItem>
            <SelectItem value="name">文件名</SelectItem>
          </FilterSelectContent>
        </Select>}
      </>
    );
  }

  const filterSelectClass =
    "w-fit max-w-52";

  return (
    <div ref={scrollArea} className="h-full overflow-y-auto bg-[var(--color-bg)]">
      <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6 sm:py-10">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
              资料
            </h1>
          </div>
          <FileUploadDialog
            key={projectId ?? "all"}
            defaultProjectId={projectId}
            trigger={
              <Button
                variant="primary"
                size="sm"
                className="bg-[var(--color-project-action)] text-[var(--color-project-action-contrast)] hover:bg-[var(--color-project-action-hover)] focus-visible:bg-[var(--color-project-action-hover)]"
              >
                <CloudUpload width={16} height={16} strokeWidth={2} />
                上传
              </Button>
            }
          />
        </div>

        {exportError && (
          <p role="alert" className="mb-3 text-xs text-[var(--color-error)]">
            {exportError}
          </p>
        )}

        <div className="mb-3 flex items-center gap-2 rounded-[10px] focus-within:outline-2 focus-within:outline-[var(--color-accent)] bg-[var(--color-project-control)] px-3 py-2">
          <Search
            width={16}
            height={16}
            strokeWidth={1.8}
            className="shrink-0 text-[var(--color-text-tertiary)]"
          />
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            type="search"
            placeholder="搜索文件名、项目或解析内容"
            aria-label="搜索资料"
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-tertiary)]"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              className="shrink-0 text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            >
              清除
            </button>
          )}
        </div>

        {(category || mimeGroup || status || explicitSort) && <p className="mb-2 text-sm text-[var(--color-text-secondary)]">{[category, mimeGroup && MIME_GROUP_LABELS[mimeGroup], status && STATUS_LABELS[status], explicitSort && { recent: "最近更新", relevance: "相关度", name: "文件名" }[explicitSort]].filter(Boolean).join(" · ")}</p>}

        {/* 桌面：筛选横向排列 */}
        <div className="mb-4 hidden flex-wrap items-center gap-2 sm:flex">
          {projectFilter(filterSelectClass)}
          <FilterDisclosure expanded={filtersOpen} onToggle={() => setFiltersOpen(!filtersOpen)} />
          {filtersOpen && renderFilterSelects(filterSelectClass)}
          {hasActiveFilters && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="h-8 rounded-full text-xs text-[var(--color-text-secondary)]"
            >
              清除筛选
            </Button>
          )}

          <span className="flex-1" />

          {selectedIds.size > 0 && (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={exporting}
                onClick={() => void exportSelected()}
                className="h-8 rounded-full text-xs text-[var(--color-text-secondary)]"
              >
                {exporting ? "导出中…" : `导出解析内容 ${selectedIds.size} 项`}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setBatchDeleteOpen(true)}
                className="h-8 rounded-full text-xs text-[var(--color-error)]"
              >
                删除所选 {selectedIds.size} 项
              </Button>
            </>
          )}
        </div>

        {/* 移动端：筛选收进底部抽屉，列表只保留必要信息 */}
        <div className="mb-4 flex flex-wrap items-center gap-2 sm:hidden">
          {!mobileSelecting && (
            <>
              {projectFilter("max-w-[45%]")}
              <Sheet>
                <SheetTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1.5 rounded-full bg-[var(--color-project-control)] px-3 text-xs text-[var(--color-text-secondary)]"
                  >
                    <Filter width={15} height={15} strokeWidth={1.8} />
                    筛选{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
                  </Button>
                </SheetTrigger>
                <SheetContent side="bottom" className="rounded-t-[var(--radius-lg)]">
                  <SheetHeader>
                    <SheetTitle>筛选资料</SheetTitle>
                  </SheetHeader>
                  <div className="flex flex-col gap-3 px-4 pb-6 pt-2">
                    {renderFilterSelects(
                      "w-full", true
                    )}
                  </div>
                </SheetContent>
              </Sheet>

              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearFilters}
                  className="h-8 rounded-full text-xs text-[var(--color-text-secondary)]"
                >
                  清除
                </Button>
              )}

            </>
          )}
          {mobileSelecting ? (
            <>
              <span role="status" className="mr-auto text-sm">已选 {selectedIds.size} 项</span>
              <Button variant="secondary" size="sm" disabled={!selectedIds.size || exporting} onClick={() => void exportSelected()}>
                {exporting ? "导出中…" : "导出"}
              </Button>
              <Button variant="danger" size="sm" disabled={!selectedIds.size} onClick={() => setBatchDeleteOpen(true)}>删除</Button>
              <Button variant="ghost" size="sm" onClick={() => {
                setSelection({ key: filterKey, ids: new Set() });
                setMobileSelectionKey(null);
              }}>取消</Button>
            </>
          ) : files.length > 0 && (
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setMobileSelectionKey(filterKey)}>选择</Button>
          )}
        </div>

        <p aria-live="polite" className="sr-only">
          {query.isLoading
            ? "正在加载资料"
            : `共 ${files.length} 个${hasActiveFilters ? "匹配" : ""}结果`}
        </p>

        {query.isLoading ? (
          <div className="space-y-1" aria-hidden>
            {[1, 2, 3, 4].map((index) => (
              <div
                key={index}
                className="h-14 animate-pulse rounded-[var(--radius-md)] bg-[var(--color-project-control)]"
              />
            ))}
          </div>
        ) : query.isError ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <h2 className="mb-1 text-base font-medium text-[var(--color-text-primary)]">
              资料加载失败
            </h2>
            <p className="mb-5 text-sm text-[var(--color-text-tertiary)]">
              网络或服务暂时不可用，稍后再试。
            </p>
            <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
              重试
            </Button>
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Page
              width={26}
              height={26}
              strokeWidth={1.5}
              className="mb-4 text-[var(--color-text-tertiary)]"
            />
            <h2 className="mb-1 text-base font-medium text-[var(--color-text-primary)]">
              {hasActiveFilters ? "没有匹配的资料" : "还没有上传任何资料"}
            </h2>
            <p className="mb-5 text-sm text-[var(--color-text-tertiary)]">
              {hasActiveFilters
                ? "换个关键词，或清除筛选条件重新查看。"
                : "在任意项目里上传资料后，都会汇总到这里。"}
            </p>
            {hasActiveFilters && (
              <Button variant="secondary" size="sm" onClick={clearFilters}>
                清除筛选
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-0.5" role="list">
              {files.map((file) => (
                <FileLibraryRow
                  key={file.id}
                  file={file}
                  query={urlQuery || undefined}
                  mobileSelecting={mobileSelecting}
                  selected={selectedIds.has(file.id)}
                  onSelectedChange={toggleSelected}
                  onPreview={(target) => {
                    const filters = new URLSearchParams(searchParams);
                    filters.set("q", searchInput.trim());
                    const context = libraryHref(filters, Math.round(scrollArea.current?.scrollTop ?? 0));
                    router.push(`/files/${target.id}${context.slice("/files".length)}`);
                  }}
                  retrying={reparseMutation.variables === file.id && reparseMutation.isPending}
                  retryError={reparseMutation.variables === file.id && reparseMutation.isError ? "重试结果未确认，请刷新后核对" : undefined}
                  onReparse={(target) => reparseMutation.mutate(target.id)}
                  onDelete={setDeleteTarget}
                />
              ))}
            </div>

            {query.hasNextPage && (
              <div className="mt-4 flex justify-center">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  {query.isFetchingNextPage ? "加载中…" : "加载更多"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这份资料？</AlertDialogTitle>
            <AlertDialogDescription>
              「{deleteTarget?.originalName}」的原件、解析内容与检索分块都会被移除，无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDelete()}>
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={batchDeleteOpen} onOpenChange={setBatchDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              删除所选的 {selectedIds.size} 份资料？
            </AlertDialogTitle>
            <AlertDialogDescription>
              原件、解析内容与检索分块都会被移除，无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void confirmBatchDelete()}
              variant="destructive"
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
