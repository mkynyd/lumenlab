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

  // Only collapse an intact citation item. Every page in a printed range
  // must exist uniquely in the snapshot. Never bridge gaps in a list.
  function compact(part: string) {
    if (part.length > 600) return part;
    const item = /^(\s*《([^《》]{1,180})》)\s*(第\s*[1-9]\d{0,6}\s*页(?:\s*[、,，至到~～—–−-]\s*第\s*[1-9]\d{0,6}\s*页)+)(\s*[。.]?\s*)$/u.exec(part);
    if (!item) return part;
    const [, prefix, name, label, tail] = item;
    const id = key(name), seen = physical.get(id);
    if (!seen || names.get(id) !== name || repeated.has(id)) return part;
    const list = label.match(/\d+/gu)!.map(Number);
    const range = /[至到~～—–−-]/u.test(label);
    if (range && list.length !== 2) return part;
    const first = list[0], last = list.at(-1)!;
    if (last <= first || last - first >= 100) return part;
    if (!range && list.some((number, i) => number !== first + i)) return part;
    for (let n = first; n <= last; n++) if (!seen.has(n)) return part;
    return prefix + "第" + first + "–" + last + "页" + tail;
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
    const parts = line.slice(prefix.length).split(/([；;])/u).map(compact);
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

const tableNameKey = (name: string) => name.normalize("NFC").replace(/\s+/gu, "");
const plainTableName = (name: string) =>
  name.length <= 180 && name === name.trim() &&
  /^[\p{L}\p{M}\p{N}§ .()（）、，,\-—–\u00a0\u3000]+\.(?:pptx?|pdf|docx?)$/iu.test(name) &&
  !name.includes("..") && !/\.(?:pptx?|pdf|docx?)\b/iu.test(name.slice(0, name.lastIndexOf(".")));

/** Restore the exact uploaded spelling only in a stand-alone, four-column quotation table.
 * A page move needs a verbatim match. Whitespace and NFC equivalents can only veto a move.
 */
export function normalizeTableFilenames(draft: string, pages: readonly ReviewPage[]): string {
  if (!pages.length) return draft;
  const lines = draft.split("\n");
  const rows: { index: number; cells: string[] }[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim() && !rows.length) continue;
    if (!line.trim() && !lines.slice(index).some(rest => rest.trim())) break;
    const cells = line.split(/(?<!\\)\|/u);
    if (cells.length !== 6 || !/^ {0,3}$/u.test(cells[0]) || cells[5].trim()) return draft;
    rows.push({ index, cells });
  }
  if (rows.length < 3 || rows[0].cells.slice(1, 5).map(c => c.trim()).join("|") !== "考点|文件名|页码|原句" ||
      !rows[1].cells.slice(1, 5).every(c => /^:?-{3,}:?$/u.test(c.trim()))) return draft;

  if (rows.length > 602) return draft;
  const files = new Map<string, { name: string; texts: Map<number, string> } | null>();
  for (const { name, page, text } of pages) {
    const id = tableNameKey(name);
    const file = files.get(id);
    // A different spelling colliding after normalization, or a repeated physical
    // page, makes the entire filename ambiguous even when one quote would match.
    if (file === null || (file && (file.name !== name || file.texts.has(page)))) {
      files.set(id, null);
      continue;
    }
    const texts = file?.texts ?? new Map<number, string>();
    texts.set(page, text);
    files.set(id, { name, texts });
  }
  // Keep a pathological table with hundreds of bad labels from scanning a
  // large textbook once per row. Exhaustion leaves the remaining labels alone.
  let searchBudget = 12_000_000;
  for (const { index, cells } of rows.slice(2)) {
    const name = cells[2].trim();
    const label = cells[3].trim();
    const quote = cells[4].trim();
    const length = Array.from(quote.replace(/\s/gu, "")).length;
    if (!cells[1].trim() || !plainTableName(name) || !/^[1-9]\d{0,6}$/u.test(label) ||
        length < 8 || length > 25 || /[\r\n\u2028\u2029]/u.test(quote)) continue;
    const file = files.get(tableNameKey(name));
    if (!file || !plainTableName(file.name)) continue;
    const declared = file.texts.get(Number(label));
    if (!declared?.trim()) continue;
    if (!declared.includes(quote)) {
      // A soft wrap is not a reason to move a quote. Only relocate a literal
      // string within the same file if every other candidate is ruled out.
      const compact = tableNameKey(quote);
      let match: number | undefined;
      for (const [number, text] of file.texts) {
        searchBudget -= text.length;
        if (searchBudget < 0) { match = undefined; break; }
        if (!tableNameKey(text).includes(compact)) continue;
        if (match || !text.includes(quote) || !Number.isSafeInteger(number) || number < 1) {
          match = undefined;
          break;
        }
        match = number;
      }
      if (!match) continue;
      cells[3] = cells[3].replace(label, String(match));
    }
    cells[2] = cells[2].replace(name, () => file.name);
    lines[index] = cells.join("|");
  }
  return lines.join("\n");
}
