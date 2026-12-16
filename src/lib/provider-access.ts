import { PROVIDER_KEYS_FROM_ENV, USER_API_KEYS_ENABLED } from "@/lib/config";

export type ProviderName = "volcengine" | "deepseek" | "mineru" | "bailian";

/**
 * Environment variable names accepted for each provider, in priority order.
 * Single-tenant/self-hosted deployments put the key here and stop going
 * through regadmin; multi-tenant deployments leave them unset and keep
 * CredentialProfile as the source of truth.
 */
export const PROVIDER_ENV_KEY_VARS: Record<ProviderName, readonly string[]> = {
  volcengine: ["VOLCENGINE_API_KEY", "ARK_API_KEY"],
  bailian: ["BAILIAN_API_KEY", "DASHSCOPE_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  mineru: ["MINERU_API_KEY", "MINERU_TOKEN"],
};

const PLACEHOLDER_PREFIXES = ["your-", "your_", "<", "${", "changeme"];

/** Reads a provider key from the environment; trims, ignores placeholders. */
export function readProviderEnvKey(
  provider: ProviderName,
  env: Record<string, string | undefined> = process.env
): string | null {
  if (!PROVIDER_KEYS_FROM_ENV) return null;
  for (const name of PROVIDER_ENV_KEY_VARS[provider]) {
    const raw = env[name];
    if (!raw) continue;
    const value = raw.trim();
    if (!value || value.length < 8) continue;
    if (PLACEHOLDER_PREFIXES.some((prefix) => value.toLowerCase().startsWith(prefix))) {
      continue;
    }
    return value;
  }
  return null;
}


type ProviderAccessRecord = {
  accessStatus: string;
  credentialProfile: {
    status: string;
    credentials: ReadonlyArray<{
      provider: string;
      status: string;
      encryptedKey: string;
    }>;
  } | null;
};

export interface ProviderAccessRepository {
  findAccess(userId: string, provider: ProviderName): Promise<ProviderAccessRecord | null>;
}

export interface UserApiKeyRepository {
  findUserApiKey(
    userId: string,
    provider: ProviderName
  ): Promise<{ encryptedKey: string } | null>;
}

export type ProviderAccessErrorCode =
  | "access_unavailable"
  | "access_revoked"
  | "profile_disabled"
  | "credential_unavailable"
  | "credential_decrypt_failed";

export class ProviderAccessError extends Error {
  constructor(
    public readonly code: ProviderAccessErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ProviderAccessError";
  }
}

export async function resolveProviderApiKey(
  userId: string,
  provider: ProviderName,
  options: {
    repository: ProviderAccessRepository;
    decryptKey: (encryptedKey: string) => string;
    userApiKeyRepository?: UserApiKeyRepository;
    /** Overrides the process environment in tests / diagnostics. */
    env?: Record<string, string | undefined>;
  }
): Promise<string> {
  // Key precedence never restores a revoked account or disabled group.
  const access = await options.repository.findAccess(userId, provider);
  if (!access) throw new ProviderAccessError("access_unavailable", "当前账户不可用");
  if (access.accessStatus !== "active") {
    throw new ProviderAccessError("access_revoked", "当前账户访问已被撤销");
  }
  if (access.credentialProfile && access.credentialProfile.status !== "active") {
    throw new ProviderAccessError("profile_disabled", "当前服务配置已停用");
  }

  // Self-hosting still works without any linked profile.

  const envKey = readProviderEnvKey(provider, options.env);
  if (envKey) return envKey;

  // Self-hosting mode: prefer user-supplied API keys.
  if (USER_API_KEYS_ENABLED && options.userApiKeyRepository) {
    const userKey = await options.userApiKeyRepository.findUserApiKey(
      userId,
      provider
    );
    if (userKey) {
      try {
        return await options.decryptKey(userKey.encryptedKey);
      } catch {
        // Fall through to central credentials if the user key is corrupted.
      }
    }
  }

  if (!access.credentialProfile) {
    throw new ProviderAccessError(
      "access_unavailable",
      `未配置 ${PROVIDER_ENV_KEY_VARS[provider].join(" / ")}，当前账户也没有可用的访问配置`
    );
  }

  const credential = access.credentialProfile.credentials.find(
    (candidate) =>
      candidate.provider === provider && candidate.status === "active"
  );
  if (!credential) {
    throw new ProviderAccessError(
      "credential_unavailable",
      `未配置 ${PROVIDER_ENV_KEY_VARS[provider].join(" / ")}，当前账户也没有可用的 ${provider} 服务配置`
    );
  }

  try {
    return options.decryptKey(credential.encryptedKey);
  } catch {
    throw new ProviderAccessError(
      "credential_decrypt_failed",
      "服务密钥暂时不可用"
    );
  }
}
