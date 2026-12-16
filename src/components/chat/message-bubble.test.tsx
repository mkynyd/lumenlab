import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageBubble } from "./message-bubble";
import type { AssistantProcessTrace } from "@/lib/agent/assistant-process";

vi.mock("thinking-orbs", () => import("@/test/thinking-orbs"));

const copyText = vi.hoisted(() => vi.fn<(content: string) => Promise<void>>().mockResolvedValue(undefined));
vi.mock("@/lib/browser/copy-text", () => ({ copyText }));

const trace: AssistantProcessTrace = {
  status: "completed",
  startedAt: Date.now() - 4_000,
  completedAt: Date.now(),
  tools: [
    {
      executionId: "search-1",
      toolId: "web.search",
      label: "搜索公开资料",
      status: "completed",
      sources: [{ type: "web", title: "来源一", url: "https://example.com/one" }],
    },
  ],
};

function reasoningSurfaces() {
  return document.querySelectorAll(".assistant-process-reasoning");
}

describe("MessageBubble 思考过程渲染", () => {
  it("无 process 但存在历史推理时只渲染一套思考过程", () => {
    render(
      <MessageBubble
        role="assistant"
        content="最终回答"
        reasoningContent="先核对事实，再组织回答。"
      />
    );

    expect(reasoningSurfaces()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "思考过程" }));
    expect(reasoningSurfaces()).toHaveLength(1);
    expect(screen.getAllByText("先核对事实，再组织回答。")).toHaveLength(1);
    expect(screen.getAllByText("思考过程")).toHaveLength(1);
  });

  it("process 与推理同时存在时只渲染一套思考过程", () => {
    render(
      <MessageBubble
        role="assistant"
        content="最终回答"
        reasoningContent="需要先检索资料。"
        process={trace}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /思考/ }));
    expect(reasoningSurfaces()).toHaveLength(1);
    expect(screen.getAllByText("需要先检索资料。")).toHaveLength(1);
    expect(screen.getAllByText("搜索公开资料")).toHaveLength(1);
  });

  it("无推理且无 process 时不出现思考过程区域", () => {
    render(<MessageBubble role="assistant" content="直接回答" />);

    expect(reasoningSurfaces()).toHaveLength(0);
    expect(screen.queryByText("思考过程")).toBeNull();
    expect(document.querySelector(".assistant-process")).toBeNull();
  });

  it("无推理且无 process 的流式首字等待只显示一次等待状态", () => {
    render(<MessageBubble role="assistant" content="" isStreaming />);

    expect(document.querySelector(".assistant-process")).toBeNull();
    expect(screen.getAllByText("等待模型响应")).toHaveLength(1);
    expect(screen.getByTestId("thinking-orb")).toHaveAttribute("data-state", "working");
    expect(screen.getByTestId("thinking-orb")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText("正在准备")).toBeNull();
  });

  it("流式推理展开显示单套推理内容", () => {
    render(
      <MessageBubble
        role="assistant"
        content=""
        reasoningContent="正在核对资料。"
        isStreaming
      />
    );

    expect(reasoningSurfaces()).toHaveLength(1);
    const surface = document.querySelector(".assistant-process");
    expect(surface?.getAttribute("data-state")).toBe("running");
    expect(screen.getAllByText("正在核对资料。")).toHaveLength(1);
    expect(screen.getAllByText("正在思考")).toHaveLength(1);
  });

  it("失败的 process 使用明确状态而不是完成态", () => {
    render(
      <MessageBubble
        role="assistant"
        content="部分回答"
        reasoningContent="推理内容"
        process={{ ...trace, status: "failed" }}
      />
    );

    const header = screen.getByRole("button", { name: /思考/ });
    expect(within(header).queryByText(/已中断|失败/)).toBeTruthy();
    fireEvent.click(header);
    expect(reasoningSurfaces()).toHaveLength(1);
  });

  it("shows a validated file after the answer while the process stays collapsed", () => {
    const { container } = render(<MessageBubble role="assistant" content="交付资料已就绪" process={{
      status: "completed", tools: [{
        executionId: "file", toolId: "artifact.publish", label: "生成下载文件",
        status: "completed", sources: [], download: {
          artifactId: "a", format: "docx", filename: "教案.docx",
          downloadUrl: "/api/artifacts/a/export?format=docx",
        },
      }],
    }} />);
    const file = screen.getByRole("region", { name: "生成的文件" });
    expect(within(file).getByRole("button", { name: "下载 教案.docx" })).toBeTruthy();
    expect(screen.queryByText("生成下载文件")).toBeNull();
    expect(container.querySelector(".chat-message-text")!.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("用户消息不渲染思考过程区域", () => {
    render(<MessageBubble role="user" content="问题" />);

    expect(reasoningSurfaces()).toHaveLength(0);
    expect(document.querySelector(".assistant-process")).toBeNull();
  });
});


describe("消息排版", () => {
  it("提问和回答都沿用输入栏的正文宽度，保留有序、嵌套和任务列表语义", () => {
    render(
      <>
        <MessageBubble role="user" content="复习步骤" />
        <MessageBubble
          role="assistant"
          content={"3. 画频谱\n   - 标出正频率\n4. 确定采样率\n\n- [x] 核对单位"}
        />
      </>
    );

    expect(screen.getByText("复习步骤").closest(".composer-column")).toBeTruthy();
    const ordered = screen.getByText("画频谱").closest("ol");
    expect(ordered).toHaveAttribute("start", "3");
    expect(ordered?.closest(".composer-column")).toBeTruthy();
    expect(screen.getByText("标出正频率").closest("ul")?.closest("ol")).toBe(ordered);
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("仅发送附件时保留预览且不显示空白气泡和复制按钮", () => {
    const { container } = render(
      <MessageBubble role="user" content="" attachments={[{
        id: "sample", kind: "image", name: "频谱图.png", mimeType: "image/png", size: 1024,
        width: 320, height: 160, status: "bound", url: "/sample", thumbnailUrl: "/sample",
      }]} />
    );
    expect(screen.getByRole("button", { name: "查看图片 频谱图.png" })).toBeVisible();
    expect(container.querySelector(".chat-message-text")).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "复制消息" })).toBeNull();
  });
});

describe("消息操作", () => {
  it("复制用户原文，并在流式结束后提供回复的复制和实际模型", async () => {
    const { rerender } = render(
      <>
        <MessageBubble role="user" content="**原始问题**" />
        <MessageBubble role="assistant" content="回复" isStreaming />
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "复制消息" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已复制"));
    expect(copyText).toHaveBeenCalledWith("**原始问题**");
    expect(screen.queryByRole("button", { name: "复制回复" })).toBeNull();
    rerender(
      <>
        <MessageBubble role="user" content="**原始问题**" />
        <MessageBubble role="assistant" content="回复" process={{
          status: "completed", tools: [],
          modelUsage: { model: "qwen4-max", provider: "bailian", mode: "manual" },
        }} />
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "复制回复" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("回复"));
    fireEvent.click(screen.getByRole("button", { name: /^模型使用/ }));
    expect(within(screen.getByRole("dialog", { name: "模型使用" })).getByText("阿里云百炼")).toBeVisible();
    expect(screen.queryByRole("button", { name: "思考过程" })).toBeNull();
  });

  it("191 份同名学期资料默认只显示三个图标，末项保留独立链接", () => {
    render(<MessageBubble role="assistant" content="回复" sources={Array.from({ length: 191 }, (_, i) => ({
      type: "project_file" as const, fileId: String(i), title: "课堂笔记.pdf",
    }))} />);
    const trigger = screen.getByRole("button", { name: "191 个来源" });
    expect(trigger.querySelectorAll("svg")).toHaveLength(3);
    expect(screen.queryByText("课堂笔记.pdf")).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getAllByText("课堂笔记.pdf")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "查看全部 191 个来源" }));
    expect(screen.getAllByText("课堂笔记.pdf")).toHaveLength(191);
    expect(document.querySelector('a[href="/files/190"]')).toBeTruthy();
  });

  it("展开全部来源并保留网页、项目资料和无链接的历史来源", () => {
    render(<MessageBubble role="assistant" content="回复" sources={[
      { type: "web", title: "网页证据", url: "https://example.com/1" },
      { type: "project_file", title: "资料证据", fileId: "my file" },
      { type: "web", title: "无链接的出处", url: "javascript:void(0)" },
      { type: "web", title: "补充一", url: "https://example.com/4" },
      { type: "web", title: "补充二", url: "https://example.com/5" },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "5 个来源" }));
    expect(screen.getByRole("link", { name: /网页证据/ })).toHaveAttribute("href", "https://example.com/1");
    expect(screen.getByRole("link", { name: /资料证据/ })).toHaveAttribute("href", "/files/my%20file");
    expect(screen.getByText("无链接的出处")).toBeVisible();
    expect(screen.queryByRole("link", { name: /无链接的出处|补充二/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看全部 5 个来源" }));
    expect(screen.getByRole("link", { name: /补充二/ })).toBeVisible();
  });
});
