"use client";

import { useState, useRef } from "react";
import { cn } from "@/lib/utils";
import { CloudUpload, WarningTriangle } from "iconoir-react";
import { FILE_CATEGORIES, type FileCategory } from "@/lib/file-categories";
import { useFileTransfers, type FailedTransfer } from "@/lib/hooks/use-project-files";
import { TransferFailures, UploadProgress } from "@/components/files/upload-progress";
import { ACCEPT_ATTRIBUTE, validateUploadBatch } from "@/lib/files/allowed-extensions";
import { Button } from "@/components/ui/button";
import { Stepper } from "@/components/ui/stepper";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface FileUploadProps {
  projectId: string;
  onUploaded: () => void;
  className?: string;
  triggerClassName?: string;
}

const CATEGORY_DESCRIPTIONS: Record<FileCategory, string> = {
  试卷: "考试、测验、习题集等题目材料",
  作业: "需要完成的作业与课后练习",
  课件: "教师上课使用的 PPT 课件、讲义型幻灯",
  讲义: "教材章节、补充阅读、学习笔记",
  实验: "实验指导书、实验报告、实验数据",
  代码: "源码、脚本、代码示例与作业代码",
  政策通知: "政策文件、通知公告、实施意见",
  通用: "不属于以上类别的其他资料",
};

export function FileUpload({
  projectId,
  onUploaded,
  className,
  triggerClassName,
}: FileUploadProps) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [step, setStep] = useState(0);
  const [category, setCategory] = useState<FileCategory | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploads = useFileTransfers(projectId);

  function resetState() {
    uploads.reset();
    setStep(0);
    setCategory(null);
    setError(null);
    setDragging(false);
  }

  function handleOpenChange(next: boolean) {
    if (uploads.isPending) return;
    setOpen(next);
    if (!next) resetState();
  }

  async function uploadFiles(files: File[], kind = category, previous?: FailedTransfer) {
    if (uploads.isPending) return;
    if (!kind) {
      setError("请先选择文件分类");
      setStep(0);
      return;
    }
    const batch = validateUploadBatch(files);
    if (!batch.ok) {
      setError(batch.error);
      return;
    }
    setError(null);
    const result = await uploads.transfer(files, kind, previous);
    if (result?.accepted) onUploaded();
    if (result?.complete) {
      setOpen(false);
      resetState();
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) {
      uploadFiles(files);
    }
    e.target.value = "";
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      uploadFiles(files);
    }
  }

  const uploading = uploads.isPending;

  const steps = [
    {
      id: "category",
      title: "选择分类",
      description: "先告诉 AI 这是哪类资料",
      isValid: category !== null,
      content: (
        <div className="grid grid-cols-2 gap-2 py-2">
          {FILE_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              aria-pressed={category === c}
              className={cn(
                "min-h-14 text-left p-3 rounded-[var(--radius-md)] transition-colors duration-150 focus-visible:outline-none focus-visible:bg-[var(--color-project-surface-active)]",
                category === c
                  ? "bg-[var(--color-accent-muted)]"
                  : "bg-[var(--color-project-control)] hover:bg-[var(--color-project-surface-hover)]"
              )}
            >
              <span
                className={cn(
                  "text-sm",
                  category === c
                    ? "font-semibold text-[var(--color-accent)]"
                    : "font-medium text-[var(--color-text-primary)]"
                )}
              >
                {c}
              </span>
              <p className="mt-0.5 text-xs text-[var(--color-text-tertiary)] line-clamp-2 leading-relaxed">
                {CATEGORY_DESCRIPTIONS[c]}
              </p>
            </button>
          ))}
        </div>
      ),
    },
    {
      id: "files",
      title: "上传文件",
      description: "拖入或选择文件",
      content: (
        <>
          <button
            type="button"
            disabled={uploading}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={cn(
              "flex min-h-40 w-full cursor-pointer flex-col items-center justify-center rounded-[var(--radius-lg)] px-4 py-6 text-center",
              "transition-[background-color] duration-150",
              dragging
                ? "bg-[var(--color-project-surface-active)]"
                : "bg-[var(--color-project-control)] hover:bg-[var(--color-project-surface-hover)]"
            )}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? (
              <UploadProgress percent={uploads.percent} />
            ) : (
              <>
                <CloudUpload
                  width={18}
                  height={18}
                  strokeWidth={1.7}
                  className="mb-2 text-[var(--color-text-tertiary)]"
                />
                <span className="text-sm font-medium text-[var(--color-text-primary)]">
                  点击选择文件，或拖入此区域
                </span>
                <span className="mt-1 text-xs text-[var(--color-text-tertiary)]">
                  PDF、Office、WPS、图片、文本或代码
                </span>
              </>
            )}
          </button>

          {error && (
            <div role="alert" className="flex max-h-32 items-start gap-1 overflow-y-auto text-xs [overflow-wrap:anywhere] text-[var(--color-error)]">
              <WarningTriangle
                width={12}
                height={12}
                strokeWidth={2}
                className="mt-0.5 shrink-0"
              />
              <span className="leading-relaxed">{error}</span>
            </div>
          )}

          {uploads.succeeded > 0 && <p role="status" className="text-sm">已上传 {uploads.succeeded} 份文件</p>}
          <TransferFailures failed={uploads.failed} busy={uploading} onRetry={(item, file) => void uploadFiles(file ? [file] : item.files, item.category, item)} />

          <input
            ref={inputRef}
            type="file"
            className="hidden"
            accept={ACCEPT_ATTRIBUTE}
            multiple
            onChange={handleChange}
          />
        </>
      ),
    },
  ];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <TooltipProvider delayDuration={500}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                size="icon-sm"
                className={cn(
                  "shrink-0 bg-[var(--color-project-control)] text-[var(--color-text-secondary)] hover:bg-[var(--color-project-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-project-surface-hover)]",
                  triggerClassName
                )}
                aria-label="上传资料"
              >
                <CloudUpload strokeWidth={2} />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" className="pointer-events-none">上传资料</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-2rem)] max-w-[min(720px,calc(100vw-2rem))] overflow-y-auto sm:max-w-[720px]",
          className
        )}
      >
        <DialogHeader>
          <DialogTitle>上传资料</DialogTitle>
          <DialogDescription>
            分类{" "}
            <span className="font-medium text-[var(--color-text-primary)]">
              {category || "未选择"}
            </span>
            · 单次最多 50 份，每份 50 MB，总计 300 MB
          </DialogDescription>
        </DialogHeader>
        <Stepper
          steps={steps}
          currentStep={step}
          onStepChange={setStep}
          onComplete={() => inputRef.current?.click()}
          isCompleting={uploading}
          nextLabel={step === 0 ? "下一步：选择文件" : "选择文件"}
          completeLabel="选择文件"
        />
      </DialogContent>
    </Dialog>
  );
}
