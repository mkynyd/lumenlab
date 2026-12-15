"use client";

import { ArrowDown, ArrowUp } from "lucide-react";

import { parseLumenFlow, type LumenFlowTone } from "@/lib/lumenflow";

interface SalvagedFlow {
  title?: string;
  nodes: Array<{ id: string; label: string; tone: LumenFlowTone }>;
  returnFlow?: { label: string; text: string };
}

export function LumenFlowDiagram({ code, isStreaming = false, embedded = false }: {
  code: string;
  isStreaming?: boolean;
  embedded?: boolean;
}) {
  const parsed = parseLumenFlow(code);
  const diagram = parsed.ok ? parsed.diagram
    : /节点文字不能为空|returnFlow 需要长度受限/.test(parsed.error) ? salvageFlow(code) : null;

  if (!diagram && !parsed.ok) {
    return (
      <div data-render-state="failed" className={embedded ? "min-w-0" : "my-4 rounded-[var(--radius-lg)] bg-[var(--color-surface)] p-3"}>
        {embedded
          ? <p className="text-sm text-muted-foreground">暂时无法显示流程图</p>
          : <>
            <p className="mb-2 text-xs font-medium text-[var(--color-warning)]">LumenFlow 格式无效：{parsed.error}</p>
            <pre className="overflow-x-auto text-xs leading-6 text-[var(--color-text-secondary)]"><code>{code}</code></pre>
          </>}
      </div>
    );
  }
  if (!diagram) return null;

  return (
    <figure data-render-state={isStreaming ? "pending" : "ready"} className={embedded
      ? "min-w-0 space-y-3"
      : "my-5 rounded-[var(--radius-xl)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card)]"}>
      {diagram.title && <figcaption className={embedded ? "text-base font-semibold" : "mb-3 text-sm font-semibold"}>{diagram.title}</figcaption>}
      {!parsed.ok && !embedded && <p className="mb-3 text-xs text-[var(--color-text-tertiary)]">
        图表文字超出长度限制，以下按节点顺序展示；正文保留完整说明。
      </p>}
      <div className="flex flex-col items-center gap-1">
        {diagram.nodes.map((node, index) => (
          <div key={node.id} className="flex w-full flex-col items-center gap-1">
            <div className={`w-full max-w-sm rounded-lg px-3 py-2.5 text-center text-sm leading-snug font-semibold [overflow-wrap:anywhere]
              ${embedded
                ? node.tone === "primary" ? "bg-[var(--color-accent-soft)]" : "bg-[var(--color-panel-muted)]"
                : node.tone === "primary" ? "bg-[var(--color-accent)] text-[var(--color-accent-contrast)] shadow-[var(--shadow-panel)]" : "bg-[var(--color-panel)] shadow-[var(--shadow-panel)]"}`}>
              {node.label}
            </div>
            {index < diagram.nodes.length - 1 && (
              <ArrowDown aria-hidden="true" className={`size-4 ${embedded ? "text-muted-foreground" : "text-[var(--color-brand)]"}`} />
            )}
          </div>
        ))}
      </div>
      {diagram.returnFlow && (
        <div className="mt-3 flex items-start gap-2 text-sm text-muted-foreground">
          <ArrowUp aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0 break-words"><strong className="text-foreground">{diagram.returnFlow.label}</strong> {diagram.returnFlow.text}</p>
        </div>
      )}
    </figure>
  );
}

/**
 * Keep an otherwise valid flow readable when only a label overruns the
 * grammar limit. The strict parser remains the source of truth for export.
 */
function salvageFlow(code: string): SalvagedFlow | null {
  let raw: unknown;
  try {
    raw = JSON.parse(code);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const nodes = Array.isArray(value.nodes)
    ? value.nodes.flatMap((node) => {
        if (!node || typeof node !== "object" || Array.isArray(node)) return [];
        const record = node as Record<string, unknown>;
        const id = typeof record.id === "string" ? record.id.trim() : "";
        const label = typeof record.label === "string" ? record.label.trim() : "";
        if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(id) || !label) return [];
        return [{
          id,
          label,
          tone: record.tone === "primary" ? "primary" as const : "default" as const,
        }];
      })
    : [];
  if (nodes.length === 0 || nodes.length > 12) return null;

  const title = typeof value.title === "string" ? value.title.trim() || undefined : undefined;
  const rawReturnFlow = value.returnFlow;
  if (!rawReturnFlow || typeof rawReturnFlow !== "object" || Array.isArray(rawReturnFlow)) {
    return { title, nodes };
  }
  const label = typeof (rawReturnFlow as Record<string, unknown>).label === "string"
    ? ((rawReturnFlow as Record<string, unknown>).label as string).trim()
    : "";
  const text = typeof (rawReturnFlow as Record<string, unknown>).text === "string"
    ? ((rawReturnFlow as Record<string, unknown>).text as string).trim()
    : "";
  return { title, nodes, ...(label && text ? { returnFlow: { label, text } } : {}) };
}
