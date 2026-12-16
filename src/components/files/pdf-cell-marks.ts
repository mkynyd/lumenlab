import type { TableCellCitation } from "@/lib/files/table-citation";

type Word = { str: string; transform: number[]; width: number; height: number };
type Box = { left: number; top: number; width: number; height: number };
type Viewport = {
  width: number; height: number; rotation: number; scale: number;
  convertToViewportPoint: (x: number, y: number) => number[];
};

function normalized(value: string) {
  return value.normalize("NFKC").replace(/[−﹣]/g, "-").replace(/\s+/g, "");
}

/** Only mark a unique pair of text boxes on the same baseline. Scans, rotated
 * text and ambiguous duplicate rows fall back to the labelled excerpt. */
export function locateCell(
  items: readonly (Word | { type: string })[], viewport: Viewport, cell: TableCellCitation
): { row: Box; value: Box } | null {
  if (viewport.rotation !== 0) return null;
  type ItemBox = { left: number; baseline: number; height: number; width: number };
  const labels: ItemBox[] = [], values: ItemBox[] = [];
  const label = normalized(cell.row);
  const number = normalized(cell.value);
  for (const item of items) {
    if (!("str" in item) || !item.str || !item.width || !item.height) continue;
    const text = normalized(item.str);
    const isRow = text === label;
    if (!isRow && text !== number && text !== number + normalized(cell.unit)) continue;
    const [a, b, c, d, x, y] = item.transform;
    if (a <= 0 || d <= 0 || Math.abs(b) + Math.abs(c) > 0.01) continue;
    const [left, baseline] = viewport.convertToViewportPoint(x, y);
    const height = item.height * viewport.scale;
    const box = { left, baseline, height, width: item.width * viewport.scale };
    if (isRow) labels.push(box);
    else values.push(box);
  }
  const pairs = labels.flatMap(row => values.filter(v =>
    row.left + row.width <= v.left &&
    Math.abs(row.baseline - v.baseline) <= Math.min(row.height, v.height) * 0.45
  ).map(value => ({ row, value })));
  if (pairs.length !== 1) return null;
  function percent(box: typeof pairs[number]["row"]) {
    const padding = box.height * 0.2;
    return {
      left: 100 * (box.left - padding) / viewport.width,
      top: 100 * (box.baseline - box.height) / viewport.height,
      width: 100 * (box.width + 2 * padding) / viewport.width,
      height: 100 * box.height * 1.35 / viewport.height,
    };
  }
  return { row: percent(pairs[0].row), value: percent(pairs[0].value) };
}
