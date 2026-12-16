"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ResearchComposer, type ResearchComposerOptions } from "@/components/research/research-composer";
import { researchRunStatusLabel } from "@/components/research/status-label";
import { ResearchAttachmentList } from "./research-attachment-list";
import { useResearchLaunch } from "@/lib/hooks/use-research-launch";
import { useResearchWorkspaces } from "@/lib/hooks/use-research";
import type { FileAttachment } from "@/lib/chat/router";

function formatWorkspaceUpdatedAt(updatedAt: string): string {
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ResearchDashboard() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const wantsNew = searchParams.get("new") === "1";
  const workspacesQuery = useResearchWorkspaces();
  const launch = useResearchLaunch();
  const workspaces = workspacesQuery.data ?? [];

  async function send(question: string, attachments: FileAttachment[], options: ResearchComposerOptions): Promise<boolean> {
    const result = await launch.launch({ question, attachments, ...options });
    if (!result) return false;
    router.push(`/research/${result.workspaceId}?run=${result.runId}`);
    return true;
  }

  return (
    <main className="h-full overflow-y-auto bg-[var(--color-bg)]">
      <div className="mx-auto max-w-3xl px-4 pb-12 pt-6 sm:px-8 sm:pt-24">
        <header className="text-center">
          <h1 className="text-3xl font-semibold tracking-[-0.025em] text-[var(--color-text-primary)]">深度研究</h1>
          <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-[var(--color-text-secondary)]">
            研究开始后，关闭页面也会继续运行。
          </p>
        </header>

        <div className="mt-5 sm:mt-10">
          <ResearchComposer onSend={send} showDomainSelect autoFocus={wantsNew} disabled={launch.busy} />

          {launch.phase !== "done" && <ResearchAttachmentList files={launch.attachmentStates} />}

          {launch.phase === "awaiting_attachment_decision" ? (
            <div role="alert" className="mt-4 rounded-[var(--radius-lg)] bg-[var(--color-warning-muted)] px-4 py-3">
              <p className="text-xs leading-5 text-[var(--color-warning)]">附件尚不可用。可以不带文件继续研究，或重试。</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" variant="primary" size="sm" className="min-h-11 px-4" onClick={() => void launch.retry().then((result) => { if (result) router.push(`/research/${result.workspaceId}?run=${result.runId}`); })}>
                  重试
                </Button>
                <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={() => void launch.continueWithoutFiles().then((result) => { if (result) router.push(`/research/${result.workspaceId}?run=${result.runId}`); })}>
                  不带文件继续
                </Button>
              </div>
            </div>
          ) : null}

          {launch.phase === "error" && launch.error ? (
            <div role="alert" className="mt-4 rounded-[var(--radius-lg)] bg-[var(--color-info-muted)] px-4 py-3">
              <p className="text-xs leading-5 text-[var(--color-danger)]">{launch.error}</p>
              <Button type="button" variant="secondary" size="sm" className="mt-3 min-h-11 px-4" onClick={() => void launch.retry().then((result) => { if (result) router.push(`/research/${result.workspaceId}?run=${result.runId}`); })}>
                重试
              </Button>
            </div>
          ) : null}

          {launch.notice ? <p role="status" className="mt-3 px-2 text-xs text-[var(--color-text-tertiary)]">{launch.notice}</p> : null}
        </div>

        <section id="history" aria-label="研究历史" className="mt-7 sm:mt-12">
          <h2 className="px-1 text-xs font-medium text-[var(--color-text-tertiary)]">研究历史</h2>
          {workspacesQuery.isPending ? (
            <p className="mt-4 px-1 text-sm text-[var(--color-text-tertiary)]">正在加载研究工作区…</p>
          ) : workspaces.length === 0 ? (
            <p className="mt-4 px-1 text-sm leading-6 text-[var(--color-text-tertiary)]">
              还没有研究记录。提交问题后，系统会制定计划、检索资料并生成带引用的报告。
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2" role="list">
              {workspaces.map((workspace) => (
                <Link key={workspace.id} href={`/research/${workspace.id}`} className="min-w-0 rounded-lg px-2 py-2.5 sm:px-3 sm:py-3 transition-colors hover:bg-[var(--color-surface-hover)]" role="listitem">
                  <h3 className="line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere] text-[var(--color-text-primary)]">{workspace.name}</h3>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--color-text-tertiary)]">
                    <span>{workspace._count.runs} 次运行</span>
                    <span>{workspace.runs[0]?.deliveryLabel ?? researchRunStatusLabel(workspace.runs[0]?.status)}</span>
                    <span className="ml-auto">{formatWorkspaceUpdatedAt(workspace.updatedAt)}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
