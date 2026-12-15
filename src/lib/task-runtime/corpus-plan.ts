import { safeTextPrefix } from "@/lib/text-boundary";

export interface CorpusFileSize {
  id: string;
  textCap: number;
}

export interface CorpusWindow {
  fileId: string;
  from: number;
  to: number;
}

export const COMPACT_EVIDENCE_CHARS = 28_000;
const DIGEST_WINDOW_CHARS = 16_000;

/** Assign every character in the bounded source snapshot to a digest node. */
export function planCorpusWindows(files: readonly CorpusFileSize[]): CorpusWindow[][] {
  if (files.reduce((size, file) => size + file.textCap, 0) <= COMPACT_EVIDENCE_CHARS) return [];
  const groups: CorpusWindow[][] = [];
  let current: CorpusWindow[] = [];
  let capacity = DIGEST_WINDOW_CHARS;
  for (const file of files) {
    let from = 0;
    while (from < file.textCap) {
      const to = Math.min(file.textCap, from + capacity);
      current.push({ fileId: file.id, from, to });
      capacity -= to - from;
      from = to;
      if (capacity === 0) {
        groups.push(current);
        current = [];
        capacity = DIGEST_WINDOW_CHARS;
      }
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

/** A length-limited digest is not evidence. Reuse only the original window,
 * keeping a share for every segment and making all omissions explicit. */
export function excerptWindow(segments: readonly string[], limit = 3600) {
  if (!segments.length) return "";
  const notice = "【分段提要超限，以下仅为原文节选，不可据此声称已完整覆盖】";
  const allowance = Math.floor((limit - notice.length) / segments.length) - 2;
  if (allowance < 48) throw new Error("本段文件过多，无法保留必要的原文证据");
  return [notice, ...segments.map(text => {
    if (text.length <= allowance) return text;
    const prefix = safeTextPrefix(text, allowance - 5);
    const end = prefix.lastIndexOf("\n");
    return (end > prefix.length * 0.6 ? prefix.slice(0, end) : prefix) + " […]";
  })].join("\n\n");
}
