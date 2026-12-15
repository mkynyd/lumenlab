import { describe, expect, it } from "vitest";
import { excerptWindow, planCorpusWindows } from "./corpus-plan";

describe("planCorpusWindows", () => {
  it("leaves a small collection in one generation context", () => {
    expect(planCorpusWindows([{ id: "a", textCap: 1200 }, { id: "b", textCap: 1500 }])).toEqual([]);
  });

  it("splits a large file and continues with all later files without gaps", () => {
    expect(planCorpusWindows([{ id: "a", textCap: 17000 }, { id: "b", textCap: 18000 }])).toEqual([
      [{ fileId: "a", from: 0, to: 16000 }],
      [{ fileId: "a", from: 16000, to: 17000 }, { fileId: "b", from: 0, to: 15000 }],
      [{ fileId: "b", from: 15000, to: 18000 }],
    ]);
  });
});

it("backs a truncated digest with bounded primary excerpts, including the last file", () => {
  const result = excerptWindow(["第一份 · 第1页\n" + "🧪".repeat(6000), "末份 · 第9页\n公式成立条件"], 400);
  expect(result).toContain("仅为原文节选");
  expect(result).toContain("第一份 · 第1页");
  expect(result).toContain("末份 · 第9页\n公式成立条件");
  expect(result.length).toBeLessThanOrEqual(400);
  expect(result).not.toMatch(/[\ud800-\udfff]/u);
  expect(() => excerptWindow(["第一份", "末份"], 40)).toThrow("本段文件过多");
});
