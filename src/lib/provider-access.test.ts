import { describe, expect, it, vi } from "vitest";
import {
  ProviderAccessError,
  resolveProviderApiKey,
  type ProviderAccessRepository,
} from "@/lib/provider-access";

function repository(
  record: Awaited<ReturnType<ProviderAccessRepository["findAccess"]>>
): ProviderAccessRepository {
  return {
    findAccess: vi.fn().mockResolvedValue(record),
  };
}

describe("resolveProviderApiKey from environment", () => {
  it("uses the environment key for an active account without a central profile", async () => {
    const repo = repository({ accessStatus: "active", credentialProfile: null });
    const result = await resolveProviderApiKey("user-1", "volcengine", {
      repository: repo,
      decryptKey: vi.fn(),
      env: { VOLCENGINE_API_KEY: " ark-secret-key " },
    });

    expect(result).toBe("ark-secret-key");
    expect(repo.findAccess).toHaveBeenCalledWith("user-1", "volcengine");
  });

  it.each([
    [null, "access_unavailable"],
    [{ accessStatus: "revoked", credentialProfile: null }, "access_revoked"],
    [{ accessStatus: "active", credentialProfile: { status: "disabled", credentials: [] } }, "profile_disabled"],
  ] as const)("enforces %s even with a configured key", async (access, code) => {
    await expect(resolveProviderApiKey("user-1", "bailian", {
      repository: repository(access),
      decryptKey: vi.fn(),
      env: { BAILIAN_API_KEY: "configured-tenant-key" },
    })).rejects.toMatchObject({ code });
  });

  it("ignores empty and placeholder values", async () => {
    await expect(
      resolveProviderApiKey("user-1", "bailian", {
        repository: repository({ accessStatus: "active", credentialProfile: null }),
        decryptKey: vi.fn(),
        env: { BAILIAN_API_KEY: "your-bailian-key" },
      })
    ).rejects.toEqual(expect.objectContaining({ code: "access_unavailable" }));
  });

  it("accepts the provider alias variable", async () => {
    const result = await resolveProviderApiKey("user-1", "volcengine", {
      repository: repository({ accessStatus: "active", credentialProfile: null }),
      decryptKey: vi.fn(),
      env: { ARK_API_KEY: "alias-ark-key" },
    });
    expect(result).toBe("alias-ark-key");
  });
});

describe("resolveProviderApiKey", () => {
  it("decrypts an active credential for an active user and profile", async () => {
    const decryptKey = vi.fn().mockReturnValue("provider-secret");
    const result = await resolveProviderApiKey(
      "user-1",
      "deepseek",
      {
        repository: repository({
          accessStatus: "active",
          credentialProfile: {
            status: "active",
            credentials: [
              {
                provider: "deepseek",
                status: "active",
                encryptedKey: "encrypted",
              },
            ],
          },
        }),
        decryptKey,
        env: {},
      }
    );

    expect(result).toBe("provider-secret");
    expect(decryptKey).toHaveBeenCalledWith("encrypted");
  });

  it.each([
    [
      null,
      "access_unavailable",
    ],
    [
      {
        accessStatus: "revoked",
        credentialProfile: {
          status: "active",
          credentials: [],
        },
      },
      "access_revoked",
    ],
    [
      {
        accessStatus: "active",
        credentialProfile: {
          status: "disabled",
          credentials: [],
        },
      },
      "profile_disabled",
    ],
    [
      {
        accessStatus: "active",
        credentialProfile: {
          status: "active",
          credentials: [],
        },
      },
      "credential_unavailable",
    ],
  ] as const)("rejects unavailable access", async (record, code) => {
    await expect(
      resolveProviderApiKey("user-1", "deepseek", {
        repository: repository(record),
        decryptKey: vi.fn(),
        env: {},
      })
    ).rejects.toEqual(expect.objectContaining({ code }));
  });

  it("wraps decryption failures without exposing secret details", async () => {
    await expect(
      resolveProviderApiKey("user-1", "deepseek", {
        repository: repository({
          accessStatus: "active",
          credentialProfile: {
            status: "active",
            credentials: [
              {
                provider: "deepseek",
                status: "active",
                encryptedKey: "corrupt",
              },
            ],
          },
        }),
        decryptKey: () => {
          throw new Error("ciphertext details");
        },
        env: {},
      })
    ).rejects.toEqual(
      new ProviderAccessError(
        "credential_decrypt_failed",
        "服务密钥暂时不可用"
      )
    );
  });
});
