import { describe, expect, it, vi } from "vitest";
import { runAgentLoop } from "./agent-loop";
import type { ProviderAdapter, ProviderRound } from "../provider-adapter";
import type { ToolMetadata } from "../types";
import type { ToolRunner } from "../tools/tool-runner";

describe("runAgentLoop", () => {
  it("withholds the solution in both live events and a replayed hint", async () => {
    const initialRound = providerRound({ rawContent: "第 2 步错了。\n答案：B", toolCalls: [] });
    initialRound.getRawReasoning = () => "答案 B";
    initialRound.events = new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "reasoning_delta", text: "答案 B" });
        controller.enqueue({ type: "text_delta", text: initialRound.getRawContent() });
        controller.close();
      },
    });
    const live = vi.fn();
    const result = await runAgentLoop({
      provider: {} as ProviderAdapter, initialRound, model: "deepseek-v4-pro",
      withholdSolutions: true, thinkingEnabled: true, reasoningEffort: "max", activeTools: [],
      messages: initialRound.requestMessages, context: {
        userId: "u", conversationId: "c", sessionApprovals: new Map(),
        reviewDraft: async draft => draft.split("\n")[0],
      },
      signal: new AbortController().signal, toolRunner: { run: vi.fn() }, emit: () => {},
      audit: async () => {}, onModelEvent: live,
    });
    expect(live).toHaveBeenCalledExactlyOnceWith({ type: "text_delta", text: "第 2 步错了。" });
    expect(result.finalRound.getRawReasoning()).toBe("");
    expect(await readText(result.finalRound.events)).toBe("第 2 步错了。");
  });

  it("returns a bounded UI repair receipt and commits a second preview with metered usage", async () => {
    const declaration = (tone: string) => ":::lumen-ui v1 inline\n" + JSON.stringify({
      id: "lesson", nodes: [{ id: "flow", type: "flow", props: { nodes: [{ id: "start", label: "第一步", tone }] } }],
    }) + "\n:::end-lumen-ui\n";
    const initialRound = providerRound({ rawContent: "解释正文。\n" + declaration("warning"), toolCalls: [] });
    const startRound = vi.fn(async () => providerRound({
      rawContent: declaration("primary"), toolCalls: [],
      usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
    }));
    const onPreview = vi.fn();
    const onRoundUsage = vi.fn(async () => undefined);
    const result = await runAgentLoop({
      provider: { startRound } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [],
      messages: initialRound.requestMessages,
      context: { userId: "user-1", conversationId: "conversation-1", sessionApprovals: new Map() },
      signal: new AbortController().signal,
      toolRunner: { run: vi.fn() },
      emit: () => {},
      audit: async () => {},
      onRoundUsage,
      intelligentUI: { surfaceId: "message-1", onPreview, allowRepair: async () => true },
    });
    expect(startRound).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      activeTools: [], model: "deepseek-v4-pro",
      messages: expect.arrayContaining([{ role: "user", content: expect.stringContaining("nodes.0.props.nodes.0.tone") }]),
    }));
    expect(onRoundUsage).toHaveBeenCalledWith({ round: 1, usage: expect.objectContaining({ total_tokens: 13 }) });
    expect(result.status).toBe("completed");
    expect(result.intelligentUI?.round).toBe(1);
    expect(onPreview).toHaveBeenCalledWith(1, expect.arrayContaining([expect.objectContaining({ id: "lesson" })]), false);
    expect(await readText(result.finalRound.events)).toMatch(/解释正文。\s+`{3}lumenui\nlesson/u);
  });

  it("suspends on approval without continuing the model or leaking fallback markup", async () => {
    const toolCall = {
      id: "parsed-project_files.delete-0",
      name: "project_files.delete",
      input: { projectId: "project-1", fileId: "file-1" },
      source: "xml_dsml" as const,
    };
    const initialRound = providerRound({
      rawContent:
        '<tool_calls><invoke name="project_files.delete"><parameter name="fileId">file-1</parameter></invoke></tool_calls>',
      toolCalls: [toolCall],
    });
    const continueRound = vi.fn();
    const provider = {
      provider: "deepseek",
      stream: vi.fn(),
      toolProtocol: () => "native+xml_dsml",
      startRound: vi.fn(),
      continueRound,
    } as unknown as ProviderAdapter;
    const runner: ToolRunner = {
      async run(_request, emit) {
        emit({
          type: "approval_required",
          executionId: "execution-1",
          preview: {
            toolId: "project_files.delete",
            toolName: "Delete file",
            summary: "Delete file-1",
            affectedResources: [],
            sendsToExternal: false,
            isReversible: false,
            dataTypes: [],
          },
          token: "approval-token",
          expiresAt: 1234,
          canApproveSession: false,
        });
        return { status: "pending_approval", executionId: "execution-1" };
      },
    };
    const events: string[] = [];

    const result = await runAgentLoop({
      provider,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.delete")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: runner,
      emit: (event) => events.push(event.type),
      audit: async () => {},
    });

    expect(result.status).toBe("awaiting_approval");
    expect(result.pendingExecutionIds).toEqual(["execution-1"]);
    expect(continueRound).not.toHaveBeenCalled();
    expect(events).toContain("approval_required");
    expect(await readText(result.finalRound.events)).not.toContain("tool_calls");
  });

  it("cancels a buffered provider round before any tool can execute", async () => {
    const abortController = new AbortController();
    const toolRunner = { run: vi.fn() } as unknown as ToolRunner;
    const continueRound = vi.fn();
    const initialRound: ProviderRound = {
      ...providerRound({
        rawContent: "",
        toolCalls: [
          {
            id: "tool-1",
            name: "project_files.delete",
            input: { fileId: "file-1" },
            source: "native",
          },
        ],
      }),
      events: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text_delta", text: "" });
          // Keep the provider open until the request signal cancels the reader.
        },
      }),
    };

    const resultPromise = runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound,
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.delete")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        sessionApprovals: new Map(),
      },
      signal: abortController.signal,
      toolRunner,
      emit: () => {},
      audit: async () => {},
    });

    abortController.abort();
    const result = await resultPromise;

    expect(result.status).toBe("cancelled");
    expect(result.stopReason).toBe("cancelled");
    expect(toolRunner.run).not.toHaveBeenCalled();
    expect(continueRound).not.toHaveBeenCalled();
  });

  it("deduplicates model calls against tools already attempted by the prelude", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-1",
          name: "project_files.delete",
          input: { fileId: "file-1" },
          source: "native",
        },
      ],
    });
    const toolRunner = { run: vi.fn() } as unknown as ToolRunner;
    const audit = vi.fn(async () => {});

    const result = await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound: vi.fn(),
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.delete")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner,
      emit: () => {},
      audit,
      preAttemptedCalls: [
        {
          toolId: "project_files.delete",
          arguments: { fileId: "file-1" },
        },
      ],
    });

    expect(result.status).toBe("completed");
    expect(toolRunner.run).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "tool_blocked",
        payload: expect.objectContaining({ reasonCode: "DUPLICATE_CALL" }),
      })
    );
  });

  it("executes distinct native call ids even when their names and arguments match", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-1",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
        {
          id: "native-2",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
      ],
    });
    const run = vi.fn(async () => ({
      status: "succeeded" as const,
      executionId: "execution-1",
      summary: { files: [] },
    }));
    const audit = vi.fn(async () => {});
    const continueRound = vi.fn().mockResolvedValue(
      providerRound({ rawContent: "done", toolCalls: [] })
    );

    await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound,
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.list")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: { run },
      emit: () => {},
      audit,
    });

    expect(run).toHaveBeenCalledTimes(2);
    expect(continueRound).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCalls: [expect.objectContaining({ id: "native-1" }), expect.objectContaining({ id: "native-2" })],
      })
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it("does not replay the same native call id after its first attempt fails", async () => {
    const repeatedCall = {
      id: "native-1",
      name: "project_files.list",
      input: { projectId: "project-1" },
      source: "native" as const,
    };
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [repeatedCall],
    });
    const run = vi.fn(async () => ({
      status: "failed" as const,
      executionId: "execution-1",
      code: "HANDLER_ERROR",
      error: "failed",
    }));
    const audit = vi.fn(async () => {});
    const continueRound = vi.fn().mockResolvedValue(
      providerRound({
        rawContent: "retry",
        toolCalls: [repeatedCall],
      })
    );

    await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound,
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.list")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: { run },
      emit: () => {},
      audit,
    });

    expect(run).toHaveBeenCalledTimes(1);
    expect(continueRound).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "tool_blocked",
        payload: expect.objectContaining({ reasonCode: "DUPLICATE_CALL" }),
      })
    );
  });

  it("propagates provider continuation failures to the Runtime error mapper", async () => {
    const providerError = new Error("provider unavailable");
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-1",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
      ],
    });
    const runner: ToolRunner = {
      async run() {
        return {
          status: "succeeded",
          executionId: "execution-1",
          summary: { files: [] },
        };
      },
    };

    await expect(
      runAgentLoop({
        provider: {
          provider: "deepseek",
          stream: vi.fn(),
          toolProtocol: () => "native",
          startRound: vi.fn(),
          continueRound: vi.fn().mockRejectedValue(providerError),
        } as unknown as ProviderAdapter,
        initialRound,
        model: "deepseek-v4-pro",
        thinkingEnabled: true,
        reasoningEffort: "max",
        activeTools: [tool("project_files.list")],
        messages: initialRound.requestMessages,
        context: {
          userId: "user-1",
          conversationId: "conversation-1",
          projectId: "project-1",
          sessionApprovals: new Map(),
        },
        signal: new AbortController().signal,
        toolRunner: runner,
        emit: () => {},
        audit: async () => {},
      })
    ).rejects.toBe(providerError);
  });

  it("records only an explicitly linked retry as an automatic recovery", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-failed-1",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
      ],
    });
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        status: "failed" as const,
        executionId: "execution-failed-1",
        code: "TIMEOUT",
        error: "timeout",
      })
      .mockResolvedValueOnce({
        status: "succeeded" as const,
        executionId: "execution-recovery-1",
        summary: { files: [] },
      });
    const emitted: Array<{ type: string; [key: string]: unknown }> = [];
    const continueRound = vi
      .fn()
      .mockResolvedValueOnce(
        providerRound({
          rawContent: "",
          toolCalls: [
            {
              id: "native-recovery-1",
              name: "project_files.list",
              input: {
                projectId: "project-1",
                recoveryOfExecutionId: "execution-failed-1",
              },
              source: "native",
            },
          ],
        })
      )
      .mockResolvedValueOnce(providerRound({ rawContent: "完成", toolCalls: [] }));

    await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound,
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.list")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: { run },
      emit: (event) => emitted.push(event),
      audit: async () => {},
    });

    expect(run).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        call: expect.objectContaining({ arguments: { projectId: "project-1" } }),
      }),
      expect.any(Function)
    );
    expect(emitted).toContainEqual({
      type: "tool_recovery_attempted",
      failedExecutionId: "execution-failed-1",
      recoveryExecutionId: "execution-recovery-1",
    });
  });

  it("publishes a validated plan event when the model updates a workflow plan", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-plan-1",
          name: "plan.update",
          input: {
            steps: [
              { id: "understand", title: "明确研究问题与边界", status: "completed" },
              { id: "gather", title: "收集可核验的资料", status: "in_progress" },
            ],
            currentStepId: "gather",
          },
          source: "native",
        },
      ],
    });
    const emitted: string[] = [];

    await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound: vi.fn().mockResolvedValue(providerRound({ rawContent: "完成", toolCalls: [] })),
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("plan.update")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: {
        run: async () => ({
          status: "succeeded",
          executionId: "execution-plan-1",
          summary: {
            steps: [
              { id: "understand", title: "明确研究问题与边界", status: "completed" },
              { id: "gather", title: "收集可核验的资料", status: "in_progress" },
            ],
            currentStepId: "gather",
          },
        }),
      },
      emit: (event) => emitted.push(event.type),
      audit: async () => {},
    });

    expect(emitted).toContain("plan_updated");
  });

  it("accumulates token usage across every round of the tool loop", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-usage-1",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        prompt_cache_hit_tokens: 50,
        prompt_cache_miss_tokens: 50,
      },
    });

    const result = await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound: vi.fn().mockResolvedValue(
          providerRound({
            rawContent: "完成",
            toolCalls: [],
            usage: {
              prompt_tokens: 200,
              completion_tokens: 20,
              total_tokens: 220,
              prompt_cache_miss_tokens: 200,
            },
          })
        ),
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.list")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: {
        run: async () => ({
          status: "succeeded",
          executionId: "execution-usage-1",
          summary: { files: [{ id: "file-1", name: "notes.pdf" }] },
        }),
      },
      emit: () => {},
      audit: async () => {},
    });

    expect(result.status).toBe("completed");
    expect(result.usage).toEqual({
      prompt_tokens: 300,
      completion_tokens: 30,
      total_tokens: 330,
      prompt_cache_hit_tokens: 50,
      prompt_cache_miss_tokens: 250,
    });
  });

  it("reports every actual model call to onRoundUsage and survives ledger failures", async () => {
    const initialRound = providerRound({
      rawContent: "",
      toolCalls: [
        {
          id: "native-usage-round-1",
          name: "project_files.list",
          input: { projectId: "project-1" },
          source: "native",
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 1,
        total_tokens: 11,
        prompt_cache_miss_tokens: 10,
      },
    });
    const seen: Array<{ round: number; total: number }> = [];

    const result = await runAgentLoop({
      provider: {
        provider: "deepseek",
        stream: vi.fn(),
        toolProtocol: () => "native",
        startRound: vi.fn(),
        continueRound: vi.fn().mockResolvedValue(
          providerRound({
            rawContent: "完成",
            toolCalls: [],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 2,
              total_tokens: 22,
              prompt_cache_miss_tokens: 20,
            },
          })
        ),
      } as unknown as ProviderAdapter,
      initialRound,
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "max",
      activeTools: [tool("project_files.list")],
      messages: initialRound.requestMessages,
      context: {
        userId: "user-1",
        conversationId: "conversation-1",
        projectId: "project-1",
        sessionApprovals: new Map(),
      },
      signal: new AbortController().signal,
      toolRunner: {
        run: async () => ({
          status: "succeeded",
          executionId: "execution-usage-round-2",
          summary: { files: [] },
        }),
      },
      emit: () => {},
      audit: async () => {},
      onRoundUsage: async ({ round, usage }) => {
        seen.push({ round, total: usage.total_tokens });
        if (round === 0) throw new Error("ledger unavailable");
      },
    });

    expect(result.status).toBe("completed");
    expect(seen).toEqual([
      { round: 0, total: 11 },
      { round: 1, total: 22 },
    ]);
  });
});

function providerRound(input: {
  rawContent: string;
  toolCalls: ProviderRound["getToolCalls"] extends () => infer T ? T : never;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  } | null;
}): ProviderRound {
  return {
    requestMessages: [
      { role: "system", content: "system" },
      { role: "user", content: "delete file" },
    ],
    events: new ReadableStream({
      start(controller) {
        if (input.rawContent) {
          controller.enqueue({ type: "text_delta", text: input.rawContent });
        }
        controller.close();
      },
    }),
    getUsage: () => input.usage ?? null,
    getToolCalls: () => input.toolCalls,
    getRawContent: () => input.rawContent,
    getRawReasoning: () => "",
  };
}

function tool(toolId: string): ToolMetadata {
  return {
    toolId,
    name: toolId,
    description: toolId,
    inputSchema: {},
    outputSchema: {},
    riskLevel: "L3",
    isReadOnly: false,
    hasExternalSideEffect: true,
    isReversible: false,
    containsSensitiveData: false,
    requiresNetwork: false,
    defaultApprovalMode: "ask_each",
    allowedSkillIds: [],
    auditLevel: "standard",
    requiredScopes: [],
  };
}

async function readText(stream: ProviderRound["events"]) {
  let text = "";
  const reader = stream.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.type === "text_delta") text += next.value.text;
      if (next.value.type === "reasoning_delta") text += next.value.text;
    }
  } finally {
    reader.releaseLock();
  }
  return text;
}

it("publishes and persists the same revised text without leaking the unreviewed draft", async () => {
  const initialRound = providerRound({ rawContent: "错误初稿", toolCalls: [] });
  const onModelEvent = vi.fn();
  const reviewDraft = vi.fn(async (draft: string) => {
    expect(draft).toBe("错误初稿");
    expect(onModelEvent).not.toHaveBeenCalled();
    return "核对后的正文";
  });
  const result = await runAgentLoop({
    provider: {} as ProviderAdapter, initialRound, model: "m", thinkingEnabled: false, reasoningEffort: "low",
    activeTools: [], messages: initialRound.requestMessages,
    context: { userId: "u", conversationId: "c", sessionApprovals: new Map(), reviewDraft },
    signal: new AbortController().signal, toolRunner: { run: vi.fn() }, emit: () => {},
    audit: async () => {}, onModelEvent,
  });
  expect(onModelEvent.mock.calls).toEqual([[{ type: "text_delta", text: "核对后的正文" }]]);
  expect(await readText(result.finalRound.events)).toBe("核对后的正文");
  expect(result.finalRound.getRawContent()).toBe("核对后的正文");
});

it("keeps truncated semester text with an explicit notice, no review or retry", async () => {
  const initialRound = { ...providerRound({ rawContent: "第七章", toolCalls: [] }), getTruncationReason: () => "max_output_tokens" };
  const onModelEvent = vi.fn(), reviewDraft = vi.fn(), continueRound = vi.fn();
  const result = await runAgentLoop({
    provider: { continueRound } as unknown as ProviderAdapter, initialRound, model: "m",
    thinkingEnabled: true, reasoningEffort: "high", longReview: true,
    activeTools: [], messages: initialRound.requestMessages,
    context: { userId: "u", conversationId: "c", sessionApprovals: new Map(), reviewDraft },
    signal: new AbortController().signal, toolRunner: { run: vi.fn() }, emit: () => {},
    audit: async () => {}, onModelEvent,
  });
  const saved = result.finalRound.getRawContent();
  expect(saved).toContain("已截断");
  expect(saved).toContain("第七章");
  expect(await readText(result.finalRound.events)).toBe(saved);
  expect(onModelEvent).toHaveBeenCalledWith({ type: "text_delta", text: saved });
  expect(continueRound).not.toHaveBeenCalled();
  expect(reviewDraft).not.toHaveBeenCalled();
});

it.each([
  [true, true, false], [true, false, false], [false, true, false], [false, false, false],
  [false, true, true], [false, false, true],
])("meters stop rounds (table-only %s, stalled %s, terminal error %s)", async (reviewTableOnly, stalled, broken) => {
  const onRoundUsage = vi.fn(async () => undefined);
  const usage = { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 };
  const initialRound = providerRound({
    usage,
    rawContent: "",
    toolCalls: [{ id: "read-1", name: "document.read", input: { file: "lecture.pdf" }, source: "native" }],
  });
  const last = providerRound({ rawContent: "done", toolCalls: [], usage });
  if (broken) last.events = new ReadableStream({ start(controller) { controller.error(new Error("terminal failure")); } });
  const continueRound = vi.fn().mockResolvedValue(last);
  if (stalled) continueRound.mockResolvedValueOnce(providerRound({
    rawContent: "", usage,
    toolCalls: [{ id: "read-2", name: "document.read", input: { file: "other.pdf" }, source: "native" }],
  }));
  const pending = runAgentLoop({
    provider: { continueRound, toolProtocol: () => "native" } as unknown as ProviderAdapter,
    initialRound, model: "deepseek-flash", thinkingEnabled: false, reasoningEffort: "low",
    maxRounds: stalled ? 4 : 1, reviewTableOnly, onRoundUsage,
    activeTools: [tool("document.read")], messages: initialRound.requestMessages,
    context: { userId: "student", conversationId: "chat", sessionApprovals: new Map() },
    signal: new AbortController().signal,
    toolRunner: { run: vi.fn().mockResolvedValue(stalled ? { status: "failed", executionId: "1", code: "HANDLER_ERROR", error: "failed" } : { status: "succeeded", executionId: "1", summary: { text: "已取得内容" } }) },
    emit: () => {}, audit: vi.fn(),
  });
  if (broken) {
    await expect(pending).rejects.toThrow("terminal failure");
    expect(onRoundUsage).toHaveBeenCalledTimes(stalled ? 3 : 2);
    expect(onRoundUsage).toHaveBeenLastCalledWith({ round: stalled ? 2 : 1, usage });
    return;
  }
  const result = await pending;
  expect(result.status).toBe("completed");
  expect(onRoundUsage).toHaveBeenCalledTimes(stalled ? 3 : 2);
  expect(onRoundUsage).toHaveBeenLastCalledWith({ round: stalled ? 2 : 1, usage });
  expect(result.usage?.total_tokens).toBe(stalled ? 21 : 14);
  expect(result.stopReason).toBe(stalled ? "no_progress" : "round_limit");
  const text = continueRound.mock.calls.at(-1)![0].stopInstruction;
  expect(text).toContain(stalled ? "未产生新信息" : "上限");
  if (reviewTableOnly) {
    expect(text).toContain("四列 Markdown 表格");
    expect(text).toContain("未核实");
    expect(text).not.toContain("当前已完成结果");
  } else expect(text).toContain("当前已完成结果");
});
