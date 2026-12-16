import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { digestRegistrationCode } from "@/lib/registration-code";
import { POST } from "./route";

const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ auth: session }));
vi.mock("@/lib/rate-limit", () => ({
  RateLimits: { API_KEY: { max: 10, window: 60_000 } },
  checkRateLimit: () => ({ allowed: true }),
}));

const id = `switch-${randomUUID()}`;
const pepper = randomUUID();
const members = [`${id}-1`, `${id}-2`];
const labels = ["old", "next", "last", "disabled"];
const token = (label: string) => `${id}-${label}`;

async function switchTo(userId: string, label: string) {
  session.mockResolvedValueOnce({ user: { id: userId } });
  return POST(new Request("http://localhost/api/user/switch-code", {
    method: "POST", body: JSON.stringify({ code: token(label) }),
  }));
}

async function counts() {
  const rows = await prisma.registrationCode.findMany({
    where: { id: { in: labels.map(token) } },
    select: { label: true, redemptionCount: true, _count: { select: { redemptions: true } } },
  });
  for (const row of rows) expect(row.redemptionCount).toBe(row._count.redemptions);
  return Object.fromEntries(rows.map(row => [row.label, row.redemptionCount]));
}

describe("registration switch with actual transaction isolation", () => {
  beforeAll(async () => {
    vi.stubEnv("REGISTRATION_CODE_PEPPER", pepper);
    for (const label of labels) {
      const value = token(label);
      await prisma.credentialProfile.create({ data: {
        id: value, externalId: value, name: label,
        status: label === "disabled" ? "disabled" : "active",
        credentials: { create: {
          externalId: value, provider: "bailian", encryptedKey: "unused",
          keyPrefix: "test", validatedAt: new Date(),
        } },
      } });
      await prisma.registrationCode.create({ data: {
        id: value, externalId: value, label, credentialProfileId: value,
        codeDigest: digestRegistrationCode(value, pepper), codeHint: "test",
        maxRedemptions: 1, publishedVersion: 1,
      } });
    }
    await prisma.user.createMany({ data: members.map(userId => ({
      id: userId, passwordHash: "unused", credentialProfileId: token("old"),
    })) });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.registrationRedemption.deleteMany({ where: { userId: { in: members } } });
    await prisma.user.deleteMany({ where: { id: { in: members } } });
    await prisma.registrationCode.deleteMany({ where: { id: { in: labels.map(token) } } });
    await prisma.credentialProfile.deleteMany({ where: { id: { in: labels.map(token) } } });
  });

  it("allows first binding of the default group, retries once and releases only after a valid switch", async () => {
    expect((await switchTo(members[0], "old")).status).toBe(200);
    expect(await (await switchTo(members[0], "old")).json()).toMatchObject({ success: true, unchanged: true });
    expect((await switchTo(members[0], "disabled")).status).toBe(400);
    expect(await counts()).toMatchObject({ old: 1, disabled: 0 });
    expect((await switchTo(members[0], "next")).status).toBe(200);
    expect(await counts()).toMatchObject({ old: 0, next: 1 });
  });

  it("never allocates the same last slot twice or lets revoked users move it", async () => {
    const responses = await Promise.all(members.map(user => switchTo(user, "last")));
    expect(responses.filter(response => response.ok)).toHaveLength(1);
    expect([400, 409]).toContain(responses.find(response => !response.ok)?.status);
    const original = await counts();
    expect(original.last).toBe(1);
    const winner = members[responses.findIndex(response => response.ok)];
    await prisma.user.update({ where: { id: winner }, data: { accessStatus: "revoked" } });
    expect((await switchTo(winner, "old")).status).toBe(403);
    expect(await counts()).toEqual(original);
  });
});
