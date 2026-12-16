import { safeTextPrefix } from "@/lib/text-boundary";
import type { auditReview, ReviewPage } from "./review-evidence";
import { algebraReviewHints } from "./review-algebra";
import { inspectConditions } from "./review-conditions";

type Audit = ReturnType<typeof auditReview>;
type Risk = { n: number; score: number; hints: string[] };

const heading = /^\s*#{1,6}\s/;
const formula = /\$[^$\n]{2,}\$|\\(?:frac|lim|int|sum)\b|[∮∫∑⇔]|[a-z0-9)]\s*=\s*\S/iu;

// Preserve line IDs and prefer cutting at the nearest section boundary.
function boundaries(lines: string[], count: number) {
  let size = 0;
  const offsets = lines.map(line => {
    const start = size;
    size += Buffer.byteLength(line) + 5;
    return start;
  });
  const cuts = [0];
  for (let i = 1; i < count; i++) {
    const target = size * i / count;
    let best = -1, distance = Infinity;
    for (let k = cuts[cuts.length - 1] + 1; k < lines.length; k++) {
      const gap = Math.abs(offsets[k] - target) + (heading.test(lines[k]) ? 0 : size / count * 0.18);
      if (gap < distance) { best = k; distance = gap; }
    }
    if (best > 0) cuts.push(best);
  }
  return [...cuts, lines.length];
}

// A source list usually follows the section. Do not take another section's
// evidence when the page is absent. A table row has its own explicit source.
function nearbyPages(lines: string[], n: number, audit: Audit) {
  for (const dir of [1, -1]) {
    for (let i = n; i > 0 && i <= lines.length && Math.abs(i - n) <= 55; i += dir) {
      const raw = lines[i - 1];
      if (heading.test(raw) || (i !== n && (dir === 1 ? newItem.test(raw) : newItem.test(lines[i])))) break;
      const cited = audit.citedPages.get(i);
      if (cited) return cited;
      if (divider.test(lines[n - 1]) || divider.test(raw)) break;
    }
  }
  return [];
}

const divider = /^\s*(?:\||```|~~~|---|\*\*\*|(?:\*\*)?(?:出处|来源|参考资料|参考文献)\s*[:：])/;
const newItem = /^\s*(?:[-+*]\s+|(?:\*\*)?(?:例题?|习题|练习|第)\s*[\d一二三四五六七八九十]|[（(]?\d{1,3}[.、)）]\s)/;

/** Only look backwards in the same example. The heading may supply the
 * theorem name, but never an equation borrowed from the preceding section. */
export function reviewClaim(lines: string[], index: number, audit: Audit) {
  const statement = reviewStatement(lines[index], audit);
  const prior: string[] = [];
  const context = { statement, prior };
  if (divider.test(lines[index]) || newItem.test(statement) || audit.checkedQuotes) return context;
  let size = 0;
  for (let i = index - 1; i >= Math.max(0, index - 7) && prior.length < 4; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    if (divider.test(raw) || audit.citedPages.has(i + 1) || (size += raw.length) > 1200) break;
    prior.unshift(raw.replace(/^#{1,6}\s*/, ""));
    if (newItem.test(raw) || heading.test(raw)) break;
  }
  return context;
}

function terms(text: string) {
  const s = text.normalize("NFKC").toLowerCase().replace(/\s/g, "");
  const words = new Set([...s.matchAll(/(?=([\p{Script=Han}]{2}))|[a-z]{2,}|\d+(?:[.-]\d+)+/gu)].map(m => m[1] || m[0]));
  // Keep short mathematical relationships intact. Single variables by
  // themselves are too common to distinguish pages from the same course.
  for (const [expr] of s.matchAll(/[a-z0-9]{1,12}[=+*/−-][a-z0-9]{1,12}/g)) words.add(expr);
  // Retrieval only. A renamed variable gives a useful page candidate,
  // never a proof of equality. Preserve signs, operation order and constants.
  const math = s.replace(/[−﹣]/g, "-").replace(/\\(?:cdot|times)|[·⋅×]/g, "*")
    .replace(/_[{]?[a-z0-9]{1,5}[}]?/g, "");
  for (const [chain] of math.matchAll(/[a-z](?:[+*/-](?:[a-z]|\d{1,5})){2,5}/g)) {
    words.add("op:" + chain.replace(/[a-z]/g, "?"));
  }
  for (const match of math.matchAll(/(?:乘以?|放大|扩大)(\d{1,4})|(\d{1,4})(?:倍|\*?[a-zα-ω](?![a-z]))/gu)) {
    words.add("factor:" + (match[1] ?? match[2]));
  }
  for (const [, noun, number] of math.matchAll(/([\p{Script=Han}]{2})(?:为|等于|保持|维持|取值|为常数|=)(\d{1,5})(?!\d)/gu)) {
    words.add("quantity:" + noun + number);
  }
  if (/时移|延时|时延|平移|推迟/.test(s)) words.add("concept:shift");
  if (/(?:[^。]{1,5}与|和)[^，。]{1,5}之和|[\p{Script=Han}]\+[\p{Script=Han}]/u.test(s)) words.add("concept:sum");
  return words;
}

function similarity(keys: Set<string>, words: Set<string>) {
  let score = 0;
  for (const key of keys) if (words.has(key)) score += key.includes(":") ? 3 : 1;
  return score;
}

// Quote a single continuous excerpt near the matched expression. Avoid
// joining the prefix of a page to an unrelated result at the very bottom.
function excerpt(text: string, width: number, keys: Set<string>) {
  if (text.length <= width) return text;
  let best = 0, rank = 0;
  const step = Math.max(60, Math.floor(width / 2));
  for (let offset = 0; offset < text.length; offset += step) {
    const start = Math.min(offset, text.length - width);
    const score = similarity(keys, terms(text.slice(start, start + width)));
    if (score > rank) { rank = score; best = start; }
    if (start + width === text.length) break;
  }
  return safeTextPrefix(text.slice(best).replace(/^[\uDC00-\uDFFF]/, ""), width);
}

/** Reread the most relevant of the explicitly cited pages, including broad ranges. */
export function focusedPages(lines: string[], targets: number[], audit: Audit, limit: number) {
  const cache = new Map<ReviewPage, Set<string>>();
  const added = new Set<ReviewPage>();
  const ranked = targets.slice(0, 24).map(n => {
    const { statement, prior } = reviewClaim(lines, n - 1, audit);
    const keys = terms(statement.slice(0, 1100));
    const context = terms(prior.join(" ").slice(-480));
    const rankedPages = nearbyPages(lines, n, audit).map(p => {
      const words = cache.get(p) ?? terms(p.text);
      cache.set(p, words);
      const primary = similarity(keys, words);
      const secondary = Math.min(4, similarity(context, words));
      return { p, score: primary * 5 + secondary, keys, words };
    }).sort((a, b) => b.score - a.score);
    // Similar chapter headings often crowd out the worked example.
    // Preserve the best lexical match and reward new evidence after it.
    // Bigrams straddling a particle ("的") are weak evidence for a new concept.
    const missing = new Set([...keys].filter(key => !key.includes("的")));
    const quoted = new Set<string>();
    for (let i = 0; i < Math.min(3, rankedPages.length); i++) {
      if (i > 0) {
        let best = i, score = 0;
        for (let j = i; j < rankedPages.length; j++) {
          const page = rankedPages[j];
          // A duplicated slide may have a different physical page number.
          // Let a distinct page with relevant content take priority.
          if (quoted.has(page.p.text)) continue;
          const rank = page.score + 12 * similarity(missing, page.words);
          if (rank > score) { score = rank; best = j; }
        }
        if (best !== i) rankedPages.splice(i, 0, rankedPages.splice(best, 1)[0]);
      }
      quoted.add(rankedPages[i].p.text);
      for (const key of rankedPages[i].words) missing.delete(key);
    }
    return rankedPages;
  });
  let out = "";
  // Prefer three pages per claim, then spend spare room on tied or
  // adjacent evidence. Repeating a citation must not consume the budget.
  for (let i = 0; i < 6; i++) for (const list of ranked) {
    if (i >= 3 && list[i]?.score !== list[2]?.score) continue;
    const p = list[i]?.p;
    if (!p || added.has(p)) continue;
    added.add(p);
    const label = "《" + safeTextPrefix(p.name.replace(/[\r\n]/g, " "), 150) + "》第" + p.page + "页\n";
    const width = Math.min(680, limit - out.length - label.length - 1);
    if (width < 80) return out;
    out += label + excerpt(p.text, width, list[i].keys) + "\n";
  }
  return out;
}

// A page can quote an overgeneralization word for word. Surface examples
// with an explicit contrasting property as leads, never as proof for a quote.
export function contrastPages(lines: string[], targets: number[], pages: readonly ReviewPage[], audit: Audit) {
  if (!targets.length) return "";
  const candidates: { p: ReviewPage; term: string; context: string; weight: number }[] = [];
  const seen = new Set<string>(), duplicate = new Set<string>();
  const key = (p: ReviewPage) => JSON.stringify([p.name, p.page]);
  for (const p of pages) {
    const id = key(p);
    if (seen.has(id)) duplicate.add(id);
    seen.add(id);
    const text = p.text.slice(0, 1800);
    const matches = text.matchAll(/(?:非|不具备|不具有|不满足|不成立|不能|不)([\p{Script=Han}]{2,5})/gu);
    for (const m of Array.from(matches).slice(0, 6)) {
      const term = m[1].slice(0, 2);
      if (/^(?:一样|一定|同的|是指|是说|可以|仅仅|需要|存在|可能|进行|相同)$/.test(term)) continue;
      const start = Math.max(0, m.index - 140);
      const context = safeTextPrefix(text.slice(start), 420);
      candidates.push({ p, term, context, weight: /反例|示例|例题?|example/i.test(p.name + context) ? 2 : 1 });
    }
  }
  let result = "";
  const used = new Set<ReviewPage>();
  for (const n of targets.slice(0, 12)) {
    const line = reviewStatement(lines[n - 1], audit);
    const own = nearbyPages(lines, n, audit);
    let best: typeof candidates[number] | undefined;
    let rank = 0;
    for (const candidate of candidates) {
      const { term, p, context, weight } = candidate;
      if (!line.includes(term) || used.has(p) || own.includes(p) || duplicate.has(key(p))) continue;
      const score = weight + (/[=⇒∑∫]/.test(context) ? 1 : 0);
      if (score > rank) { rank = score; best = candidate; }
    }
    if (!best || rank < 2) continue;
    const label = safeTextPrefix(best.p.name.replace(/[\r\n]/g, " "), 120);
    const item = "行" + n + " 相关页《" + label + "》第" + best.p.page + "页\n" + best.context + "\n";
    if (result.length + item.length > 2400) break;
    result += item;
    used.add(best.p);
  }
  return result ? "其他页的对照线索，可能不适用。仅用来尝试反驳，不得作为引文表本行依据。\n" + result : "";
}

export function reviewStatement(line: string, audit: Audit) {
  if (!audit.checkedQuotes || !line.trimStart().startsWith("|")) return line;
  return line.trimStart().slice(1).split(/(?<!\\)\|/).slice(0, -4).join("|") || "";
}

// Compare linked formulas within a bounded block. Plain prose and quotation
// tables keep their own claims. Shared hints are not proof of a wrong answer.
export function reviewRisk(lines: string[], index: number, audit: Audit) {
  const { statement, prior } = reviewClaim(lines, index, audit);
  if (divider.test(lines[index]) || audit.checkedQuotes || !prior.length) {
    const local = inspectConditions(statement);
    const algebra = formula.test(statement) ? algebraReviewHints(statement) : [];
    return { score: algebra.length ? 4 : local.priority, hints: [...algebra, ...local.hints] };
  }
  const prefix = prior.join(" ");
  const joined = prefix + " " + statement;
  const conditions = inspectConditions(joined, { prior: prefix, current: statement });
  let algebra = formula.test(statement) ? algebraReviewHints(statement) : [];
  if (!algebra.length && (statement.includes("=") || /^\s*(?:\$\$|\\\])\s*$/.test(statement))) {
    const math = algebraReviewHints(joined);
    if (math.length && !algebraReviewHints(prefix).includes(math[0])) {
      algebra = math.map(hint => hint.replace("同一行定义", "相邻行定义"));
    }
  }
  const hints = [...algebra, ...conditions.hints];
  const score = algebra.length ? 4 : conditions.priority;
  return { score, hints };
}

export function reviewWindows(lines: string[], audit: Audit, longReview: boolean) {
  const risks: Risk[] = [];
  let formulas = 0;
  lines.forEach((raw, i) => {
    const line = reviewStatement(raw, audit);
    if (line.length > 1100 || !line.trim() || heading.test(line)) return;
    const isFormula = formula.test(line);
    if (isFormula) formulas++;
    const { score, hints } = reviewRisk(lines, i, audit);
    if (score) risks.push({ n: i + 1, score, hints });
  });
  const size = lines.reduce((sum, line) => sum + line.length, 0);
  const split = longReview && !audit.checkedQuotes && (formulas >= 12 || risks.length >= 12);
  const count = split && size >= 12000 ? (size >= 28000 ? 3 : 2) : 1;
  const cuts = boundaries(lines, count);
  return cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const ranked = risks.filter(r => r.n > start && r.n <= end).sort((a,b) => b.score - a.score).slice(0, 22);
    const focus = ranked.map(r => r.n);
    const hints = ranked.map(r => "行" + r.n + " " + safeTextPrefix(r.hints.join(" "), 180)).join("\n");
    const excerpts = audit.checkedQuotes ? "" : focusedPages(lines, focus, audit, 8200);
    return { start, end, focus, hints, excerpts };
  });
}
