import type { AgentSource } from "@/lib/agent/sources";

export type TableCellCitation = {
  key: string;
  page: number;
  row: string;
  header: string;
  unit: string;
  value: string;
};

export type TableEvidence = {
  cell: TableCellCitation;
  headerPage: number;
  rowHeader: string;
  rows: Array<{ page: number; label: string; value: string }>;
};

export type TableLink = TableCellCitation & { href: string; title: string };
export const CELL_KEY = /^[a-f0-9]{32}$/;

/** Durable replay contains only opaque references. The authenticated reader
 * resolves their labels against the current owned document. */
export function tableRefs(source: AgentSource): Array<{ key: string; page: number }> {
  const cells = source.metadata?.tableCells ?? source.metadata?.tableRefs;
  if (source.type !== "project_file" || !source.fileId || !Array.isArray(cells)) return [];
  return cells.slice(0, 12).flatMap(cell =>
    cell && typeof cell.key === "string" && CELL_KEY.test(cell.key) && Number.isSafeInteger(cell.page) && cell.page > 0
      ? [{ key: cell.key, page: cell.page }] : []);
}

export function tableHref(fileId: string, cell: { key: string; page: number }) {
  return `/files/${encodeURIComponent(fileId)}?page=${cell.page}&cell=${cell.key}`;
}

export function tableLinks(sources?: AgentSource[] | null): TableLink[] {
  return (sources ?? []).flatMap(source => {
    const cells = source.metadata?.tableCells;
    if (source.type !== "project_file" || !source.fileId || !Array.isArray(cells)) return [];
    const file = source.fileId;
    return cells.slice(0, 12).flatMap((cell): TableLink[] => {
      if (!cell || typeof cell !== "object" || typeof cell.key !== "string" ||
          !CELL_KEY.test(cell.key) || !Number.isSafeInteger(cell.page) || cell.page < 1 ||
          ![cell.row, cell.header, cell.unit, cell.value].every(s => typeof s === "string" && s.length <= 100) ||
          !cell.value || !cell.row) return [];
      return [{ ...cell, title: source.title, href: tableHref(file, cell) }];
    });
  });
}
