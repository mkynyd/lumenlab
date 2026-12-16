"use client";

import { useCallback, useRef, useState } from "react";
import { isReadable } from "@/lib/files/import-status";
import { researchFailure, useResearchAttempt, type ResearchAttempt } from "./use-research-attempt";
import { fetchJson } from "@/lib/api/client";
import type { FileAttachment } from "@/lib/chat/router";

export type ResearchBudgetProfile = "quick" | "deep" | "comprehensive";

export interface ResearchLaunchInput {
  question: string;
  attachments: FileAttachment[];
  budgetProfile?: ResearchBudgetProfile;
  commanderModel?: string;
  domainProfileKey?: string;
}

export type ResearchAttachmentStatus = "uploading" | "parsing" | "done" | "partial" | "failed";

export interface ResearchAttachmentState {
  id: string;
  name: string;
  status: ResearchAttachmentStatus;
  error?: string;
}

export type ResearchLaunchPhase =
  | "idle"
  | "uploading"
  | "awaiting_attachment_decision"
  | "creating"
  | "done"
  | "error";

export interface ResearchLaunchResult {
  workspaceId: string;
  runId: string;
}

function truncateWithEllipsis(text: string, max: number): string {
  const compact = text.trim().replace(/\s+/g, " ");
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

type Uploaded = { id: string; status: string; processingMetadata?: { parseError?: string; originalOnly?: boolean } | null };
type UploadFileResult = { files: Uploaded[]; errors?: Array<{ error?: string }> };

export async function uploadResearchAttachments(
  projectId: string,
  attachments: FileAttachment[],
  onStatus: (id: string, status: ResearchAttachmentStatus, error?: string) => void,
  attempt: ResearchAttempt,
): Promise<number> {
  const url = `/api/projects/${projectId}/files`;
  const { signal } = attempt.controller;
  const waiting = new Map<string, string>();
  let failed = 0;
  function report(id: string, file: Uploaded) {
    if (file.status === "parsing") {
      onStatus(id, "parsing");
      waiting.set(file.id, id);
      return;
    }
    waiting.delete(file.id);
    if (isReadable(file) && !file.processingMetadata?.originalOnly) {
      onStatus(id, file.status === "parsed" ? "done" : "partial");
    } else {
      failed++;
      onStatus(id, "failed", file.status === "stored" ? "视频仅保存原件，不参与检索" : file.processingMetadata?.originalOnly ? "仅原图可用，研究需要文字资料" :
        file.status === "paused" ? "导入已暂停，请先在项目中继续" :
        file.processingMetadata?.parseError || "附件未能解析，请重试");
    }
  }
  for (const [index, attachment] of attachments.entries()) {
    signal.throwIfAborted();
    const importId = `${attempt.id}_${index}`;
    const reconcile = () => fetchJson<UploadFileResult>(`${url}?importId=${importId}`, { signal });
    const savedId = attempt.received.get(attachment.id);
    try {
      let file: Uploaded | undefined;
      if (savedId) {
        file = (await reconcile()).files.find(asset => asset.id === savedId);
        if (file?.status === "failed") {
          onStatus(attachment.id, "parsing");
          await fetchJson(`/api/files/${file.id}/parse`, { method: "POST", signal });
          file = (await reconcile()).files.find(asset => asset.id === savedId);
        }
      } else {
        onStatus(attachment.id, "uploading");
        const body = new FormData();
        body.append("files", attachment.data, attachment.name);
        body.append("category", "通用");
        body.append("importId", importId);
        const result = await fetchJson<UploadFileResult>(url, { method: "POST", body, signal }).catch(async error => {
          signal.throwIfAborted();
          const saved = await reconcile().catch(() => null);
          if (!saved?.files.length) throw error;
          return saved;
        });
        file = result.files[0];
        if (!file?.id) throw new Error(result.errors?.[0]?.error || "文件未保存，请重试");
        attempt.received.set(attachment.id, file.id);
      }
      if (!file) throw new Error("找不到已上传的附件，请重新选择");
      report(attachment.id, file);
    } catch (caught) {
      signal.throwIfAborted();
      failed++;
      onStatus(attachment.id, "failed", researchFailure(caught, "未收到上传结果。重试会先核对已保存的附件。"));
    }
  }
  // One list request per interval for all pending items. A slow parse must
  // not start a research run that promises evidence it cannot read yet.
  const deadline = Date.now() + 180_000;
  while (waiting.size) {
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error("附件仍在解析，稍后重试可继续查看进度，无需重新上传。");
    await new Promise(resolve => setTimeout(resolve, 1000));
    signal.throwIfAborted();
    const { files } = await fetchJson<UploadFileResult>(url, { signal, cache: "no-store" });
    const byId = new Map(files.map(file => [file.id, file]));
    for (const [fileId, id] of waiting) {
      const file = byId.get(fileId);
      if (!file) throw new Error("附件已移除，请重新选择");
      report(id, file);
    }
  }
  return failed;
}

export async function createResearchAttachmentProject(question: string, requestId: string): Promise<{ id: string }> {
  const response = await fetchJson<{ project: { id: string } }>("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, name: `${truncateWithEllipsis(question, 30)} · 研究资料`, type: "general" }),
  });
  return response.project;
}

/**
 * 「一次提问 = 建 workspace + 首个 run」的客户端编排：
 * 附件 → 建项目 → 逐文件上传 → 建 workspace → 建 run。
 * 附件全部失败时暂停在 awaiting_attachment_decision，由调用方决定降级或重试。
 */
export function useResearchLaunch() {
  const [phase, setPhase] = useState<ResearchLaunchPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [attachmentStates, setAttachmentStates] = useState<ResearchAttachmentState[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const getAttempt = useResearchAttempt();
  const active = useRef(false);
  const pendingDecisionRef = useRef<ResearchLaunchInput | null>(null);
  const lastInputRef = useRef<ResearchLaunchInput | null>(null);

  const launch = useCallback(async (input: ResearchLaunchInput): Promise<ResearchLaunchResult | null> => {
    const question = input.question.trim();
    if (question.length < 3 || active.current) return null;
    const attempt = getAttempt(input);
    active.current = true;
    lastInputRef.current = input;
    pendingDecisionRef.current = null;
    setError(null);
    setNotice(null);
    let projectId: string | null = null;
    try {
      if (!input.attachments.length) setAttachmentStates([]);
      if (input.attachments.length > 0) {
        setPhase("uploading");
        setAttachmentStates(input.attachments.map((attachment) => ({ id: attachment.id, name: attachment.name, status: "uploading" as const })));
        attempt.projectId ??= (await createResearchAttachmentProject(question, attempt.id)).id;
        projectId = attempt.projectId;
        const failedCount = await uploadResearchAttachments(projectId, input.attachments, (id, status, fileError) => {
          setAttachmentStates((current) => current.map((item) => (item.id === id ? { ...item, status, error: fileError } : item)));
        }, attempt);
        if (failedCount === input.attachments.length) {
          pendingDecisionRef.current = input;
          setPhase("awaiting_attachment_decision");
          return null;
        }
        if (failedCount > 0) {
          setNotice(`${failedCount} 个附件暂不可用，已使用其余 ${input.attachments.length - failedCount} 个附件继续。`);
        }
      }

      setPhase("creating");
      attempt.controller.signal.throwIfAborted();
      attempt.workspaceId ??= (
        await fetchJson<{ workspace: { id: string } }>("/api/research/workspaces", {
          method: "POST",
          body: JSON.stringify({
            requestId: attempt.id,
            name: truncateWithEllipsis(question, 40),
            domainProfileKey: input.domainProfileKey,
            budgetProfile: input.budgetProfile,
            ...(projectId ? { projectId } : {}),
          }),
        })
      ).workspace.id;
      attempt.controller.signal.throwIfAborted();
      const run = (
        await fetchJson<{ run: { id: string } }>(`/api/research/workspaces/${attempt.workspaceId}/runs`, {
          method: "POST",
          body: JSON.stringify({ requestId: attempt.id, question, budgetProfile: input.budgetProfile, commanderModel: input.commanderModel }),
        })
      ).run;
      setPhase("done");
      attempt.controller.abort();
      return { workspaceId: attempt.workspaceId, runId: run.id };
    } catch (caught) {
      setPhase("error");
      setError(researchFailure(caught, "未收到确认。草稿已保留，请重试。"));
      return null;
    } finally {
      active.current = false;
    }
  }, [getAttempt]);

  const continueWithoutFiles = useCallback(async (): Promise<ResearchLaunchResult | null> => {
    const pending = pendingDecisionRef.current;
    if (!pending) return null;
    return launch({ ...pending, attachments: [] });
  }, [launch]);

  const retry = useCallback(async (): Promise<ResearchLaunchResult | null> => {
    const input = pendingDecisionRef.current ?? lastInputRef.current;
    if (!input) return null;
    return launch(input);
  }, [launch]);

  return {
    launch,
    continueWithoutFiles,
    retry,
    phase,
    error,
    notice,
    attachmentStates,
    busy: phase === "uploading" || phase === "creating",
  };
}
