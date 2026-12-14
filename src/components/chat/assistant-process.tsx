"use client";

import { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Globe2,
  Loader2,
  X,
} from "lucide-react";
import type {
  AssistantProcessTool,
  AssistantProcessTrace,
} from "@/lib/agent/assistant-process";
import { LoadingIndicator } from "@/components/workbench/loading-indicator";
import { ChatSources } from "./chat-sources";
import { cn } from "@/lib/utils";

interface AssistantProcessProps {
  trace?: AssistantProcessTrace;
  reasoningContent?: string | null;
  isStreaming: boolean;
  hasResponse: boolean;
}

function elapsedLabel(trace?: AssistantProcessTrace) {
  if (!trace?.startedAt) return null;
  const end = trace.completedAt ?? Date.now();
  const seconds = Math.max(1, Math.round((end - trace.startedAt) / 1_000));
  return `${seconds} 秒`;
}

function ToolIcon({ tool }: { tool: AssistantProcessTool }) {
  if (tool.status === "executing") {
    return <Loader2 size={14} className="animate-spin" aria-hidden />;
  }
  if (tool.status === "completed") return <Check size={14} aria-hidden />;
  if (tool.status === "failed") return <X size={14} aria-hidden />;
  return <CircleDashed size={14} aria-hidden />;
}

function ToolRow({ tool }: { tool: AssistantProcessTool }) {
  const isSearch = tool.toolId === "web.search";

  return (
    <div className="assistant-process-tool" data-status={tool.status} data-tool={tool.toolId}>
      <div className="assistant-process-tool-row">
        <span className="assistant-process-tool-icon">
          {isSearch && tool.status !== "completed" && tool.status !== "failed" ? (
            <Globe2 size={14} aria-hidden />
          ) : (
            <ToolIcon tool={tool} />
          )}
        </span>
        <span className={cn("truncate", tool.status === "executing" && "assistant-process-active-label")}>
          {tool.label}
        </span>
        {tool.message && <span className="truncate text-[var(--color-text-tertiary)]">{tool.message}</span>}
        {tool.sources.length > 0 && (
          <div className="ml-auto shrink-0"><ChatSources sources={tool.sources} /></div>
        )}
      </div>
      {tool.error && <p className="assistant-process-error">{tool.error}</p>}
    </div>
  );
}

export function AssistantProcess({
  trace,
  reasoningContent,
  isStreaming,
  hasResponse,
}: AssistantProcessProps) {
  const hasReasoning = Boolean(reasoningContent?.trim());
  const needsApproval = trace?.status === "running" && trace.tools.some((tool) => tool.status === "awaiting_approval");
  const running = isStreaming || trace?.status === "running";
  const failed = trace?.status === "failed";
  const cancelled = trace?.status === "cancelled";
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const open = openOverride ?? (needsApproval || (running && !hasResponse));

  const summary = useMemo(() => {
    if (needsApproval) return "正在恢复执行";
    if (running && !hasResponse) return hasReasoning ? "正在思考" : "正在准备";
    if (running) return "正在整理回答";
    const parts = [];
    const elapsed = elapsedLabel(trace);
    if (elapsed) parts.push(`思考 ${elapsed}`);
    if (trace?.tools.length) parts.push(`使用 ${trace.tools.length} 个工具`);
    const label = parts.join(" · ") || "思考过程";
    if (failed) return `${label} · 已中断`;
    if (cancelled) return `${label} · 已取消`;
    return label;
  }, [cancelled, failed, hasReasoning, hasResponse, needsApproval, running, trace]);

  const hasDetails = hasReasoning || Boolean(trace?.plan) || Boolean(trace?.tools.length);

  return (
    <section className="assistant-process" data-state={running ? "running" : trace?.status ?? "completed"}>
      <button
        type="button"
        className="assistant-process-header"
        onClick={() => hasDetails && setOpenOverride(!open)}
        aria-expanded={hasDetails ? open : undefined}
        disabled={!hasDetails}
      >
        {running ? (
          <LoadingIndicator
            size="sm"
            orb={trace?.tools.some((tool) => tool.toolId === "web.search" && tool.status === "executing") ? "searching" : "solving"}
            label={summary}
            className="assistant-process-loading"
          />
        ) : failed || cancelled ? (
          <>
            <X size={14} className="assistant-process-failed" aria-hidden />
            <span>{summary}</span>
          </>
        ) : (
          <>
            <Check size={14} className="assistant-process-done" aria-hidden />
            <span>{summary}</span>
          </>
        )}
        {hasDetails && (
          <span className="ml-auto">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
        )}
      </button>

      {open && <div className="assistant-process-collapsible">
        <div>
          <div className="assistant-process-body">
            {hasReasoning && (
              <div className="assistant-process-reasoning" aria-label="思考过程">
                {reasoningContent}
              </div>
            )}
            {trace?.plan && (
              <ol className="assistant-process-plan" aria-label={trace.plan.title}>
                {trace.plan.steps.map((step) => (
                  <li key={step.id} data-status={step.status}>
                    <span className="assistant-process-plan-icon">
                      {step.status === "completed" ? <Check size={13} /> : step.status === "in_progress" ? <Loader2 size={13} className="animate-spin" /> : step.status === "blocked" ? <X size={13} /> : <CircleDashed size={13} />}
                    </span>
                    <span>{step.title}</span>
                    {step.reason && <span className="text-[var(--color-text-tertiary)]">{step.reason}</span>}
                  </li>
                ))}
              </ol>
            )}
            {trace?.tools.filter((tool) => tool.status !== "awaiting_approval" || trace.status === "running").map((tool) => (
              <ToolRow key={tool.executionId} tool={tool.status === "awaiting_approval"
                ? { ...tool, status: "executing" } : tool} />
            ))}
          </div>
        </div>
      </div>}
    </section>
  );
}
