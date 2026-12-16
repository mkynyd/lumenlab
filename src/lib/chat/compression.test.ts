import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  selectCompressibleMessages,
  compressHistory,
  compressionIds,
  buildCompressedMessages,
} from "./compression";

vi.mock("@/lib/deepseek", () => ({
  completeChat: vi.fn(),
}));

import { completeChat } from "@/lib/deepseek";
import type { DeepSeekMessage } from "@/lib/deepseek";

const mockedCompleteChat = vi.mocked(completeChat);
beforeEach(() => vi.clearAllMocks());

describe("compression", () => {
  describe("selectCompressibleMessages", () => {
    it("returns empty compressible list when dialogue is within protected window", () => {
      const messages = [
        { role: "system", content: "sys" },
        ...Array.from({ length: 6 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: `msg-${i}`,
        })),
      ];
      const result = selectCompressibleMessages(messages, 6);
      expect(result.compressible).toHaveLength(0);
      expect(result.protectedMessages).toHaveLength(messages.length);
    });

    it("selects oldest user/assistant messages for compression", () => {
      const messages = [
        { role: "system", content: "sys" },
        ...Array.from({ length: 20 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: `msg-${i}`,
        })),
      ];
      const result = selectCompressibleMessages(messages, 6);
      // 20 dialogue messages, protect 12, compress 8
      expect(result.compressible).toHaveLength(8);
      expect(result.protectedMessages).toHaveLength(1 + 12);
    });
  });

  describe("compressHistory", () => {
    it("serializes old tool blocks for summaries and preserves recent native continuations", async () => {
      const old: DeepSeekMessage = { role: "assistant", content: [
        { type: "tool_use", id: "old-call", name: "artifact_save", input: { title: "思想汇报" } },
      ] };
      const recent: DeepSeekMessage = { role: "user", content: [
        { type: "tool_result", tool_use_id: "recent-call", content: '{"id":"artifact-1"}' },
      ] };
      const messages = [old, { role: "user", content: "继续" }, recent];
      mockedCompleteChat.mockResolvedValueOnce({ content: "摘要", usage: null });
      await compressHistory({ apiKey: "key", usageScope: { userId: "u", conversationId: "c" }, messages, protectedWindow: 1 });
      const prompt = mockedCompleteChat.mock.lastCall?.[1].messages[1].content;
      expect(prompt).toContain(JSON.stringify(old.content));
      expect(prompt).not.toContain("[object Object]");
      expect(buildCompressedMessages(messages, "摘要", 1).at(-1)).toBe(recent);
    });

    it("returns null when nothing to compress", async () => {
      const messages = [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ];
      const result = await compressHistory({ apiKey: "key", usageScope: { userId: "u", conversationId: "c" }, messages });
      expect(result).toBeNull();
      expect(mockedCompleteChat).not.toHaveBeenCalled();
    });

    it("merges earlier summaries, keeps recent complete turns and excludes system instructions", async () => {
      const messages = [
        { id: "sys", role: "system", content: "运行配置" },
        { id: "prior", role: "system", subtype: "context-summary", content: "用户已经选定 B" },
        ...Array.from({ length: 8 }, (_, i) => [
          { id: "u" + i, role: "user", content: "请求" + i },
          { id: "a" + i, role: "assistant", content: "进展" + i },
          ...(i === 3 ? [{ id: "note", role: "assistant", content: "保留的补充说明" }] : []),
        ]).flat(),
      ];
      const ids = compressionIds(messages);
      expect(ids).toEqual(["prior", "u0", "a0", "u1", "a1"]);
      mockedCompleteChat.mockResolvedValueOnce({ content: "合并后的决定", usage: null });
      await compressHistory({ apiKey: "key", messages, usageScope: { userId: "u", conversationId: "c" } });
      const request = mockedCompleteChat.mock.lastCall![1];
      expect(request.usageScope).toEqual({ userId: "u", conversationId: "c" });
      expect(request.messages[0].content).toContain("失败的测试");
      expect(request.messages[1].content).toContain("用户已经选定 B");
      expect(request.messages[1].content).not.toMatch(/请求2|进展2|运行配置|补充说明/);
      const built = buildCompressedMessages(messages, "合并后的决定");
      expect(built[0]).toBe(messages[0]);
      expect(built[1].content).toContain("合并后的决定");
      expect(built.slice(2)).toEqual(messages.slice(6));
    });

    it("does not mark a dangling assistant response separately from its question", () => {
      const messages = Array.from({ length: 13 }, (_, i) => ({
        id: String(i), role: i % 2 ? "assistant" : "user", content: String(i),
      }));
      expect(compressionIds(messages)).toEqual([]);
    });

    it("refuses an empty summary", async () => {
      mockedCompleteChat.mockResolvedValueOnce({ content: " ", usage: null });
      await expect(compressHistory({ apiKey: "key", usageScope: { userId: "u" }, protectedWindow: 0,
        messages: [{ role: "user", content: "未完成项" }] })).rejects.toThrow("摘要内容为空");
    });

    it("calls the active default model and returns summary", async () => {
      mockedCompleteChat.mockResolvedValueOnce({
        content: "摘要内容",
        usage: null,
      });

      const messages = [
        { role: "system", content: "sys" },
        ...Array.from({ length: 20 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: `msg-${i}`,
        })),
      ];
      const result = await compressHistory({
        apiKey: "key", usageScope: { userId: "u", conversationId: "c" },
        messages,
        userPrompt: "保留代码约定",
      });

      expect(result).not.toBeNull();
      expect(result?.summary).toBe("摘要内容");
      expect(result?.compressedCount).toBe(8);
      expect(mockedCompleteChat).toHaveBeenCalledWith(
        "key",
        expect.objectContaining({
          model: "qwen3.8-flash",
          messages: expect.arrayContaining([
            expect.objectContaining({ role: "system" }),
            expect.objectContaining({ role: "user" }),
          ]),
        })
      );
    });
  });

  describe("buildCompressedMessages", () => {
    it("inserts summary after system prompts", () => {
      const messages = [
        { role: "system", content: "sys" },
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ];
      const result = buildCompressedMessages(messages, "summary");
      expect(result[0]).toEqual({ role: "system", content: "sys" });
      expect(result[1].role).toBe("system");
      expect(result[1].content).toContain("summary");
      expect(result[2]).toEqual({ role: "user", content: "a" });
      expect(result[3]).toEqual({ role: "assistant", content: "b" });
    });
    it("drops compressed old dialogue so the prompt never grows", () => {
      const messages = [
        { role: "system", content: "sys" },
        ...Array.from({ length: 20 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: "msg-" + i,
        })),
      ];
      const result = buildCompressedMessages(messages, "summary", 6);
      // system 1 + 摘要 1 + 受保护 12 轮对话
      expect(result).toHaveLength(1 + 1 + 12);
      expect(result[0]).toEqual({ role: "system", content: "sys" });
      expect(result[1].role).toBe("system");
      expect(result[1].content).toContain("summary");
      // 旧消息被丢弃：最早的可压缩消息 msg-0 不再出现
      expect(result.map((m) => m.content)).not.toContain("msg-0");
      // 最近对话保留
      expect(result.map((m) => m.content)).toContain("msg-19");
    });
  });
});
