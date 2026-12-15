import { describe, expect, it } from "vitest";
import { chapterSample, fitReviewTable } from "./review-table";

const names = ["§1.1 信号.pptx", "§1.2 运算.pptx", "2.1 引言.pptx", "§2.3 变换.pptx"];
const request = "每个实际章节各选前、中、后段各一条，共三条，只输出 Markdown 表格，含原句。";
const pages = names.flatMap(name => [1, 2, 3].map(page => ({ name, page, text: "该页可核对的真实原句" + page })));
const header = "| 考点 | 文件名 | 页码 | 原句 |\n|---|---|---|---|---|---|";
const draft = [header, ...pages.map(p => "| 论断 | " + p.name + " | " + p.page + " | " + p.text + " |")].join("\n");

describe("chapter samples", () => {
  it("counts chapters once and selects existing quotes at the beginning, middle and end", () => {
    const sample = chapterSample(request, names)!;
    expect(sample).toEqual({ chapters: ["1", "2"], amount: 3 });
    const answer = fitReviewTable(draft, pages, sample).split("\n");
    expect(answer).toHaveLength(8);
    expect(answer[1]).toBe("| --- | --- | --- | --- |");
    expect(answer[2]).toContain("§1.1 信号.pptx | 1");
    expect(answer[4]).toContain("§1.2 运算.pptx | 3");
    expect(answer[7]).toContain("§2.3 变换.pptx | 3");
  });

  it("keeps open-ended tables and insufficient evidence intact", () => {
    for (const text of ["每一小节三条，表格，原文", "每章至少三条原文表格", "按章列出原句，越全越好"]) {
      expect(chapterSample(text, names)).toBeUndefined();
    }
    const sample = chapterSample(request, names)!;
    expect(fitReviewTable(draft, pages.slice(0, 8), sample).split("\n")).toHaveLength(14);
    expect(fitReviewTable(draft + "\n其他说明", pages, sample)).toBe(draft + "\n其他说明");
  });
});
