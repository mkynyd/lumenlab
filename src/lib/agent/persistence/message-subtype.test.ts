import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  messageFindMany: vi.fn(),
  messageUpdateMany: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({ message: { updateMany: mocks.messageUpdateMany, create: mocks.create } }),
    message: {
      findMany: mocks.messageFindMany,
      updateMany: mocks.messageUpdateMany,
    },
  },
}));

import { PrismaConversationAdapter } from "@/lib/agent/persistence/prisma-conversation-adapter";
import { excludingSubtype } from "@/lib/agent/persistence/message-subtype";

describe("excludingSubtype", () => {
  it("keeps NULL subtype rows inside the condition", () => {
    // Prisma 的 `not` 不匹配 NULL；普通消息的 subtype 为空，必须显式包含，
    // 否则历史上下文、压缩候选和替换标记都会整体失效。
    expect(excludingSubtype("compressed-replaced")).toEqual({
      OR: [
        { subtype: null },
        { subtype: { not: "compressed-replaced" } },
      ],
    });
  });
});

describe("PrismaConversationAdapter.loadHistory", () => {
  beforeEach(() => vi.clearAllMocks());

  it("loads ordinary (NULL subtype) messages and their bound image attachments", async () => {
    mocks.messageFindMany.mockResolvedValue([]);
    const adapter = new PrismaConversationAdapter();

    await adapter.loadHistory("conversation-1", ["message-x"]);

    expect(mocks.messageFindMany).toHaveBeenCalledWith({
      where: {
        conversationId: "conversation-1",
        OR: [{ subtype: null }, { subtype: { not: "compressed-replaced" } }],
        id: { notIn: ["message-x"] },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: expect.objectContaining({
        id: true,
        role: true,
        content: true,
        attachments: expect.objectContaining({
          where: { status: "bound", mimeType: { startsWith: "image/" } },
        }),
      }),
    });
  });
});

describe("PrismaConversationAdapter.createContextSummary", () => {
  beforeEach(() => vi.clearAllMocks());
  const args = { conversationId: "c", content: "摘要", messageIds: ["a", "b"], compressedCount: 2 };

  it("preserves metadata on replaced messages and saves the new summary in the same transaction", async () => {
    mocks.messageUpdateMany.mockResolvedValue({ count: 2 });
    const adapter = new PrismaConversationAdapter();
    await adapter.createContextSummary(args);
    expect(mocks.messageUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        conversationId: "c",
        OR: [{ subtype: null }, { subtype: { not: "compressed-replaced" } }],
      }),
      data: { subtype: "compressed-replaced" },
    });
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ content: "摘要", subtype: "context-summary" }),
    }));
  });

  it("refuses to create a second summary after a concurrent update", async () => {
    mocks.messageUpdateMany.mockResolvedValue({ count: 1 });
    await expect(new PrismaConversationAdapter().createContextSummary(args)).rejects.toThrow("历史已更新");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
