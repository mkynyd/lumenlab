"use client";

import type { ProjectFile } from "@/lib/api/types";
import { importSummary } from "@/lib/files/import-status";
import { useImportControl } from "@/lib/hooks/use-project-files";
import { Button } from "@/components/ui/button";

export function ImportControls({ projectId, batchId, files }: {
  projectId: string; batchId: string; files: ProjectFile[];
}) {
  const change = useImportControl(projectId);
  const summary = importSummary(files);
  const stopping = summary.stopping || (change.isPending && change.variables.action === "stop");
  const resume = !summary.running && summary.paused > 0;
  const label = stopping ? "正在停止" : change.isPending ? "正在继续"
    : resume ? `继续导入剩余 ${summary.paused} 份` : "停止导入";
  const count = resume || stopping ? `已导入 ${summary.done} 份` : `已完成 ${summary.done}/${summary.total} 份`;
  return (
    <div className="mb-1 px-1">
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
        <span role="status" className="text-xs font-medium tabular-nums text-[var(--color-text-primary)]">
          {count}{summary.failed > 0 && ` · ${summary.failed} 份失败`}
        </span>
        <Button
          type="button"
          variant={resume ? "secondary" : "ghost"}
          size="sm"
          disabled={stopping || change.isPending}
          className="min-h-10 shrink-0 px-2 text-xs tabular-nums text-[var(--color-accent)] md:min-h-8"
          onClick={() => change.mutate({ batchId, action: resume ? "resume" : "stop" })}
        >
          {label}
        </Button>
      </div>
      {change.isError && <p role="alert" className="text-xs text-[var(--color-error)]">
        {change.error.message || "操作未完成，请重试"}
      </p>}
    </div>
  );
}
