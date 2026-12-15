import { chapterOf, type ReviewPage } from "./review-evidence";

function numericChapter(name: string) {
  return chapterOf(name) ?? /^(\d{1,2})\.\d{1,2}(?:\s|[^\d.])/u.exec(name.normalize("NFKC").trim())?.[1];
}

/** Only a per-chapter quantity is actionable. Never trim a per-section or open-ended task. */
export function chapterSample(request: string, names: readonly string[]) {
  if (!/每(?:个)?(?:实际)?章(?:节)?|各章(?:节)?/u.test(request) ||
      /每(?:个|一)?(?:小)?节|各小节|至少|不少于|以上|每份|每个文件/u.test(request) ||
      !/表格|核对表/u.test(request) || !/原句|原文/u.test(request)) return;
  const count = /(?:总?共|合计|每(?:个)?(?:实际)?章(?:节)?(?:各)?(?:选|取|列出)?)\s*([一二两三四五六七八九十]|\d{1,2})\s*条/u.exec(request)?.[1];
  if (!count) return;
  const amount = Number(count) || "零一二三四五六七八九十".indexOf(count.replace("两", "二"));
  const chapters = [...new Set(names.map(numericChapter).filter((id): id is string => !!id))].sort((a,b) => Number(a) - Number(b));
  if (amount < 1 || amount > 10 || chapters.length < 2 || chapters.length > 60) return;
  return { amount, chapters };
}

type Sample = NonNullable<ReturnType<typeof chapterSample>>;
const compact = (s: string) => s.normalize("NFC").replace(/\s/g, "");

/** Keep a requested sample distributed across each chapter, using only rows
 * already grounded in the same authorized file/page. Never manufacture rows.
 */
export function fitReviewTable(draft: string, pages: readonly ReviewPage[], sample: Sample) {
  const lines = draft.trim().split(/\r?\n/);
  const header = lines[0];
  if (!/^\|.*(?:文件名|课件名).*\|.*页码.*\|.*(?:原句|原文)/.test(header) ||
      header.split("|").filter(c => c.trim()).length !== 4 || !/^\|[|:\s-]+$/.test(lines[1] ?? "") ||
      lines.slice(2).some(l => !l.trim().startsWith("|"))) return draft;
  lines[1] = "| --- | --- | --- | --- |";
  if (lines.length <= 2 + sample.amount * sample.chapters.length) return lines.join("\n");
  const groups = new Map(sample.chapters.map(key => [key, [] as string[]]));
  const index = new Map<string, string | null>();
  for (const { name, page, text } of pages) {
    const key = JSON.stringify([compact(name), page]);
    index.set(key, index.has(key) ? null : compact(text));
  }
  for (const row of lines.slice(2)) {
    const cells = row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(c => c.trim());
    if (cells.length !== 4) continue;
    const [, name, label, quote] = cells;
    const group = groups.get(numericChapter(name) ?? "");
    const page = Number(label.replace(/^第\s*|\s*页$/gu, ""));
    const verbatim = compact(quote);
    if (!group || !Number.isInteger(page) || verbatim.length < 8 || verbatim.length > 25 ||
        !index.get(JSON.stringify([compact(name), page]))?.includes(verbatim) || group.includes(row)) continue;
    group.push(row);
  }
  const selected = lines.slice(0, 2);
  for (const rows of groups.values()) {
    if (rows.length < sample.amount) return lines.join("\n");
    for (let i = 0; i < sample.amount; i++) {
      const position = sample.amount === 1 ? 0.5 : i / (sample.amount - 1);
      selected.push(rows[Math.round(position * (rows.length - 1))]);
    }
  }
  return selected.join("\n");
}
