// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  fileFindFirst: vi.fn(),
  fileUpdate: vi.fn(),
  runTransaction: vi.fn(),
  chunks: vi.fn(),
  getProviderApiKey: vi.fn(),
  createTextMessage: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.runTransaction,
    fileAsset: {
      findFirst: mocks.fileFindFirst,
      updateMany: mocks.fileUpdate,
      update: mocks.fileUpdate,
    },
  },
}));
vi.mock("@/lib/rag/vector-store", () => ({ createDocumentChunks: mocks.chunks }));
vi.mock("@/lib/rag/embedding", () => ({ embedChunksForFile: async () => ({ total: 0, embedded: 0 }) }));
vi.mock("@/lib/data/provider-access", () => ({
  getProviderApiKey: mocks.getProviderApiKey,
}));
vi.mock("@/lib/deepseek", () => ({
  createTextMessage: mocks.createTextMessage,
  DeepSeekError: class DeepSeekError extends Error {},
}));
vi.mock("@/lib/provider-access", () => ({
  ProviderAccessError: class ProviderAccessError extends Error {},
}));


import { POST } from "@/app/api/files/[id]/enhance/route";

describe("POST /api/files/[id]/enhance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runTransaction.mockImplementation(async fn => fn({ fileAsset: { updateMany: mocks.fileUpdate } }));
    mocks.auth.mockResolvedValue({ user: { id: "user-1" } });
    mocks.fileFindFirst.mockResolvedValue({
      id: "file-1",
      userId: "user-1",
      status: "parsed",
      updatedAt: new Date(12345),
      textContent: "OCR 正文",
      contentFingerprint: "sha256:v1:previous",
      processingMetadata: {},
    });
    mocks.fileUpdate.mockResolvedValue({ count: 1 });
    mocks.getProviderApiKey.mockResolvedValue("secret-key");
    mocks.createTextMessage.mockResolvedValue("增强后的当前正文");
  });

  it("does not pay for two enhancements that both try to claim one version", async () => {
    mocks.fileUpdate.mockResolvedValueOnce({ count: 0 });
    const response = await POST(new Request("http://localhost", { method: "POST" }), {
      params: Promise.resolve({ id: "file-1" }),
    });
    expect(response.status).toBe(409);
    expect(mocks.createTextMessage).not.toHaveBeenCalled();
  });

  it("refuses a late model result after manual correction", async () => {
    mocks.fileUpdate.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const response = await POST(new Request("http://localhost", { method: "POST" }), {
      params: Promise.resolve({ id: "file-1" }),
    });
    expect(response.status).toBe(409);
    const runId = mocks.fileUpdate.mock.calls[0][0].data.processingMetadata.enhancementRunId;
    expect(mocks.fileUpdate.mock.calls[1][0].where.processingMetadata.equals).toBe(runId);
    expect(mocks.chunks).not.toHaveBeenCalled();
  });

  it("does not echo model errors to the reader or persist the raw error", async () => {
    mocks.createTextMessage.mockRejectedValueOnce(new Error("private upstream error"));
    const response = await POST(new Request("http://localhost", { method: "POST" }), {
      params: Promise.resolve({ id: "file-1" }),
    });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("private");
    expect(JSON.stringify(mocks.fileUpdate.mock.calls)).not.toContain("private");
  });

  it("versions the effective content when enhancement succeeds", async () => {
    const response = await POST(new Request("http://localhost", { method: "POST" }), {
      params: Promise.resolve({ id: "file-1" }),
    });

    expect(response.status).toBe(200);
    expect(mocks.fileUpdate).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ id: "file-1", userId: "user-1",
        processingMetadata: { path: ["enhancementRunId"], equals: expect.any(String) },
      }),
      data: expect.objectContaining({
        enhancedContent: "增强后的当前正文",
        enhancementStatus: "enhanced",
        contentFingerprint: expect.stringMatching(/^sha256:v1:[a-f0-9]{64}$/),
      }),
    });
  });

});
