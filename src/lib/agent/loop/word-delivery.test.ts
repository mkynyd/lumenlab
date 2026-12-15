// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { OUTPUT_RESERVE } from "@/lib/tokens/budget";
import { getModelCatalogEntry } from "@/lib/chat/model-catalog";
import { BailianQwenAdapter } from "../adapters/bailian-qwen-adapter";
import { collect, completed, mockSse, params, tool } from "../adapters/responses-test-helpers";
import { toResponsesToolName } from "../providers/responses/serialize";
import type { ResponsesStreamEvent } from "../providers/responses/types";
import { responsesOutputBudget } from "../providers/responses/adapter-stream";
import { runAgentLoop } from "./agent-loop";
import { requestsDirectWord, WordDeliveryError } from "./word-delivery";

afterEach(() => vi.unstubAllGlobals());

const config = { ...params, directWord: true, model: "deepseek-flash", reasoningEffort: "high" as const,
  activeTools: [tool("artifact.publish")] };
const start = { type: "response.output_item.added", output_index: 0, item: {
  id: "item", call_id: "c", name: toResponsesToolName("artifact.publish"), type: "function_call" as const, arguments: "",
} };
const message = { type: "response.reasoning_text.delta", delta: "正在生成" };
const truncated = { type: "response.incomplete", response: {
  incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 100, output_tokens: 65536 },
} };
const receipt = { artifactId: "doc", format: "docx", filename: "复习.docx", downloadUrl: "/api/artifacts/doc/export?format=docx" };
function execute(events: ResponsesStreamEvent[], summary = receipt) {
  const { requests } = mockSse(events);
  const provider = new BailianQwenAdapter("test", "https://example.invalid/compatible-mode/v1");
  const run = vi.fn(async () => ({ status: "succeeded" as const, executionId: "tool", summary }));
  const onModelEvent = vi.fn();
  const onRoundUsage = vi.fn(async () => undefined);
  const result = provider.startRound(config).then(initialRound => runAgentLoop({
    ...config, provider, initialRound, context: { userId: "u", conversationId: "c", sessionApprovals: new Map() },
    toolRunner: { run }, onRoundUsage, signal: new AbortController().signal, emit: vi.fn(), audit: vi.fn(), onModelEvent,
  }));
  return { result, requests, run, onRoundUsage, onModelEvent };
}
it("bounds the 128K allowance for direct Word and multi-chapter reviews", () => {
  expect(requestsDirectWord("请生成一份可以下载的期末复习手册 DOCX")).toBe(true);
  for (const s of ["生成复习笔记，不要 Word", "生成三份 docx", "生成笔记只在聊天里回答，无需 Word", "解释 Word 怎么用", "期末复习不要生成 Word", "同时生成 Word 和 PDF", "输出 keyword 解释"]) {
    expect(requestsDirectWord(s)).toBe(false);
  }
  expect(responsesOutputBudget({ ...config, directWord: false })).toBe(65_536);
  for (const model of ["deepseek-flash","qwen3.8-flash","qwen4-max"]) {
    const max = responsesOutputBudget({ ...config, model });
    expect(max).toBe(Math.min(131072, getModelCatalogEntry(model)!.maxOutputTokens));
    expect(responsesOutputBudget({ ...config, model, directWord: false, longReview: true })).toBe(max);
    expect(max).toBeLessThan(OUTPUT_RESERVE);
  }
});

it("publishes the entire streamed JSON once and returns the verified download without a second round", async () => {
  const args = { title: "复习", content: "极限 $\\lim_{t \\to 0}$\n".repeat(5000), format: "docx" };
  const raw = JSON.stringify(args);
  const { result, requests, run, onRoundUsage, onModelEvent } = execute([
    message, start, ...raw.match(/[^]{1,3071}/g)!.map(delta => ({
      type: "response.function_call_arguments.delta", item_id: "item", output_index: 0, delta,
    })),
    { type: "response.function_call_arguments.done", item_id: "item", output_index: 0, arguments: raw },
    completed,
  ]);
  const answer = await result;
  expect(answer.stopReason).toBe("word_published");
  expect(requests).toHaveLength(1);
  expect(requests[0].body.max_output_tokens).toBe(131072);
  expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ call: { id: "c", toolId: "artifact.publish", arguments: args } }), expect.anything());
  expect(onRoundUsage).toHaveBeenCalledOnce();
  const visible = { type: "text_delta", text: `[下载 Word 文档](${receipt.downloadUrl})` };
  expect(await collect(answer.finalRound.events)).toContainEqual(visible);
  expect(onModelEvent).toHaveBeenCalledWith(visible);
});

it.each(["partial", "done", "empty"])("never publishes or retries a truncated %s payload and meters it once", async kind => {
  const args = JSON.stringify({ title: "复习", content: "partial", format: "docx" });
  const { result, requests, run, onRoundUsage, onModelEvent } = execute([
    message, start, { type: "response.function_call_arguments.delta", item_id: "item", output_index: 0, delta: args.slice(0, 19) },
    ...(kind === "done" ? [{ type: "response.function_call_arguments.done", item_id: "item", output_index: 0, arguments: args }] : []),
    truncated,
  ].filter(e => kind !== "empty" || [message,truncated].includes(e as typeof message)));
  await expect(result).rejects.toThrow("输出上限");
  expect(run).not.toHaveBeenCalled();
  expect(requests).toHaveLength(1);
  expect(onRoundUsage).toHaveBeenCalledExactlyOnceWith({ round: 0, usage: expect.objectContaining({ completion_tokens: 65536 }) });
  expect(onModelEvent.mock.calls.filter(([event]) => event.type === "usage")).toHaveLength(1);
});
it("rejects reasoning-only, invalid tool JSON, and a forged download even with completed status", async () => {
  await expect(execute([message,completed]).result).rejects.toBeInstanceOf(WordDeliveryError);
  const bad = execute([start,completed]);
  await expect(bad.result).rejects.toThrow();
  expect(bad.onRoundUsage).toHaveBeenCalledOnce();
  expect(bad.run).not.toHaveBeenCalled();
  const fake = execute([start,{type:"response.function_call_arguments.done",item_id:"item",arguments:'{"format":"docx"}'},completed],
    { ...receipt,downloadUrl:"https://example.invalid/not-an-artifact" });
  await expect(fake.result).rejects.toBeInstanceOf(WordDeliveryError);
  expect(fake.requests).toHaveLength(1);
});
