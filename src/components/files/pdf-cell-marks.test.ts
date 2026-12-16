import { expect, it } from "vitest";
import { locateCell } from "./pdf-cell-marks";

const view = {
  width: 500, height: 800, scale: 1, rotation: 0,
  convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
};
const cell = { key: "a".repeat(32), row: "LRU", header: "平均访问时间", value: "12.4", unit: "ns", page: 2 };
const word = (str: string, x: number, y: number) => ({ str, transform: [10, 0, 0, 10, x, y], width: 35, height: 10 });
const pair = [word("LRU", 25, 600), word("12.4 ns", 105, 600)];

it("locates exactly one horizontal pair in normalized coordinates", () => {
  const marks = locateCell([...pair, word("12.4", 105, 150)], view, cell);
  expect(marks?.row.top).toBe(marks?.value.top);
  expect(marks?.row.left).toBeCloseTo(4.6);
  expect(marks?.value.left).toBeCloseTo(20.6);
});

it("omits marks for duplicate cells, unrelated baselines, wrong units, partial numbers, rotations and scans", () => {
  for (const items of [[], [...pair, word("12.4", 300, 600)], [pair[0], word("12.4", 105, 540)],
    [pair[0], word("12.4 ms", 105, 600)], [pair[0], word("112.4", 105, 600)]]) {
    expect(locateCell(items, view, cell)).toBeNull();
  }
  expect(locateCell(pair, { ...view, rotation: 90 }, cell)).toBeNull();
});
