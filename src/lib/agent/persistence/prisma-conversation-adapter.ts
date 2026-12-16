import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { excludingSubtype } from "./message-subtype";
import type {
  ConversationPersistence,
  ConversationState,
} from "./conversation-persistence";

export class StaleCompressionError extends Error {
  constructor() { super("历史已更新，请重新检查对话"); }
}

export class PrismaConversationAdapter implements ConversationPersistence {
  findOwnedConversation(input: {
    conversationId: string;
    userId: string;
  }): Promise<ConversationState | null> {
    return prisma.conversation.findFirst({
      where: { id: input.conversationId, userId: input.userId },
    });
  }

  createConversation(input: {
    userId: string;
    projectId?: string;
    title: string;
    model: string;
    thinkingEnabled: boolean;
  }): Promise<ConversationState> {
    return prisma.conversation.create({
      data: {
        userId: input.userId,
        title: input.title,
        model: input.model,
        thinkingEnabled: input.thinkingEnabled,
        projectId: input.projectId ?? null,
      },
    });
  }

  updateModelPreferences(input: {
    conversationId: string;
    model: string;
    thinkingEnabled: boolean;
  }): Promise<ConversationState> {
    return prisma.conversation.update({
      where: { id: input.conversationId },
      data: {
        model: input.model,
        thinkingEnabled: input.thinkingEnabled,
      },
    });
  }

  lockModel(input: {
    conversationId: string;
    provider: string;
  }): Promise<ConversationState> {
    return prisma.conversation.update({
      where: { id: input.conversationId },
      data: { modelLock: input.provider },
    });
  }

  updateSkillState(input: {
    conversationId: string;
    activeSkillId: string | null;
    activeSkillVersion: string | null;
    activeSkillSource: string | null;
    activeSkillStatus: string | null;
    skillDisabled?: boolean;
  }): Promise<ConversationState> {
    return prisma.conversation.update({
      where: { id: input.conversationId },
      data: {
        activeSkillId: input.activeSkillId,
        activeSkillVersion: input.activeSkillVersion,
        activeSkillSource: input.activeSkillSource,
        activeSkillStatus: input.activeSkillStatus,
        ...(input.skillDisabled === undefined
          ? {}
          : { skillDisabled: input.skillDisabled }),
      },
    });
  }

  async recordSkillActivation(input: {
    conversationId: string;
    skillId: string;
    version: string;
    source: string;
    statusAtActivation: string;
    confidence: number;
    reason: string;
    missingInfo: string[];
  }) {
    await prisma.conversationSkill.create({
      data: {
        conversationId: input.conversationId,
        skillId: input.skillId,
        version: input.version,
        source: input.source,
        statusAtActivation: input.statusAtActivation,
        confidence: input.confidence,
        reason: input.reason,
        missingInfo: input.missingInfo as Prisma.InputJsonValue,
      },
    });
  }

  async deactivateSkill(input: {
    conversationId: string;
    skillId: string;
  }) {
    await prisma.conversationSkill.updateMany({
      where: {
        conversationId: input.conversationId,
        skillId: input.skillId,
        deactivatedAt: null,
      },
      data: { deactivatedAt: new Date() },
    });
  }

  loadRecentUIRevisions(conversationId: string, excludeMessageIds: string[]) {
    return prisma.message.findMany({
      where: {
        conversationId,
        role: "assistant",
        id: { notIn: excludeMessageIds },
        metadata: { path: ["intelligentUI"], not: Prisma.AnyNull },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { metadata: true },
      take: 4,
    });
  }

  loadHistory(conversationId: string, excludeMessageIds: string[] = []) {
    return prisma.message.findMany({
      where: {
        conversationId,
        // 已被压缩摘要替换的旧消息不再进入模型上下文,
        // 否则每次压缩都会让 prompt 只增不减。
        // 注意:Prisma 的 `not` 不匹配 NULL,普通消息(subtype IS NULL)
        // 必须显式包含,否则历史上下文会整体为空。
        ...excludingSubtype("compressed-replaced"),
        ...(excludeMessageIds.length > 0
          ? { id: { notIn: excludeMessageIds } }
          : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        role: true,
        content: true,
        subtype: true,
        attachments: {
          where: { status: "bound", mimeType: { startsWith: "image/" } },
          orderBy: { position: "asc" },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            storageProvider: true,
            storagePath: true,
            contentHash: true,
          },
        },
      },
    });
  }

  async createUserMessage(input: {
    conversationId: string;
    content: string;
  }) {
    return prisma.message.create({
      data: {
        conversationId: input.conversationId,
        role: "user",
        content: input.content,
      },
      select: { id: true },
    });
  }

  async createContextSummary(input: {
    conversationId: string;
    content: string;
    compressedCount: number;
    messageIds: string[];
  }) {
    if (!input.messageIds.length || !input.content.trim()) throw new StaleCompressionError();
    return prisma.$transaction(async tx => {
      // Checking the number of changed rows makes two overlapping summaries
      // mutually exclusive. Never replace the original UI or attachment metadata.
      const replaced = await tx.message.updateMany({
        where: {
          conversationId: input.conversationId, id: { in: input.messageIds },
          ...excludingSubtype("compressed-replaced"),
          AND: [{ OR: [
            { role: { in: ["user", "assistant"] } },
            { role: "system", subtype: "context-summary" },
          ] }],
        },
        data: { subtype: "compressed-replaced" },
      });
      if (replaced.count !== input.messageIds.length) throw new StaleCompressionError();
      return tx.message.create({
        data: {
          conversationId: input.conversationId, role: "system", content: input.content,
          subtype: "context-summary", metadata: { compressedCount: input.compressedCount },
        },
        select: { id: true },
      });
    });
  }

  createAssistantMessage(input: {
    conversationId: string;
    sources: import("../sources").AgentSource[];
    metadata?: Record<string, unknown>;
  }) {
    return prisma.message.create({
      data: {
        conversationId: input.conversationId,
        role: "assistant",
        content: "",
        sources: input.sources as unknown as Prisma.InputJsonValue,
        ...(input.metadata ? { metadata: input.metadata as Prisma.InputJsonValue } : {}),
      },
      select: { id: true },
    });
  }

  async completeAssistantMessage(input: {
    messageId: string;
    content: string;
    reasoningContent: string | null;
    tokenCount: number | null;
    provider: string;
    cacheHitTokens: number | null;
    cacheMissTokens: number | null;
    sources: import("../sources").AgentSource[];
  }) {
    await prisma.message.update({
      where: { id: input.messageId },
      data: {
        content: input.content,
        reasoningContent: input.reasoningContent,
        tokenCount: input.tokenCount,
        provider: input.provider,
        cacheHitTokens: input.cacheHitTokens,
        cacheMissTokens: input.cacheMissTokens,
        sources: input.sources as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async deleteMessage(messageId: string) {
    await prisma.message.delete({ where: { id: messageId } });
  }

  async updateTitle(input: { conversationId: string; title: string }) {
    await prisma.conversation.update({
      where: { id: input.conversationId },
      data: { title: input.title },
    });
  }

  async touchConversation(conversationId: string) {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
  }
}
