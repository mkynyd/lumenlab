import { NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { checkRateLimit, RateLimits } from "@/lib/rate-limit";
import { hasChatAccess } from "@/lib/profile-default";
import { digestRegistrationCode, evaluateRegistrationCode } from "@/lib/registration-code";

const switchCodeSchema = z.object({ code: z.string().trim().min(4).max(128) });

function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const userId = (await auth())?.user?.id;
  if (!userId) return error("请先登录", 401);

  const limit = RateLimits.API_KEY;
  if (!(await checkRateLimit(`switch-code:${userId}`, limit.max, limit.window)).allowed) {
    return error("尝试次数过多，请稍后重试", 429);
  }
  const parsed = switchCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error("请输入有效的注册码");
  const pepper = process.env.REGISTRATION_CODE_PEPPER;
  if (!pepper) return error("注册码服务尚未配置", 503);

  const codeDigest = digestRegistrationCode(parsed.data.code, pepper);
  try {
    // Both the old binding and the new allowance must come from this snapshot.
    // A competing switch cannot release a slot belonging to another user.
    return await prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          accessStatus: true,
          credentialProfileId: true,
          redemption: { select: { codeId: true } },
        },
      });
      if (!user) return error("用户不存在", 404);
      if (user.accessStatus !== "active") return error("当前账户访问已被撤销", 403);

      const code = await tx.registrationCode.findUnique({
        where: { codeDigest },
        select: {
          id: true, status: true, redemptionCount: true, maxRedemptions: true, expiresAt: true,
          credentialProfile: {
            select: {
              id: true, status: true,
              credentials: { select: { provider: true, status: true } },
            },
          },
        },
      });
      if (!code) return error("注册码无效");
      if (!hasChatAccess(code.credentialProfile)) return error("该注册码对应的服务配置暂不可用");

      const evaluation = evaluateRegistrationCode(code);
      if (evaluation.allowed || evaluation.reason === "exhausted") {
        // A retry after a lost response has already consumed its own slot.
        if (user.redemption?.codeId === code.id && user.credentialProfileId === code.credentialProfile.id) {
          return NextResponse.json({ success: true, unchanged: true });
        }
      }
      if (!evaluation.allowed) {
        return error({
          disabled: "该注册码已停用",
          exhausted: "该注册码使用次数已达上限",
          expired: "该注册码已过期",
        }[evaluation.reason]);
      }
      if (user.redemption && user.credentialProfileId === code.credentialProfile.id) {
        return error("你已在使用该注册码对应的服务配置，无需更换");
      }

      const claimed = await tx.registrationCode.updateMany({
        where: {
          id: code.id, status: "active", redemptionCount: { lt: code.maxRedemptions },
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        data: { redemptionCount: { increment: 1 } },
      });
      if (!claimed.count) return error("注册码状态已变化，请刷新后重试", 409);

      if (user.redemption) {
        const released = await tx.registrationCode.updateMany({
          where: { id: user.redemption.codeId, redemptionCount: { gt: 0 } },
          data: { redemptionCount: { decrement: 1 } },
        });
        if (!released.count) throw new Error("redemption_inconsistent");
        await tx.registrationRedemption.delete({ where: { userId } });
      }
      await tx.registrationRedemption.create({ data: { codeId: code.id, userId } });
      await tx.user.update({
        where: { id: userId },
        data: { credentialProfileId: code.credentialProfile.id },
      });
      return NextResponse.json({ success: true });
    }, { isolationLevel: "Serializable" });
  } catch (cause) {
    if (cause instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(cause.code)) {
      return error("注册码状态已变化，请刷新后重试", 409);
    }
    return error("更换注册码失败，请重试", 500);
  }
}
