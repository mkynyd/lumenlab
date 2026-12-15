import { describe, expect, it, vi } from "vitest";
import { mapAgentRunInput, parseChatRequest } from "./request-mapper";


const validBody = {
  message: "hello",
  model: "deepseek-flash",
};

describe("parseChatRequest", () => {
  it("resolves an omitted model after validating context and leaves explicit models alone", async () => {
    const resolveModel = vi.fn().mockResolvedValue("deepseek-flash");
    const request = (body: unknown) => new Request("http://localhost/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const parsed = await parseChatRequest(request({ message: "hello", projectId: "project" }), resolveModel);
    expect(parsed.body.model).toBe("deepseek-flash");
    expect(resolveModel).toHaveBeenCalledWith(expect.objectContaining({ projectId: "project" }));
    resolveModel.mockClear();
    expect((await parseChatRequest(request({ message: "hello", model: "deepseek-flash" }), resolveModel)).body.model).toBe("deepseek-flash");
    expect(resolveModel).not.toHaveBeenCalled();
    await expect(parseChatRequest(request({ message: "hello", projectId: {} }), resolveModel)).rejects.toThrow();
    expect(resolveModel).not.toHaveBeenCalled();
  });

  it.each([191, 500, 501])("accepts the full project selection or rejects it atomically (%i files)", async (size) => {
    const selectedFileIds = Array.from({ length: size }, (_, i) => `file-${i}`);
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validBody, projectId: "project", selectedFileIds }),
    });
    if (size > 500) {
      await expect(parseChatRequest(request)).rejects.toThrow("最多选择 500");
      return;
    }
    const parsed = await parseChatRequest(request);
    const run = mapAgentRunInput({ userId: "user", parsed, signal: request.signal });
    expect(run.capabilities.selectedFileIds).toEqual(selectedFileIds);
  });

  it("maps the existing JSON body and applies validator defaults", async () => {
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    });

    await expect(parseChatRequest(request)).resolves.toEqual({
      body: {
        ...validBody,
        selectionMode: "manual",
        executionProfile: "balanced",
        thinkingEnabled: true,
        reasoningEffort: "high",
        webSearchActive: false,
        skillOff: false,
        isQuickTask: false,
      },
      attachments: [],
    });
  });

  it("maps multipart attachments without changing the message contract", async () => {
    const upload = {
      name: "notes.md",
      type: "text/markdown",
      size: 12,
      arrayBuffer: async () => new TextEncoder().encode("course notes").buffer,
    };
    const request = {
      headers: new Headers({ "content-type": "multipart/form-data; boundary=test" }),
      formData: async () => ({
        get: (key: string) => (key === "message" ? JSON.stringify(validBody) : null),
        getAll: (key: string) => (key === "attachments" ? [upload] : []),
      }),
    } as unknown as Request;

    const parsed = await parseChatRequest(request);

    expect(parsed.body.message).toBe("hello");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]).toMatchObject({
      name: "notes.md",
      mimeType: "text/markdown",
      size: 12,
    });
    expect(parsed.attachments[0].data.toString("utf8")).toBe("course notes");
  });

  it("repairs PDF attachments with leading junk bytes at the HTTP boundary", async () => {
    const pdf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\nstartxref\n0\n%%EOF\n"),
    ]);
    const upload = {
      name: "lecture.pdf",
      type: "application/pdf",
      size: pdf.length,
      arrayBuffer: async () =>
        pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength),
    };
    const request = {
      headers: new Headers({ "content-type": "multipart/form-data; boundary=test" }),
      formData: async () => ({
        get: (key: string) => (key === "message" ? JSON.stringify(validBody) : null),
        getAll: (key: string) => (key === "attachments" ? [upload] : []),
      }),
    } as unknown as Request;

    const parsed = await parseChatRequest(request);

    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0].data.subarray(0, 5).toString("ascii")).toBe(
      "%PDF-"
    );
    expect(parsed.attachments[0].data.length).toBe(pdf.length - 3);
  });

  it("rejects a PDF attachment that lacks the %PDF- header", async () => {
    const upload = {
      name: "broken.pdf",
      type: "application/pdf",
      size: 10,
      arrayBuffer: async () =>
        new TextEncoder().encode("this is not a pdf").buffer,
    };
    const request = {
      headers: new Headers({ "content-type": "multipart/form-data; boundary=test" }),
      formData: async () => ({
        get: (key: string) => (key === "message" ? JSON.stringify(validBody) : null),
        getAll: (key: string) => (key === "attachments" ? [upload] : []),
      }),
    } as unknown as Request;

    await expect(parseChatRequest(request)).rejects.toThrow(
      "broken.pdf：不是有效的 PDF 文件（缺少 %PDF- 文件头）"
    );
  });

  it("accepts a valid image signature and rejects disguised image bytes", async () => {
    const requestFor = (name: string, bytes: Buffer) => ({
      headers: new Headers({ "content-type": "multipart/form-data; boundary=test" }),
      formData: async () => ({
        get: (key: string) => (key === "message" ? JSON.stringify(validBody) : null),
        getAll: (key: string) =>
          key === "attachments"
            ? [{
                name,
                type: "image/png",
                size: bytes.length,
                arrayBuffer: async () =>
                  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
              }]
            : [],
      }),
    }) as unknown as Request;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    await expect(parseChatRequest(requestFor("diagram.png", png))).resolves.toMatchObject({
      attachments: [{ mimeType: "image/png" }],
    });
    await expect(
      parseChatRequest(requestFor("disguised.png", Buffer.from("not an image")))
    ).rejects.toThrow("disguised.png：图片文件头无效或格式不受支持");
  });

  it("rejects malformed input at the HTTP mapping boundary", async () => {
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validBody, message: "" }),
    });

    await expect(parseChatRequest(request)).rejects.toThrow("消息不能为空");
  });

  it("maps every existing chat capability into the Runtime contract", () => {
    const signal = new AbortController().signal;
    const input = mapAgentRunInput({
      userId: "user-1",
      signal,
      parsed: {
        body: {
          message: "analyze selected files",
          hiddenPrompt: "full task",
          model: "qwen3.8-flash",
          selectionMode: "manual",
          executionProfile: "balanced",
          thinkingEnabled: true,
          reasoningEffort: "max",
          conversationId: "conversation-1",
          projectId: "project-1",
          selectedFileIds: ["file-1"],
          mode: "review",
          webSearchActive: true,
          manualSkillId: "paper-reader",
          skillOff: false,
          isQuickTask: true,
          materialScope: "project-corpus",
        },
        attachments: [],
      },
    });

    expect(input).toEqual({
      user: { id: "user-1" },
      conversation: { id: "conversation-1", projectId: "project-1" },
      prompt: {
        message: "analyze selected files",
        hiddenPrompt: "full task",
        attachments: [],
      },
      model: {
        requestedModel: "qwen3.8-flash",
        selectionMode: "manual",
        executionProfile: "balanced",
        thinkingEnabled: true,
        reasoningEffort: "max",
      },
      capabilities: {
        webSearchActive: true,
        manualSkillId: "paper-reader",
        skillOff: false,
        selectedFileIds: ["file-1"],
        mode: "review",
        isQuickTask: true,
        materialScope: "project-corpus",
      },
      signal,
    });
  });
});
