// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import sharp from "sharp";
import { modelForTask } from "@/lib/models/task-routing";
import { recordTokenUsage, reserveQuota, settleQuotaReservation } from "@/lib/tokens/quota";
import { supplementProjectVisual } from "./project-visual";

vi.mock("@/lib/data/provider-access", () => ({ getProviderApiKey: vi.fn(async () => "mock") }));
vi.mock("@/lib/models/endpoints", () => ({ resolveResponsesBaseUrl: () => "https://mock.invalid/v1" }));
vi.mock("@/lib/tokens/quota", () => ({
  checkQuotaForRequest: vi.fn(async () => ({ allowed: true })),
  reserveQuota: vi.fn(async () => ({ allowed: true, reservationId: "reserved" })),
  settleQuotaReservation: vi.fn(async () => true),
  releaseQuotaReservation: vi.fn(async () => true),
  recordTokenUsage: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("sends a raster to the OCR route and charges the project with no invented chat ID", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    const terminal = {
      type: "response.completed",
      response: {
        id: "vision-test",
        output: [{ id: "message", type: "message", content: [{ type: "output_text", text: "$x^2$" }] }],
        usage: { input_tokens: 450, output_tokens: 10, total_tokens: 460 },
      },
    };
    return new Response(`data: ${JSON.stringify(terminal)}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  const png = await sharp(Buffer.from('<svg width="180" height="120"><rect width="30" height="70"/></svg>')).png().toBuffer();
  const result = await supplementProjectVisual({
    status: "parsed", blocks: [], assets: [], content: "",
    metadata: { parser: "direct-image", pipelineVersion: "1", sourceKind: "image", assetCount: 0,
      parseStartedAt: "", parseCompletedAt: "", parseWarnings: [] },
  }, { userId: "u", projectId: "p", fileId: "f", attempt: 0 }, async () => png);
  expect(result.content).toContain("$x^2$");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][1]?.body)).toContain("data:image/jpeg;base64,");
  expect(reserveQuota).toHaveBeenCalledOnce();
  expect(settleQuotaReservation).toHaveBeenCalledOnce();
  expect(recordTokenUsage).toHaveBeenCalledWith(expect.objectContaining({
    userId: "u", projectId: "p", conversationId: undefined, model: modelForTask("ocr"),
    taskNodeId: "document.ocr", callRole: "vision", totalTokens: 460, usageSource: "actual",
  }));
});
