"use client";

import { useQueries } from "@tanstack/react-query";
import type { AgentSource } from "@/lib/agent/sources";
import { fetchJson } from "@/lib/api/client";
import { tableHref, tableLinks, tableRefs, type TableEvidence } from "@/lib/files/table-citation";
import { MarkdownContent } from "@/components/markdown/markdown-content";

export function TableAnswer({ content, sources, className }: {
  content: string; sources: AgentSource[]; className: string;
}) {
  const refs = sources.flatMap(source => {
    const fileId = source.fileId;
    if (!fileId || !source.metadata?.tableRefs) return [];
    return tableRefs(source).map(ref => ({ ...ref, fileId, title: source.title }));
  }).slice(0, 12);
  const evidence = useQueries({
    queries: refs.map(({ fileId, key }) => ({
      queryKey: ["file-evidence", fileId, key],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchJson<TableEvidence>(
        `/api/files/${encodeURIComponent(fileId)}/evidence?cell=${key}`, { signal }),
      retry: false, staleTime: 60_000, gcTime: 0, refetchOnWindowFocus: false,
    })),
  });
  const links = tableLinks(sources);
  for (const [i, result] of evidence.entries()) {
    const cell = result.data?.cell;
    if (cell?.key === refs[i].key && cell.page === refs[i].page) {
      links.push({ ...cell, title: refs[i].title, href: tableHref(refs[i].fileId, cell) });
    }
  }
  return <MarkdownContent className={className} content={content} intelligentUISlots tableCitations={links} />;
}
