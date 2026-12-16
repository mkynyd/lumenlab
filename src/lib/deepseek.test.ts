import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  completeChat,
  createTextMessage,
  DeepSeekError,
  mapDeepSeekModel,
} from "@/lib/deepseek";

const usageCreate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { modelUsageRecord: { create: usageCreate } } }));

describe("mapDeepSeekModel", () => {
  it("upgrades legacy and unknown ids to the active Responses model", () => {
    expect(mapDeepSeekModel("deepseek-v4-flash-vision-exp")).toBe(
      "deepseek-flash"
    );
    expect(mapDeepSeekModel("deepseek-v4-pro")).toBe("deepseek-flash");
    expect(mapDeepSeekModel("deepseek-v4-flash")).toBe("deepseek-flash");
    expect(mapDeepSeekModel("unknown-model")).toBe("deepseek-flash");
  });
});

describe("non-streaming Responses calls", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubEnv("BAILIAN_WORKSPACE_ID", "workspace");
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("posts createTextMessage to /responses with the active model", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "resp-1",
          status: "completed",
          output_text: "  标题结果  ",
          output: [],
        }),
        { status: 200 }
      )
    );

    await expect(
      createTextMessage("sk-test", {
        usageScope: { userId: "test-user" },
        model: "deepseek-v4-flash",
        system: "系统提示",
        prompt: "生成标题",
        maxTokens: 128,
        temperature: 0.2,
      })
    ).resolves.toBe("标题结果");

    expect(usageCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: "test-user", providerRequestId: "resp-1", callRole: "auxiliary",
      usageSource: "unknown", costMicros: null, status: "completed",
    }) });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/responses");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer sk-test",
      Accept: "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "deepseek-v4.1-flash-1214",
      input: [{ role: "user", content: [{ type: "input_text", text: "生成标题" }] }],
      instructions: "系统提示",
      max_output_tokens: 128,
      reasoning: { effort: "none" },
      temperature: 0.2,
      store: false,
      stream: false,
    });
  });

  it("maps completeChat output items, reasoning, tools, choice, and usage", async () => {
    const output = [
      {
        id: "reasoning-1",
        type: "reasoning",
        content: [{ type: "reasoning_text", text: "先分析" }],
      },
      {
        id: "message-1",
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "最终答案" }],
      },
    ];
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "resp-2",
          status: "completed",
          output,
          usage: {
            input_tokens: 10,
            input_tokens_details: { cached_tokens: 4 },
            output_tokens: 6,
            output_tokens_details: { reasoning_tokens: 2 },
            total_tokens: 16,
          },
        }),
        { status: 200 }
      )
    );

    const result = await completeChat("sk-test", {
      usageScope: { userId: "test-user" },
      model: "deepseek-v4-pro",
      messages: [
        { role: "system", content: "系统" },
        { role: "user", content: "问题" },
      ],
      thinking: { type: "enabled" },
      reasoning_effort: "max",
      max_tokens: 512,
      tools: [{ name: "web_search", input_schema: { type: "object" } }],
      tool_choice: { type: "tool", name: "web_search" },
    });

    expect(result).toMatchObject({
      content: "最终答案",
      reasoningContent: "先分析",
      usage: {
        prompt_tokens: 10,
        prompt_cache_hit_tokens: 4,
        prompt_cache_miss_tokens: 6,
        completion_tokens: 6,
        total_tokens: 16,
      },
      rawContentBlocks: output,
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      model: "deepseek-v4.1-flash-1214",
      max_output_tokens: 512,
      reasoning: { effort: "max" },
      tools: [{ type: "function", name: "web_usearch", parameters: { type: "object" } }],
      tool_choice: expect.objectContaining({ type: "allowed_tools" }),
      store: false,
      stream: false,
    });
  });

  it("preserves HTTP status and upstream detail as DeepSeekError", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"error":{"message":"invalid credential"}}', { status: 401 })
    );

    const failure = await createTextMessage("bad-key", {
      usageScope: { userId: "test-user" },
      system: "系统",
      prompt: "问题",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DeepSeekError);
    expect(failure).toMatchObject({ status: 401 });
    expect((failure as Error).message).toContain("invalid credential");
  });

  it.each([
    [{ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [] }, 502],
    [{ status: "completed", output: [] }, 502],
    [{
      status: "completed",
      output: [{ type: "message", content: [{ type: "refusal", refusal: "不支持该请求" }] }],
    }, 400],
  ])("rejects non-success Responses payloads", async (payload, status) => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(payload), { status: 200 })
    );
    const failure = await completeChat("sk-test", {
      usageScope: { userId: "test-user" },
      model: "deepseek-flash",
      messages: [{ role: "user", content: "问题" }],
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DeepSeekError);
    expect(failure).toMatchObject({ status });
  });
});
