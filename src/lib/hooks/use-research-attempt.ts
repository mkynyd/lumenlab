"use client";

import { useCallback, useEffect, useRef } from "react";
import type { ResearchLaunchInput } from "./use-research-launch";

export function researchFailure(error: unknown, fallback: string) {
  if (!(error instanceof Error) || /failed to fetch|networkerror|load failed|aborted|network request failed/i.test(error.message)) {
    return fallback;
  }
  return error.message;
}

export type ResearchAttempt = {
  key: string;
  id: string;
  controller: AbortController;
  projectId?: string;
  workspaceId?: string;
  received: Map<string, string>;
  files: File[];
};

/** Keep the same request across Retry and re-sending an unchanged draft.
 * Reselecting even a same-named file represents a new intended version. */
export function useResearchAttempt() {
  const attempt = useRef<ResearchAttempt | null>(null);
  useEffect(() => () => attempt.current?.controller.abort(), []);
  return useCallback((input: ResearchLaunchInput, workspaceId?: string) => {
    const key = JSON.stringify([workspaceId, input.question.trim(), input.commanderModel, input.domainProfileKey,
      input.budgetProfile, input.attachments.map(a => a.id)]);
    const files = input.attachments.map(a => a.data);
    const last = attempt.current;
    if (last?.key === key && !last.controller.signal.aborted && files.every((file, i) => file === last.files[i])) return last;
    last?.controller.abort();
    return attempt.current = {
      key, files, id: crypto.randomUUID(), controller: new AbortController(),
      received: new Map<string, string>(),
    } as ResearchAttempt;
  }, []);
}
