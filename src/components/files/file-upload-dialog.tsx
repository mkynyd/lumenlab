"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { TransferFailures, UploadProgress } from "./upload-progress";
import { CloudUpload } from "iconoir-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  FilterSelectContent,
  SelectItem,
  FilterSelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FILE_CATEGORIES, type FileCategory } from "@/lib/file-categories";
import { useFileTransfers, type FailedTransfer } from "@/lib/hooks/use-project-files";
import { useProjects } from "@/lib/hooks/use-projects";
import { ACCEPT_ATTRIBUTE, validateUploadBatch } from "@/lib/files/allowed-extensions";

interface FileUploadDialogProps {
  trigger: React.ReactNode;
  /** 从某个项目进入时预选该项目。 */
  defaultProjectId?: string;
}

/**
 * 资料页的上传入口：项目是文件的归属边界，所以上传必须先指定项目，
 * 分类同样必填（上传接口本身要求，缺一不可）。
 */
export function FileUploadDialog({
  trigger,
  defaultProjectId,
}: FileUploadDialogProps) {
  const projectsQuery = useProjects();
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [category, setCategory] = useState<FileCategory | "">("");
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploads = useFileTransfers(projectId);

  function reset() {
    setFiles([]);
    setError(null);
    uploads.reset();
    if (inputRef.current) inputRef.current.value = "";
  }

  function handleOpenChange(next: boolean) {
    if (uploads.isPending) return;
    setOpen(next);
    if (!next) {
      reset();
      if (!defaultProjectId) setProjectId("");
      setCategory("");
    }
  }

  function handleFiles(next: FileList | null) {
    setError(null);
    const picked = next ? Array.from(next) : [];
    if (picked.length === 0) {
      setFiles([]);
      return;
    }
    // 与服务端共用同一套扩展名/大小规则，避免上传后才失败。
    const batch = validateUploadBatch(picked);
    if (!batch.ok) {
      setError(batch.error);
      setFiles([]);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setFiles(picked);
  }

  const canSubmit = Boolean(projectId && category && files.length > 0);

  async function submit(selection = files, kind = category, previous?: FailedTransfer) {
    if (!projectId || !selection.length || !kind || uploads.isPending) return;
    setError(null);
    const batch = validateUploadBatch(selection);
    if (!batch.ok) {
      setError(batch.error);
      return;
    }
    await uploads.transfer(selection, kind, previous);
    if (selection === files) {
      setFiles([]);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>上传资料</DialogTitle>
          <DialogDescription>
            选择归属项目与分类，上传完成后会自动进入解析队列。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs text-[var(--color-text-secondary)]">
              归属项目
            </label>
            <Select value={projectId} disabled={uploads.isPending || uploads.failed.length > 0}
              onValueChange={value => { uploads.reset(); setProjectId(value); }}>
              <FilterSelectTrigger
                className="w-full"
                aria-label="选择归属项目"
              >
                <SelectValue placeholder="选择一个项目" />
              </FilterSelectTrigger>
              <FilterSelectContent className="w-80 max-w-[calc(100vw-2rem)]">
                {(projectsQuery.data ?? []).map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </FilterSelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-[var(--color-text-secondary)]">
              文件分类
            </label>
            <Select
              disabled={uploads.isPending}
              value={category}
              onValueChange={(value) => setCategory(value as FileCategory)}
            >
              <FilterSelectTrigger
                className="w-full"
                aria-label="选择文件分类"
              >
                <SelectValue placeholder="选择分类" />
              </FilterSelectTrigger>
              <FilterSelectContent>
                {FILE_CATEGORIES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </FilterSelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-project-control)] px-3 py-2 text-xs focus-within:outline-2 focus-within:outline-[var(--color-accent)]">
              <span className="text-[var(--color-text-primary)]">选择文件</span>
              <input ref={inputRef} type="file" aria-label="选择文件" accept={ACCEPT_ATTRIBUTE}
                disabled={uploads.isPending} multiple onChange={(event) => handleFiles(event.target.files)}
                className="sr-only" />
              {files.length > 0 && <span className="text-[var(--color-text-secondary)]">已选择 {files.length} 个文件</span>}
            </label>
            {files.length > 0 && (
              <ul className="max-h-24 space-y-1 overflow-y-auto text-xs leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
                {files.map((file, index) => <li key={index}>{file.name}</li>)}
              </ul>
            )}
          </div>

          {error && (
            <p role="alert" className="text-xs text-[var(--color-error)]">
              {error}
            </p>
          )}

          {uploads.isPending && <UploadProgress percent={uploads.percent} />}
          <TransferFailures failed={uploads.failed} busy={uploads.isPending} onRetry={(item, file) => void submit(file ? [file] : item.files, item.category, item)} />
          {uploads.succeeded > 0 && (
            <p
              role="status"
              className="rounded-[var(--radius-md)] bg-[var(--color-success-muted)] px-3 py-2 text-xs text-[var(--color-success)]"
            >
              已上传 {uploads.succeeded} 份文件
              <Link className="ml-2 underline underline-offset-2" href={`/projects/${projectId}?imports=1`}>查看导入进度</Link>
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              size="sm"
              disabled={uploads.isPending}
              onClick={() => handleOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              size="sm"
              disabled={!canSubmit || uploads.isPending}
              onClick={() => void submit()}
            >
              <CloudUpload width={15} height={15} strokeWidth={1.8} />
              {uploads.isPending ? "上传中…" : "上传"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
