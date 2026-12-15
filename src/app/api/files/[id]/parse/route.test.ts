// @vitest-environment node
import { expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ find: vi.fn(), parse: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "u" } }) }));
vi.mock("@/lib/db", () => ({ prisma: { fileAsset: { findFirst: mocks.find } } }));
vi.mock("@/lib/files/parse-job", () => ({ parseFileAsset: mocks.parse }));

const request = () => POST(new Request("https://example.invalid/"), { params: Promise.resolve({ id: "f" }) });

it("retries OCR only for owned project images and reports whether text is available", async () => {
  mocks.find.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "f", mimeType: "image/png", projectId: null });
  expect((await request()).status).toBe(404);
  expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "f", userId: "u" } }));
  expect((await (await request()).json()).file.hasTextContent).toBe(false);
  expect(mocks.parse).not.toHaveBeenCalled();
  mocks.find.mockResolvedValue({ id: "f", mimeType: "image/jpeg", projectId: "p" });
  for (const hasTextContent of [false, true]) {
    mocks.parse.mockResolvedValueOnce({ status: "parsed", hasTextContent, metadata: { parser: "direct-image" } });
    expect((await (await request()).json()).file).toMatchObject({ hasTextContent, parser: "direct-image" });
    expect(mocks.parse).toHaveBeenCalledWith({ userId: "u", fileId: "f" });
  }
});
