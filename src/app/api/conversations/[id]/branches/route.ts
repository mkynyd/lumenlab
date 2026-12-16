import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { createBranch, compareBranches, listBranches } from "@/lib/chat/branches";
import { checkRateLimit, RateLimits } from "@/lib/rate-limit";

type Route = { params: Promise<{ id: string }> };
const id = z.string().min(1).max(128);
const create = z.object({ messageId: id, requestId: z.string().uuid(), title: z.string().trim().min(1).max(60) });
const compare = z.object({ messageId: id, compare: z.array(id).min(2).max(4) });
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function GET(request: Request, { params }: Route) {
  const userId = (await auth())?.user?.id;
  if (!userId) return error("请先登录", 401);
  const messageId = id.safeParse(new URL(request.url).searchParams.get("messageId"));
  if (!messageId.success) return error("请选择一条完整回复", 400);
  const result = await listBranches({ userId, conversationId: (await params).id, messageId: messageId.data });
  return result ? NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } }) : error("回复不存在或尚未完成", 404);
}

export async function POST(request: Request, { params }: Route) {
  const userId = (await auth())?.user?.id;
  if (!userId) return error("请先登录", 401);
  const input = z.union([create.strict(), compare.strict()]).safeParse(await request.json().catch(() => null));
  if (!input.success) return error("请填写分支名称或选择 2 到 4 个分支", 400);
  const rate = RateLimits.CHAT;
  if (!(await checkRateLimit(`branch:${userId}`, rate.max, rate.window)).allowed) return error("请求太频繁，请稍后再试", 429);
  const context = { userId, conversationId: (await params).id };
  try {
    if ("compare" in input.data) {
      const draft = await compareBranches({ ...context, messageId: input.data.messageId }, input.data.compare);
      if (!draft) return error("部分分支已删除或还没有完整回复", 404);
      if (draft.length > 200000) return error("比较内容过长，请先在分支里总结结论", 413);
      return NextResponse.json({ draft });
    }
    const result = await createBranch({ ...context, ...input.data });
    return result ? NextResponse.json(result) : error("回复不存在或尚未完成", 404);
  } catch {
    return error("对话已变动或暂时不可用，请刷新后重试", 409);
  }
}
