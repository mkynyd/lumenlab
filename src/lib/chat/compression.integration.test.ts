import { afterAll, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { PrismaConversationAdapter, StaleCompressionError } from "@/lib/agent/persistence/prisma-conversation-adapter";
import { compressionIds, summaryContent } from "./compression";

afterAll(() => prisma.$disconnect());

it("allows one concurrent summary, keeps the old answers intact and folds prior summaries into the next one", async () => {
  const user = await prisma.user.create({ data: { passwordHash: "fixture" } });
  try {
    const adapter = new PrismaConversationAdapter();
    const conversation = await prisma.conversation.create({ data: { userId: user.id } });
    const conversationId = conversation.id;
    const append = (start: number, size: number) => prisma.message.createMany({
      data: Array.from({ length: size }, (_, n) => ({
        conversationId, role: n % 2 ? "assistant" : "user", content: "消息" + (start + n),
        metadata: { original: start + n }, createdAt: new Date(1700000000000 + start + n),
      })),
    });
    await append(0, 18);
    const history = await adapter.loadHistory(conversationId);
    const initial = { conversationId, compressedCount: 6, messageIds: compressionIds(history), content: summaryContent("选 B") };
    const attempts = await Promise.allSettled([adapter.createContextSummary(initial), adapter.createContextSummary(initial)]);
    expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find(r => r.status === "rejected")?.reason).toBeInstanceOf(StaleCompressionError);
    expect(await prisma.message.findUnique({ where: { id: history[1].id } })).toMatchObject({
      metadata: { original: 1 }, content: "消息1", subtype: "compressed-replaced",
    });
    await append(18, 4);
    const second = await adapter.loadHistory(conversationId);
    expect(second).toHaveLength(17);
    const messageIds = compressionIds(second);
    expect(messageIds).toHaveLength(5);
    await adapter.createContextSummary({ conversationId, compressedCount: 4, messageIds, content: summaryContent("选 B，测试过") });
    const third = await adapter.loadHistory(conversationId);
    expect(third.filter(m => m.subtype === "context-summary")).toHaveLength(1);
    expect(third.filter(m => m.role !== "system").map(m => m.content)).toEqual(Array.from({length:12}, (_,i) => "消息" + (10 + i)));
    expect(compressionIds(third)).toEqual([]);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});
