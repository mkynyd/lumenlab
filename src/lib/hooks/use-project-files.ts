"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage, fetchJson } from "@/lib/api/client";
import type { ProjectFile } from "@/lib/api/types";
import { queryKeys } from "@/lib/query-keys";
import type { FileCategory } from "@/lib/file-categories";

export function useProjectFiles(projectId: string | undefined, initialData?: ProjectFile[]) {
  return useQuery({
    queryKey: queryKeys.projects.files(projectId || ""),
    queryFn: async ({ signal }) => (
      await fetchJson<{ files: ProjectFile[] }>(`/api/projects/${projectId}/files`, { signal })
    ).files,
    enabled: Boolean(projectId),
    initialData,
    refetchOnMount: "always",
    refetchInterval: query => {
      const files = query.state.data ?? [];
      if (files.some(f => f.parseJob?.status === "stopping")) return 450;
      return files.some(f => f.status === "parsing") ? 1500 : false;
    },
  });
}

type UploadResult = {
  files: ProjectFile[];
  importBatchId: string;
  errors: Array<{ index: number; name: string; error: string; reselect?: boolean }>;
  summary: { total: number; succeeded: number; failed: number };
};

function postFiles(url: string, form: FormData, onProgress: (percent: number) => void) {
  return new Promise<UploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.responseType = "json";
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.floor(event.loaded * 100 / event.total));
    };
    xhr.onload = () => {
      const body = xhr.response;
      if (body?.summary && Array.isArray(body.files) && Array.isArray(body.errors)) resolve(body);
      else reject(new ApiError(errorMessage(body, "上传未完成，请重试"), xhr.status, body));
    };
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => reject(new Error("未收到上传结果，请重试"));
    xhr.send(form);
  });
}

export function useUploadFiles(projectId: string) {
  const queryClient = useQueryClient();
  const [percent, setPercent] = useState<number | null>(null);
  // Both upload entry points keep the same File[] on transport failure.
  // A fresh selection (including a same-named new version) gets a new key.
  const attempts = useRef(new WeakMap<File[], { category: FileCategory; projectId: string; id: string }>());
  const mutation = useMutation({
    mutationFn: async ({ files, category }: { files: File[]; category: FileCategory }) => {
      const last = attempts.current.get(files);
      const id = last?.projectId === projectId && last.category === category
        ? last.id : crypto.randomUUID();
      attempts.current.set(files, { category, projectId, id });
      setPercent(null);
      const form = new FormData();
      for (const file of files) form.append("files", file);
      form.append("category", category);
      form.append("importId", id);
      const url = `/api/projects/${projectId}/files`;
      try {
        return await postFiles(url, form, setPercent);
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
        const saved = await fetchJson<UploadResult>(`${url}?importId=${id}`).catch(() => null);
        if (!saved || saved.summary.total !== files.length) throw error;
        return { ...saved, errors: saved.errors.map(item => ({ ...item, name: files[item.index].name })) };
      }
    },
    onSuccess: async (result, variables) => {
      attempts.current.delete(variables.files);
      const key = queryKeys.projects.files(projectId);
      await queryClient.cancelQueries({ queryKey: key });
      const ids = new Set(result.files.map(f => f.id));
      queryClient.setQueryData<ProjectFile[]>(key, (current = []) =>
        [...result.files, ...current.filter(f => !ids.has(f.id))]);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(projectId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects.all, exact: true }),
        queryClient.invalidateQueries({ queryKey: ["files", "library"] }),
      ]);
    },
  });
  return { ...mutation, percent };
}

export type FailedTransfer = { files: File[]; category: FileCategory; error: string; reselect?: boolean };

export function useFileTransfers(projectId: string) {
  const upload = useUploadFiles(projectId);
  const [failed, setFailed] = useState<FailedTransfer[]>([]);
  const [succeeded, setSucceeded] = useState(0);
  const busy = useRef(false);
  async function transfer(files: File[], category: FileCategory, previous?: FailedTransfer) {
    if (busy.current) return null;
    busy.current = true;
    const remaining = failed.filter(item => item !== previous && item.files !== files);
    try {
      const response = await upload.mutateAsync({ files, category });
      // Only split confirmed storage rejections. A transport failure must
      // repeat the original selection and idempotency key together.
      const next = [...remaining, ...response.errors.map(item => ({
        files: [files[item.index]], category, error: item.error, reselect: item.reselect,
      }))];
      setFailed(next);
      setSucceeded(count => count + response.files.length);
      return { accepted: response.files.length, complete: next.length === 0 };
    } catch (error) {
      setFailed([...remaining, { files, category, error: error instanceof Error ? error.message : "上传未完成，请重试" }]);
      return null;
    } finally {
      busy.current = false;
      upload.reset();
    }
  }
  return {
    failed, succeeded, transfer, isPending: upload.isPending, percent: upload.percent,
    reset: () => { setFailed([]); setSucceeded(0); upload.reset(); },
  };
}

export function useImportControl(projectId: string) {
  const client = useQueryClient();
  const key = queryKeys.projects.files(projectId);
  return useMutation({
    mutationFn: ({ batchId, action }: { batchId: string; action: "stop" | "resume" }) =>
      fetchJson<{ files: ProjectFile[] }>(`/api/projects/${projectId}/files/imports/${batchId}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      }),
    onSuccess: async ({ files }) => {
      await client.cancelQueries({ queryKey: key });
      const rows = new Map(files.map(f => [f.id, f]));
      client.setQueryData<ProjectFile[]>(key, current => current?.map(f => rows.get(f.id) ?? f));
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ["files", "library"] });
    },
  });
}
