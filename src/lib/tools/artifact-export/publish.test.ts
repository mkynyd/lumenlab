import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishArtifact } from "./publish";

const { save, render, cache } = vi.hoisted(() => ({ save: vi.fn(), render: vi.fn(), cache: vi.fn() }));
vi.mock("@/lib/tools/artifacts/save", () => ({ saveArtifact: save }));
vi.mock("@/lib/export/artifact-file", () => ({ renderArtifactFile: render }));
vi.mock("@/lib/cache/export-cache", () => ({
  buildExportCacheKey: (id: string, format: string, body: string) => [id, format, body], setCachedExport: cache,
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

describe("artifact.publish review boundary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    render.mockResolvedValue(Buffer.from("output"));
    save.mockResolvedValue({ id: "artifact" });
  });
  const ctx = { userId: "u", conversationId: "c", projectId: "p", signal: new AbortController().signal };
  const input = { title: "期末", content: "初稿", format: "docx" as const };
  it("renders, saves and caches the same reviewed body", async () => {
    const reviewDraft = vi.fn().mockResolvedValue("修订结果");
    await publishArtifact({ ...ctx, reviewDraft }, input);
    expect(reviewDraft).toHaveBeenCalledWith(input.content, ctx.signal);
    expect(render).toHaveBeenCalledWith("修订结果", input.title, "docx", ctx.signal);
    expect(save).toHaveBeenCalledWith("u", "p", "c", undefined, expect.objectContaining({ content: "修订结果" }));
    expect(cache.mock.calls[0][0]).toEqual(["artifact", "docx", "修订结果"]);
  });
  it("does not publish or charge a second review on cancellation or on spreadsheet export", async () => {
    const abort = new AbortController();
    const reviewDraft = vi.fn(async () => { abort.abort(); return "修订结果"; });
    await expect(publishArtifact({ ...ctx, reviewDraft, signal: abort.signal }, input)).rejects.toMatchObject({ name: "AbortError" });
    expect(save).not.toHaveBeenCalled();
    await publishArtifact({ ...ctx, reviewDraft }, { ...input, format: "xlsx" });
    expect(reviewDraft).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][0]).toBe(input.content);
  });
});
