// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  fileFindFirst: vi.fn(),
  fileDelete: vi.fn(),
  fileUpdate: vi.fn(),
  runTransaction: vi.fn(),
  patchStatus: vi.fn(),
  providerKey: vi.fn(),
  embed: vi.fn(),
  deleteStoredObject: vi.fn(),
  deleteChunksByFileAsset: vi.fn(),
  createDocumentChunks: vi.fn(),
  refreshProjectIndex: vi.fn(),
}));

vi.mock("@/lib/cache/rag-search-cache", () => ({ invalidateSearchCache: vi.fn(async () => {}) }));
vi.mock("@/lib/cache/rag-file-select-cache", () => ({ invalidateFileSelectCache: vi.fn(async () => {}) }));
vi.mock("@/lib/data/provider-access", () => ({ getProviderApiKey: mocks.providerKey }));
vi.mock("@/lib/rag/embedding", () => ({ embedChunksForFile: mocks.embed }));
vi.mock("@/lib/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.runTransaction,
    $executeRaw: mocks.patchStatus,
    fileAsset: {
      findFirst: mocks.fileFindFirst,
      delete: mocks.fileDelete,
      updateMany: mocks.fileUpdate,
      update: mocks.fileUpdate,
    },
  },
}));
vi.mock("@/lib/storage/object-storage", () => ({
  deleteStoredObject: mocks.deleteStoredObject,
}));
vi.mock("@/lib/rag/vector-store", () => ({
  createDocumentChunks: mocks.createDocumentChunks,
  deleteChunksByFileAsset: mocks.deleteChunksByFileAsset,
}));
vi.mock("@/lib/rag/project-index", () => ({
  refreshProjectIndex: mocks.refreshProjectIndex,
  fallbackIndexMetadata: ({ content }: { content: string | null }) => ({
    summary: content || "暂无可检索正文",
    keywords: [],
  }),
}));


import { DELETE, GET, PATCH } from "@/app/api/files/[id]/route";

const context = { params: Promise.resolve({ id: "file-1" }) };

describe("project file route resources", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runTransaction.mockImplementation(async fn => fn({ fileAsset: { updateMany: mocks.fileUpdate } }));
    mocks.auth.mockResolvedValue({ user: { id: "user-1" } });
    mocks.providerKey.mockResolvedValue(undefined);
    mocks.fileFindFirst.mockResolvedValue({
      id: "file-1",
      userId: "user-1",
      projectId: "project-1",
      filename: "lecture.md",
      originalName: "lecture.md",
      mimeType: "text/markdown",
      size: 1024,
      status: "parsed",
      updatedAt: new Date(12345),
      processingMetadata: { parseRunId: "before-edit" },
      textContent: "![电路](pics/circuit.png)",
      enhancedContent: null,
      enhancementStatus: "none",
      contentFingerprint: "sha256:v1:private",
      storageProvider: "local",
      storagePath: "files/lecture.md",
      resources: [
        {
          id: "resource-1",
          relativePath: "pics/circuit.png",
          storageProvider: "local",
          storagePath: "resources/circuit.png",
        },
      ],
    });
    mocks.deleteStoredObject.mockResolvedValue(undefined);
    mocks.deleteChunksByFileAsset.mockResolvedValue(undefined);
    mocks.refreshProjectIndex.mockResolvedValue(undefined);
    mocks.fileDelete.mockResolvedValue({ id: "file-1" });
    mocks.fileUpdate.mockResolvedValue({ count: 1 });
    mocks.createDocumentChunks.mockResolvedValue(1);
  });

  it("returns public resource IDs and paths without object storage keys", async () => {
    const response = await GET(new Request("http://localhost"), context);
    const body = await response.json();

    expect(body.file.resources).toEqual([
      { id: "resource-1", relativePath: "pics/circuit.png" },
    ]);
    expect(JSON.stringify(body)).not.toContain("resources/circuit.png");
    expect(JSON.stringify(body)).not.toContain("files/lecture.md");
    expect(JSON.stringify(body)).not.toContain("contentFingerprint");
  });

  it("deletes project image resources with the main file object", async () => {
    const response = await DELETE(new Request("http://localhost"), context);

    expect(response.status).toBe(200);
    expect(mocks.deleteStoredObject).toHaveBeenCalledWith({
      provider: "local",
      key: "files/lecture.md",
    });
    expect(mocks.deleteStoredObject).toHaveBeenCalledWith({
      provider: "local",
      key: "resources/circuit.png",
    });
  });

  it("only patches embedding state for the same corrected version, preserving cleared page pointers", async () => {
    mocks.providerKey.mockResolvedValueOnce("test");
    mocks.embed.mockResolvedValueOnce({ total: 4, embedded: 4 });
    mocks.patchStatus.mockResolvedValueOnce(1);
    const response = await PATCH(new Request("http://localhost", {
      method: "PATCH", body: JSON.stringify({ textContent: "人工修订" }),
    }), context);
    expect(response.status).toBe(200);
    expect(mocks.fileUpdate).toHaveBeenCalledTimes(1);
    const { processingMetadata, contentFingerprint } = mocks.fileUpdate.mock.calls[0][0].data;
    expect(processingMetadata.parseRunId).toBeNull();
    const [sql, ...args] = mocks.patchStatus.mock.calls[0];
    expect(sql.join(" ")).toContain("->>'parseRunId' IS NULL");
    expect(args).toEqual(["complete", "file-1", "user-1", contentFingerprint, processingMetadata.correctedAt]);
  });

  it.each([["A\nB", "A  \nB"], ["A", "    A"], ["é", "e\u0301"]])(
    "does not overwrite a Markdown-only revision of %s", async (before, after) => {
      const file = await mocks.fileFindFirst();
      mocks.fileFindFirst.mockResolvedValueOnce({ ...file, textContent: before });
      const { file: { baseVersion } } = await (await GET(new Request("http://localhost"), context)).json();
      mocks.fileFindFirst.mockResolvedValueOnce({ ...file, textContent: after });
      const response = await PATCH(new Request("http://localhost", {
        method: "PATCH", body: JSON.stringify({ textContent: "旧草稿", baseVersion }),
      }), context);
      expect(response.status).toBe(409);
      expect(mocks.fileUpdate).not.toHaveBeenCalled();
    },
  );

  it("protects a draft from a conflicting saved version or a change during commit", async () => {
    const save = (baseVersion?: string) => PATCH(new Request("http://localhost", {
      method: "PATCH", body: JSON.stringify({ textContent: "手工改写", baseVersion }),
    }), context);
    expect((await save("older")).status).toBe(409);
    expect(mocks.fileUpdate).not.toHaveBeenCalled();
    mocks.fileUpdate.mockResolvedValueOnce({ count: 0 });
    expect((await save()).status).toBe(409);
    expect(mocks.createDocumentChunks).not.toHaveBeenCalled();
  });

  it("versions manually corrected OCR content", async () => {
    const response = await PATCH(
      new Request("http://localhost", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ textContent: "修订后的 OCR 正文" }),
      }),
      context
    );

    expect(response.status).toBe(200);
    expect(mocks.fileUpdate).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "file-1", userId: "user-1", updatedAt: new Date(12345) }),
      data: expect.objectContaining({
        textContent: "修订后的 OCR 正文",
        contentFingerprint: expect.stringMatching(/^sha256:v1:[a-f0-9]{64}$/),
        processingMetadata: expect.objectContaining({
          summary: "修订后的 OCR 正文",
          parseRunId: null,
          correctedAt: expect.any(String),
        }),
      }),
    });
  });
});
