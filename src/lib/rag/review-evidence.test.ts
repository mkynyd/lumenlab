import { describe, expect, it } from "vitest";
import { auditReview, type ReviewPage } from "./review-evidence";

const page = (name: string, n = 1, text = "这是当前页上可核对的一段原文。"): ReviewPage =>
  ({ name, page: n, text });
const table = (quote: string, n = "1") =>
  `| 考点 | 文件名 | 页码 | 原句 |
| --- | --- | --- | --- |
| 判别 $|x|$ | 讲义.pdf | ${n} | ${quote} |`;

describe("auditReview", () => {
  it("checks consecutive annotated page groups as one citation per file", () => {
    const result = auditReview(
      "出处：《讲义.pdf》第2页（概述）、第4—5页（例）、第6页；附表.pptx 第1、3页(甲,乙)，第7页",
      [...[2, 4, 5, 6].map(n => page("讲义.pdf", n)), ...[1, 3, 7].map(n => page("附表.pptx", n))],
    );
    expect(result.checkedReferences).toBe(2);
    expect(result.issues).toEqual([]);
    for (const n of [2, 4, 5, 6]) expect(result.evidence).toContain(`《讲义.pdf》第${n}页`);
    for (const n of [1, 3, 7]) expect(result.evidence).toContain(`《附表.pptx》第${n}页`);
  });

  it("reports a later missing page only for its own file, including bare filenames", () => {
    const result = auditReview(
      "来源：讲义.pdf 第2页（概述）、第4—5页（例）、第6页, 附表.pdf 第5页、第8页",
      [page("讲义.pdf", 2), page("讲义.pdf", 4), page("讲义.pdf", 6), page("附表.pdf", 5)],
    );
    expect(result.checkedReferences).toBe(2);
    expect(result.issues).toEqual([
      expect.stringContaining("《讲义.pdf》第5页"), expect.stringContaining("《附表.pdf》第8页"),
    ]);
  });

  it("stops at prose, quote text and the next file, even if the next title starts with a page", () => {
    const result = auditReview([
      "出处：《讲义.pdf》第2页（概述）、第4页，原句：“详见第12页、第13页”。",
      "参见《讲义.pdf》第2页。第99页另有说明。",
      "出处：讲义.pdf 第2页、第9页.pdf 第1页",
      "参考《讲义.pdf》第2页（原文提到第80页），第99页另有说明。",
    ].join("\n"), [page("讲义.pdf", 2), page("讲义.pdf", 4, "详见第12页、第13页"), page("第9页.pdf", 1)]);
    expect(result.checkedReferences).toBe(5);
    expect(result.checkedQuotes).toBe(1);
    expect(result.issues).toEqual([]);
  });

  it("rejects oversized later ranges and does not scan beyond the citation window", () => {
    const pages = [page("讲义.pdf")];
    expect(auditReview("出处：讲义.pdf 第1页、第2—999999页", pages).issues.join()).toContain("未标有效页码");
    expect(auditReview("出处：讲义.pdf 第1页（" + "长".repeat(500) + "）、第9页", pages).issues).toEqual([]);
  });

  it("checks mixed lists and ranges against physical pages, not just the largest page number", () => {
    const result = auditReview("出处：讲义.pdf 第1、3—5页；《例2-1.pptx》第 1 页；解答.docx", [
      ...[1, 3, 5].map(n => page("讲义.pdf", n)), page("解答.docx"),
    ]);
    expect(result.checkedReferences).toBe(3);
    expect(result.issues).toEqual([
      expect.stringContaining("第4页"), expect.stringContaining("未匹配授权文件名"), expect.stringContaining("解答.docx"),
    ]);
    expect(result.evidence).not.toContain("例2-1");
  });

  it("accepts canonical accented names and spacing, without guessing aliases or ambiguous pages", () => {
    const result = auditReview("出处：《café 01.pptx》第1页；资料.pdf 第1页；别名.pdf 第1页", [
      page("cafe\u0301 01.pptx"), page("资料.pdf", 1, "内容甲"), page("资料.pdf", 1, "内容乙"),
    ]);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toContain("不唯一");
    expect(result.evidence).not.toMatch(/内容甲|内容乙/);
  });

  it("locates a contiguous quote near the end, ignoring layout spaces, and keeps the quote visible", () => {
    const result = auditReview(table("这是当前页上可核对的原句"), [
      page("讲义.pdf", 1, "正文 ".repeat(800) + "这是当前页上\n可核对的原句"),
    ]);
    expect(result.checkedQuotes).toBe(1);
    expect(result.issues).toEqual([]);
    expect(result.evidence).toContain("这是当前页上 可核对的原句");
  });

  it("rejects fragments stitched across pages, wrong-page and overlong quotes", () => {
    const pages = [page("讲义.pdf", 1, "只有上半句"), page("讲义.pdf", 2, "只有下半句和其他内容")];
    for (const [quote, label] of [["只有上半句只有下半句", "1-2"], ["只有下半句和其他内容", "1"]]) {
      expect(auditReview(table(quote, label), pages).issues.join()).toContain("未找到连续原句");
    }
    const quote = "字".repeat(26);
    expect(auditReview(table(quote), [page("讲义.pdf", 1, quote)]).issues.join()).toContain("长度");
  });

  it("detects only chapters in the snapshot, excluding exercises and section gaps", () => {
    const result = auditReview("## 第一章 概念\n出处：《§3.2 变换.pptx》第1页", [
      page("第1章.pptx"), page("§3.2 变换.pptx"), page("Chapter 11 notes.pdf"),
      page("例7-6-1.pptx"), page("第九章习题.pdf"), page("证明第五章定理.pdf"), page("2024.09 笔记.docx"),
    ]);
    expect(result.missingChapters).toEqual(["11"]);
    expect(result.evidence).toMatch(/^《Chapter 11 notes.pdf》/);
  });

  it("does not silently expand malformed or excessive ranges", () => {
    for (const label of ["0", "5-1", "1–999999999", "1—2—3"]) {
      expect(auditReview(`出处：讲义.pdf 第${label}页`, [page("讲义.pdf")]).issues.join()).toContain("未标有效页码");
    }
  });

  it("bounds evidence and skips empty or unnumbered pages", () => {
    const pages = Array.from({ length: 400 }, (_, i) => page(`${i}.pdf`, 1, "🔬".repeat(200)));
    const result = auditReview("出处：399.pdf 第1页", [...pages, page("空.pdf", 1, " "), page("未分页", 0)]);
    expect(result.evidence.length).toBeLessThanOrEqual(20_000);
    expect(result.evidence).toMatch(/^《399.pdf》第1页/);
    expect(result.evidence).not.toMatch(/空.pdf|未分页|[\uD800-\uDFFF]/u);
    expect(auditReview("出处：《他人.pdf》第1页", []).evidence).toBe("");
  });
  it("keeps quote tables scoped to the named files, including leads for missing and wrong pages", () => {
    const quote = "整段原文在同一课件的末尾";
    const pages = [
      ...Array.from({ length: 190 }, (_, i) => page(`第${i + 1}章.pdf`, 1, quote)),
      page("讲义.pdf", 1, "只有题目"),
      page("讲义.pdf", 9, "其他内容".repeat(700) + quote),
    ];
    for (const label of ["", "1", "10"]) {
      const result = auditReview(table(quote, label), pages);
      expect(result.issues[0]).toMatch(/未标有效页码|未找到连续原句|缺失或不唯一/);
      expect(result.evidence).toMatch(/^《讲义.pdf》第9页/);
      expect(result.evidence).toContain(quote);
      expect(result.evidence).not.toContain("章.pdf");
    }
  });

  it("prioritizes both existing neighbors of a hole without claiming the missing page", () => {
    const pages = Array.from({ length: 200 }, (_, i) => page("讲义.pdf", i + 1, "正文".repeat(300)))
      .filter(p => p.page !== 155);
    const result = auditReview("出处：讲义.pdf 第1–200页；讲义.pdf 第154页", pages);
    expect(result.issues.join()).toContain("第155页");
    expect(result.evidence.split("\n\n").slice(0, 2).map(s => s.split("\n")[0]).sort())
      .toEqual(["《讲义.pdf》第154页", "《讲义.pdf》第156页"]);
    expect(result.evidence.match(/第154页/g)).toHaveLength(1);
    expect(result.evidence).not.toContain("第155页");
  });

  it("keeps real names and late conditions and formulas despite a large unrelated library", () => {
    const name = "cafe\u0301 01.pptx";
    const result = auditReview("出处：《café 01.pptx》第3页；讲义.pdf 第1–150页；附表.pdf", [
      ...Array.from({ length: 190 }, (_, i) => page(`${i}.pdf`, 1, "无关".repeat(1000))),
      ...Array.from({ length: 149 }, (_, i) => page("讲义.pdf", i + 1, "目录".repeat(1000))),
      page(name, 3, "🔬".repeat(330) + "成立条件" + "甲".repeat(350)),
      page("讲义.pdf", 150, "引言".repeat(600) + "x≤y"),
      page("附表.pdf", 9, "开头".repeat(300) + "必须满足下述要求"),
    ]);
    expect(result.evidence).toContain(`《${name}》第3页`);
    expect(result.evidence).toContain("成立条件" + "甲".repeat(320));
    expect(result.evidence).toContain("x≤y");
    expect(result.evidence).toContain("必须满足下述要求");
    expect(result.evidence).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(result.evidence.length).toBeLessThanOrEqual(20_000);
  });

  it("retains distant quotes under one physical page label", () => {
    const first = "第一条原文在这里", last = "第二条原文在末尾";
    const text = [table(first), table(last), table(first)].join("\n");
    const { evidence, issues } = auditReview(text, [page("讲义.pdf", 1, first + "中".repeat(2000) + last)]);
    expect(issues).toEqual([]);
    expect(evidence.match(/第1页/g)).toHaveLength(1);
    expect(evidence.match(/第一条原文/g)).toHaveLength(1);
    expect(evidence).toContain(last);
  });
});

describe("same-section shorthand citations", () => {
  const pages = [page("甲.pdf"), page("甲.pdf", 2), page("甲.pdf", 3), page("乙.pdf", 4)];

  it("resolves inline and successive groups to their own line, with a fresh file taking precedence", () => {
    const audit = auditReview([
      "## 章节",
      "甲出自《甲.pdf》第1页。",
      "",
      "结论出自同上 第 2 页。补充出自同上第3页。另一项出自《乙.pdf》第4页。",
      "来源：同上 第4页。",
    ].join("\n"), pages);
    expect(audit.checkedReferences).toBe(5);
    expect(audit.issues).toEqual([]);
    expect(audit.citedPages.get(2)).toEqual([pages[0]]);
    expect(audit.citedPages.get(4)).toEqual([pages[1], pages[2], pages[3]]);
    expect(audit.citedPages.get(5)).toEqual([pages[3]]);
  });

  it("checks page groups and quotes without absorbing unrelated page labels", () => {
    const audit = auditReview("出处：甲.pdf 第1页\n同上第2页（例）、第3页，原句：“出自同上第99页”。第10页另述。", [
      ...pages.slice(0, 2), page("甲.pdf", 3, "出自同上第99页"),
    ]);
    expect(audit.checkedReferences).toBe(2);
    expect(audit.checkedQuotes).toBe(1);
    expect(audit.issues).toEqual([]);
    expect(audit.citedPages.get(2)?.map(p => p.page)).toEqual([2, 3]);
  });

  it.each(["### §1.2 新节", "## 总结", "§1.3 序列", "**第二节 标题**", "1.4 新节"])(
    "never crosses %s", header => {
      const audit = auditReview(`出处：甲.pdf 第1页\n${header}\n出自同上第2页`, pages);
      expect(audit.citedPages.has(3)).toBe(false);
      expect(audit.issues.join()).toContain("第3行");
    },
  );

  it.each(["", "出自《甲.pdf》第1页、《乙.pdf》第4页。", "出自《甲.pdf》第1页。出自《未知.pdf》第1页。",
    "出自《甲.pdf》第1页。出自《乙.pdf》。", "出自《甲.pdf》第1页。\n参见《乙.pdf》。", "出自《甲.pdf》第1页。出自《无后缀》第4页。",
    "出自《甲.pdf》第1页。出自同上第2页、《乙.pdf》第4页。", "出处：甲.pdf 第1、9页"])(
    "declines an absent or ambiguous antecedent: %s", previous => {
      const audit = auditReview(previous + "\n出自同上第2页", pages);
      const line = previous.split("\n").length + 1;
      expect(audit.issues.join()).toContain(`第${line}行`);
      expect(audit.citedPages.has(line)).toBe(false);
    },
  );

  it.each(["第2、9页", "第9页", "第3–2页", "第1-9000页", "", "第" + " ".repeat(200) + "3页"])(
    "does not carry a failed shorthand or accept a partial page list: %s", label => {
      const audit = auditReview(`出自《甲.pdf》第1页。\n出自同上 ${label}。\n出自同上 第2页。`, pages);
      expect(audit.checkedReferences).toBe(3);
      expect(audit.issues).toEqual([expect.stringContaining("第2行"), expect.stringContaining("第3行")]);
      expect([...audit.citedPages.keys()]).toEqual([1]);
    },
  );

  it("does not bind ambiguous page identities or reinterpret a quote-table filename", () => {
    const audit = auditReview("出处：甲.pdf 第1页\n出自同上第2页\n同上第3页", [...pages, page("甲.pdf", 2)]);
    expect(audit.issues.join()).toContain("不唯一");
    expect([...audit.citedPages.keys()]).toEqual([1]);
    const tab = auditReview("出处：甲.pdf 第1页\n" + table("这是当前页上可核对").replace("讲义.pdf", "同上"), pages);
    expect(tab.issues.join()).toContain("未匹配授权文件名");
  });
});

describe("ranges with a page suffix at each endpoint", () => {
  const pages = [1, 2, 3, 4, 5].map(n => page("讲义.pdf", n));

  it.each(["至", "到", "–", "-", "—", "−", "~", "～", "－"])("expands both endpoints linked with %s", link => {
    const result = auditReview(`出处：《讲义.pdf》第 1 页 ${link} 第 5 页。`, pages);
    expect(result.checkedReferences).toBe(1);
    expect(result.citedPages.get(1)).toEqual(pages);
    expect(result.issues).toEqual([]);
  });

  it("checks interior and final pages even on a later annotated group", () => {
    const audit = auditReview("出处：《讲义.pdf》第1页（前言）、第2页至第5页（例）；附录.pdf 第3页",
      [pages[0], pages[1], pages[3], page("附录.pdf", 3)]);
    expect(audit.checkedReferences).toBe(2);
    expect(audit.issues).toEqual([expect.stringContaining("《讲义.pdf》第3、5页")]);
    expect(audit.citedPages.get(1)?.map(p => p.page)).toEqual([1, 2, 4, 3]);
  });

  it("checks shorthand and quote locations across the whole range", () => {
    const audit = auditReview("出自《讲义.pdf》第1页。\n出自同上第2页至第4页，原句：“完整示例在此”。",
      [...pages.slice(0, 2), page("讲义.pdf", 3, "完整示例在此"), pages[3]]);
    expect(audit.checkedQuotes).toBe(1);
    expect(audit.issues).toEqual([]);
    expect(audit.citedPages.get(2)?.map(p => p.page)).toEqual([2, 3, 4]);
    expect(auditReview(table("这是当前页上可核对", "第1页到第3页"), pages).citedPages.get(3)).toEqual(pages.slice(0, 3));
    expect(auditReview(table("这是当前页上可核对", "第1页到第3"), pages).issues.join()).toContain("未标有效页码");
  });

  it.each(["第4页至第2页", "第1页至", "第1页到第", "第1页至第3", "第页至第3页", "至第3页",
    "第1页至第3页至第5页", "第1页至第9000页", "第1页、第2页至第页"])(
    "flags a malformed range without claiming its first page: %s", range => {
      const audit = auditReview(`参见《讲义.pdf》${range}。`, pages);
      expect(audit.issues.join()).toContain("未标有效页码");
      expect(audit.citedPages.has(1)).toBe(false);
    },
  );

  it("never borrows an endpoint from the next file or a quoted passage", () => {
    const audit = auditReview([
      "出处：《讲义.pdf》第1页至《附表.pdf》第5页",
      "出自《讲义.pdf》第1页。正文说第2页至第5页。",
      "出处：讲义.pdf 第1页，原文：“从第2页到第5页”。",
      "出自《讲义.pdf》第1页至今仍有争议。",
    ].join("\n"), [page("讲义.pdf", 1, "从第2页到第5页"), page("附表.pdf", 5)]);
    expect(audit.issues).toEqual([expect.stringContaining("未标有效页码")]);
    expect(audit.citedPages.get(1)).toEqual([page("附表.pdf", 5)]);
    for (const n of [2, 3, 4]) expect(audit.citedPages.get(n)?.map(p => p.page)).toEqual([1]);
  });
});
