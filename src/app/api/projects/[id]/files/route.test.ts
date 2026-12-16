import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  projectFindFirst: vi.fn(),
  findBatch: vi.fn(),
  createFiles: vi.fn(),
  createJobs: vi.fn(),
  startImportBatch: vi.fn(),
  uploadFileBuffer: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: mocks.auth,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    project: {
      findFirst: mocks.projectFindFirst,
    },
    fileImportBatch: { findUnique: mocks.findBatch },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn({
      fileImportBatch: { create: vi.fn() },
      fileAsset: { createMany: mocks.createFiles },
      fileParseJob: { createMany: mocks.createJobs },
    }),
  },
}));

vi.mock("@/lib/document-pipeline/job-runner", () => ({
  startImportBatch: mocks.startImportBatch,
}));

vi.mock("@/lib/storage/object-storage", () => ({
  uploadFileBuffer: mocks.uploadFileBuffer,
}));

import { POST } from "@/app/api/projects/[id]/files/route";

describe("POST /api/projects/[id]/files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ user: { id: "user-1" } });
    mocks.projectFindFirst.mockResolvedValue({ id: "project-1", userId: "user-1" });
    mocks.uploadFileBuffer.mockResolvedValue({
      provider: "qiniu",
      key: "users/user-1/projects/project-1/files/file-1/file.pdf",
    });
    mocks.findBatch.mockResolvedValue(null);
  });

  it("stores uploaded files through object storage and records the provider", async () => {
    const body = new FormData();
    body.append(
      "files",
      new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7])], "lecture.pdf", {
        type: "application/pdf",
      }),
      "lecture.pdf"
    );
    body.append("category", "政策通知");

    const { createHash } = await import("node:crypto");
    const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
    const requestHash = sha(JSON.stringify(["政策通知", [["lecture.pdf", "application/pdf", sha(Uint8Array.of(1,2,3,4,5,6,7))]]]));
    mocks.findBatch.mockResolvedValueOnce(null).mockResolvedValueOnce({
      requestHash, rejections: [], files: [{ id: "file-1", mimeType: "application/pdf", status: "parsing" }],
    });
    const response = await POST(
      { formData: async () => body } as unknown as Request,
      { params: Promise.resolve({ id: "project-1" }) }
    );

    expect(response.status).toBe(201);
    expect(mocks.uploadFileBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        projectId: "project-1",
        originalName: "lecture.pdf",
        mimeType: "application/pdf",
        buffer: expect.any(Buffer),
      })
    );
    expect(mocks.createFiles).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        storageProvider: "qiniu",
        storagePath: "users/user-1/projects/project-1/files/file-1/file.pdf",
        category: "政策通知",
        categoryConfidence: 1, importIndex: 0, importBatchId: expect.any(String),
      })],
    });
    expect(mocks.createJobs).toHaveBeenCalledWith({ data: [{ userId: "user-1", fileAssetId: mocks.createFiles.mock.calls[0][0].data[0].id }] });
    expect(mocks.startImportBatch).toHaveBeenCalledWith(mocks.createFiles.mock.calls[0][0].data[0].importBatchId);
  });
});
