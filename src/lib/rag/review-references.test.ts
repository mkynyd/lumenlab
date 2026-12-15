import { describe, expect, it } from "vitest";
import { normalizeReviewReferences as normalize } from "./review-references";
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
