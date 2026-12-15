import type { ReviewPage } from "./review-evidence";

const key = (text: string) => text.normalize("NFC").replace(/\s+/gu, "").toLowerCase();
const source = /^(?: {0,3})(?:[-*>]\s*)?(?:\*\*)?(?:出处|来源|参考资料|引用)(?:\*\*)?\s*[：:]\s*(?:\*\*)?/u;
// Restrict synthetic filenames to independently numbered example headings. A
// matching substring, a running header or a mention in prose is not a title.
const heading = /^(?:例题?|习题|练习|案例|example|exercise)\d+(?:[-.]\d+)+$/u;
const citation = /^(\s*)《([^《》\r\n]{1,180})\.(pptx?|pdf|docx?)》(\s*第\s*)([1-9]\d{0,6})(\s*页)(\s*(?:（(?:课件内页序|同上)）)?[。.]?(?:（出处未核实）)?\s*)$/iu;
const safeName = /^[\p{L}\p{M}\p{N}§ .()（）_、，,\-—–\u00a0]+\.(?:pptx?|pdf|docx?)$/iu;

// A standalone first-page placeholder may refer to an embedded example only
// when the same list explicitly cites a containing range in its parent file.
function containingRanges(parts: readonly string[]) {
  const ranges = new Map<string, [number, number][]>();
  for (const part of parts) {
    const match = /^\s*《([^《》]{1,180})》\s*第\s*([1-9]\d{0,6})\s*(?:[–—−~～至-]\s*([1-9]\d{0,6})\s*)?页[。.]?\s*$/u.exec(part);
    if (!match) continue;
    const [, name, start, end] = match;
    const entries = ranges.get(name) ?? [];
    entries.push([Number(start), Number(end ?? start)]);
    ranges.set(name, entries);
  }
  return ranges;
}

/** Resolve only explicit source-list items against this request's authorized page snapshot. */
export function normalizeReviewReferences(draft: string, pages: readonly ReviewPage[]): string {
  if (!pages.length || !draft.includes("《")) return draft;
  const byTitle = new Map<string, ReviewPage | null>();
  const names = new Map<string, string | null>();
  const physical = new Map<string, Set<number>>();
  const repeated = new Set<string>();
  for (const p of pages) {
    const name = key(p.name);
    names.set(name, names.has(name) && names.get(name) !== p.name ? null : p.name);
    const seen = physical.get(name) ?? new Set<number>();
    if (seen.has(p.page)) repeated.add(name);
    seen.add(p.page);
    physical.set(name, seen);
    const text = p.text.trim();
    const lineBreak = text.search(/[\r\n]/);
    const title = key(lineBreak < 0 ? text : text.slice(0, lineBreak));
    if (!heading.test(title)) continue;
    byTitle.set(title, byTitle.has(title) || lineBreak < 0 ? null : p);
  }

  let fence = "";
  return draft.split("\n").map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    const prefix = source.exec(line)?.[0];
    if (!prefix) return line;
    const parts = line.slice(prefix.length).split(/([；;])/u);
    const ranges = containingRanges(parts);
    return prefix + parts.map(part => {
      const ref = citation.exec(part);
      if (!ref) return part;
      const [, space, stem, extension, before, number, after, tail] = ref;
      const title = key(stem);
      const target = byTitle.get(title);
      if (!target || names.has(key(stem + "." + extension))) return part;
      const file = key(target.name);
      if (!Number.isSafeInteger(target.page) || target.page < 1 || names.get(file) !== target.name ||
          repeated.has(file) || target.name.length > 180 || !safeName.test(target.name) ||
          /\.(?:pptx?|pdf|docx?)\b/iu.test(target.name.slice(0, target.name.lastIndexOf("."))) ||
          !file.endsWith("." + extension.toLowerCase())) return part;
      if (Number(number) !== target.page && !(number === "1" &&
          ranges.get(target.name)?.some(([from, to]) => from <= target.page && target.page <= to))) return part;
      return `${space}《${target.name}》${before}${target.page}${after}${tail}`;
    }).join("");
  }).join("\n");
}
