import { createHash } from "node:crypto";

/** Typed request bodies are already validated. Include the account, parent
 * and inputs so replaying a launch cannot resolve another user's resource.
 * The primary key serializes two concurrent POSTs without any process cache. */
export async function replayableCreate<T>(
  scope: "project" | "workspace" | "run",
  input: { userId: string; requestId?: string },
  load: (id: string) => Promise<T | null>,
  create: (id?: string) => Promise<T>,
) {
  if (!input.requestId) return { value: await create(), replayed: false };
  const hash = createHash("sha256").update(JSON.stringify([scope, input])).digest("hex");
  const id = `${scope}-${hash.slice(0, 32)}`;
  const saved = await load(id);
  if (saved) return { value: saved, replayed: true };
  try {
    return { value: await create(id), replayed: false };
  } catch (error) {
    // A conflicting insert might be for a different constraint. Only accept
    // it when the exact owned record exists after the transaction ended.
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const existing = await load(id);
      if (existing) return { value: existing, replayed: true };
    }
    throw error;
  }
}
