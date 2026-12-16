import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, RateLimits } from "@/lib/rate-limit";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getTextCompletionAccess } from "@/lib/models/text-access";
import { ProviderAccessError } from "@/lib/provider-access";
import {
  compressHistory,
  buildCompressedMessages,
  summaryContent,
  compressionIds,
} from "@/lib/chat/compression";
import { checkContextBudget } from "@/lib/tokens";
import { logger } from "@/lib/logger";
import { PrismaConversationAdapter, StaleCompressionError } from "@/lib/agent/persistence/prisma-conversation-adapter";
import { excludingSubtype } from "@/lib/agent/persistence/message-subtype";

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "请先登录" }, { status: 401 });
  }
  const userId = session.user.id;

  let body: { conversationId?: string; prompt?: string } | null = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "无效的请求格式" }, { status: 400 });
  }

  const conversationId = body?.conversationId;
  const prompt = typeof body?.prompt === "string" ? body.prompt : undefined;

  if (!conversationId || typeof conversationId !== "string") {
    return NextResponse.json({ error: "缺少 conversationId" }, { status: 400 });
  }

  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId },
  });
  if (!conversation) {
    return NextResponse.json({ error: "对话不存在" }, { status: 404 });
  }

  if ((prompt?.length ?? 0) > 1000) return NextResponse.json({ error: "压缩要求请控制在 1000 字以内" }, { status: 400 });
  const rate = await checkRateLimit(`compact:${userId}`, RateLimits.CHAT.max, RateLimits.CHAT.window);
  if (!rate.allowed) return NextResponse.json({ error: "请求太频繁，请稍后再试" }, { status: 429 });

  const history = await prisma.message.findMany({
    where: {
      conversationId: conversation.id,
      ...excludingSubtype("compressed-replaced"),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, role: true, content: true, subtype: true },
  });

  if (history.length === 0) {
    return NextResponse.json({ error: "对话没有消息" }, { status: 400 });
  }

  const messageIds = compressionIds(history);
  if (!messageIds.length) return NextResponse.json({ success: false, message: "没有需要压缩的内容" });

  let apiKey: string;
  try {
    apiKey = (await getTextCompletionAccess(userId)).apiKey;
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof ProviderAccessError
            ? error.message
            : "服务密钥暂时不可用",
      },
      { status: 403 }
    );
  }

  try {
    const result = await compressHistory({
      apiKey,
      messages: history,
      usageScope: { userId, conversationId, projectId: conversation.projectId ?? undefined },
      userPrompt: prompt,
    });

    if (!result) {
      return NextResponse.json(
        { success: false, message: "没有需要压缩的内容" },
        { status: 200 }
      );
    }

    const summaryMessage = await new PrismaConversationAdapter().createContextSummary({
      conversationId, content: summaryContent(result.summary), messageIds,
      compressedCount: result.compressedCount,
    });

    const reCheck = checkContextBudget(
      buildCompressedMessages(history, result.summary)
    );

    return NextResponse.json({
      success: true,
      messageId: summaryMessage.id,
      compressedCount: result.compressedCount,
      tokens: reCheck.tokens,
      ratio: reCheck.ratio,
    });
  } catch (err) {
    if (err instanceof StaleCompressionError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    logger.error("手动压缩失败", { conversationId });
    return NextResponse.json(
      { error: "压缩失败，请稍后重试" },
      { status: 500 }
    );
  }
}
