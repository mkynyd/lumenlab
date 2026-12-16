import type { TableEvidence } from "@/lib/files/table-citation";
import { cn } from "@/lib/utils";

export function TableExcerpt({ evidence, onJump }: {
  evidence: TableEvidence; onJump: (page: number, focus: boolean) => void;
}) {
  const { cell, headerPage, rows, rowHeader } = evidence;
  const jump = "inline-flex min-h-9 items-center rounded-md px-2 text-xs text-[var(--color-accent)] hover:bg-[var(--color-project-surface-hover)] focus-visible:bg-[var(--color-accent-soft)]";
  return (
    <aside aria-label="表格原文对照" className="min-h-0 max-h-full self-start overflow-auto rounded-lg bg-[var(--color-project-control)] p-2.5 text-sm sm:p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="break-words px-1 font-medium">{cell.header}{cell.unit && `（${cell.unit}）`}</h3>
        <button type="button" className={jump} onClick={() => onJump(headerPage, false)}>查看第 {headerPage} 页表头</button>
      </div>
      <table className="w-full table-fixed text-left text-xs leading-5 tabular-nums sm:text-sm">
        <caption className="sr-only">{cell.header}，表头在第 {headerPage} 页</caption>
        <thead className="text-[var(--color-text-secondary)]">
          <tr>
            <th scope="col" className="w-[38%] break-words px-2 py-1 font-normal">{rowHeader}</th>
            <th scope="col" className="break-words py-1 text-right font-normal">{cell.unit || "数值"}</th>
            <th scope="col" className="w-16 px-2 py-1 text-right font-normal">页码</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const matched = row.page === cell.page && row.label === cell.row && row.value === cell.value;
            return (
              <tr key={row.label} data-cited={matched || undefined}
                className={cn(matched && "bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]")}>
                <th scope="row" className="break-words rounded-l-md px-2 text-left font-[inherit]">
                  {matched && <span className="sr-only">答案引用行，</span>}{row.label}
                </th>
                <td className="break-words text-right">{row.value}</td>
                <td className="rounded-r-md text-right">
                  <button type="button" className={jump} aria-label={`查看 ${row.label} 所在的第 ${row.page} 页`}
                    onClick={() => onJump(row.page, matched)}>{row.page} 页</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </aside>
  );
}
