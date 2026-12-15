import { safeTextPrefix } from "@/lib/text-boundary";
import type { auditReview, ReviewPage } from "./review-evidence";
import { algebraReviewHints } from "./review-algebra";
import { conditionReviewHints, conditionReviewPriority } from "./review-conditions";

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
      if (heading.test(lines[i - 1])) break;
      const cited = audit.citedPages.get(i);
      if (cited) return cited;
      if (/^\s*\|/.test(lines[n - 1])) break;
    }
  }
  return [];
}

function terms(text: string) {
  const s = text.toLowerCase().replace(/\s/g, "");
  return new Set([...s.matchAll(/(?=([\p{Script=Han}]{2}))|[a-z]{2,}|[0-9]+(?:-\d+)+/gu)].map(m => m[1] || m[0]));
}

/** Reread the most relevant of the explicitly cited pages, including broad ranges. */
export function focusedPages(lines: string[], targets: number[], audit: Audit, limit: number) {
  const cache = new Map<ReviewPage, Set<string>>();
  const added = new Set<ReviewPage>();
  const ranked = targets.slice(0, 24).map(n => {
    const keys = terms(lines[n - 1].slice(0, 1100));
    return nearbyPages(lines, n, audit).map(p => {
      const words = cache.get(p) ?? terms(p.text.slice(0, 1600));
      cache.set(p, words);
      let score = 0;
      for (const key of keys) if (words.has(key)) score++;
      return { p, score };
    }).sort((a, b) => b.score - a.score);
  });
  let out = "";
  for (let i = 0; i < 3; i++) for (const list of ranked) {
    const p = list[i]?.p;
    if (!p || added.has(p)) continue;
    added.add(p);
    const label = "《" + safeTextPrefix(p.name.replace(/[\r\n]/g, " "), 150) + "》第" + p.page + "页\n";
    const width = Math.min(680, limit - out.length - label.length - 1);
    if (width < 80) return out;
    out += label + safeTextPrefix(p.text, width) + "\n";
  }
  return out;
}

export function reviewWindows(lines: string[], audit: Audit, longReview: boolean) {
  const risks: Risk[] = [];
  let formulas = 0;
  if (!audit.checkedQuotes) lines.forEach((line, i) => {
    if (line.length > 1100 || !line.trim() || heading.test(line)) return;
    const isFormula = formula.test(line);
    if (isFormula) formulas++;
    const algebra = isFormula ? algebraReviewHints(line) : [];
    const score = algebra.length ? 4 : conditionReviewPriority(line);
    if (score) risks.push({ n: i + 1, score, hints: [...algebra, ...conditionReviewHints(line)] });
  });
  const size = lines.reduce((sum, line) => sum + line.length, 0);
  const split = longReview && (formulas >= 12 || risks.length >= 12);
  const count = split && size >= 12000 ? (size >= 28000 ? 3 : 2) : 1;
  const cuts = boundaries(lines, count);
  return cuts.slice(1).map((end, i) => {
    const start = cuts[i];
    const ranked = risks.filter(r => r.n > start && r.n <= end).sort((a,b) => b.score - a.score).slice(0, 22);
    const focus = ranked.map(r => r.n);
    const hints = ranked.map(r => "行" + r.n + " " + safeTextPrefix(r.hints.join(" "), 180)).join("\n");
    const excerpts = focusedPages(lines, focus, audit, 8200);
    return { start, end, focus, hints, excerpts };
  });
}
