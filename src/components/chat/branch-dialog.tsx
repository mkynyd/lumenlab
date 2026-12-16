"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, fetchJson } from "@/lib/api/client";
import type { BranchList } from "@/lib/chat/branches";
import { queryKeys } from "@/lib/query-keys";

type Props = {
  conversationId: string;
  messageId: string;
  onClose: () => void;
  onDraft: (draft: string) => void;
  trigger: HTMLElement;
};

function branchUrl(projectId: string | null, id: string) {
  return projectId ? `/projects/${encodeURIComponent(projectId)}?conversation=${encodeURIComponent(id)}` : `/chat/${encodeURIComponent(id)}`;
}

export function BranchDialog({ conversationId, messageId, onClose, onDraft, trigger }: Props) {
  const client = useQueryClient();
  const [title, setTitle] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const retry = useRef<{ title: string; requestId: string } | null>(null);
  const url = `/api/conversations/${encodeURIComponent(conversationId)}/branches`;
  const list = useQuery({
    queryKey: ["branches", conversationId, messageId],
    queryFn: ({ signal }) => fetchJson<BranchList>(`${url}?messageId=${encodeURIComponent(messageId)}`, { signal }),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const branches = list.data?.branches ?? [];
  const selected = checked.filter(id => branches.some(branch => branch.id === id && branch.hasReply));
  const mutation = useMutation({
    mutationFn: async (action: "create" | "compare") => {
      const label = title.trim();
      if (action === "create" && retry.current?.title !== label) retry.current = { title: label, requestId: crypto.randomUUID() };
      return fetchJson<{ draft: string } | { projectId: string | null }>(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, ...(action === "create" ? retry.current : { compare: selected }) }),
      });
    },
  });
  const pending = mutation.isPending;
  const problem = mutation.error || list.error;
  function submit(action: "create" | "compare") {
    mutation.mutate(action, { onSuccess(result) {
      if ("draft" in result) {
        onDraft(result.draft);
        onClose();
        return;
      }
      retry.current = null;
      setTitle("");
      void list.refetch();
      void client.invalidateQueries({
        queryKey: result.projectId ? queryKeys.projects.detail(result.projectId) : queryKeys.conversations.all,
        exact: true,
      });
    } });
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={event => { event.preventDefault(); trigger.focus({ preventScroll: true }); }}>
        <DialogHeader>
          <DialogTitle>对话分支</DialogTitle>
          <DialogDescription>复制到这条回复为止的文字和引用。附件与成果留在原对话。</DialogDescription>
        </DialogHeader>
        <form className="flex min-w-0 gap-2" onSubmit={event => {
          event.preventDefault();
          if (title.trim() && list.data && !pending) submit("create");
        }}>
          <Input aria-label="分支名称" className="h-11 md:h-9" placeholder="分支名称" maxLength={60} value={title}
            disabled={pending} onChange={event => setTitle(event.target.value)} />
          <Button type="submit" className="h-11 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 md:h-9" disabled={!title.trim() || pending || !list.data}>
            {pending && mutation.variables === "create" ? "创建中…" : "创建分支"}
          </Button>
        </form>
        {list.isPending && <p role="status" className="text-sm text-muted-foreground">读取分支中…</p>}
        {branches.length > 0 && (
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">在新标签页继续讨论</span>
              <Button type="button" variant="ghost" size="icon" aria-label="刷新分支" disabled={pending || list.isFetching} className="size-11 md:size-8" onClick={() => void list.refetch()}>
                <RefreshCw aria-hidden size={16} className={list.isFetching ? "motion-safe:animate-spin" : ""} />
              </Button>
            </div>
            <ul aria-live="polite">
              {branches.map(branch => (
                <li key={branch.id} className="flex min-w-0 items-center justify-between gap-1">
                  <a href={branchUrl(list.data!.projectId, branch.id)} target="_blank" rel="noopener noreferrer"
                    className="flex min-h-11 min-w-0 items-center gap-1 rounded-md px-1 text-sm hover:bg-muted focus-visible:bg-muted">
                    <span className="wrap-anywhere">{branch.title}</span>
                    <ArrowUpRight aria-hidden className="shrink-0 text-muted-foreground" size={15} />
                  </a>
                  {branch.hasReply ? (
                    <label className="flex min-h-11 shrink-0 items-center gap-1.5 px-2 text-xs">
                      <input type="checkbox" aria-label={`比较${branch.title}`} checked={selected.includes(branch.id)}
                        className="size-4 accent-[var(--color-accent)]" disabled={pending || (selected.length >= 4 && !selected.includes(branch.id))}
                        onChange={e => setChecked(e.target.checked ? [...selected, branch.id] : selected.filter(id => id !== branch.id))} />
                      比较
                    </label>
                  ) : <span className="shrink-0 px-2 text-xs text-muted-foreground">暂无新回复</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {branches.length > 1 && (
          <div className="grid gap-2">
            <p className="text-xs leading-5 text-muted-foreground">选 2 至 4 个分支，把分支内的提问和回复放进输入框。发送前可以修改。</p>
            <Button type="button" className="h-11 md:h-9" variant="secondary" disabled={selected.length < 2 || pending} onClick={() => submit("compare")}>
              {pending && mutation.variables === "compare" ? "读取中…" : "生成比较草稿"}
            </Button>
          </div>
        )}
        {problem && <div role="alert" className="flex items-center justify-between text-sm text-[var(--color-error)]">
          {problem instanceof ApiError ? problem.message : "未收到结果，请重试。"}
          {list.error && <Button variant="ghost" type="button" onClick={() => void list.refetch()}>重试</Button>}
        </div>}
      </DialogContent>
    </Dialog>
  );
}
