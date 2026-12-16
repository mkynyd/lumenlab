// @vitest-environment node
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inspectDocumentVisual } from "./visual-evidence";
import { visualInput, visualRegion } from "./visual-input";

const mocks = vi.hoisted(() => ({
  asset: vi.fn(), parse: vi.fn(), object: vi.fn(), read: vi.fn(), model: vi.fn(), save: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: {
  fileAsset: { findFirst: mocks.asset }, documentParseRun: { findFirst: mocks.parse },
  documentObject: { findFirst: mocks.object },
} }));
vi.mock("@/lib/storage/object-storage", () => ({ readStoredObject: mocks.read }));
vi.mock("@/lib/knowledge/ledger", () => ({ recordEvidence: mocks.save }));
vi.mock("@/lib/task-runtime/model-call", () => ({ callTaskModel: mocks.model }));

const ctx = { userId: "u", projectId: "p", conversationId: "c", selectedFileIds: ["diagram"] };
const input = { fileId: "diagram", query: "核对图中电压参考极性" };
const region = { x: 60, y: 20, width: 30, height: 50 };

describe("project image evidence", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.asset.mockResolvedValue({
      id: "diagram", originalName: "直流电路.png", size: 1024, mimeType: "image/png",
      storageProvider: "local", storagePath: "owned.png", processingMetadata: { parseRunId: "current" },
    });
    mocks.parse.mockResolvedValue({ id: "current", pageCount: 1 });
    mocks.read.mockResolvedValue(await sharp({
      create: { width: 800, height: 400, channels: 3, background: "white" },
    }).png().toBuffer());
    mocks.model.mockResolvedValue({ text: "参考正极在下方" });
    mocks.save.mockResolvedValue({ id: "proof" });
  });

  it("reads the original raster as page 1, then a magnified region with a scoped locator", async () => {
    const result = await inspectDocumentVisual(ctx, { ...input, region });
    expect(result).toMatchObject({ pageNumber: 1, observation: "参考正极在下方" });
    expect(mocks.asset.mock.calls[0][0].where).toMatchObject({
      userId: "u", projectId: "p", id: "diagram", status: { in: expect.arrayContaining(["parsed"]) },
    });
    expect(mocks.parse.mock.calls[0][0].where).toMatchObject({ id: "current", userId: "u", fileAssetId: "diagram" });
    const [full, detail] = mocks.model.mock.calls[0][0].images;
    expect(full.data).toBe(await mocks.read.mock.results[0].value);
    expect(full.mimeType).toBe("image/png");
    expect(await sharp(detail.data).metadata()).toMatchObject({ width: 720, height: 600 });
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      parseRunId: "current", userId: "u", projectId: "p",
      locator: { mode: "source-image", pageNumber: 1, region },
    });
  });

  it("rejects inconsistent, unselected and unavailable sources before loading images", async () => {
    await expect(inspectDocumentVisual({ ...ctx, selectedFileIds: ["other"] }, input)).rejects.toThrow("范围");
    expect(mocks.asset).not.toHaveBeenCalled();
    await expect(inspectDocumentVisual(ctx, { ...input, page: 2 })).rejects.toThrow("页码");
    mocks.object.mockResolvedValue({ locator: { pageNumber: 1 } });
    await expect(inspectDocumentVisual(ctx, { ...input, page: 2, objectId: "obj" })).rejects.toThrow("不符");
    mocks.asset.mockResolvedValue(null);
    await expect(inspectDocumentVisual(ctx, input)).rejects.toThrow("不存在");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("rejects invalid crop bounds and unrecognizable bytes without calling a model", async () => {
    for (const invalid of [[], { ...region, x: 81 }, { ...region, height: 0 }, { ...region, y: -1 }]) {
      expect(() => visualRegion(invalid)).toThrow("范围");
    }
    await expect(visualInput(Buffer.from("not an image"), undefined)).rejects.toThrow();
    await expect(inspectDocumentVisual({ ...ctx, signal: AbortSignal.abort() }, input)).rejects.toThrow();
    expect(mocks.model).not.toHaveBeenCalled();
  });
});
