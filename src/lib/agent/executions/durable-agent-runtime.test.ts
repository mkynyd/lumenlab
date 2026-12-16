import { prisma } from "@/lib/db";
import { parseAgentCheckpoint } from "./agent-execution-store";
import { parseDurableAgentEvent } from "./event-codec";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const mediaMocks = vi.hoisted(() => ({
  loadExecutionAttachmentRefs: vi.fn().mockResolvedValue([]),
  readStoredObject: vi.fn(),
}));

vi.mock("@/lib/chat/message-attachments", () => ({
  loadExecutionAttachmentRefs: mediaMocks.loadExecutionAttachmentRefs,
}));

vi.mock("@/lib/storage/object-storage", () => ({
  readStoredObject: mediaMocks.readStoredObject,
}));

import type { AgentRun, AgentRunInput } from "@/lib/agent/contracts";
import type {
  AgentCheckpoint,
  AgentExecutionRecord,
} from "./agent-execution-store";
import {
  buildInitialAgentCheckpoint,
  createDurableAgentExecutionHandler,
  upgradeAgentCheckpoint,
} from "./durable-agent-runtime";

function checkpoint(): Extract<AgentCheckpoint, { version: 1 }> {
  return {
    version: 1,
    messages: [{ role: "user", content: "Explain Kirchhoff's law" }],
    round: 0,
    model: { provider: "deepseek", name: "deepseek-v4-pro" },
    skill: { id: null, version: null },
    rag: { sourceIds: [], selectedFileIds: [] },
    allowedToolIds: [],
    request: {
      message: "Explain Kirchhoff's law",
      model: "deepseek-v4-pro",
      thinkingEnabled: true,
      reasoningEffort: "high",
      webSearchActive: false,
      skillOff: false,
      isQuickTask: false,
    },
  };
}

function execution(
  currentCheckpoint: AgentCheckpoint = checkpoint()
): AgentExecutionRecord {
  const now = new Date("2026-07-31T00:00:00.000Z");
  return {
    id: "run-1",
    userId: "user-1",
    clientRunKey: "client-1",
    requestHash: "sha256:request",
    userMessageId: "message-user",
    assistantMessageId: "message-assistant",
    conversationId: "conversation-1",
    projectId: null,
    status: "running",
    checkpoint: currentCheckpoint,
    waitingToolExecutionId: null,
    scheduledAt: now,
    leaseOwner: "worker-1",
    leaseExpiresAt: new Date("2026-07-31T00:01:00.000Z"),
    attempt: 1,
    lastEventSequence: 2,
    failure: null,
    createdAt: now,
    updatedAt: now,
  };
}

const loadToolSnapshot = vi.fn(async () => ({
  callId: "provider-call-1",
  toolExecutionId: "tool-execution-1",
  toolId: "artifact.save",
  arguments: { title: "笔记" },
}));

function run(
  events: AgentRun["events"],
  status: "completed" | "awaiting_approval" | "cancelled",
  usage = {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
  }
): AgentRun {
  return {
    metadata: {
      conversationId: "conversation-1",
      messageId: "message-assistant",
      provider: "deepseek",
      model: "deepseek-v4-pro",
      runtimeMode: "new",
      runtimeVersion: "1",
      toolProtocol: "native",
      agentExecutionId: "run-1",
    },
    events,
    completion: Promise.resolve({
      status,
      conversationId: "conversation-1",
      messageId: "message-assistant",
      provider: "deepseek",
      model: "deepseek-v4-pro",
      usage,
      sources: [],
    }),
  };
}

describe("durable Agent runtime bridge", () => {
  it("replays all 191 source links and a later extension without embedding private excerpts", async () => {
    const sources = Array.from({ length: 191 }, (_, i) => ({
      type: "project_file" as const, title: "信号与系统".repeat(30), fileId: String(i),
      snippet: "private text", metadata: {
        private: true,
        tableCells: i === 0 ? [
          { key: "f".repeat(32), page: 2, row: "private row", value: "private value", header: "private header" },
          { key: "bad", page: -1 },
        ] : [],
      },
    }));
    const appendEvent = vi.fn();
    const handler = createDurableAgentExecutionHandler({ recordUsage: vi.fn(), run: vi.fn(async () => run(
      (async function* () {
        yield { type: "sources_updated" as const, sources };
        yield { type: "sources_updated" as const, sources: [...sources, { ...sources[0], fileId: "last" }] };
      })(), "completed")) });
    await handler({ execution: execution(), signal: new AbortController().signal, saveCheckpoint: vi.fn(), appendEvent });
    const batches = appendEvent.mock.calls.map(([entry]) => entry).filter(entry => entry.type === "agent_event");
    expect(batches.length).toBeGreaterThan(2);
    expect(new Set(batches.map(entry => entry.key)).size).toBe(batches.length);
    let ids: string[] = [];
    const snapshots = [];
    for (const entry of batches) {
      const json = entry.payload.eventJson;
      expect(json.length).toBeLessThanOrEqual(18_000);
      expect(json).not.toContain("private");
      const event = JSON.parse(json);
      const first = event.sources.find((source: { fileId: string }) => source.fileId === "0");
      if (first) expect(first.metadata).toEqual({ tableRefs: [{ key: "f".repeat(32), page: 2 }] });
      if (!event.append && ids.length) {
        snapshots.push(ids);
        ids = [];
      }
      ids.push(...event.sources.map((source: { fileId: string }) => source.fileId));
    }
    const all = sources.map(source => source.fileId);
    expect(snapshots).toEqual([all]);
    expect(ids).toEqual([...all, "last"]);
  });

  it.each([true, false])("persists only validated Word download fields for replay (valid=%s)", async (valid) => {
    const appendEvent = vi.fn();
    const handler = createDurableAgentExecutionHandler({ recordUsage: vi.fn(), run: vi.fn(async () => run(
      (async function* () {
        yield { type: "tool_completed" as const, executionId: "word-tool", resultSummary: {
          format: "docx", artifactId: "a", filename: "中文教案.docx",
          downloadUrl: valid ? "/api/artifacts/a/export?format=docx" : "https://example.com/private",
          base64: "secret-binary", content: "private document body",
        } };
      })(), "completed")) });
    await handler({ execution: execution(), signal: new AbortController().signal, saveCheckpoint: vi.fn(), appendEvent });
    const stored = appendEvent.mock.calls.map(([entry]) => entry).find((entry) => entry.type === "agent_event");
    const event = JSON.parse(stored.payload.eventJson);
    expect(event.resultSummary).toEqual(valid
      ? { status: "completed", format: "docx", artifactId: "a", filename: "中文教案.docx", downloadUrl: "/api/artifacts/a/export?format=docx" }
      : { status: "completed" });
  });

  it("reconstructs the stable message pair and checkpoints output before replay", async () => {
    const runMock = vi.fn(async () =>
      run(
        (async function* () {
          yield { type: "text_delta" as const, text: "Kirchhoff" };
          yield { type: "text_delta" as const, text: " law" };
          yield {
            type: "completed" as const,
            conversationId: "conversation-1",
            messageId: "message-assistant",
          };
        })(),
        "completed"
      )
    );
    const saved: AgentCheckpoint[] = [];
    const appended: Array<{ key: string; type: string; payload?: unknown }> = [];
    const handler = createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
    });
    const result = await handler({
      execution: execution(),
      signal: new AbortController().signal,
      saveCheckpoint: async (value) => {
        saved.push(value);
      },
      appendEvent: async (value) => {
        appended.push(value);
      },
    });

    expect(runMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: { id: "conversation-1" },
        durable: expect.objectContaining({
          executionId: "run-1",
          userMessageId: "message-user",
          assistantMessageId: "message-assistant",
        }),
      })
    );
    expect(saved[saved.length - 1].output?.text).toBe("Kirchhoff law");
    expect(appended).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "assistant_text:a1:0",
          payload: { text: "Kirchhoff law" },
        }),
        expect.objectContaining({ key: "assistant_committed" }),
      ])
    );
    expect(result).toMatchObject({ kind: "completed" });
  });

  it("dispatches old Research checkpoints without routing them through chat recovery", async () => {
    const researchCheckpoint: Extract<AgentCheckpoint, { version: 1 }> = {
      ...checkpoint(),
      request: {
        ...checkpoint().request!,
        executionKind: "research",
        researchRunId: "research-run-1",
      },
      researchState: {
        stage: "researching",
        modelCalls: 0,
        searchCalls: 0,
        fetchCalls: 0,
        sourceCount: 0,
        replanCount: 0,
        verificationRepairs: 0,
      },
    };
    const researchHandler = vi.fn(async (context) => ({
      kind: "rescheduled" as const,
      checkpoint: context.execution.checkpoint!,
      scheduledAt: new Date("2026-09-08T00:00:00.000Z"),
    }));
    const runMock = vi.fn();
    const context = {
      execution: execution(researchCheckpoint),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    };

    const result = await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
      researchHandler,
    })(context);

    expect(researchHandler).toHaveBeenCalledWith(context);
    expect(runMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: "rescheduled" });
  });

  it("replays a single reviewed long answer in codec-safe segments even after an append retry", async () => {
    const answer = "文".repeat(7999) + "📚" + "公式与条件".repeat(12000);
    const text: string[] = [];
    let retry = true;
    const result = await createDurableAgentExecutionHandler({
      run: vi.fn(async () => run((async function* () {
        yield { type: "text_delta" as const, text: answer };
      })(), "completed")),
      recordUsage: vi.fn(), loadToolSnapshot,
    })({
      execution: execution(), signal: new AbortController().signal, saveCheckpoint: vi.fn(),
      appendEvent: async value => {
        if (value.type !== "assistant_text") return;
        if (retry && text.length === 1) {
          retry = false;
          throw new Error("temporary append failure");
        }
        const { payload } = parseDurableAgentEvent({
          schemaVersion: 1, agentExecutionId: "e", type: value.type, sequence: text.length + 1, payload: value.payload,
        });
        expect(value.key).toBe("assistant_text:a1:" + text.length);
        const part = (payload as { text: string }).text;
        expect(part).not.toMatch(/[\ud800-\udfff]/u);
        text.push(part);
      },
    });
    expect(result.kind).toBe("completed");
    expect(retry).toBe(false);
    expect(text.join("") === answer).toBe(true);
  });

  it("flushes large text output as multiple live segments during the run", async () => {
    const bigDelta = "x".repeat(500);
    const runMock = vi.fn(async () =>
      run(
        (async function* () {
          yield { type: "text_delta" as const, text: bigDelta };
          yield { type: "text_delta" as const, text: bigDelta };
          yield { type: "reasoning_delta" as const, text: "思考片段" };
        })(),
        "completed"
      )
    );
    const appended: Array<{ key: string; type: string; payload?: unknown }> = [];
    const result = await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
      loadToolSnapshot,
    })({
      execution: execution(),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: async (value) => {
        appended.push(value);
      },
    });

    const textSegments = appended.filter((item) =>
      item.key.startsWith("assistant_text:")
    );
    // 两个 500 字符 delta：第一次达到阈值实时写入一段，尾部强制写入一段
    expect(textSegments.map((item) => item.key)).toEqual([
      "assistant_text:a1:0",
      "assistant_text:a1:1",
    ]);
    expect(
      textSegments.map(
        (item) => (item.payload as { text: string }).text
      ).join("")
    ).toBe(bigDelta + bigDelta);
    expect(
      appended.some((item) => item.key === "assistant_reasoning:a1:0")
    ).toBe(true);
    expect(result).toMatchObject({ kind: "completed" });
  });

  it("replays a checkpointed output without calling the provider again", async () => {
    const current = {
      ...checkpoint(),
      output: {
        text: "stable answer",
        reasoning: "",
        usage: null,
      },
    };
    const runMock = vi.fn();
    const appended: Array<{ key: string }> = [];
    const result = await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
      loadToolSnapshot,
    })({
      execution: execution(current),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: async (value) => {
        appended.push(value);
      },
    });

    expect(runMock).not.toHaveBeenCalled();
    expect(appended.map((item) => item.key)).toEqual([
      "assistant_text:0",
      "assistant_committed",
    ]);
    expect(result).toEqual({ kind: "completed", checkpoint: current });
  });

  it("persists tokenless approval metadata and releases the worker lease", async () => {
    const runMock = vi.fn(async () =>
      run(
        (async function* () {
          yield {
            type: "approval_required" as const,
            executionId: "tool-execution-1",
            preview: {
              toolId: "artifact.save",
              toolName: "Save artifact",
              summary: "Save a study note",
              affectedResources: [],
              sendsToExternal: false,
              isReversible: true,
              dataTypes: ["markdown"],
            },
            token: "must-not-persist",
            expiresAt: 1_785_456_000_000,
            canApproveSession: true,
          };
          yield {
            type: "completed" as const,
            conversationId: "conversation-1",
            messageId: "message-assistant",
          };
        })(),
        "awaiting_approval"
      )
    );
    const appended: Array<{ payload?: unknown }> = [];
    const result = await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
      loadToolSnapshot,
    })({
      execution: execution(),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: async (value) => {
        appended.push(value);
      },
    });

    expect(result).toMatchObject({
      kind: "waiting_approval",
      toolExecutionId: "tool-execution-1",
      checkpoint: {
        version: 2,
        pendingToolCall: {
          callId: "provider-call-1",
          toolExecutionId: "tool-execution-1",
          toolId: "artifact.save",
        },
        items: expect.arrayContaining([
          expect.objectContaining({
            type: "function_call",
            callId: "provider-call-1",
            name: "artifact.save",
            arguments: { title: "笔记" },
          }),
        ]),
      },
    });
    const serialized = JSON.stringify(appended);
    expect(serialized).not.toContain("must-not-persist");
    expect(serialized).not.toContain('"token"');
  });

  it("carries approval-round usage into the final durable usage record", async () => {
    vi.spyOn(prisma.modelUsageRecord, "groupBy").mockResolvedValueOnce([]);
    const waitingRun = vi.fn(async () =>
      run(
        (async function* () {
          yield {
            type: "approval_required" as const,
            executionId: "tool-execution-1",
            preview: {
              toolId: "artifact.save",
              toolName: "Save artifact",
              summary: "Save a study note",
              affectedResources: [],
              sendsToExternal: false,
              isReversible: true,
              dataTypes: ["markdown"],
            },
            token: "must-not-persist",
            expiresAt: 1_785_456_000_000,
            canApproveSession: true,
          };
        })(),
        "awaiting_approval"
      )
    );
    const waiting = await createDurableAgentExecutionHandler({
      run: waitingRun,
      recordUsage: vi.fn(),
      loadToolSnapshot,
    })({
      execution: execution(),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    });
    expect(waiting).toMatchObject({
      kind: "waiting_approval",
      checkpoint: {
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
      },
    });
    if (waiting.kind !== "waiting_approval") {
      throw new Error("expected waiting approval checkpoint");
    }

    const recordUsage = vi.fn().mockResolvedValue({ id: "usage-1" });
    const saved: AgentCheckpoint[] = [];
    const completed = await createDurableAgentExecutionHandler({
      loadApprovedToolOutcome: vi.fn(async () => null),
      run: vi.fn(async () =>
        run(
          (async function* () {
            yield { type: "text_delta" as const, text: "Saved" };
          })(),
          "completed",
          {
            promptTokens: 20,
            completionTokens: 7,
            totalTokens: 27,
          }
        )
      ),
      recordUsage,
    })({
      execution: execution(waiting.checkpoint),
      signal: new AbortController().signal,
      saveCheckpoint: async (value) => {
        saved.push(value);
      },
      appendEvent: vi.fn(),
    });

    expect(completed).toMatchObject({ kind: "completed" });
    expect(saved[saved.length - 1].output?.usage).toEqual({
      promptTokens: 30,
      completionTokens: 12,
      totalTokens: 42,
      promptCacheHitTokens: 0,
      promptCacheMissTokens: 30,
    });
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: "message-assistant",
        model: "deepseek-flash",
        inputCacheMissTokens: 30,
        outputTokens: 12,
        totalTokens: 42,
      })
    );
  });

  it("treats a replayed durable usage unique conflict as already recorded", async () => {
    const current: AgentCheckpoint = {
      ...checkpoint(),
      output: {
        text: "stable answer",
        reasoning: "",
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
      },
    };
    const recordUsage = vi.fn().mockRejectedValue({ code: "P2002" });
    const result = await createDurableAgentExecutionHandler({
      run: vi.fn(),
      recordUsage,
    })({
      execution: execution(current),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    });

    expect(result).toEqual({ kind: "completed", checkpoint: current });
    expect(recordUsage).toHaveBeenCalledOnce();
  });

  it("builds a provider-neutral request checkpoint without attachments", () => {
    const initial = buildInitialAgentCheckpoint({
      user: { id: "user-1" },
      conversation: { projectId: "project-1" },
      prompt: {
        message: "Start",
        attachments: [],
      },
      model: {
        requestedModel: "deepseek-flash",
        thinkingEnabled: true,
        reasoningEffort: "high",
      },
      capabilities: {
        webSearchActive: false,
        skillOff: false,
        selectedFileIds: ["file-1"],
        isQuickTask: false,
      },
      signal: new AbortController().signal,
    });

    expect(initial).toMatchObject({
      version: 2,
      model: { provider: "bailian", name: "deepseek-flash" },
      rag: { selectedFileIds: ["file-1"] },
      request: { message: "Start" },
      items: [
        {
          type: "message",
          role: "user",
          content: [{ type: "text", text: "Start" }],
        },
      ],
    });
    expect(JSON.stringify(initial)).not.toContain("attachments");
  });

  it("stores attachment resource references in the checkpoint instead of bytes", () => {
    const initial = buildInitialAgentCheckpoint({
      user: { id: "user-1" },
      conversation: { projectId: "project-1" },
      prompt: {
        message: "看看这张图",
        attachments: [],
        mediaRefs: [
          {
            source: "message-attachment",
            id: "att-1",
            originalName: "red.png",
            mimeType: "image/png",
            storageProvider: "local",
            storagePath: "chat-attachments/user-1/run-1/0-abc.png",
            contentHash: "hash-1",
          },
        ],
      },
      model: {
        requestedModel: "qwen3.8-flash",
        thinkingEnabled: true,
        reasoningEffort: "high",
      },
      capabilities: {
        webSearchActive: false,
        skillOff: false,
        selectedFileIds: [],
        isQuickTask: false,
      },
      signal: new AbortController().signal,
    });

    expect(initial).toMatchObject({
      items: [
        {
          type: "message",
          role: "user",
          content: [
            { type: "text", text: "看看这张图" },
            {
              type: "media_ref",
              refId: "att-1",
              source: "message-attachment",
              contentHash: "hash-1",
              mimeType: "image/png",
              name: "red.png",
            },
          ],
        },
      ],
    });
    const serialized = JSON.stringify(initial);
    expect(serialized).not.toContain("chat-attachments/user-1/run-1/0-abc.png");
    expect(serialized).not.toContain("local");
  });

  it("restores a referenced image and a bound PDF omitted by an older checkpoint", async () => {
    mediaMocks.loadExecutionAttachmentRefs.mockResolvedValueOnce([
      {
        source: "message-attachment",
        id: "att-1",
        originalName: "red.png",
        mimeType: "image/png",
        storageProvider: "local",
        storagePath: "chat-attachments/user-1/run-1/0-abc.png",
        contentHash: "hash-1",
      },
      {
        source: "message-attachment",
        id: "att-2",
        originalName: "讲义.pdf",
        mimeType: "application/pdf",
        storageProvider: "local",
        storagePath: "chat-attachments/user-1/run-1/1-abc.pdf",
        contentHash: "hash-2",
      },
    ]);
    mediaMocks.readStoredObject
      .mockResolvedValueOnce(Buffer.from("image-bytes"))
      .mockResolvedValueOnce(Buffer.from("pdf-bytes"));

    const runMock = vi.fn(async (input: AgentRunInput) => {
      expect(input.prompt.attachments).toEqual([
        {
          name: "red.png",
          mimeType: "image/png",
          size: 11,
          data: Buffer.from("image-bytes"),
        },
        {
          name: "讲义.pdf",
          mimeType: "application/pdf",
          size: 9,
          data: Buffer.from("pdf-bytes"),
        },
      ]);
      return run(
        (async function* () {
          yield {
            type: "completed" as const,
            conversationId: "conversation-1",
            messageId: "message-assistant",
          };
        })(),
        "completed"
      );
    });

    const withMedia: AgentCheckpoint = {
      version: 2,
      round: 0,
      model: { provider: "bailian", name: "qwen3.8-flash" },
      skill: { id: null, version: null },
      rag: { sourceIds: [], selectedFileIds: [] },
      allowedToolIds: [],
      request: {
        message: "看看这张图",
        model: "qwen3.8-flash",
        thinkingEnabled: true,
        reasoningEffort: "high",
        webSearchActive: false,
        skillOff: false,
        isQuickTask: false,
      },
      items: [
        {
          type: "message",
          role: "user",
          content: [
            { type: "text", text: "看看这张图" },
            {
              type: "media_ref",
              refId: "att-1",
              source: "message-attachment",
              contentHash: "hash-1",
              mimeType: "image/png",
              name: "red.png",
            },
          ],
        },
      ],
    };

    await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
    })({
      execution: execution(withMedia),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    });

    expect(mediaMocks.loadExecutionAttachmentRefs).toHaveBeenCalledWith({
      userId: "user-1",
      messageId: "message-user",
      checkpointIds: ["att-1"],
    });
    expect(mediaMocks.readStoredObject).toHaveBeenCalledWith({
      provider: "local",
      key: "chat-attachments/user-1/run-1/0-abc.png",
    });
    expect(runMock).toHaveBeenCalledOnce();
  });

  it("upgrades a v1 checkpoint and its legacy model before a new round", () => {
    const researchState = {
      stage: "researching" as const,
      modelCalls: 1,
      searchCalls: 2,
      fetchCalls: 1,
      sourceCount: 1,
      replanCount: 0,
      verificationRepairs: 0,
    };
    const upgraded = upgradeAgentCheckpoint({ ...checkpoint(), researchState });
    expect(upgraded).toMatchObject({
      version: 2,
      model: {
        provider: "bailian",
        name: "deepseek-flash",
      },
      request: { model: "deepseek-flash" },
      items: [
        {
          type: "message",
          role: "user",
          content: [{ type: "text", text: "Explain Kirchhoff's law" }],
        },
      ],
    });
    expect(upgraded.researchState).toEqual(researchState);
  });

  it.each(["minimax-m3", "minimax-m3.1"])("upgrades a stored %s checkpoint before resuming", (name) => {
    const previous = checkpoint();
    const upgraded = upgradeAgentCheckpoint({
      ...previous,
      model: { provider: "minimax", name },
    });

    expect(upgraded.model).toEqual({ provider: "bailian", name: "deepseek-flash" });
    expect(upgraded.items).toHaveLength(previous.messages.length);
  });

  it("maps new active models to providers through the catalog", () => {
    const cases = [
      ["qwen3.8-flash", "bailian"],
      ["qwen3.8-flash", "bailian"],
    ] as const;
    for (const [requestedModel, provider] of cases) {
      const initial = buildInitialAgentCheckpoint({
        user: { id: "user-1" },
        conversation: {},
        prompt: { message: "Start", attachments: [] },
        model: {
          requestedModel,
          thinkingEnabled: true,
          reasoningEffort: "high",
        },
        capabilities: {
          webSearchActive: false,
          skillOff: false,
          selectedFileIds: [],
          isQuickTask: false,
        },
        signal: new AbortController().signal,
      });
      expect(initial.model).toEqual({ provider, name: requestedModel });
      expect(initial.request?.model).toBe(requestedModel);
    }
  });
  it("injects the approved tool result when resuming after approval", async () => {
    const resumed = {
      ...checkpoint(),
      pendingToolCall: {
        id: "tool-execution-1",
        toolId: "artifact.save",
        arguments: {},
      },
    };
    const captured = { value: null as AgentRunInput | null };
    const runMock = vi.fn(async (runInput: AgentRunInput) => {
      captured.value = runInput;
      return run(
        (async function* () {
          yield { type: "text_delta" as const, text: "Saved" };
        })(),
        "completed"
      );
    });
    const loadOutcome = vi.fn(async () => ({
      status: "succeeded" as const,
      resultSummary: { id: "artifact-1", title: "笔记" },
      errorSummary: null,
    }));

    const result = await createDurableAgentExecutionHandler({
      run: runMock,
      recordUsage: vi.fn(),
      loadApprovedToolOutcome: loadOutcome,
      loadToolSnapshot,
    })({
      execution: execution(resumed),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    });

    expect(result.kind).toBe("completed");
    expect(loadOutcome).toHaveBeenCalledWith("tool-execution-1");
    expect(captured.value?.prompt.message).toBe("Explain Kirchhoff's law");
    expect(JSON.stringify(captured.value?.durable?.continuationMessages)).toContain(
      "artifact-1"
    );
    // 新检查点（百炼）保留原生 tool_use/tool_result 对，供 Responses 续接。
    expect(JSON.stringify(captured.value?.durable?.continuationMessages)).toContain(
      "tool_use"
    );
    expect(captured.value?.durable?.completedToolCalls).toEqual([
      { toolId: "artifact.save", arguments: { title: "笔记" } },
    ]);
  });
  it("writes a terminal placeholder when a durable run is cancelled", async () => {
    const result = await createDurableAgentExecutionHandler({
      run: vi.fn(async () =>
        run(
          (async function* () {
            yield { type: "text_delta" as const, text: "partial" };
          })(),
          "cancelled"
        )
      ),
      recordUsage: vi.fn(),
    })({
      execution: execution(),
      signal: new AbortController().signal,
      saveCheckpoint: vi.fn(),
      appendEvent: vi.fn(),
    });

    expect(result.kind).toBe("cancelled");
  });

  it("checkpoints partial content and observed usage when a stream is interrupted", async () => {
    const saved: AgentCheckpoint[] = [];
    const handler = createDurableAgentExecutionHandler({
      run: vi.fn(async () =>
        run(
          (async function* () {
            yield { type: "text_delta" as const, text: "partial answer" };
            yield {
              type: "usage" as const,
              usage: {
                promptTokens: 8,
                completionTokens: 2,
                totalTokens: 10,
              },
            };
            throw new Error("stream interrupted");
          })(),
          "completed"
        )
      ),
      recordUsage: vi.fn(),
    });

    await expect(
      handler({
        execution: execution(),
        signal: new AbortController().signal,
        saveCheckpoint: async (value) => {
          saved.push(value);
        },
        appendEvent: vi.fn(),
      })
    ).rejects.toThrow("stream interrupted");
    expect(saved[saved.length - 1]).toMatchObject({
      version: 2,
      usage: { promptTokens: 8, completionTokens: 2, totalTokens: 10 },
      partialOutput: {
        text: "partial answer",
        reasoning: "",
        usage: { promptTokens: 8, completionTokens: 2, totalTokens: 10 },
      },
    });
  });
});

describe("durable deployment identity", () => {
  const wire = "deepseek-v4.1-flash-1017";
  const now = "2026-12-10T01:23:45.000Z";
  function legacy(): AgentCheckpoint {
    const old = checkpoint();
    return { ...old, model: { provider: "bailian", name: "deepseek-flash" },
      request: { ...old.request!, model: "deepseek-flash" } };
  }
  async function resume(current: AgentCheckpoint) {
    const recordUsage = vi.fn();
    const handlerRun = vi.fn<(input: AgentRunInput) => Promise<AgentRun>>(async () => run(
      (async function* () { yield { type: "text_delta" as const, text: "完成" }; })(), "completed"));
    const handler = createDurableAgentExecutionHandler({ recordUsage, run: handlerRun });
    const result = await handler({ execution: { ...execution(current), attempt: 2 },
      signal: new AbortController().signal, saveCheckpoint: vi.fn(), appendEvent: vi.fn() });
    return { result, input: handlerRun.mock.calls[0][0], recordUsage };
  }

  it("round-trips only revision metadata and restores an identical wire ID on retry", async () => {
    const initial = buildInitialAgentCheckpoint({
      user: { id: "user-1" }, conversation: {}, prompt: { message: "test", attachments: [] },
      model: { requestedModel: "deepseek-flash", thinkingEnabled: true, reasoningEffort: "high" },
      capabilities: { webSearchActive: false, skillOff: false, selectedFileIds: [], isQuickTask: false },
      signal: new AbortController().signal,
    });
    expect(initial.frozenModel?.wireId).toBe("deepseek-v4.1-flash-1214");
    const frozenModel = { wireId: wire, createdAt: now };
    const saved = parseAgentCheckpoint(JSON.parse(JSON.stringify({ ...initial, frozenModel })));
    const { input, result, recordUsage } = await resume(saved);
    expect(input.model.binding).toMatchObject({
      providerId: "bailian", logicalModelId: "deepseek-flash", modelRevision: wire,
      providerModelId: wire, endpointId: `bailian:${wire}`, createdAt: now,
    });
    expect(result).toMatchObject({ kind: "completed", checkpoint: { frozenModel } });
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ providerModelId: wire }));
    expect(() => parseAgentCheckpoint({ ...saved, frozenModel: { ...frozenModel, privateKey: "x" } })).toThrow();
  });

  it("recovers only an unambiguous authorized main-call deployment from a legacy checkpoint", async () => {
    const query = vi.spyOn(prisma.modelUsageRecord, "groupBy");
    for (const ids of [[wire], [], [wire, "deepseek-v4.1-flash-1214"], ["deepseek-v4.1-flash-7777"]]) {
      query.mockResolvedValueOnce(ids.map(providerModelId => ({ providerModelId })) as never);
      const { input } = await resume(legacy());
      expect(input.model.binding?.providerModelId).toBe(ids.length === 1 && ids[0] === wire ? wire : undefined);
    }
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      userId: "user-1", agentExecutionId: "run-1", messageId: "message-assistant",
      logicalModelId: "deepseek-flash", provider: "bailian", callRole: "main",
    }) }));
  });

  it("does not silently route invalid stored identities", () => {
    const prior = legacy();
    const frozenModel = { wireId: wire, createdAt: now };
    expect(() => upgradeAgentCheckpoint({ ...prior, frozenModel, model: { ...prior.model, provider: "deepseek" } })).toThrow();
    expect(() => upgradeAgentCheckpoint({ ...prior, frozenModel: { ...frozenModel, wireId: "qwen3.8-flash" } })).toThrow();
  });
});
