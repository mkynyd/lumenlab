import { safeTextPrefix } from "@/lib/text-boundary";

export type ReviewPage = { name: string; page: number; text: string };

const EVIDENCE_LIMIT = 20_000;
const compact = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
const clean = (s: string) => s.trim().replace(/^[*`《「“"]+|[*`》」”"]+$/gu, "").trim();
const fileEnd = /\.(?:pptx?|pdf|docx?|xlsx?|md|txt|csv|rtf|odp|odt|key|pages|wps|epub)\b/giu;
const pageLabel = /^(?:第\s*)?(\d+(?:\s*(?:[、,，至到~～—–−－-])\s*\d+)*)\s*页/u;

export function chapterOf(title: string): string | undefined {
  const s = title.normalize("NFKC").trim();
  // Do not derive chapter numbers from exercises, proof names, or arbitrary digits.
  const match = /^(?:第\s*([零〇一二三四五六七八九十百两\d]+)\s*章|chapter\s+(\d+)\b|§\s*(\d+)\.\d+)/iu.exec(s);
  const num = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!num) return;
  if (/^\d+$/.test(num)) return String(Number(num));
  let total = 0, digit = 0;
  for (const char of num.replace(/〇/g, "零").replace(/两/g, "二")) {
    if (char === "十" || char === "百") {
      total += (digit || 1) * (char === "百" ? 100 : 10);
      digit = 0;
    } else digit = "零一二三四五六七八九".indexOf(char);
  }
  return String(total + digit);
}

type Reference = { name: string; label: string; quote?: string };
const groupEnd = /^(?:$|[、，,；;。！!？?（(）)：:*`《】]|原句|原文)/u;
const rangeLink = /^\s*[至到~～—–−－-]\s*(?=第|\d|页|《|[至到~～—–−－-]|[、，,；;。]|$)/u;

// Read a single group, accepting both "第1–3页" and "第1页至第3页".
// A dangling or chained range is not evidence for just its first page.
function pageGroup(text: string) {
  const first = pageLabel.exec(text);
  if (!first) return;
  const after = text.slice(first[0].length);
  const link = rangeLink.exec(after);
  if (!link) return { label: first[1], after };
  const end = /^(?:第\s*)?(\d+)\s*页/u.exec(after.slice(link[0].length));
  if (!end || !/^\d+$/.test(first[1])) return { label: "", after };
  const rest = after.slice(link[0].length + end[0].length);
  if (rangeLink.test(rest) || !groupEnd.test(rest.trimStart())) return { label: "", after };
  return { label: first[1] + "–" + end[1], after: rest };
}

function referencePages(tail: string) {
  const suffix = tail.replace(/^[》*`】\s,，:：]+/u, "");
  const first = pageGroup(suffix);
  const labels = first ? [first.label] : [];
  let after = first?.after ?? suffix;
  // Only consume adjacent page groups, never scan ahead through prose or a quote.
  // Keep one reference per file and the existing bounds on the combined list.
  while (first?.label && after) {
    const note = /^\s*(?:（[^（）《》]*）|\([^()《》]*\))/u.exec(after);
    if (note && note[0].search(fileEnd) < 0) after = after.slice(note[0].length);
    const separator = /^\s*[、，,；;]\s*/u.exec(after);
    if (!separator) break;
    const next = pageGroup(after.slice(separator[0].length));
    if (!next) break;
    if (!next.label) {
      labels.length = 0;
      break;
    }
    if (!groupEnd.test(next.after.trimStart())) break;
    labels.push(next.label);
    after = next.after;
  }
  const quote = /^[\s，,：:]*原(?:句|文)[：:]?\s*[“「"]([^”」"]+)[”」"]/u.exec(after)?.[1];
  return { label: labels.join("、"), after, quote, marked: !!first || /^(?:第|至第|到第)/u.test(suffix) };
}

function references(line: string, quoteTable: boolean, explicit = false): Reference[] {
  if (quoteTable && line.startsWith("|")) {
    // Split from the right so math such as |x| in the claim is preserved.
    const cells = line.replace(/\|\s*$/, "").split(/(?<!\\)\|/);
    if (cells.length < 5) return [];
    const [name, page, quote] = cells.slice(-3).map(clean);
    if (/^:?-+:?$/.test(name) || /^(文件名|课件名)/.test(name)) return [];
    const group = page.length <= 180 ? pageGroup(page) : undefined;
    const label = group ? (group.after ? "" : group.label) : page.replace(/^第\s*|\s*页$/gu, "");
    return [{ name, label, quote }];
  }
  const source = /^(?:[-*>\s]*)(?:出处|来源|参考资料|引用)\s*[：:]\s*[*\s]*/u.exec(line);
  if (!source && !line.includes("《")) return [];
  const body = line.slice(source?.[0].length ?? 0);
  const refs: Reference[] = [];
  let start = 0;
  for (const hit of body.matchAll(fileEnd)) {
    const end = hit.index + hit[0].length;
    const part = body.slice(start, end);
    const tail = body.slice(end, end + 180);
    const { label, after, quote, marked } = referencePages(tail);
    const quoted = part.lastIndexOf("《");
    const name = clean(quoted < 0 ? part : part.slice(quoted));
    if (source || (quoted >= 0 && (marked || explicit))) {
      refs.push({ name, label, quote });
    }
    // Advance over the page list first, since it may itself contain separators.
    const offset = label ? end + tail.length - after.length : end;
    const separator = /[；;、，,]/u.exec(body.slice(offset, offset + 180));
    start = separator ? offset + separator.index + 1 : end;
  }
  return refs;
}

type Citation = Reference & { same?: boolean; carry?: boolean };

// Only an unambiguous citation group can authorize the next shorthand. Keep
// simultaneous names together, including “同上第2页、《另一份》第1页”.
function* citations(line: string, quoteTable: boolean): Generator<Citation | undefined> {
  if (quoteTable) {
    yield* references(line, true);
    return;
  }
  // Ignore markers inside file titles and quoted originals. A fresh attribution
  // starts a new group even when two claims are on the same physical line.
  const markers = /《[^《》]*》|“[^“”]*”|「[^「」]*」|"[^"]*"|(出自\s*(?:[:：]\s*)?(?=《)|(?:出自|出处|来源|引用|参见|见)\s*(?:[:：]\s*)?同上|(?:^|(?<=[。；;（(、，,]))\s*同上(?=\s*(?:[:：,，]\s*)?(?:第|\d|[。；;]|$)))/gu;
  let start = 0;
  let same = false, explicit = false;
  function* group(end: number): Generator<Citation | undefined> {
    const part = line.slice(start, end);
    const refs = references(part, false, explicit);
    const names = part.matchAll(fileEnd);
    const hasFile = !names.next().done;
    const multiple = hasFile && !names.next().done;
    // An unlabelled title is not itself proof and cuts off a stale antecedent.
    if (!same && !refs.length && (explicit || hasFile)) yield undefined;
    if (same) {
      const { label, quote } = referencePages(part.slice(0, 180));
      yield { name: "同上", label, quote, same: true, carry: !hasFile };
    }
    for (const ref of refs) yield { ...ref, carry: !same && !multiple };
  }
  for (const m of line.matchAll(markers)) {
    if (!m[1]) continue;
    yield* group(m.index);
    same = m[1].endsWith("同上");
    explicit = !same;
    start = m.index + m[0].length;
  }
  yield* group(line.length);
}

function numbers(label: string): number[] {
  if (!label || label.length > 160 || !/^[\d\s、,，至到~～—–−－-]+$/u.test(label)) return [];
  const result = new Set<number>();
  for (const item of label.split(/[、,，]/u)) {
    const pair = item.split(/[至到~～—–−－-]/u).map(Number);
    const [from, to = from] = pair;
    if (pair.length > 2 || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
        from < 1 || from > to || to - from > 2000 || result.size + to - from > 2000) return [];
    for (let page = from; page <= to; page++) result.add(page);
  }
  return [...result];
}

type FilePages = Map<number, ReviewPage | null>;

/** Only pass pages authorized for the current turn. No lookup outside that snapshot. */
export function auditReview(text: string, pages: readonly ReviewPage[]) {
  const files = new Map<string, FilePages>();
  const aliases = new Map<string, string | null>();
  const chapters = new Map<string, ReviewPage>();
  const byChapter = new Map<string, string>();
  for (const p of pages) {
    if (!p.name.trim() || !Number.isSafeInteger(p.page) || p.page < 1 || !p.text.trim()) continue;
    const file = files.get(p.name) ?? new Map<number, ReviewPage | null>();
    // Two pages for the same title and number cannot establish a unique source.
    file.set(p.page, file.has(p.page) ? null : p);
    files.set(p.name, file);
    const key = compact(p.name);
    aliases.set(key, aliases.has(key) && aliases.get(key) !== p.name ? null : p.name);
    const chapter = /例题|习题|练习|试题|证明|案例|example|exercise/i.test(p.name) ? undefined : chapterOf(p.name);
    if (chapter) {
      byChapter.set(p.name, chapter);
      if (!chapters.has(chapter)) chapters.set(chapter, p);
    }
  }
  const citedPages = new Map<number, ReviewPage[]>();
  const issues: string[] = [];
  const covered = new Set<string>();
  const priority = new Map<ReviewPage, number>();
  const select = (p: ReviewPage, rank: number) => priority.set(p, Math.max(rank, priority.get(p) ?? 0));
  const quoteHits = new Map<ReviewPage, Set<string>>();
  let previous: string | undefined;
  let quoteTable = false, hasQuoteTable = false, checkedReferences = 0, checkedQuotes = 0;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    const title = line.replace(/^#{1,6}\s+/, "");
    const heading = chapterOf(title) ?? (line.startsWith("#") ? /^(\d+)\.\d+\s/u.exec(title)?.[1] : undefined);
    if (heading || /^(?:#|\||(?:\*\*)?(?:§|第[一二三四五六七八九十百零〇两\d]+[章节]|\d+\.\d+\s))/u.test(line)) {
      previous = undefined;
    }
    if (heading && !/未核实|未覆盖|未提供|缺失|缺口|未见/.test(title)) covered.add(heading);
    if (!line.startsWith("|")) quoteTable = false;
    if (line.startsWith("|") && /文件名|课件名/.test(line) && /页码/.test(line) && /原句|原文/.test(line)) {
      quoteTable = hasQuoteTable = true;
      continue;
    }
    const missing: string[] = [];
    for (const ref of citations(line, quoteTable)) {
      if (!ref) {
        previous = undefined;
        continue;
      }
      checkedReferences++;
      const name: string | null | undefined = ref.same ? previous : files.has(ref.name) ? ref.name : aliases.get(compact(ref.name));
      previous = undefined;
      const tag = `第${index + 1}行${ref.same ? "同上" : ""}《${safeTextPrefix(ref.same && name ? name : ref.name, 120)}》`;
      if (ref.same && !name) {
        issues.push(`第${index + 1}行“同上”缺少同节内唯一可定位的前件，请核实文件及页码。`);
        continue;
      }
      if (!name) {
        issues.push(`${tag}${name === null ? "文件名有歧义" : "未匹配授权文件名"}，请核对原名或标未核实。`);
        continue;
      }
      const file = files.get(name)!;
      const chapter = byChapter.get(name);
      if (chapter) covered.add(chapter);
      const ids = numbers(ref.label);
      const located = ids.map(id => file.get(id)).filter((p): p is ReviewPage => !!p);
      if (!ids.length) {
        missing.push(ref.same ? `同上《${name}》` : name);
        for (const p of file.values()) if (p) select(p, 1);
      } else if (located.length !== ids.length) {
        const absent = ids.filter(id => !file.get(id)).slice(0, 6);
        issues.push(`${tag}第${absent.join("、")}页在当前证据中缺失或不唯一，需核对。`);
        // Show the closest real pages on either side, never substitute them for a missing citation.
        for (const id of absent) {
          let before: ReviewPage | undefined, after: ReviewPage | undefined;
          for (const p of file.values()) {
            if (!p) continue;
            if (p.page < id && (!before || p.page > before.page)) before = p;
            if (p.page > id && (!after || p.page < after.page)) after = p;
          }
          if (before) select(before, 6);
          if (after) select(after, 6);
        }
      }
      if (ref.same && (!ids.length || located.length !== ids.length)) continue;
      if (ref.carry && ids.length && located.length === ids.length) previous = name;
      if (located.length) {
        const local = citedPages.get(index + 1) ?? [];
        local.push(...located.slice(0, 80 - local.length));
        citedPages.set(index + 1, local);
      }
      for (const p of located) select(p, ids.length === 1 ? 4 : 2);
      if (ref.quote !== undefined) {
        checkedQuotes++;
        const quote = compact(ref.quote);
        const contains = (p: ReviewPage | null) => p && compact(p.text).includes(quote);
        const match = quote && located.find(contains);
        if (!match && ids.length) issues.push(`${tag}第${ref.label}页未找到连续原句，勿拼接或猜改。`);
        // A same-file match is a lead for review only. Keep the original issue.
        const lead = match || (quote && [...file.values()].find(contains));
        if (lead) {
          const hits = quoteHits.get(lead) ?? new Set<string>();
          hits.add(quote);
          quoteHits.set(lead, hits);
          select(lead, 7);
        }
        if (quoteTable && (quote.length < 8 || quote.length > 25)) issues.push(`${tag}原句长度不在8–25字范围。`);
      }
    }
    if (missing.length) issues.push(`第${index + 1}行未标有效页码：${safeTextPrefix(missing.join("、"), 300)}。不能定位时标未核实。`);
  }
  const missingChapters = [...chapters.keys()].filter(c => !covered.has(c));
  for (const c of missingChapters) {
    issues.push(`未见第${c}章的明确标题或课件出处，请核对章节覆盖。`);
    if (!hasQuoteTable) select(chapters.get(c)!, 5);
  }
  if (!checkedReferences && files.size) issues.push("未识别到可核对的文件及页码出处。");
  const evidence = evidenceText(files, priority, quoteHits, hasQuoteTable);
  return { issues, evidence, citedPages, checkedReferences, checkedQuotes, missingChapters };
}

// Prefer conditions over isolated symbols, including on long pages with a repeated slide header.
const condition = /充要条件|必要条件|充分条件|当且仅当|成立条件|前提|必须|仅当|收敛域|适用范围|provided that|if and only if|necessary condition/iu;
const formula = /[≤≥≠∑∏∫⇒⇔∞]|[\p{L}\d)]\s*=\s*\S|\\(?:frac|int|sum|lim)\b/u;

function excerpt(body: string, quote: string | undefined, allowance: number) {
  if (body.length <= allowance) return body;
  let offset = body.search(condition);
  if (offset < 0) offset = body.search(formula);
  if (quote) {
    // Align NFC and soft breaks before mapping the hit into the displayed excerpt.
    body = body.normalize("NFC");
    const needle = compact(quote);
    const index = compact(body).indexOf(needle);
    if (index >= 0) {
      offset = 0;
      for (let i = 0; i < index && offset < body.length; offset++) {
        if (body[offset] !== " ") i++;
      }
    }
  }
  let start = Math.max(0, Math.min(body.length - allowance, offset - Math.floor(allowance / 3)));
  if (start && /[\uDC00-\uDFFF]/.test(body[start])) start++;
  return safeTextPrefix(body.slice(start), allowance);
}

function evidenceText(
  files: Map<string, FilePages>,
  priority: Map<ReviewPage, number>,
  quotes: Map<ReviewPage, Set<string>>,
  table: boolean,
) {
  const candidates: { page: ReviewPage; order: number; rank: number; cue: number }[] = [];
  for (const file of files.values()) {
    const list = [];
    for (const page of file.values()) {
      if (!page || (table && !priority.has(page))) continue;
      const rank = priority.get(page) ?? 0;
      const cue = condition.test(page.text) ? 2 : formula.test(page.text) ? 1 : 0;
      // A named file without page numbers needs a useful lead even in a range-heavy draft.
      list.push({ page, rank: rank === 1 && cue ? 2 : rank, cue });
    }
    list.sort((a,b) => b.rank - a.rank || b.cue - a.cue || b.page.text.length - a.page.text.length || a.page.page - b.page.page);
    list.forEach((entry, order) => candidates.push({ ...entry, order }));
  }
  candidates.sort((a,b) => b.rank - a.rank || a.order - b.order || b.cue - a.cue || a.page.name.localeCompare(b.page.name));
  // Size the primary pass by the number of individual citations, not the size of the library.
  // Short pages leave room for more range, condition and formula excerpts.
  const singles = candidates.filter(c => c.rank === 4).length;
  const singleWidth = Math.max(144, Math.min(640, Math.floor(EVIDENCE_LIMIT * 0.85 / Math.max(1, singles)) - 32));
  let result = "";
  for (const { page, rank, cue } of candidates) {
    const label = `《${page.name.replace(/[\r\n]/g, " ")}》第${page.page}页\n`;
    const remaining = EVIDENCE_LIMIT - result.length;
    const width = rank >= 5 ? 800 : rank === 4 ? singleWidth : cue ? 260 : 168;
    const allowance = Math.min(width, remaining - label.length - 2);
    if (allowance < 12) continue;
    const body = page.text.replace(/\s+/g, " ").trim();
    const hits = quotes.get(page);
    if (hits && hits.size > 1 && body.length > allowance) {
      const count = Math.min(hits.size, Math.max(1, Math.floor(allowance / 80)));
      const size = Math.floor((allowance + 3) / count) - 3;
      const parts: string[] = [];
      for (const hit of hits) {
        if (parts.some(part => compact(part).includes(hit))) continue;
        parts.push(excerpt(body, hit, size));
        if (parts.length >= count) break;
      }
      result += label + parts.join("\n…\n") + "\n\n";
    } else {
      result += label + excerpt(body, hits?.values().next().value, allowance) + "\n\n";
    }
  }
  return result.trimEnd();
}
