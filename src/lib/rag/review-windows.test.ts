import { describe, expect, it } from "vitest";
import { auditReview } from "./review-evidence";
import { contrastPages, focusedPages, reviewRisk, reviewWindows } from "./review-windows";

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

  it("returns original text around the cited formula even near the bottom of a long page", () => {
    const tail = "三角形的外接圆半径满足 $R=abc/(4S)$。";
    const refs = [
      { name: "教材.pdf", page: 1, text: "与圆有关的其他定义" },
      { name: "教材.pdf", page: 2, text: "前文的条件。".repeat(410) + tail },
    ];
    const lines = ["已知三角形的外接圆半径", "代入 $R=abc/(4S)$。", "出处：《教材.pdf》第1–2页"];
    const out = focusedPages(lines, [2], auditReview(lines.join("\n"), refs), 410);
    expect(out).toMatch(/^《教材.pdf》第2页/);
    expect(out).toContain(tail);
    expect(out.length).toBeLessThanOrEqual(410);
  });

  it.each([
    ["信号自变量乘以 3", ["信号 f(4t)", "信号 g(3t)"]],
    ["总长 $M + N − 2$", ["总长 p-q+2", "总长 p+q-1", "总长 n_{a}+n_{b}-2"]],
    ["半径等于12", ["半径为122", "半径为12"]],
  ] as const)("matches relationships in %s without replacing quoted variables or numbers", (claim, candidates) => {
    const refs = candidates.map((text, index) => ({ name: "教材.pdf", page: index + 1, text }));
    const lines = [claim, "出处：《教材.pdf》第1-" + refs.length + "页"];
    const out = focusedPages(lines, [1], auditReview(lines.join("\n"), refs), 480);
    expect(out.split("\n").slice(0, 2)).toEqual(["《教材.pdf》第" + refs.length + "页", refs.at(-1)?.text]);
  });

  it("prefers a page containing a new concept over yet another matching heading", () => {
    const candidates = ["电路的固有响应", "电路的固有响应", "电路的固有响应的分析", "激励叠加的例子"];
    const refs = candidates.map((text, i) => ({ name: "讲义.pdf", page: i + 1, text }));
    const lines = ["电路的固有响应的分析与激励", "出处：《讲义.pdf》第1-4页"];
    const out = focusedPages(lines, [1], auditReview(lines.join("\n"), refs), 480);
    const ids = [...out.matchAll(/第(\d+)页/g)].map(m => Number(m[1]));
    expect(ids[0]).toBe(3);
    expect(ids.slice(0, 3)).toContain(4);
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

describe("multi-line derivation review", () => {
  const check = (lines: string[]) => reviewWindows(lines, auditReview(lines.join("\n"), []), false)[0];
  it.each([
    [["## 拉氏收敛域", "只要加权信号在无穷远趋于零。"], "检验趋零"],
    [["### 拉普拉斯变换的终值定理", "若约分后 $sF(s)$ 的全部极点在开左半平面，", "则可求终值。"], "有理单边"],
    [["传递函数取激励与响应变换", "之比。"], "初始状态"],
    [["起始跳变：用冲激函数匹配。", "逐次求导后配平各阶系数直接得到完整响应。"], "奇异项"],
    [["将 $y(n)=a y(n-1)+x(n)$", "等价改写为 $y(n+1)=a y(n)+x(n)$"], "下标变化"],
    [[String.raw`$y(-1)=1$`, String.raw`$Y(z)=\frac{0.05z^2}{(z-1)(z-0.9)}+\frac{0.9y(-1)z}{z-0.9}$`,
      String.raw`故 $\frac{Y}{z}=0.5\frac{z}{z-1}+0.45\frac{z}{z-0.9}$`], "取 z="],
    [["$$", String.raw`\frac{x}{x+1}`, String.raw`=\frac{x}{x+2}`, "$$"], "取 x="],
  ] as const)("checks %j as a connected claim", (lines, expected) => {
    expect(check([...lines]).hints).toContain(expected);
  });
  it.each(["## 另一节", "例 2-1", "出处：《参考.pdf》第1页", "| 边界 |", "```", "---"])(
    "does not reuse a prior example through %s", boundary => {
      const lines = ["例 1-2 将 $y(n)=a y(n-1)+x(n)$", boundary, "等价改写为 $y(n+1)=a y(n)+x(n)$"];
      expect(check(lines).hints).not.toContain("下标变化");
    },
  );
  it("does not let earlier, unrelated conditions consume the current line's hint budget", () => {
    const lines = ["微分方程的齐次解与特解。", "序列时移只改变位置。", "功率信号的平均功率有限。"];
    const result = reviewRisk(lines, 2, auditReview(lines.join("\n"), []));
    expect(result.hints).toHaveLength(1);
    expect(result.hints[0]).toContain("上下界");
    expect(result.score).toBe(3);
  });
  it("never attributes the next numbered example's citation to this example", () => {
    const lines = ["例 1 前提", "收敛域", "例 2 后续问题", "出处：《参考.pdf》第1页"];
    const audit = auditReview(lines.join("\n"), pages);
    expect(focusedPages(lines, [2], audit, 480)).toBe("");
    expect(focusedPages(lines, [3], audit, 480)).toContain("参考.pdf");
  });
  it("leaves a valid cross-line expansion alone and keeps conditions bound to their own example", () => {
    const lines = ["### 拉普拉斯变换的终值定理", "本节使用有理单边拉氏变换。",
      "约分后 $sF(s)$ 的极点均在开左半平面，故可用终值定理。"];
    expect(check(lines).hints).not.toContain("有理单边");
    expect(check(["## 例 1", "零初始状态。", "### 例 2", "传递函数为输出与输入的变换", "之比。"]).hints).toContain("初始状态");
    expect(check([String.raw`$G(z)=\frac{2z}{z-3}$`, String.raw`$\frac{G(z)}{z}=\frac{2}{z-3}$`]).hints).not.toContain("取 z=");
  });
});
