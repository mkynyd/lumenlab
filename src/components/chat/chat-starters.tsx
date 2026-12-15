"use client";

import Link from "next/link";
import { ArrowUpLeft, ArrowUpRight, BookOpen, Folder, ListChecks, MessageCircle, NotebookPen } from "lucide-react";
import { useConversations } from "@/lib/hooks/use-conversations";
import { useProjects } from "@/lib/hooks/use-projects";
import { Skeleton } from "@/components/ui/skeleton";

const examples = [
  {
    icon: ListChecks,
    title: "用三道题帮我复习二分查找",
    draft: "用三道题测测我对二分查找的掌握程度。每次只出一道，等我回答后再讲解。",
  },
  {
    icon: BookOpen,
    title: "用一个生活中的例子解释递归",
    draft: "用一个生活中的例子解释递归，再用几行代码演示递归什么时候结束。",
  },
  {
    icon: NotebookPen,
    title: "把课堂笔记整理成复习提纲",
    draft: "请把下面的课堂笔记整理成复习提纲，标出容易混淆的概念。\n\n",
  },
];

const row = "group flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[15px] leading-6 text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-interaction-hover)] hover:text-[var(--color-text-primary)] focus-visible:bg-[var(--color-interaction-active)] focus-visible:text-[var(--color-text-primary)] focus-visible:outline-none! motion-reduce:transition-none sm:px-4";
const arrow = "ml-auto shrink-0 text-[var(--color-text-secondary)] transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none";

export function ChatStarters({ currentId, onDraft }: { currentId?: string; onDraft: (text: string) => void }) {
  const conversations = useConversations();
  const projects = useProjects();
  const project = projects.data?.[0];
  const conversation = conversations.data?.find((item) => item.id !== currentId);
  const exampleCount = 3 - [project, conversation].filter(Boolean).length;

  return (
    <div className="composer-column" role="group" aria-label="快捷开始">
      {projects.isPending || conversations.isPending ? (
        <div className="space-y-8 px-4 py-4" role="status" aria-label="加载最近内容">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/5" />
        </div>
      ) : (
        <>
          {project && (
            <Link className={row} prefetch={false} href={`/projects/${project.id}`}>
              <Folder size={18} strokeWidth={1.8} className="shrink-0 text-[var(--color-accent)]" aria-hidden />
              <span className="shrink-0">继续项目</span>
              <span className="truncate text-[var(--color-text-primary)]">{project.name}</span>
              <ArrowUpRight size={16} className={arrow} aria-hidden />
            </Link>
          )}
          {conversation && (
            <Link className={row} prefetch={false} href={`/chat/${conversation.id}`}>
              <MessageCircle size={18} strokeWidth={1.8} className="shrink-0 text-[var(--color-info)]" aria-hidden />
              <span className="shrink-0">继续对话</span>
              <span className="truncate text-[var(--color-text-primary)]">{conversation.title}</span>
              <ArrowUpRight size={16} className={arrow} aria-hidden />
            </Link>
          )}
          {examples.slice(0, exampleCount).map(({ icon: Icon, title, draft }) => (
            <button key={title} type="button" className={row} onClick={() => onDraft(draft)}>
              <Icon size={18} strokeWidth={1.8} className="shrink-0 text-[var(--color-success)]" aria-hidden />
              <span>{title}</span>
              <ArrowUpLeft size={16} className={arrow} aria-hidden />
            </button>
          ))}
        </>
      )}
    </div>
  );
}
