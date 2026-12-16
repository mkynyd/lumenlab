import { ACCEPT_ATTRIBUTE } from "@/lib/files/allowed-extensions";
import type { FailedTransfer } from "@/lib/hooks/use-project-files";

export function UploadProgress({ percent }: { percent: number | null }) {
  const label = percent === 100 ? "正在保存" : percent === null ? "正在上传" : `已上传 ${percent}%`;
  return (
    <span role="status" className="flex w-full max-w-64 flex-col items-center gap-2 text-sm tabular-nums">
      {label}
      {percent !== null && percent < 100 && (
        <progress aria-label="上传进度" value={percent} max={100} className="h-1 w-full appearance-none overflow-hidden rounded-full bg-[var(--color-project-control)] [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-[var(--color-accent)] [&::-moz-progress-bar]:bg-[var(--color-accent)]" />
      )}
    </span>
  );
}

export function TransferFailures({ failed, busy, onRetry }: {
  failed: FailedTransfer[]; busy: boolean; onRetry: (item: FailedTransfer, replacement?: File) => void;
}) {
  if (!failed.length) return null;
  return (
    <ul aria-label="上传未完成" aria-live="polite" className="max-h-48 space-y-2 overflow-y-auto">
      {failed.map((item, index) => (
        <li key={index} className="flex items-start gap-3">
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p className="text-[13px] text-[var(--color-text-primary)]">{item.files.length === 1
              ? item.files[0].name : `${item.files[0].name} 等 ${item.files.length} 份文件`}</p>
            <p className="mt-1 text-xs text-[var(--color-error)]">{item.error}</p>
          </div>
          {item.reselect ? (
            <label className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-xs font-medium text-[var(--color-accent)] focus-within:bg-[var(--color-accent-soft)]">
              重选
              <input type="file" disabled={busy} accept={ACCEPT_ATTRIBUTE} className="sr-only"
                aria-label={`重选 ${item.files[0].name}`}
                onChange={event => {
                  const next = event.target.files?.[0];
                  event.target.value = "";
                  if (next) onRetry(item, next);
                }} />
            </label>
          ) : (
          <button type="button" disabled={busy} aria-label={`重试上传 ${item.files[0].name}${item.files.length === 1 ? "" : " 等整批文件"}`}
            onClick={() => onRetry(item)}
            className="min-h-11 min-w-11 shrink-0 rounded-md text-xs font-medium text-[var(--color-accent)] hover:bg-[var(--color-project-surface-hover)] focus-visible:bg-[var(--color-accent-soft)] disabled:opacity-60">
            {item.files.length === 1 ? "重试" : "重试整批"}
          </button>
          )}
        </li>
      ))}
    </ul>
  );
}
