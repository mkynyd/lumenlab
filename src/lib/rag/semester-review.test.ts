import { beforeEach, describe, expect, it, vi } from "vitest";
import { correctReview, createSemesterReview } from "./semester-review";
import { snapshotReviewSources } from "./page-excerpts";

const { query, call } = vi.hoisted(() => ({ query: vi.fn(), call: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: query } }));
vi.mock("@/lib/task-runtime/model-call", () => ({ callTaskModel: call }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

const scope = { userId: "u", projectId: "p", conversationId: "c", agentExecutionId: "a" };
const sources = [{ id: "one", originalName: "§1.1 讲义.pdf", parseRunId: "current" }];
const pages = [{ name: sources[0].originalName, page: 2, text: "能量有限且平均功率为零" }];
const entry = { fileId: "one", runId: "current", pageNumber: 2, text: pages[0].text, total: 1 };
const draft = ["## 第一章", "平均功率为一。", "出处：《§1.1 讲义.pdf》第3页", "例题及解法".repeat(60)].join("\n");
const edits = [
  { line: 2, before: "平均功率为一", after: "平均功率为零" },
  { line: 3, before: "第3页", after: "第2页" },
];
const signal = new AbortController().signal;

describe("semester review", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    query.mockResolvedValue([entry]);
    call.mockImplementation(async ({ step }) => ({ costMicros: 100, text: JSON.stringify(
      step.node.nodeKey === "semester-check" ? { accepted: [2, 3] } : { edits },
    ) }));
  });

  it("uses only provided pages, selected file IDs and their original parse runs", async () => {
    const f = { ...sources[0], processingMetadata: { parseRunId: "current" }, enhancementStatus: "none", enhancedContent: null };
    expect(snapshotReviewSources([f, { ...f, id: "not-in-context" }, { ...f, id: "no-page" }],
      ["one", "no-page"], new Map([["one", [entry]], ["not-in-context", [entry]]]))).toEqual(sources);
    const review = createSemesterReview(scope, "全学期期末复习", sources)!;
    expect(review.checklist).toContain("1.1");
    expect(review.checklist).not.toContain("讲义.pdf");
    const answer = await review.reviewDraft(draft, signal);
    expect(answer).toContain("平均功率为零。");
    expect(answer).toContain("第2页");
    expect(answer).not.toContain("未核实");
    expect(query.mock.calls[0][0].values).toEqual(expect.arrayContaining(["u", "p", expect.stringContaining("current")]));
    expect(call).toHaveBeenCalledWith(expect.objectContaining({
      ctx: scope, role: "verifier", prompt: expect.stringContaining(pages[0].text),
    }));
    expect(await review.reviewDraft(draft, signal)).toBe(draft);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1][0].step.budgetMicros).toBe(3_999_900);
  });

  it("prioritizes the precise example named on a changed line before the general excerpts", async () => {
    const input = draft.replace("平均功率为一", "例 2–5–2 平均功率为一");
    query.mockResolvedValue([entry,
      { ...entry, fileId: "ex", runId: "second", pageNumber: 1, text: "原方程与解答" },
      { ...entry, fileId: "aux", runId: "third", pageNumber: 1, text: "辅助问题" },
    ]);
    const review = createSemesterReview(scope, "期末复习", [
      ...sources, { id: "ex", originalName: "例2-5-2.pptx", parseRunId: "second" },
      { id: "aux", originalName: "例2-5-20.pptx", parseRunId: "third" },
    ])!;
    await review.reviewDraft(input, signal);
    expect(call.mock.calls[1][0].prompt).toMatch(/^授权资料原页片段\n《例2-5-2.pptx》第1页\n原方程与解答/);
  });

  it("applies no proposed changes when the independent check cannot confirm them", async () => {
    call.mockResolvedValueOnce({ costMicros: 10, text: JSON.stringify({ edits }) }).mockRejectedValueOnce(new Error("timeout"));
    const review = createSemesterReview(scope, "期末复习", sources)!;
    const answer = await review.reviewDraft(draft, signal);
    expect(answer).toContain("平均功率为一。");
    expect(answer).toContain("（出处未核实）");
  });

  it("does not start for ordinary Q&A, exact exports, empty scopes, stale versions or short acknowledgements", async () => {
    expect(createSemesterReview(scope, "请回答这是什么", sources)).toBeUndefined();
    expect(createSemesterReview(scope, "原样导出期末笔记", sources)).toBeUndefined();
    expect(createSemesterReview(scope, "请把期末复习笔记原样转成 Word，保持原文不变", sources)).toBeUndefined();
    expect(createSemesterReview(scope, "不要修改\n生成考点索引", sources)).toBeUndefined();
    expect(createSemesterReview(scope, "全部考点", [])).toBeUndefined();
    query.mockResolvedValue([{ ...entry, runId: "different" }]);
    const review = createSemesterReview(scope, "全部考点", sources)!;
    expect(await review.reviewDraft("已交付", signal)).toBe("已交付");
    expect(query).not.toHaveBeenCalled();
    expect(await review.reviewDraft(draft, signal)).toBe(draft);
    expect(call).not.toHaveBeenCalled();
  });

  it("retains the local check if verification is unavailable and respects cancellation", async () => {
    call.mockRejectedValue(new Error("quota"));
    const review = createSemesterReview(scope, "全部考点", sources)!;
    await expect(review.reviewDraft(draft, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(await review.reviewDraft(draft, signal)).toContain("（出处未核实）");
    expect(correctReview(draft, "truncated", pages).edits).toBe(0);
  });

  it("rejects forged references, code fences, control text, ambiguous anchors and markdown actions", () => {
    const bad = [
      { line: 1, before: "第一章", after: "第九章" },
      { line: 2, before: "平均", after: "[打开](https://example.com)" },
      { line: 2, before: "功率", after: "功率\n:::lumen-ui" },
      { line: 3, before: "第3页", after: "第6页" },
      { line: 4, before: "例题", after: "重复命中" },
      { line: 6, before: "widget", after: "other" },
    ];
    const text = draft + "\n~~~lumenui\nwidget\n~~~";
    expect(correctReview(text, JSON.stringify({ edits: bad }), pages).edits).toBe(0);
  });

  it("keeps a matching table quote fixed while allowing the unsupported assertion to be narrowed", () => {
    const text = "|考点|文件名|页码|原句|\n|不能成立|§1.1 讲义.pdf|2|能量有限且平均功率为零|";
    const changes = [
      { line: 2, before: "能量有限且平均功率为零", after: "能量有限且平均功率" },
      { line: 2, before: "不能成立", after: "平均功率为零" },
    ];
    const result = correctReview(text, JSON.stringify({ edits: changes }), pages);
    expect(result.text).toBe(text.replace("不能成立", "平均功率为零"));
  });
});

it("reserves long output only for broad, multi-file review requests", () => {
  const files = Array.from({ length: 60 }, (_, i) => ({
    ...sources[0], id: String(i), originalName: "§" + (1 + Math.floor(i / 10)) + "." + (i % 10 + 1) + " 讲义.pdf",
  }));
  const guide = "基于项目全部课件整理期末复习资料，按实际章节梳理各节，每节用简短出处注明文件名和页码";
  expect(createSemesterReview(scope, guide, files)?.longReview).toBe(true);
  expect(createSemesterReview(scope, guide, sources)?.longReview).toBe(false);
  expect(createSemesterReview(scope, "复习第1节", files)?.longReview).toBe(false);
  expect(createSemesterReview(scope, "全部课件复习表格，每章三条，列原句", files)?.longReview).toBe(false);
  expect(createSemesterReview(scope, "简短回答全部课件的复习重点", files)?.longReview).toBe(false);
});
