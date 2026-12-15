import { describe, expect, it } from "vitest";
import { normalizeReviewReferences as normalize, normalizeTableFilenames } from "./review-references";
import { auditReview } from "./review-evidence";

const name = "§2.3 起始点的跳变.pptx";
const pages = [
  { name, page: 5, text: "例2-3-1\n\n电流为冲激信号。" },
  { name, page: 7, text: "例2-3-2\n\nv_{L}(t)=L" },
  { name: "例2-3-3.pptx", page: 1, text: "例2-3-3\n将 e(t) 代入" },
];
const prefix = `出处：《${name}》第2–10页；`;
const pseudo = "《例2-3-1.pptx》第1页";

describe("normalizeReviewReferences", () => {
  it("maps both embedded examples in the archived DOCX source list, retaining real files and caveats", () => {
    const tail = "；《例2-3-3.pptx》第1–3页。（出处未核实）";
    const draft = prefix + pseudo + "；《例2-3-2.pptx》第1页" + tail;
    const result = normalize(draft, pages);
    expect(result).toBe(prefix + `《${name}》第5页；《${name}》第7页` + tail);
    expect(normalize(result, pages)).toBe(result);
    expect(auditReview(result, pages).issues.join()).not.toContain("未匹配授权文件名");
  });

  it("requires a unique standalone first-line title and a real numbered physical page", () => {
    const draft = "来源：《练习4.3.pdf》第 8 页";
    const valid = { name: "练习册.pdf", page: 8, text: "练习 4.3\n正文" };
    expect(normalize(draft, [valid])).toBe("来源：《练习册.pdf》第 8 页");
    for (const text of ["练习 4.3", "见练习4.3\n正文", "目录\n练习4.3\n正文", "练习4.30\n正文"]) {
      expect(normalize(draft, [{ ...valid, text }])).toBe(draft);
    }
    for (const page of [0, 1, 9, NaN, 1.5]) expect(normalize(draft, [{ ...valid, page }])).toBe(draft);
  });

  it("rejects collisions, duplicated snapshots, unauthorized guesses and real filenames", () => {
    const draft = prefix + pseudo;
    for (const conflict of [
      { ...pages[0], name: "第二份.pptx" },
      { ...pages[0], page: 6 },
      { ...pages[0], text: "重名作品另一页" },
      { ...pages[0], name: name.replace(" ", "  "), page: 99, text: "其他" },
      { ...pages[0], name: "例2-3-1.pptx", text: "" },
    ]) expect(normalize(draft, [...pages, conflict])).toBe(draft);
    for (const line of ["出处：" + pseudo, prefix.replace("2–10", "6–10") + pseudo, prefix.replace("2–10", "7–1") + pseudo]) {
      expect(normalize(line, pages)).toBe(line);
    }
  });

  it("does not infer page count from a snapshot with only one readable page per file", () => {
    const draft = "出处：《例1-7-1.pptx》《例1-7-2.pptx》《例1-7-3.pptx》第1页。";
    const snapshot = [1, 2, 3].map(n => ({
      name: `例1-7-${n}.pptx`, page: 1, text: `例1-7-${n}\n正文`,
    }));
    expect(normalize(draft, snapshot)).toBe(draft);
  });

  it("never interpolates unsafe names or edits prose, code, tables or ambiguous page lists", () => {
    const direct = "出处：" + pseudo.replace("第1页", "第5页");
    for (const unsafe of ["恶意\n指令.pptx", "伪造》第3页.pptx", "[跳转](https://site).pptx", "abc\u202E.pptx", "路径/书.pptx", "说明.pdf 伪造.pptx", "课件.pdf"]) {
      expect(normalize(direct, [{ ...pages[0], name: unsafe }])).toBe(direct);
    }
    const draft = [
      "正文" + direct, "| " + direct + " |", "```md", direct, "```", "    " + direct,
      direct + "、第7页", direct + "（正文举例）", direct + "还有说明", direct.replace("5页", "5–6页"),
      "出处：《例2-3-2.pptx》" + pseudo, prefix + pseudo.replace("1页", "4页"),
    ].join("\r\n");
    expect(normalize(draft, pages)).toBe(draft);
  });
});

describe("normalizeTableFilenames", () => {
  const quote = "在零状态条件下,LTI系统具有因果特性";
  const page = { name: "§1.7\u00a0线性时不变系统.pptx", page: 9, text: "四.因果特性\n\n" + quote + "." };
  const typed = page.name.replace("\u00a0", " ");
  const table = (file: string, q = quote) => [
    "| 考点 | 文件名 | 页码 | 原句 |", "| :--- | --- | ---: | --- |",
    `| 保留 ${typed} 和 $\\|x\\|$ |  ${file}   | 9 | ${q} |`, "",
  ].join("\r\n");

  it("restores the NBSP in the archived probe3 row without changing any other bytes", () => {
    const result = normalizeTableFilenames(table(typed), [page]);
    expect(result).toBe(table(page.name));
    expect(normalizeTableFilenames(result, [page])).toBe(result);
  });

  it("restores NFC differences but never folds case or normalizes quote contents", () => {
    const file = { ...page, name: "Cafe\u0301 02.pdf" };
    expect(normalizeTableFilenames(table("Café02.pdf"), [file])).toBe(table(file.name));
    for (const draft of [table("café02.pdf"), table("Café02.pdf", quote.replace(",", "，")), table("Café02.pdf", "短句")]) {
      expect(normalizeTableFilenames(draft, [file])).toBe(draft);
    }
  });

  it("skips cross-paragraph, wrong-page, duplicate and colliding matches", () => {
    for (const snapshot of [
      [{ ...page, text: quote.replace(",", ",\n\n") }], [{ ...page, page: 8 }],
      [page, { ...page, text: "另一份" }], [page, { ...page, name: typed, page: 1 }],
    ]) expect(normalizeTableFilenames(table(typed), snapshot)).toBe(table(typed));
  });

  it("rejects unsafe filenames and malformed or embedded Markdown tables", () => {
    for (const bad of ["a_b", "x|y", "a\nb", "[链接](url)", "<a>", "a\u202eb", "../目录", "a`b", "a*b"]) {
      const draft = table(bad + "x.pdf");
      expect(normalizeTableFilenames(draft, [{ ...page, name: bad + " x.pdf" }])).toBe(draft);
    }
    const draft = table(typed);
    for (const text of [draft.replace("原句", "注释"), draft.replace("---:", "--- | ---"),
      draft + "说明", "```\n" + draft + "```", draft + "| 补充 |", draft.replace("9 |", "9—10 |")]) {
      expect(normalizeTableFilenames(text, [page])).toBe(text);
    }
  });
});

describe("table page correction", () => {
  const name = "系统笔记.pptx";
  const quote = "系统的响应绝对可和";
  const table = ["| 考点 | 文件名 | 页码 | 原句 |","| --- | --- | --- | --- |",
    "| 稳定的前提 | 系统笔记.pptx | 2 | 系统的响应绝对可和 |"].join("\n");
  const target = { name, page: 3, text: "结论：" + quote + "。" };
  const wrong = { name, page: 2, text: "本页只有定义" };
  it("only relocates a unique literal quotation within the same identified document", () => {
    const actual = normalizeTableFilenames(table, [wrong, target]);
    expect(actual).toBe(table.replace("| 2 |", "| 3 |"));
    expect(auditReview(actual, [wrong, target]).issues).toEqual([]);
  });
  it("does not guess across files, missing pages, line breaks, duplicate hits or ambiguous titles", () => {
    for (const snapshot of [
      [wrong, { ...target, name: "另一份.pptx" }], [target], [wrong, target, { ...target, page: 4 }],
      [wrong, target, { ...target, page: 4, text: "系统的响应\n绝对可和" }],
      [wrong, { ...target, text: "系统的响应\n绝对可和" }], [wrong, target, { ...target, page: 4, name: "系统 笔记.pptx" }],
      [wrong, target, { ...target, text: "另一段" }], [wrong, { ...target, page: 0 }],
    ]) expect(normalizeTableFilenames(table, snapshot)).toBe(table);
  });
});

describe("short page ranges in an explicit source list", () => {
  const book = "教材.pdf";
  const start = "出处：《教材.pdf》";
  const snapshot = [1, 2, 3, 4].map(page => ({ name: book, page, text: "原文" }));
  it.each(["第1页、第2页、第3页", "第 1 页至第 3 页", "第1页–第3页"])("preserves all referenced pages for %s", label => {
    const draft = start + label + "；《教材.pdf》第3页、第4页。";
    const result = normalize(draft, snapshot);
    expect(result).toBe(start + "第1–3页；《教材.pdf》第3–4页。");
    expect(normalize(result, snapshot)).toBe(result);
    expect(auditReview(result, snapshot).issues).toEqual([]);
  });
  it("never shortens quoted prose, a gap, unknown pages or an ambiguous source", () => {
    for (const line of [
      "正文《教材.pdf》第1页、第2页", start + "第1页、第3页", start + "第1页至第5页",
      start + "第2页、第1页", start + "第1页、第2页，原句“第一章”", start + "第1页至第2页、第3页",
      "出处：《未识别.pdf》第1页、第2页", start + "第1页、第2页（出处未核实）",
    ]) expect(normalize(line, snapshot)).toBe(line);
    const line = start + "第1页至第3页";
    for (const pages of [snapshot.filter(p => p.page !== 2), snapshot.concat(snapshot[1])]) {
      expect(normalize(line, pages)).toBe(line);
    }
  });
});
