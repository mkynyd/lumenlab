import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { PrismaConversationAdapter } from "@/lib/agent/persistence/prisma-conversation-adapter";
import { compareBranches, createBranch, listBranches } from "./branches";

afterAll(() => prisma.$disconnect());

it("forks exactly through the requested answer even for compressed history and timestamp ties", async () => {
  const user = await prisma.user.create({ data: { passwordHash: "fixture" } });
  const stranger = await prisma.user.create({ data: { passwordHash: "fixture" } });
  try {
    const userId = user.id;
    const project = await prisma.project.create({ data: { userId, name: "资料测试" } });
    const original = await prisma.conversation.create({ data: { userId, projectId: project.id, modelLock: "qwen" } });
    const conversationId = original.id;
    const stamp = new Date(Date.now() - 20000);
    await prisma.message.createMany({ data: ["比较方案", "标准先定可读性", "后续内容", "不该带入分支"].map((content, i) => ({
      id: conversationId + i, conversationId, content, role: i % 2 === 0 ? "user" : "assistant", createdAt: stamp,
      subtype: i < 2 ? "compressed-replaced" : null,
      reasoningContent: "私有推理", tokenCount: 900, metadata: { hidden: true },
      ...(i === 1 && { sources: [{ fileId: "fixture", page: 3 }] }),
    })) });
    await prisma.message.create({ data: { conversationId, role: "system", subtype: "context-summary", content: "后续摘要" } });
    const ctx = { userId, conversationId, messageId: conversationId + 1 };
    const a = { ...ctx, requestId: randomUUID(), title: "方案甲" };
    expect(await createBranch({ ...a, userId: stranger.id })).toBeNull();
    expect(await createBranch({ ...a, messageId: conversationId + 2 })).toBeNull();
    const [first, retry] = await Promise.all([createBranch(a), createBranch(a)]);
    expect(first).toMatchObject({ title: "方案甲", projectId: project.id });
    expect(first).toEqual(retry);
    const second = await createBranch({ ...a, requestId: randomUUID(), title: "方案乙" });
    expect(first?.id).not.toBe(second?.id);
    expect((await listBranches(ctx))?.branches).toHaveLength(2);
    expect(await listBranches({ ...ctx, userId: stranger.id })).toBeNull();
    const ids = [first!.id, second!.id];
    expect(await compareBranches(ctx, ids)).toBeNull();
    for (const [index, id] of ids.entries()) {
      expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).modelLock).toBeNull();
      const rows = await prisma.message.findMany({ where: { conversationId: id }, orderBy: { id: "asc" } });
      expect(rows).toHaveLength(2);
      expect(rows.map(row => row.content)).toEqual(["比较方案", "标准先定可读性"]);
      expect(rows[1]).toMatchObject({ reasoningContent: null, metadata: null, tokenCount: null, subtype: null, sources: [{ fileId: "fixture", page: 3 }] });
      expect((await new PrismaConversationAdapter().loadHistory(id)).map(row => row.role)).toEqual(["user", "assistant"]);
      await prisma.message.createMany({ data: [
        { conversationId: id, role: "user", content: index ? "乙的假设" : "甲的假设", createdAt: new Date(Date.now() - 4000) },
        { conversationId: id, role: "assistant", content: "实测 420px", createdAt: new Date(Date.now() - 3000) },
        { conversationId: id, role: "user", content: "重测 428px", createdAt: new Date(Date.now() - 2000) },
      ] });
      await prisma.message.create({ data: { conversationId: id, role: "assistant", content: index ? "乙结论" : "甲结论" } });
    }
    await prisma.message.create({ data: { conversationId: ids[0], role: "user", content: "正在等待回答", createdAt: new Date(Date.now() + 500) } });
    const draft = await compareBranches(ctx, ids);
    expect(draft).toMatch(/甲的假设[\s\S]*实测 420px[\s\S]*重测 428px[\s\S]*甲结论[\s\S]*乙的假设[\s\S]*乙结论/);
    expect(draft).not.toMatch(/正在等待回答|标准先定可读性|后续摘要/);
    expect(await compareBranches(ctx, ids)).not.toContain("后续内容");
    expect(await compareBranches({ ...ctx, userId: stranger.id }, ids)).toBeNull();
    expect(await compareBranches({ ...ctx, messageId: conversationId + 3 }, ids)).toBeNull();
    expect(await compareBranches(ctx, [ids[0], ids[0]])).toBeNull();
    expect(await prisma.message.count({ where: { conversationId } })).toBe(5);
    await prisma.conversation.delete({ where: { id: conversationId } });
    expect(await prisma.conversation.count({ where: { id: { in: ids }, branchPointId: null } })).toBe(2);
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [user.id, stranger.id] } } });
  }
});
