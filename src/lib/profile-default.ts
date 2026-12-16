import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { readProviderEnvKey } from "@/lib/provider-access";

type DatabaseClient = PrismaClient | Prisma.TransactionClient;

export function hasChatAccess(profile: {
  status: string;
  credentials: readonly { provider: string; status: string }[];
}) {
  if (profile.status !== "active") return false;
  const current = profile.credentials.find(key => key.provider === "bailian");
  if (current) return current.status === "active";
  // A legacy profile has no usable chat key of its own on the new adapter.
  return !!readProviderEnvKey("bailian") &&
    profile.credentials.some(key => key.provider === "deepseek" && key.status === "active");
}

/** Prefer actual Bailian groups. Preserve single-tenant legacy assignments
 * only when the deployment can supply a Bailian key itself. */
export async function findDefaultCredentialProfile(
  client: DatabaseClient
): Promise<{ id: string } | null> {
  function find(credentials: Prisma.ProviderCredentialListRelationFilter) {
    return client.credentialProfile.findFirst({
      where: { status: "active", credentials },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
  }
  const current = await find({ some: { provider: "bailian", status: "active" } });
  if (current || !readProviderEnvKey("bailian")) return current;
  return find({
    some: { provider: "deepseek", status: "active" },
    none: { provider: "bailian" },
  });
}
