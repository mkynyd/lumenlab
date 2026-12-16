"use client";

import { Archive, BookOpen, FileText } from "lucide-react";
import { CitationRow, type CitationSource } from "@/components/ui/citation-row";
import { tableHref, tableRefs } from "@/lib/files/table-citation";
import type { AgentSource } from "@/lib/agent/sources";

const SOURCE_DETAILS = {
  web: ["网页", undefined],
  project_file: ["项目资料", FileText],
  arxiv: ["arXiv", BookOpen],
  sciverse: ["Sciverse", BookOpen],
  artifact: ["项目成果", Archive],
} as const;

function toCitationSource(source: AgentSource, index: number): CitationSource {
  const [label, Icon] = SOURCE_DETAILS[source.type] ?? SOURCE_DETAILS.web;
  let url: URL | undefined;
  if (source.url) {
    try {
      const parsed = new URL(source.url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") url = parsed;
    } catch {
      // Old citations can have labels or malformed URLs. Keep their text readable.
    }
  }
  const [ref] = tableRefs(source);
  const localHref = source.type === "project_file" && source.fileId
    ? (ref ? tableHref(source.fileId, ref) : `/files/${encodeURIComponent(source.fileId)}`)
    : undefined;

  return {
    id: `source-${index}`,
    title: source.title || url?.hostname || source.fileId || `来源 ${index + 1}`,
    domain: url?.hostname.replace(/^www\./, "") || label,
    href: url?.href ?? localHref,
    icon: Icon && <Icon size={12} />,
  };
}

export function ChatSources({ sources }: { sources: AgentSource[] }) {
  return <CitationRow sources={sources.map(toCitationSource)} />;
}
