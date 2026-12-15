import { describe, expect, it } from "vitest";
import { auditReview } from "./review-evidence";
import { contrastPages, focusedPages, reviewWindows } from "./review-windows";

const pages = [
  { name: "参考.pdf", page: 1, text: "三角形的外接圆" },
  { name: "参考.pdf", page: 2, text: "检查收敛域与极限值" },
  { name: "参考.pdf", page: 3, text: "不能越过标题取页" },
  { name: "重名.pdf", page: 1, text: "第一份" },
  { name: "重名.pdf", page: 1, text: "另一份" },
];

describe("review evidence windows", () => {
  it("prioritizes the cited formula page and skips ambiguous and adjacent sections", () => {
    const lines = ["### 第一节", "收敛域与极限值", "出处：《参考.pdf》第1-2页；《重名.pdf》第1页",
      "### 第二节", "无证据", "### 第三节", "出处：《参考.pdf》第3页"];
    const audit = auditReview(lines.join("\n"), pages);
    const evidence = focusedPages(lines, [2], audit, 1024);
    expect(evidence).toMatch(/^《参考.pdf》第2页\n检查收敛域/);
    expect(evidence).not.toMatch(/重名|第3页/);
    expect(focusedPages(lines, [5], audit, 1024)).toBe("");
    expect(focusedPages(lines, [2], audit, 20)).toBe("");
  });

  it("keeps numbered lines contiguous and raises derivations before general checks", () => {
    const chunk = ["## 定理", "收敛域的必要条件", ...Array(6).fill("对任意 x 有 $x/(x+1)=x/(x+2)$。"), ...Array(19).fill("说明".repeat(260))];
    const lines = [...chunk, ...chunk, ...chunk];
    const audit = auditReview(lines.join("\n"), []);
    const parts = reviewWindows(lines, audit, true);
    expect(parts.map(w => w.start)).toEqual([0, chunk.length, 2 * chunk.length]);
    expect(parts.flatMap(p => lines.slice(p.start, p.end))).toEqual(lines);
    for (const part of parts) {
      expect(part.focus[0]).toBe(part.start + 3);
      expect(part.hints).toContain("不等");
    }
    expect(reviewWindows(lines, audit, false)).toHaveLength(1);
    expect(reviewWindows(lines, { ...audit, checkedQuotes: 6 }, true)).toHaveLength(1);
    expect(reviewWindows(Array(100).fill("说明".repeat(300)), audit, true)).toHaveLength(1);
  });
});

it("only uses distinct unambiguous contrast pages and never treats them as new citations", () => {
  const refs = [
    { name: "讲义.pdf", page: 1, text: "有界必然收敛。非收敛的反例" },
    { name: "练习.pdf", page: 3, text: "不收敛的反例 x=(-1)^n" },
    { name: "补充.pdf", page: 2, text: "不收敛的反例甲" },
    { name: "补充.pdf", page: 2, text: "不收敛的反例乙" },
    { name: "无关.pdf", page: 1, text: "非线性的反例" },
  ];
  const lines = ["有界必然收敛", "出处：《讲义.pdf》第1页"];
  const audit = auditReview(lines.join("\n"), refs);
  const out = contrastPages(lines, [1], refs, audit);
  expect(out).toContain("练习.pdf");
  expect(out).not.toMatch(/讲义|无关|补充/);
  expect(audit.checkedReferences).toBe(1);
  expect(audit.citedPages.get(2)).toEqual([refs[0]]);
});
