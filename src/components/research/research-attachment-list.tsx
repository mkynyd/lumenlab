import type { ResearchAttachmentState } from "@/lib/hooks/use-research-launch";

const statusLabels = {
  uploading: "上传中…", parsing: "解析中…", done: "可检索", partial: "部分可读", failed: "未就绪",
};

export function ResearchAttachmentList({ files }: { files: ResearchAttachmentState[] }) {
  if (!files.length) return null;
  return (
    <ul aria-label="附件上传状态" className="mt-3 space-y-2 px-2" aria-live="polite">
      {files.map(item => (
        <li key={item.id} className="flex items-start justify-between gap-3 text-xs">
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p className="text-[var(--color-text-secondary)]">{item.name}</p>
            {item.error && <p className="mt-1 text-[var(--color-danger)]">{item.error}</p>}
          </div>
          <span className={item.status === "failed" ? "shrink-0 text-[var(--color-danger)]" : "shrink-0 text-[var(--color-text-tertiary)]"}>
            {statusLabels[item.status]}
          </span>
        </li>
      ))}
    </ul>
  );
}
