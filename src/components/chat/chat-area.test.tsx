import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("./virtual-message-list", () => ({ VirtualMessageList: () => <div>已发送消息</div> }));
import { ChatArea } from "./chat-area";
afterEach(() => vi.unstubAllGlobals());

it("clears the accepted prompt after the empty-chat composer unmounts and preserves the next draft", async () => {
  let accept!: (value: Response) => void;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/chat") return new Promise<Response>((resolve) => { accept = resolve; });
    return Response.json({ models: ["deepseek-flash", "qwen3.8-flash", "qwen4-max"] });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children);
  render(<ChatArea />, { wrapper });
  await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled());
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "生成教案" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled());
  const emptyComposer = screen.getByRole("textbox");
  fireEvent.keyDown(emptyComposer, { key: "Enter" });
  await waitFor(() => expect(accept).toBeDefined());
  expect(emptyComposer).not.toBeInTheDocument();
  await act(async () => accept(new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }))));
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "下一条草稿" } });
  await act(async () => { stream.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); stream.close(); });
  await waitFor(() => expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument());
  expect(screen.getByRole("textbox")).toHaveValue("下一条草稿");
});

function renderNewChat(withHistory: boolean) {
  const request = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/projects") {
      return Response.json({ projects: withHistory ? [{ id: "signal", name: "信号与系统" }] : [] });
    }
    if (String(input) === "/api/conversations") {
      return Response.json({ conversations: withHistory ? [{ id: "freq", title: "采样和混叠" }] : [] });
    }
    return Response.json({ models: ["deepseek-flash"] });
  });
  vi.stubGlobal("fetch", request);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ChatArea /></QueryClientProvider>);
  return request;
}

it("opens recent work by link and fills a focused, editable draft without sending", async () => {
  const request = renderNewChat(true);
  expect(await screen.findByRole("link", { name: /继续项目.*信号与系统/ })).toHaveAttribute("href", "/projects/signal");
  expect(screen.getByRole("link", { name: /继续对话.*采样和混叠/ })).toHaveAttribute("href", "/chat/freq");
  fireEvent.click(screen.getByRole("button", { name: /用三道题/ }));
  const editor = screen.getByRole("textbox");
  expect(editor).toHaveFocus();
  expect((editor as HTMLTextAreaElement).value).toContain("二分查找");
  expect(screen.queryByRole("group", { name: "快捷开始" })).toBeNull();
  expect(request.mock.calls.some(([url]) => String(url) === "/api/chat")).toBe(false);
  fireEvent.change(editor, { target: { value: "" } });
  expect(await screen.findByRole("group", { name: "快捷开始" })).toBeVisible();
});

it("offers three examples without inventing history for a new account", async () => {
  renderNewChat(false);
  await screen.findByRole("button", { name: /课堂笔记/ });
  const starters = screen.getByRole("group", { name: "快捷开始" });
  expect(starters.querySelectorAll("button")).toHaveLength(3);
  expect(starters.querySelector("a")).toBeNull();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "自己的问题" } });
  expect(starters).not.toBeInTheDocument();
});
