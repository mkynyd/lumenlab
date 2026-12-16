import { createHash } from "node:crypto";
import type { TableEvidence } from "@/lib/files/table-citation";

type Page = { pageNumber: number; text: string; clipped?: boolean };
type Table = {
  headerPage: number;
  number?: string;
  headers: string[];
  rows: Array<{ page: number; cells: string[] }>;
};

const LOW = /最[小短低少]|[Cc]olumn minimum|\bmin(?:imum)?\b/i;
const HIGH = /最[大长高多]|\bmax(?:imum)?\b/i;

export function isTableComparison(query: string) {
  // A filtered/subset comparison or a multi-step calculation needs the full
  // table and normal reasoning. A global minimum could be the wrong answer.
  if (query.length > 240 || /排除|不考虑|除(了|去|开)|以外|之外|只(?:考虑|比较|看|选|取|在)|(?:两|二|三|几)者|[前后第]\s*[\d一二三四五六七八九十]+\s*(?:个|行|项|种|名)|在.+之间|范围内|跳过|去除|删去|舍去|不包括|(?:大|小|高|低|多|少)于|超过|至少|至多|满足|不[计含算超]|剔除|忽略|去掉|条件[下时]|[<>≤≥]|without|except|excluding|at least|at most|only\b/i.test(query)) return false;
  return LOW.test(query) !== HIGH.test(query) && /表[格中里内上]|表\s*\d|[一这该]列|第\s*[\d一二三四五六七八九十]+\s*列|[哪每]种|哪[个一]行|table|column/i.test(query);
}

function normalize(text: string) {
  return text.normalize("NFKC").replace(/[−﹣]/g, "-").trim();
}

function lines(body: string) {
  // Keep empty cells. Merged cells need actual geometry and must not be flattened.
  return normalize(body)
    .replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, table =>
      /\b(?:rowspan|colspan)\s*=\s*["']?(?!1["'\s>])\d/i.test(table) ? "\n[合并单元格]\n" :
      "\n" + table.replace(/\r?\n/g, " ").replace(/<\/tr\s*>/gi, "\n")
        .replace(/<\/t[dh]\s*>/gi, "|").replace(/<tr\b[^>]*>/gi, "|")
        .replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ") + "\n")
    .split(/\r?\n/).map(line => line.replace(/\*\*|__/g, "").trim())
    .filter(line => line && !/^\|?\s*:?-{2,}[\s:|-]*$/.test(line));
}

function splitCells(line: string) {
  if (line.includes("|")) return line.replace(/^\|/, "").replace(/\|$/, "").split("|").map(s => s.trim());
  if (line.includes("\t")) return line.split("\t").map(s => s.trim());
  return line.replace(/\s+([([][^()[\]]{1,16}[)\]])/g, "$1").split(/\s+/);
}

const NUMBER = /^([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(?:\s*([%a-zA-Zμ秒毫分个次元米克千/°℃]+))?$/i;
const CONTINUED = /^(?:续表|表\s*([\d.-]+)\s*[(（]?续|continued(?: table)?)\s*([\d.-]+)?/i;
const TABLE_TITLE = /^(?:表|table)\s*(\d+(?:[.-]\d+)*)/i;
const FOOTER = /^(?:.{0,40}[·•]\s*\d+|(?:第\s*)?\d+\s*(?:页|\/\s*\d+)?|-\s*\d+\s*-)$/;

function isHeader(cells: string[]) {
  return cells.length >= 2 && cells.length <= 16 && cells.every(cell =>
    cell.length > 0 && cell.length <= 96 && !/[。？！，;；!?]/.test(cell) && !NUMBER.test(cell)) &&
    (/名称|算法|项目|类别|型号|方法|方案|策略|地区|指标|序号|实验|模型|组别|时间|列名|name|type|method|algorithm/i.test(cells[0]) ||
     cells.slice(1).some(c => /[([][^()[\]]+[)\]]$/.test(c)));
}

function sameHeader(a: string[], b: string[]) {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

function isRow(cells: string[], width: number) {
  return cells.length === width && cells.every(s => s && s.length <= 96) &&
    cells.slice(1).some(s => NUMBER.test(s));
}

// A footnote, corrupt number or missing value could change the winner.
// Do not turn the prefix ending just before it into a complete table.
function suspectRow(line: string, cells: string[]) {
  return line.includes("|") || line.includes("\t") ||
    cells.slice(1).some(s => /\d/.test(s) || /^(?:N\/?A|NaN|无|缺[失测项]|未[知测]|未记录|[?—–-]+)$/i.test(s));
}

function namesCandidate(query: string, table: Table) {
  const text = normalize(query).toLowerCase().replace(/(?:表|table)\s*\d+(?:[.-]\d+)*/gi, "");
  return table.rows.some(({ cells }) => {
    const label = cells[0].toLowerCase();
    if (/^[a-z0-9]+$/.test(label)) {
      return new RegExp(`(?:^|[^a-z0-9])${label}(?:$|[^a-z0-9])`).test(text);
    }
    return text.replace(/\s/g, "").includes(label.replace(/\s/g, ""));
  });
}

/** Only join adjacent pages if the table reaches the boundary and its shape is preserved. */
function extractTables(pages: readonly Page[]): Table[] {
  if (pages.some(p => p.clipped)) return [];
  const tables: Table[] = [];
  let current: Table | null = null;
  let number: string | undefined;
  let lastPage = 0;
  let previousTop: string[] = [];
  let valid = true;
  function finish() {
    if (current && valid && current.rows.length >= 2 && current.rows.length <= 200 &&
        new Set(current.rows.map(r => r.cells[0])).size === current.rows.length) tables.push(current);
    current = null;
    valid = true;
    number = undefined;
  }

  for (const { text, pageNumber } of pages) {
    const body = lines(text);
    if (FOOTER.test(body.at(-1) ?? "")) body.pop();
    // Some exports repeat the document heading but omit the continuation
    // marker. Skip only an exact adjacent-page prefix, never a data row.
    const top = body.slice(0, 3);
    if (current && pageNumber === lastPage + 1) {
      for (const previous of previousTop) {
        if (body[0] !== previous || previous.length > 80 || CONTINUED.test(previous)) break;
        const caption = previous.match(TABLE_TITLE);
        const cells = splitCells(previous);
        if (caption ? caption[1] !== current.number : isHeader(cells) || suspectRow(previous, cells)) break;
        body.shift();
      }
    }
    previousTop = top;
    // Running page titles can precede the continuation mark. Only skip a
    // small non-tabular heading. A dangling mark later makes this file unsafe.
    const markerIndex = body.findIndex(line => CONTINUED.test(line));
    if (markerIndex > 0) {
      const prefix = body.slice(0, markerIndex);
      if (markerIndex > 3 || prefix.some(line =>
        TABLE_TITLE.test(line) || line.length > 80 || suspectRow(line, splitCells(line)))) return [];
      body.splice(0, markerIndex);
    }
    const marker = body[0]?.match(CONTINUED);
    const continuedNumber = marker?.[1] || marker?.[2];
    if (marker) body.shift();
    if (current) {
      const first = splitCells(body[0] ?? "");
      const repeated = sameHeader(first, current.headers);
      const adjacent = pageNumber === lastPage + 1;
      const mismatch = continuedNumber && number && continuedNumber !== number;
      const aligned = isRow(first, current.headers.length);
      if (!adjacent || mismatch) finish();
      else if (!marker && !repeated && !aligned) {
        // An unfamiliar line before more matching rows may be a running
        // title or a damaged record. Neither justifies a prefix-only answer.
        const width = current.headers.length;
        for (const line of body) {
          if (TABLE_TITLE.test(line)) break;
          const cells = splitCells(line);
          if (sameHeader(cells, current.headers) || isRow(cells, width)) { valid = false; break; }
          if (suspectRow(line, cells)) { valid = false; break; }
        }
        finish();
      }
      else if (repeated) body.shift();
      else if (!aligned) valid = false;
    }
    lastPage = pageNumber;
    for (const [lineIndex, line] of body.entries()) {
      const title = line.match(TABLE_TITLE);
      if (title) {
        finish();
        number = title[1];
        continue;
      }
      const cells = splitCells(line);
      if (current && isRow(cells, current.headers.length)) {
        current.rows.push({ page: pageNumber, cells });
        continue;
      }
      if (isHeader(cells)) {
        if (current) finish();
        current = { headers: cells, headerPage: pageNumber, number, rows: [] };
        continue;
      }
      if (current) {
        // Never publish a partial extremum by silently dropping a ragged or unreadable row.
        const width = current.headers.length;
        const nextRow = body[lineIndex + 1];
        if (suspectRow(line, cells) || (nextRow && isRow(splitCells(nextRow), width))) valid = false;
        finish();
      }
    }
  }
  finish();
  return tables;
}

function describe(header: string) {
  const parts = header.match(/^(.+?)\s*(?:\(([^()]+)\)|\[([^\]]+)\]|\/\s*([a-zA-Zμ%]+))$/);
  return { header: (parts?.[1] ?? header).trim(), unit: (parts?.[2] || parts?.[3] || parts?.[4] || "").trim() };
}

function selectedColumn(query: string, headers: string[]) {
  const q = normalize(query).toLowerCase().replace(/\s/g, "");
  const ordinal = q.match(/第(\d+|[一二三四五六七八九十])列/);
  const index = ordinal && (Number(ordinal[1]) || "零一二三四五六七八九十".indexOf(ordinal[1]));
  const matches = headers.flatMap((s, i) => {
    const name = describe(s).header.toLowerCase().replace(/\s/g, "");
    return i && name && q.includes(name) ? [{ i, name }] : [];
  }).filter(({ name }, _, all) => !all.some(other => other.name !== name && other.name.includes(name)));
  if (matches.length > 1 || (index && matches.length && index !== matches[0].i + 1)) return -1;
  if (index) return index - 1;
  return matches[0]?.i ?? (headers.length === 2 && /^(?:表(?:中|里|格中|内)?)?(?:这[一]?列|该列)(?:的)?最[小短低少大长高多]/.test(q) ? 1 : -1);
}

export function compareTables(input: { fileId: string; runId: string; pages: readonly Page[]; query?: string; key?: string }): TableEvidence[] {
  const { query, key, fileId, runId } = input;
  if (!key && (!query || !isTableComparison(query))) return [];
  const numbers = query ? [...normalize(query).matchAll(/(?:表|table)\s*(\d+(?:[.-]\d+)*)/gi)].map(m => m[1]) : [];
  if (new Set(numbers).size > 1) return [];
  const results: TableEvidence[] = [];
  for (const table of extractTables(input.pages)) {
    if (numbers.length && table.number !== numbers[0]) continue;
    // A named row may narrow, exclude or qualify the requested population.
    // Leave that decision to the full-text path instead of certifying a global result.
    if (query && namesCandidate(query, table)) continue;
    const { headers, headerPage } = table;
    const tableId = createHash("sha256").update(JSON.stringify([fileId, runId, table])).digest("hex");
    const selected = query ? selectedColumn(query, headers) : -1;
    for (let column = 1; column < headers.length; column++) {
      if (query && column !== selected) continue;
      const { header, unit } = describe(headers[column]);
      const rows = table.rows.map(({ page, cells }) => {
        const number = cells[column].match(NUMBER);
        return { page, label: cells[0], value: number?.[1] ?? "", suffix: number?.[2] ?? "" };
      });
      const values = rows.map(row => Number(row.value.replace(/,/g, "")));
      const common = unit || rows[0].suffix;
      if (rows.some(({ value, suffix }) => !value || (suffix && suffix !== common) || (!unit && suffix !== common)) ||
          values.some((n, index) => !Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER ||
            // Do not call values equal after rounding long mantissas or underflow.
            (n === 0 && /[1-9]/.test(rows[index].value.split(/e/i)[0])) ||
            rows[index].value.split(/e/i)[0].replace(/\D/g, "").replace(/^0+/, "").length > 15)) continue;
      const extreme = query && LOW.test(query) ? Math.min(...values) : Math.max(...values);
      for (const [index, row] of rows.entries()) {
        if (query && values[index] !== extreme) continue;
        const hash = createHash("sha256").update(`${tableId}/${column}/${index}`).digest("hex").slice(0, 32);
        if (key && hash !== key) continue;
        const result = {
          cell: { key: hash, page: row.page, row: row.label, header, unit: common, value: row.value },
          headerPage, rowHeader: headers[0],
          rows: rows.map(({ page, label, value }) => ({ page, label, value })),
        };
        if (key) return [result];
        results.push(result);
        if (results.length > 12) return [];
      }
    }
  }
  return results;
}
