import { describe, expect, it } from "vitest";
import { auditExercises, exerciseContract, learningReview, reviewExercises } from "./exercise-review";
import { inlineStudyRequest, learningGuidance, learningIntent, singleDiagramQuestion, subjectGuidance, withholdSolutions } from "./learning-intent";

const query = "根据第四讲表格内容生成两道单选题，每题四个选项，最后统一附答案和解析。";
const questions = [
  "**1.** 平均访问时间最短的是？", "A. LRU", "B. LFU", "C. FIFO", "D. Random",
  "### 第 2 题　10000 次访问中，命中率为 91.1% 的算法命中几次？",
  "（Ａ）8340", "（Ｂ）8720", "（Ｃ）9110", "（Ｄ）9370",
].join("\n");
const key = "\n\n## 参考答案\n1. A — 12.4 ns（第 2 页）\n2. **C** — 10000 × 91.1%（第 2 页）";
const answer = questions + key;
const contract = { questions: 2, options: 4, hidden: false };
const signal = new AbortController().signal;

describe("learning requests", () => {
  it.each([
    ["按章节整理第四讲讲义，保留表格指标、单位和原始页码。不要出题，不要制定复习计划。", "outline"],
    ["把第一章讲义变成练习题，最后检查题目条件够不够。", "practice"],
    ["校对这套已经生成的练习题和答案", "check_practice"],
    ["检查已有题目的评分点，不要再出题", "check_practice"],
    ["检查这道题的解法，只指出最先出现的分歧，别给答案", "first_hint"],
    ["这道题第一步就错了，请完整解答。", null],
    ["找出代码编译时的第一处错误，不要改代码", null],
    ["列出第 2 题的所有条件", null],
    ["根据文件指出这道题的依据", null],
  ])("classifies %s", (prompt, expected) => {
    expect(learningIntent(prompt)).toBe(expected);
  });
  it("distinguishes source tables from tabular output and mixed assignments", () => {
    expect(exerciseContract(query)).toEqual(contract);
    expect(exerciseContract("照着第 1 题出 3 道单选题，每题两个选项")).toEqual({ questions: 3, options: 2, hidden: false });
    expect(exerciseContract("根据第十二题生成单选题")).toEqual({ questions: undefined, options: 4, hidden: false });
    expect(exerciseContract("出十二道单项选择题，每题三个选项，先别附解析")).toEqual({ questions: 12, options: 3, hidden: true });
    for (const request of ["先出选择题再出多选题", "用表格给我 5 道选择题", "单选题，请一次只出一题", "按照指定格式出两道单选题", "出三道单选题和两道证明题"]) {
      expect(exerciseContract(request)).toBeNull();
    }
  });
  it("reserves direct visual answers for a single scoped diagram without a follow-up action", () => {
    const name = "01-直流电路.png";
    const question = "请解 01-直流电路.png，求图中电流和电压的方向。";
    expect(singleDiagramQuestion(question, name)).toBe(true);
    for (const suffix of ["结合讲义", "放大局部", "请保存成 Word", "联网检索", "和上一张比较"]) {
      expect(singleDiagramQuestion(question + suffix, name)).toBe(false);
    }
  });
  it("only takes the inline path for a short, text-based learning task", () => {
    expect(inlineStudyRequest("practice", query)).toBe(true);
    expect(inlineStudyRequest("outline", "按章节整理第四讲讲义")).toBe(true);
    expect(inlineStudyRequest("practice", "根据讲义出三道单选题，导出 Word")).toBe(false);
    expect(inlineStudyRequest("practice", "根据第四讲电路图出题")).toBe(false);
    expect(inlineStudyRequest("practice", "出一道算法题")).toBe(false);
    expect(inlineStudyRequest("first_hint", "第四讲解法的第一处错误")).toBe(false);
  });
  it("keeps requested solutions and separates the subject guidance", () => {
    expect(withholdSolutions("不要只给答案，给出解析")).toBe(false);
    expect(withholdSolutions("出三道单选题，最后只给答案，不要解析")).toBe(false);
    expect(withholdSolutions("出几道练习，只要题目，文末也不要给答案")).toBe(true);
    expect(withholdSolutions("只要试题，不要最后统一给答案")).toBe(true);
    expect(withholdSolutions("出十道题，先别给出任何答案，等我自己做完")).toBe(true);
    expect(withholdSolutions("出三道题，做完后再给我答案")).toBe(true);
    expect(withholdSolutions("不要在每题后给答案，最后统一给答案")).toBe(false);
    expect(learningGuidance("practice", query)).toContain("参考答案");
    expect(subjectGuidance("三相电路列式")).toContain("交点");
    expect(subjectGuidance("检查论文论证")).toContain("因果");
    expect(subjectGuidance("论文只做排版")).toBe("");
    expect(subjectGuidance("核对推导")).toContain("跨行");
  });
});

describe("single choice structure", () => {
  it("accepts a normal set with Markdown emphasis and full-width choices", () => {
    expect(auditExercises(answer, contract)).toEqual({ count: 2, issues: [] });
    expect(reviewExercises(answer, contract)).toBe(answer);
    expect(reviewExercises("请先提供需要出题的章节。", contract)).toBe("请先提供需要出题的章节。");
  });
  it.each([
    [answer.replace("2 题", "1 题"), "题号不连续"],
    [answer.replace("B. LFU\n", ""), "第 1 题选项"],
    [answer.replace("B. LFU", "B. LRU"), "第 1 题有空白或重复选项"],
    [answer.replace("1. A —", "1. E —"), "第 1 题缺少唯一"],
    [answer + "\n2. C", "第 2 题缺少唯一"],
    [answer + "\n3. B", "部分答案没有对应题号"],
    [answer.replace("1. A —", "1. A、B —"), "第 1 题缺少唯一"],
    [answer.replace("1. A —", "1. AB —"), "第 1 题缺少唯一"],
  ])("reports a precise structural issue for %s", (draft, issue) => {
    expect(reviewExercises(draft, contract)).toContain(issue);
  });
  it("reports missing questions without guessing the answer", async () => {
    const reviewed = await learningReview("practice", query.replace("两道", "3 道"))?.reviewDraft(answer, signal);
    expect(reviewed).toContain("要求 3 题，识别到 2 题");
    expect(reviewed).toContain("A. LRU  \nB. LFU");
    expect(reviewed?.replace(/  \n/g, "\n")).toContain(answer);
  });
  it("filters the answer section, inline checks and multi-line explanations without deleting the next question", async () => {
    const review = learningReview("practice", query.replace("最后统一附", "不要给"))!;
    expect(review.hidden).toBe(true);
    const noisy = questions.replace("A. LRU", "A. LRU ✅").replace("D. Random", "D. Random\n**正确答案：A**\n解析：LRU 最快\n只要比较 12.4 ns 就知道了。") + key;
    expect(await review.reviewDraft(noisy, signal).then(draft => draft.replace(/  \n/g, "\n"))).toBe(questions);
    expect(await review.reviewDraft(questions + "\n【参考答案】\n1. A\n2. C", signal).then(draft => draft.replace(/  \n/g, "\n"))).toBe(questions);
  });
  it("keeps numbered explanations and explicit option marks out of self-tests", async () => {
    const review = learningReview("practice", "出两道单选题，不要给答案")!;
    const noisy = questions.replace("A. LRU", "✅ A. LRU").replace("C. FIFO", "C. FIFO ❌").replace("D. Random", "D. Random\n> **答案：A**\n1. 由 12.4 ns 知 LRU 最快。\n2. 排除 LFU。")
      .replace("（Ｃ）9110", "（Ｃ）9110 **（正确）**") + "\n**解析**：\n1. 命中 9110 次，所以应选 C。";
    expect((await review.reviewDraft(noisy, signal)).replace(/  \n/g, "\n")).toBe(questions);
    expect((await review.reviewDraft(questions + "\n1. 答案为 A\n2. 答案为 C", signal)).replace(/  \n/g, "\n")).toBe(questions);
  });
  it.each([
    "等我作答后给出答案", "等我答完后再给答案", "先隐藏答案", "答案先不放出来",
    "我要独立作答。", "让我独立作答。", "我想先自己做。", "答案暂时保密", "答案等我做完再说", "我交卷后再公布答案", "等我回答，再给我解析",
  ])("respects delayed disclosure: %s", async phrase => {
    const request = "出两道单选题，" + phrase;
    expect(learningIntent(request)).toBe("practice");
    const review = learningReview("practice", request)!;
    expect(review.hidden).toBe(true);
    for (const leak of ["正确的是 B", "故选 B。", "因此应选 A", "答案汇总：1.B 2.C", "### **参考答案一览**：1.A", "故选（B）", "B 项正确。"]) {
      const visible = await review.reviewDraft(questions + "\n" + leak, signal);
      expect(visible.replace(/  \n/g, "\n")).toBe(questions);
    }
  });
  it("preserves an explicit request to show solutions", () => {
    expect(withholdSolutions("出三道题，不要隐藏答案")).toBe(false);
    expect(withholdSolutions("出题，题后不写答案，文末统一给出答案")).toBe(false);
  });
  it("stops at a marked later step in the same paragraph or a following heading", async () => {
    const step = "第一处错误在展开括号。括号外的因子作用于哪几项？";
    const hint = learningReview("first_hint", "只指出第一处错误")!;
    for (const extra of ["\n## 后续步骤\n移项", " 正确答案是 4。", " 继续计算可得 x = 4。", "\n2. 接下来，移项。", "\n**第二处错误** 在移项。", "\n\n接下来，移项并除以 2。"]) {
      expect(await hint.reviewDraft(step + extra, signal)).toBe(step);
    }
    expect(await hint.reviewDraft("答案：4", signal)).not.toContain("4");
    await expect(hint.reviewDraft(step, AbortSignal.abort())).rejects.toThrow();
  });
});
