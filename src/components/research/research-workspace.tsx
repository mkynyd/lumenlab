"use client";

import { researchDeliveryLabel } from "@/lib/research/delivery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, BrainResearch, Copy, Expand, List, Page, Check } from "iconoir-react";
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
import { Button } from "@/components/ui/button";
import { GenerationProgress } from "@/components/ui/generation-progress";
import { MarkdownContent } from "@/components/markdown/markdown-content";
import { ResearchComposer, type ResearchComposerOptions } from "@/components/research/research-composer";
import { ResearchPlanReviewCard } from "@/components/research/research-plan-review-card";
import { CitationRow } from "@/components/ui/citation-row";
import { ResearchActivityPanel } from "@/components/research/research-activity-panel";
import { researchQuestionStatusFromEvent, researchRunStatusLabel } from "@/components/research/status-label";
import { fetchJson } from "@/lib/api/client";
import { MODEL_CATALOG_ENTRIES } from "@/lib/chat/model-catalog";
import type { FileAttachment } from "@/lib/chat/router";
import { uploadResearchAttachments, type ResearchAttachmentState } from "@/lib/hooks/use-research-launch";
import { useCancelResearchRun, useConfirmResearchPlan, useConfirmResearchScope, useCreateResearchFollowUp, useCreateResearchRun, useResearchRun, useResearchRunAssets, useResearchRunReport, useResearchWorkspace, useReviseResearchPlan, useUpdateResearchWorkspace } from "@/lib/hooks/use-research";
import { buildResearchReportMarkdown, buildResearchBibliography, linkifyResearchEvidenceMarkers } from "@/lib/research/report-citations";
import {
  buildResearchProgressSummary,
  buildResearchSourceViews,
  formatResearchElapsed,
  researchQuestionCompletion,
  type ResearchCitationMap,
} from "@/lib/research/research-view-model";

interface ResearchRunDetail {
  id: string;
  question: string;
  status: string;
  stage?: { key: string; label: string };
  failureReason?: string | null;
  liveTotalTokens?: number | null;
  commanderModel?: string | null;
  degradations?: Array<{ code: string; message: string }>;
  visualEvidence?: { enabled: boolean; observations: number; resources: number };
  agentExecutionId?: string | null;
  agentExecution?: { status: string } | null;
  startedAt?: string | null;
  completedAt?: string | null;
  activePlanVersion?: { plan: ResearchPlan } | null;
  questions: Array<{ id: string; key: string; title: string; question: string; priority: string; status: string; completionCriteria: unknown }>;
  tasks: Array<{ id: string; title: string; status: string; priority: string }>;
  directives: Array<{ id: string; text: string; impact: string; status: string; createdAt: string }>;
  evidence: Array<{ id: string; sourceSnapshotId: string; statement: string; excerpt: string; locator: Record<string, unknown>; evidenceType: string; status: string; tags: string[]; sourceSnapshot?: { id: string; retrievedAt: string; metadata?: unknown; source?: { id: string; title?: string | null; kind?: string; canonicalKey: string; canonicalUrl?: string | null; doi?: string | null; metadata?: unknown } | null } | null }>;
  claims: Array<{ id: string; statement: string; userEdited: boolean; verificationStatus: string; quality?: { label?: string; reason?: string } | null; evidenceRelations: Array<{ relation: string; evidence: { id: string; statement: string; status: string; sourceSnapshotId: string } }> }>;
  sourceRelations?: Array<{ id: string; sourceId: string; targetSourceId: string | null; relation: string }>;
  _count: { sourceSnapshots: number; evidence: number; claims: number };
  budgetSnapshot?: { profile: string; modelCalls: number; searchCalls: number; fetchCalls: number; maxSources: number; maxTokens: number; maxCostCredits: number; maxVerificationRepairs: number } | null;
  metrics?: { modelCalls?: number; searchCalls?: number; fetchCalls?: number; sourceCount?: number; totalTokens?: number; costCredits?: number; verificationRepairs?: number; degradationCount?: number; degradations?: string[] } | null;
  reportSnapshot?: {
    reportDocument: { body?: string; title?: string; evidenceRefs?: string[]; qualityState?: "normal" | "degraded" };
    citationMap?: ResearchCitationMap;
    coverageSummary?: { graph?: Record<string, unknown>; visual?: Record<string, unknown> } | null;
    verificationSummary?: unknown;
    generatedAt: string;
  } | null;
}

interface ResearchBudgetCounters {
  modelCalls?: number;
  searchCalls?: number;
  fetchCalls?: number;
  sourceCount?: number;
  totalTokens?: number;
  costCredits?: number;
  verificationRepairs?: number;
}

interface ResearchPublicEvent {
  runId?: string;
  kind?: string;
  message?: string;
  createdAt?: string;
  publicData?: {
    queries?: string[];
    query?: string;
    counters?: ResearchBudgetCounters;
    provider?: string;
    snapshotId?: string;
    sourceId?: string;
    questionId?: string;
    status?: string;
    reportStage?: "writing" | "auditing";
  };
}

interface ResearchPlan {
  originalRequest?: string;
  objective?: string;
  intentType?: string;
  targetTimeRange?: string | null;
  evidenceTimeRange?: string | null;
  scopeInclusions?: string[];
  scopeExclusions?: string[];
  assumptions?: string[];
  evaluationDimensions?: string[];
  expectedOutput?: string;
  researchGoal: string;
  scope: string;
  timeRange: string | null;
  sourceStrategy: string[];
  completionCriteria: string[];
  expectedOutputs: string[];
  researchIntensity: string;
  domainProfile?: { name: string; sourcePriorities: string[]; evidenceStandards: string[]; citationRules: string[]; outputStructure: string[]; preferredProviders: string[] };
}

const TERMINAL_STATUSES = ["completed", "failed", "cancelled"];
const ResearchReportReader = dynamic(() => import("@/components/research/research-report-reader").then((m) => m.ResearchReportReader));
const ResearchPaperTransferPanel = dynamic(() => import("@/components/research/research-paper-transfer-panel").then((m) => m.ResearchPaperTransferPanel));

function ProgressStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-[var(--color-text-tertiary)]">{label}</p>
      <p className="mt-0.5 truncate text-sm text-[var(--color-text-primary)]">{value}</p>
    </div>
  );
}

const RESEARCH_PROGRESS_STAGES = ["规划", "查找资料", "分析证据", "写报告", "核查报告"];
const RESEARCH_PROGRESS_PHASES: Record<string, number> = {
  researching: 1, evaluating: 2, citation_expansion: 2,
  visual_evidence: 2, claim_extraction: 2, verifying: 2, synthesizing: 3,
};

export function ResearchWorkspaceView({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlRunId = searchParams.get("run");
  const workspaceQuery = useResearchWorkspace(workspaceId);
  const workspace = workspaceQuery.data as { id: string; name: string; project?: { id: string; name: string } | null; runs: Array<{ id: string; question: string; status: string; createdAt: string }> } | undefined;
  // 选中 run：初始与外部导航取 URL ?run=，用户点击后走本地选择并 router.replace 写回。
  const [chosenRunId, setChosenRunId] = useState<string | null>(null);
  const selectedRunId = chosenRunId ?? urlRunId;
  const activeRunId = selectedRunId ?? workspace?.runs[0]?.id ?? null;
  const createRunMutation = useCreateResearchRun(workspaceId);
  const updateWorkspace = useUpdateResearchWorkspace(workspaceId);
  const runQuery = useResearchRun(activeRunId);
  const statusRun = runQuery.data as ResearchRunDetail | undefined;
  const terminal = Boolean(statusRun && TERMINAL_STATUSES.includes(statusRun.status));
  const [activityOpen, setActivityOpen] = useState(true);
  const [readerOpen, setReaderOpen] = useState(false);
  const reportQuery = useResearchRunReport(activeRunId, terminal);
  const assetsQuery = useResearchRunAssets(activeRunId, terminal ? !reportQuery.isPending : activityOpen, !terminal);
  const run = useMemo(() => statusRun ? ({
    ...statusRun,
    reportSnapshot: (reportQuery.data ?? statusRun.reportSnapshot ?? null) as ResearchRunDetail["reportSnapshot"],
    evidence: ((assetsQuery.data as Pick<ResearchRunDetail, "evidence"> | undefined)?.evidence ?? statusRun.evidence ?? []),
    claims: ((assetsQuery.data as Pick<ResearchRunDetail, "claims"> | undefined)?.claims ?? statusRun.claims ?? []),
    sourceRelations: ((assetsQuery.data as Pick<ResearchRunDetail, "sourceRelations"> | undefined)?.sourceRelations ?? statusRun.sourceRelations ?? []),
  }) : undefined, [statusRun, reportQuery.data, assetsQuery.data]);
  const cancelRun = useCancelResearchRun(activeRunId ?? "none", workspaceId);
  const createFollowUp = useCreateResearchFollowUp(activeRunId ?? "none", workspaceId);
  const confirmPlan = useConfirmResearchPlan(activeRunId ?? "none", workspaceId);
  const revisePlan = useReviseResearchPlan(activeRunId ?? "none", workspaceId);
  const confirmScope = useConfirmResearchScope(activeRunId ?? "none", workspaceId);
  const [followUpQuestion, setFollowUpQuestion] = useState("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [composerUploads, setComposerUploads] = useState<ResearchAttachmentState[]>([]);
  const [liveBudget, setLiveBudget] = useState<{ runId: string; counters: ResearchBudgetCounters } | null>(null);
  const [publicEvents, setPublicEvents] = useState<ResearchPublicEvent[]>([]);
  const [publicEventsRunId, setPublicEventsRunId] = useState<string | null>(null);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [exported, setExported] = useState(false);
  // 公开事件到达时即时投影的研究问题状态：主卡圆圈/进度不再等 4s 轮询，
  // 与右侧活动面板的事件流保持联动（服务器轮询数据到达后自然覆盖）。
  // 记录挂在 runId 下，切换 Run 时旧投影自动失效，无需 effect 清理。
  const [liveQuestionStatus, setLiveQuestionStatus] = useState<{ runId: string | null; statuses: Record<string, string> }>({ runId: null, statuses: {} });
  const activityToggleRef = useRef<HTMLButtonElement>(null);

  const closeActivity = useCallback(() => {
    setActivityOpen(false);
    // 面板卸载后把焦点还给主卡上的活动开关，避免焦点掉进 body。
    window.requestAnimationFrame(() => activityToggleRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!run?.agentExecutionId || TERMINAL_STATUSES.includes(run.status)) return;
    const events = new EventSource(`/api/research/runs/${run.id}/events`);
    events.addEventListener("research", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as ResearchPublicEvent;
        if (payload.publicData?.counters) setLiveBudget({ runId: run.id, counters: payload.publicData.counters });
        if (payload.publicData?.questionId) {
          const questionStatus = researchQuestionStatusFromEvent(payload.kind, payload.publicData.status);
          if (questionStatus) {
            const questionId = payload.publicData.questionId;
            setLiveQuestionStatus((current) => ({
              runId: run.id,
              statuses: { ...(current.runId === run.id ? current.statuses : {}), [questionId]: questionStatus },
            }));
          }
        }
        setPublicEventsRunId(run.id);
        setPublicEvents((current) => {
          const eventRunId = payload.runId ?? run.id;
          const sameRunEvents = current.filter((item) => (item.runId ?? run.id) === eventRunId);
          return [{ ...payload, runId: eventRunId }, ...sameRunEvents].slice(0, 40);
        });
      } catch { /* malformed public event is ignored */ }
    });
    return () => events.close();
  }, [run?.agentExecutionId, run?.id, run?.status]);

  const plan = useMemo(() => run?.activePlanVersion?.plan, [run?.activePlanVersion?.plan]);
  const reportBody = run?.reportSnapshot
    ? linkifyResearchEvidenceMarkers(run.reportSnapshot.reportDocument.body ?? "", run.reportSnapshot.reportDocument.evidenceRefs ?? [])
    : "";
  const visiblePublicEvents = publicEventsRunId === run?.id ? publicEvents : [];

  const sources = useMemo(
    () => buildResearchSourceViews({ evidence: (run?.evidence ?? []) as never, relations: run?.sourceRelations ?? [] }),
    [run?.evidence, run?.sourceRelations],
  );
  // 事件投影的问题状态优先于轮询快照：右侧面板事件到达时主卡立即联动。
  const mergedQuestions = useMemo(() => {
    const liveStatuses = liveQuestionStatus.runId === run?.id ? liveQuestionStatus.statuses : {};
    return (run?.questions ?? []).map((question) => (liveStatuses[question.id] ? { ...question, status: liveStatuses[question.id] } : question));
  }, [run?.questions, run?.id, liveQuestionStatus]);
  // SSE 预算计数优先于轮询 metrics，主卡底部计数与事件流同拍更新。
  const liveCounters = liveBudget && liveBudget.runId === run?.id ? liveBudget.counters : undefined;
  const progress = useMemo(() => buildResearchProgressSummary({
    questions: mergedQuestions,
    tasks: run?.tasks ?? [],
    sourceCount: run?._count.sourceSnapshots ?? 0,
    evidenceCount: run?._count.evidence ?? 0,
    claimCount: run?._count.claims ?? 0,
    graphMetrics: run?.reportSnapshot?.coverageSummary?.graph ?? null,
    visualMetrics: run?.reportSnapshot?.coverageSummary?.visual ?? null,
    metrics: (liveCounters as Record<string, unknown> | undefined) ?? run?.metrics ?? null,
  }), [mergedQuestions, run, liveCounters]);

  // 用时只在客户端时钟上推进：render 期间不读取 Date.now()，首次写入放在 rAF 回调里。
  const [nowMs, setNowMs] = useState<number | null>(null);
  const activeRunStatus = run?.status;
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setNowMs(Date.now()));
    if (!activeRunStatus || TERMINAL_STATUSES.includes(activeRunStatus)) {
      return () => window.cancelAnimationFrame(frame);
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
    };
  }, [activeRunStatus]);
  const elapsed = nowMs === null ? null : formatResearchElapsed(run?.startedAt, run?.completedAt, nowMs);

  function selectRun(id: string) {
    setChosenRunId(id);
    router.replace(`/research/${workspaceId}?run=${id}`, { scroll: false });
  }

  async function sendFromComposer(question: string, attachments: FileAttachment[], options: ResearchComposerOptions): Promise<boolean> {
    const trimmed = question.trim();
    if (trimmed.length < 3) return false;
    setComposerError(null);
    setComposerNotice(null);
    setComposerUploads([]);
    try {
      if (attachments.length > 0) {
        let projectId = workspace?.project?.id ?? null;
        if (!projectId) {
          const project = (
            await fetchJson<{ project: { id: string } }>("/api/projects", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: `${trimmed.slice(0, 30)} · 研究资料`, type: "general" }),
            })
          ).project;
          await updateWorkspace.mutateAsync({ projectId: project.id });
          projectId = project.id;
        }
        setComposerUploads(attachments.map((attachment) => ({ id: attachment.id, name: attachment.name, status: "uploading" as const })));
        const failedCount = await uploadResearchAttachments(projectId, attachments, (id, status, fileError) => {
          setComposerUploads((current) => current.map((item) => (item.id === id ? { ...item, status, error: fileError } : item)));
        });
        if (failedCount === attachments.length) {
          setComposerNotice("所有附件上传失败，本次研究将不包含附件。");
        } else if (failedCount > 0) {
          setComposerNotice(`${failedCount} 个附件上传失败，已使用其余附件继续。`);
        }
      }
      const created = (await createRunMutation.mutateAsync({
        question: trimmed,
        commanderModel: options.commanderModel,
      })) as { id: string };
      selectRun(created.id);
      return true;
    } catch (caught) {
      setComposerError(caught instanceof Error ? caught.message : "研究创建失败，请重试");
      return false;
    }
  }

  async function startFollowUp(question: string) {
    if (!question.trim() || createFollowUp.isPending) return;
    try {
      const created = await createFollowUp.mutateAsync(question.trim());
      setFollowUpQuestion("");
      selectRun(created.id);
    } catch {
      // The mutation error is rendered below the progress card.
    }
  }

  async function exportReport() {
    if (!run?.reportSnapshot) return false;
    const markdown = buildResearchReportMarkdown({
      title: run.reportSnapshot.reportDocument.title ?? `研究报告：${run.question}`,
      body: run.reportSnapshot.reportDocument.body ?? "",
      bibliography: buildResearchBibliography({
        evidence: (run.evidence ?? []) as never,
        relations: run.sourceRelations ?? [],
        citedEvidenceIds: run.reportSnapshot.reportDocument.evidenceRefs ?? [],
      }),
    });
    try {
      await navigator.clipboard.writeText(markdown);
      setExported(true);
      window.setTimeout(() => setExported(false), 2_000);
      return true;
    } catch {
      setExported(false);
      return false;
    }
  }

  if (workspaceQuery.isPending) return <main className="flex h-full items-center justify-center text-sm text-[var(--color-text-tertiary)]">正在加载研究工作区…</main>;
  if (workspaceQuery.isError || !workspace) {
    return (
      <main className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p role="alert" className="text-sm text-[var(--color-danger)]">研究工作区加载失败，请稍后重试。</p>
        <Button type="button" variant="secondary" size="sm" onClick={() => workspaceQuery.refetch()}>重新加载</Button>
      </main>
    );
  }

  const stageLabel = run?.status === "completed" ? researchDeliveryLabel(run.reportSnapshot?.verificationSummary, run.reportSnapshot?.reportDocument) : run?.stage?.label ?? researchRunStatusLabel(run?.status);
  const hasReport = Boolean(run?.reportSnapshot);
  const isTerminal = run ? TERMINAL_STATUSES.includes(run.status) : false;
  const isWorking = run ? !isTerminal && !["planning", "awaiting_confirmation", "awaiting_scope_confirmation"].includes(run.status) : false;
  const commanderLabel = run?.commanderModel
    ? MODEL_CATALOG_ENTRIES.find((entry) => entry.id === run.commanderModel)?.displayName ?? run.commanderModel
    : null;
  const reportStage = visiblePublicEvents.find((event) => event.publicData?.reportStage)?.publicData?.reportStage;
  const phase = reportStage === "auditing" ? 4 : reportStage === "writing" ? 3 : RESEARCH_PROGRESS_PHASES[run?.stage?.key ?? run?.status ?? ""] ?? 0;
  const stageProgress = phase === 1 && progress.questionTotal ? Math.min(0.95, progress.questionsResolved / progress.questionTotal) : 0;
  const elapsedSeconds = run?.startedAt && nowMs !== null
    ? Math.max(0, Math.floor(((run.completedAt ? new Date(run.completedAt).getTime() : nowMs) - new Date(run.startedAt).getTime()) / 1000))
    : undefined;
  const observedTokens = Math.max(run?.liveTotalTokens ?? 0, liveCounters?.totalTokens ?? 0);
  const totalTokens = run?.metrics?.totalTokens ?? (observedTokens || undefined);
  const queued = run?.status === "queued" || (run?.status === "planning" && run.agentExecution?.status === "queued");
  const publicTail = visiblePublicEvents.slice(0, 3).reverse().flatMap((event) => event.message ? [event.message] : []).join("\n");
  const reportTitle = run?.reportSnapshot?.reportDocument.title ?? (run ? `研究报告：${run.question}` : "");
  const citationCount = run?.reportSnapshot?.reportDocument.evidenceRefs?.length ?? 0;

  const sourceLinks = sources.map((source) => {
    let url: URL | undefined;
    try {
      const parsed = source.url ? new URL(source.url) : null;
      if (parsed && ["https:", "http:"].includes(parsed.protocol)) url = parsed;
    } catch { /* A source without a public URL is still listed. */ }
    return { id: source.id, title: source.title, domain: url?.hostname.replace(/^www\./, "") ?? source.kindLabel, href: url?.href };
  });
  const followUpPanel = (
    <section className="mt-5 bg-[var(--color-panel)] px-5 py-5">
      <h2 className="text-base font-semibold text-[var(--color-text-primary)]">继续研究</h2>
      <p className="mt-1 text-xs leading-5 text-[var(--color-text-tertiary)]">在已有资料的基础上提出新问题。</p>
      <form className="mt-4 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void startFollowUp(followUpQuestion); }}>
        <input value={followUpQuestion} onChange={(event) => setFollowUpQuestion(event.target.value)} required minLength={3} placeholder="例如：补充反方证据，或更新到最近一年" className="min-w-0 flex-1 rounded-[var(--radius-md)] bg-[var(--color-bg)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none ring-1 ring-transparent placeholder:text-[var(--color-text-tertiary)] focus:ring-[var(--color-accent)]" />
        <Button type="submit" variant="secondary" size="sm" disabled={createFollowUp.isPending}>继续研究</Button>
      </form>
    </section>
  );

  return (
    <main className="h-full w-full min-w-0 overflow-x-clip overflow-y-auto bg-[var(--color-bg)]">
      <div className={`mx-auto w-full min-w-0 max-w-[90rem] px-5 py-5 transition-[padding] duration-300 sm:px-8 sm:py-6 ${activityOpen && isWorking ? "xl:pr-[23rem]" : ""}`}>
        <header className="flex items-center gap-3">
          <Link href="/research" aria-label="返回深度研究" className="inline-flex size-8 items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"><ArrowLeft width={16} height={16} /></Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold text-[var(--color-text-primary)]">{workspace.name}</h1>
            <p className="mt-0.5 truncate text-[11px] text-[var(--color-text-tertiary)]">{workspace.project?.name ? `关联项目：${workspace.project.name}` : "深度研究"}</p>
          </div>
          <BrainResearch className="text-[var(--color-accent)]" width={20} height={20} strokeWidth={1.5} />
        </header>

        {workspace.runs.length > 1 ? (
          <nav aria-label="研究运行历史" className="mt-5 flex min-w-0 flex-wrap gap-1">
              {workspace.runs.map((item) => (
                <button key={item.id} type="button" aria-current={activeRunId === item.id ? "true" : undefined} onClick={() => selectRun(item.id)} title={item.question} className={`min-w-0 max-w-full rounded-full px-3 py-1.5 text-xs ${activeRunId === item.id ? "bg-[var(--color-interaction-selected)] text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"}`}>
                  <span className="block max-w-52 truncate">{item.question}</span>
                </button>
              ))}
          </nav>
        ) : null}

        <div className="mx-auto mt-8 w-full max-w-4xl">
          {run ? (
            <details className="text-sm">
              <summary className="cursor-pointer py-2">原始问题</summary>
              <p className="mt-1 text-sm leading-6 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{run.question}</p>
            </details>
          ) : null}

          <section className="mt-7 min-w-0">
            {runQuery.isError ? (
              <div className="py-20 text-center">
                <p role="alert" className="text-sm text-[var(--color-danger)]">这次研究加载失败，请稍后重试。</p>
                <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={() => runQuery.refetch()}>重新加载</Button>
              </div>
            ) : runQuery.isPending && !run ? (
              <div aria-busy="true" className="py-20 text-center text-sm text-[var(--color-text-tertiary)]">正在加载研究运行…</div>
            ) : !run ? (
              <div className="py-20 text-center text-sm text-[var(--color-text-tertiary)]">选择一次运行，查看计划、报告与公开进度。</div>
            ) : <>
              <div className="flex flex-wrap items-center gap-3 px-1">
                <span className="rounded-full bg-[var(--color-interaction-selected)] px-3 py-1 text-xs text-[var(--color-accent)]" data-stage={run.stage?.key ?? run.status}>{stageLabel}</span>
                {elapsed ? <span className="text-xs text-[var(--color-text-tertiary)]">用时 {elapsed}</span> : null}
                {commanderLabel ? <span className="text-xs text-[var(--color-text-tertiary)]">规划模型 {commanderLabel}</span> : null}
              </div>
              {/* 状态变化通过 polite live region 播报（含转入终态时可见区域卸载的情况） */}
              <p aria-live="polite" className="sr-only">{`研究状态：${stageLabel}`}</p>
              {!["awaiting_confirmation", "awaiting_scope_confirmation"].includes(run.status) && (!isTerminal || hasReport || run.status !== "completed") ? (
                <div className="mt-4">
                  <GenerationProgress
                    key={run.id}
                    className="research-generation-progress"
                    title="深度研究"
                    doneTitle={stageLabel}
                    status={run.status === "completed" ? "done" : run.status === "failed" ? "failed" : run.status === "cancelled" ? "canceled" : queued ? "queued" : "generating"}
                    stages={RESEARCH_PROGRESS_STAGES}
                    stage={phase}
                    progress={(phase + stageProgress) / RESEARCH_PROGRESS_STAGES.length}
                    elapsed={elapsedSeconds}
                    tokens={totalTokens}
                    output={run.status === "completed" ? run.reportSnapshot?.reportDocument.body : publicTail}
                    error={run.failureReason ?? "本次研究未能完成，已保存的资料仍可查看。"}
                    onCancel={!isTerminal && !cancelRun.isPending ? () => setCancelDialogOpen(true) : undefined}
                    onRetry={!createFollowUp.isPending ? () => void startFollowUp(plan?.originalRequest ?? run.question) : undefined}
                    onCopy={exportReport}
                    onOpenOutput={() => setReaderOpen(true)}
                  />
                  {run.reportSnapshot?.reportDocument.qualityState === "degraded" ? (
                    <Button type="button" variant="secondary" size="sm" className="mt-2" disabled={createFollowUp.isPending} onClick={() => void startFollowUp(plan?.originalRequest ?? run.question)}>用已有资料重试</Button>
                  ) : null}
                  {createFollowUp.isError ? <p role="alert" className="mt-2 text-xs text-[var(--color-danger)]">暂时无法开始新的研究，请重试。</p> : null}
                </div>
              ) : null}

              <AlertDialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>取消本次研究</AlertDialogTitle>
                    <AlertDialogDescription>确定取消本次研究吗？已保存的资料和报告会保留。</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>继续研究</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" disabled={cancelRun.isPending} onClick={() => { cancelRun.mutate(); setCancelDialogOpen(false); }}>取消运行</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>

              {cancelRun.isError ? (
                <div role="alert" className="mt-4 bg-[var(--color-info-muted)] px-4 py-3">
                  <p className="text-xs leading-5 text-[var(--color-danger)]">取消失败：{cancelRun.error instanceof Error ? cancelRun.error.message : "请稍后重试"}</p>
                </div>
              ) : null}

              {run.status === "awaiting_confirmation" && plan ? (
                <div className="mt-5">
                  <ResearchPlanReviewCard
                    plan={plan}
                    questions={run.questions}
                    showActions
                    confirming={confirmPlan.isPending}
                    revising={revisePlan.isPending}
                    onConfirm={() => confirmPlan.mutate(undefined)}
                    onRevise={(text) => revisePlan.mutate(text)}
                    onCancel={() => setCancelDialogOpen(true)}
                  />
                </div>
              ) : null}

              {run.status === "awaiting_scope_confirmation" ? (
                <div className="mt-5 bg-[var(--color-info-muted)] px-5 py-5">
                  <h2 className="text-base font-semibold text-[var(--color-text-primary)]">确认扩大范围后继续</h2>
                  <p className="mt-1 text-sm leading-6 text-[var(--color-text-secondary)]">当前 Durable Execution 已暂停在队列中；确认后会复用同一个执行记录继续，不会创建第二套 Worker。</p>
                  <div className="mt-4 space-y-2">{run.directives.filter((item) => item.status === "needs_confirmation").map((item) => <div key={item.id} className="text-sm text-[var(--color-text-primary)]">{item.text}<span className="ml-2 text-xs text-[var(--color-text-tertiary)]">{item.impact === "budget_expansion" ? "预算扩大" : "范围扩大"}</span></div>)}</div>
                  <div className="mt-5 flex flex-wrap items-center gap-2">
                    <Button type="button" variant="primary" size="sm" onClick={() => confirmScope.mutate({ approved: true })} disabled={confirmScope.isPending}><Check width={16} height={16} />确认并继续</Button>
                    <Button type="button" variant="secondary" size="sm" onClick={() => confirmScope.mutate({ approved: false })} disabled={confirmScope.isPending}>拒绝扩大，继续原计划</Button>
                  </div>
                </div>
              ) : null}

              {isWorking ? (
                <>
                  <div className="mt-5 rounded-[var(--radius-lg)] bg-[var(--color-panel-muted)] px-5 py-5 sm:px-7 sm:py-6">
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="text-base font-semibold text-[var(--color-text-primary)]">研究问题</h2>
                      <Button ref={activityToggleRef} type="button" variant="ghost" size="sm" aria-expanded={activityOpen} onClick={() => setActivityOpen((open) => !open)}>
                        <List width={14} height={14} />{activityOpen ? "收起活动" : "研究活动"}
                      </Button>
                    </div>

                    <ol className="mt-5 space-y-1">
                      {mergedQuestions.map((item, index) => {
                        const completion = researchQuestionCompletion(item.status);
                        return (
                          <li key={item.id} className="flex items-center gap-3 rounded-[var(--radius-md)] px-2 py-2.5" title={completion === 100 ? `${item.title} · 已完成` : completion > 0 ? `${item.title} · 正在处理` : `${item.title} · 等待开始`}>
                            {completion === 100 ? (
                              <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--color-text-primary)] text-[var(--color-bg)]" aria-hidden="true">
                                <Check width={12} height={12} />
                              </span>
                            ) : (
                              // 未完成的问题用序号而不是空圆圈：空圆圈会被误读成可点击的复选框。
                              <span className={`inline-flex size-[18px] shrink-0 items-center justify-center text-[11px] tabular-nums ${completion > 0 ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-tertiary)]"}`} aria-hidden="true">{index + 1}</span>
                            )}
                            <span className={`min-w-0 flex-1 truncate text-sm leading-6 ${completion === 100 ? "text-[var(--color-text-primary)]" : completion > 0 ? "text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]"}`}>{item.title}</span>
                          </li>
                        );
                      })}
                    </ol>

                    <details className="mt-6">
                      <summary className="cursor-pointer select-none text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]">研究进度明细</summary>

                      <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
                        <ProgressStat label="研究问题" value={`${progress.questionsResolved}/${progress.questionTotal} 已解决`} />
                        <ProgressStat label="待处理任务" value={String(progress.activeTasks)} />
                        <ProgressStat label="证据" value={String(progress.evidenceCount)} />
                        <ProgressStat label="论点" value={String(progress.claimCount)} />
                        <ProgressStat label="引用图扩展" value={progress.citationExpansionEdges > 0 ? `${progress.citationExpansionEdges} 条边 · ${progress.citationExpansionSources} 个来源` : "本次未发生"} />
                        <ProgressStat label="图表视觉证据" value={progress.visualObservations > 0 ? `${progress.visualObservations} 条观察` : "本次未使用"} />
                        <ProgressStat label="检索 / 读取 / 模型" value={`${progress.searchCalls} / ${progress.fetchCalls} / ${progress.modelCalls}`} />
                      </div>
                    </details>
                  </div>

                  {activityOpen ? (
                    <ResearchActivityPanel stageLabel={stageLabel} events={visiblePublicEvents} sources={sourceLinks} onClose={closeActivity} />
                  ) : null}
                </>
              ) : null}

              {isTerminal && hasReport ? (
                <>
                  <p className="mt-5 px-1 text-xs text-[var(--color-text-tertiary)]">
                    研究完成情况：{[elapsed, `${citationCount} 次引用`, `${progress.searchCalls} 次搜索`].filter(Boolean).join(" · ")}
                  </p>
                  <section aria-label="研究报告" className="mt-3 min-w-0 max-w-full rounded-[var(--radius-lg)] bg-[var(--color-panel-muted)] px-5 py-5 sm:px-7 sm:py-6">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent-muted)] text-[var(--color-accent)]" aria-hidden="true">
                        <Page width={18} height={18} />
                      </span>
                      <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-[var(--color-text-primary)]">{reportTitle}</h2>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="复制报告 Markdown" onClick={exportReport}>
                        {exported ? <Check width={16} height={16} /> : <Copy width={16} height={16} />}
                      </Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="展开阅读" onClick={() => setReaderOpen(true)}>
                        <Expand width={16} height={16} />
                      </Button>
                    </div>
                    <p className="mt-2 text-xs text-[var(--color-text-tertiary)]">不可修改快照 · {new Date(run.reportSnapshot!.generatedAt).toLocaleString("zh-CN")}</p>

                    <div className="relative mt-4">
                      <div className="max-h-[24rem] min-w-0 max-w-full overflow-hidden">
                        <MarkdownContent content={reportBody} className="min-w-0 max-w-full [overflow-wrap:anywhere]" />
                      </div>
                      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[var(--color-panel-muted)] via-[var(--color-panel-muted)] to-transparent opacity-95" />
                      <div className="absolute inset-x-0 bottom-3 flex justify-center">
                        <Button type="button" variant="secondary" size="sm" onClick={() => setReaderOpen(true)}>
                          <Expand width={14} height={14} />展开阅读全文
                        </Button>
                      </div>
                    </div>
                  </section>

                  {readerOpen && !assetsQuery.isPending ? (
                    <ResearchReportReader
                      reportSnapshot={run.reportSnapshot as never}
                      sources={sourceLinks}
                      evidence={run.evidence as never}
                      claims={run.claims as never}
                      onClose={() => setReaderOpen(false)}
                      onExport={exportReport}
                      exported={exported}
                    />
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <CitationRow sources={sourceLinks} />
                    {sourceLinks.length ? <ResearchPaperTransferPanel key={run.id} runId={run.id} workspaceId={workspaceId} /> : null}
                  </div>
                  {followUpPanel}
                </>
              ) : null}

              {isTerminal && !hasReport && reportQuery.isPending ? (
                <section aria-label="正在加载研究报告" aria-busy="true" className="mt-5 min-h-[24rem] rounded-[var(--radius-lg)] bg-[var(--color-panel-muted)] px-5 py-5 text-sm text-[var(--color-text-tertiary)]">正在加载研究报告…</section>
              ) : null}

              {isTerminal && !hasReport && reportQuery.isError ? (
                <section role="alert" className="mt-5 rounded-[var(--radius-lg)] bg-[var(--color-panel-muted)] px-5 py-5 text-sm text-[var(--color-text-secondary)]">
                  研究报告加载失败。<Button type="button" variant="ghost" size="sm" onClick={() => reportQuery.refetch()}>重新加载</Button>
                </section>
              ) : null}

              {isTerminal && !hasReport && !reportQuery.isPending && !reportQuery.isError ? (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <CitationRow sources={sourceLinks} />
                    {sourceLinks.length ? <ResearchPaperTransferPanel key={run.id} runId={run.id} workspaceId={workspaceId} /> : null}
                  </div>
                  {followUpPanel}
                </>
              ) : null}

            </>}
          </section>

          <section aria-label="开始新的研究" className="mx-auto mt-10 max-w-3xl pb-10">
            <p className="mb-2 px-2 text-[11px] font-medium text-[var(--color-text-tertiary)]">开始新的研究</p>
            <ResearchComposer onSend={sendFromComposer} disabled={createRunMutation.isPending} contextHint={workspace.project?.name ? `新研究将读取项目「${workspace.project.name}」的资料作为证据` : undefined} />
            {composerUploads.length > 0 ? (
              <ul aria-label="附件上传状态" className="mt-2 space-y-1 px-2">
                {composerUploads.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 text-xs">
                    <span className="min-w-0 truncate text-[var(--color-text-secondary)]">{item.name}</span>
                    <span className={item.status === "failed" ? "shrink-0 text-[var(--color-danger)]" : "shrink-0 text-[var(--color-text-tertiary)]"}>
                      {item.status === "uploading" ? "上传中…" : item.status === "done" ? "完成" : "失败"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {composerNotice ? <p role="status" className="mt-2 px-2 text-xs text-[var(--color-text-tertiary)]">{composerNotice}</p> : null}
            {composerError ? <p role="alert" className="mt-2 px-2 text-xs text-[var(--color-danger)]">{composerError}（修改后重新发送即可重试，草稿已保留）</p> : null}
          </section>
        </div>
      </div>
    </main>
  );
}
