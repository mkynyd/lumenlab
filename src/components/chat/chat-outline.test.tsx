import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/hooks/use-chat";
import { VirtualMessageList } from "./virtual-message-list";

vi.mock("./message-bubble", () => ({
  MessageBubble: ({ content }: ChatMessage) => <p>{content}</p>,
}));

beforeAll(() => {
  // jsdom 不实现滚动。只替换列表挂载时调用的 scrollTo。
  const original = HTMLElement.prototype.scrollTo;
  HTMLElement.prototype.scrollTo = vi.fn();
  return () => { HTMLElement.prototype.scrollTo = original; };
});

const messages: ChatMessage[] = [
  { id: "s", role: "system", content: "课程背景" },
  { id: "q1", role: "user", content: "什么是混叠？" },
  { id: "a1", role: "assistant", content: "频谱重叠" },
  { id: "q2", role: "user", content: "如何选取采样率？" },
  { id: "a2", role: "assistant", content: "先确定最高频率" },
];

it("项目对话和只有一轮提问的普通对话不显示目录", () => {
  const { rerender } = render(<VirtualMessageList messages={messages} />);
  expect(screen.queryByRole("button", { name: "对话目录" })).toBeNull();
  rerender(<VirtualMessageList messages={messages.slice(0, 3)} floatingNavInset />);
  expect(screen.queryByRole("button", { name: "对话目录" })).toBeNull();
});

it("目录只列出提问，选中后滚动并聚焦到对应的原始消息", async () => {
  render(<VirtualMessageList messages={messages} floatingNavInset />);
  const target = screen.getByText("如何选取采样率？").closest<HTMLElement>("[data-question]")!;
  target.scrollIntoView = vi.fn();
  fireEvent.keyDown(screen.getByRole("button", { name: "对话目录" }), { key: "Enter" });

  const items = await screen.findAllByRole("menuitem");
  expect(items).toHaveLength(2);
  expect(items[0]).toHaveAccessibleName(/^1\s*什么是混叠？$/);
  expect(items[1]).toHaveAccessibleName(/^2\s*如何选取采样率？$/);
  fireEvent.click(items[1]);
  await waitFor(() => expect(target).toHaveFocus());
  expect(target.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "start" }));
  expect(screen.queryByRole("menu")).toBeNull();
});

it("换行时浏览器先校正滚动仍贴底，用户主动上翻后保持阅读位置", () => {
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  try {
    const { container } = render(<VirtualMessageList messages={messages} floatingNavInset />);
    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto")!;
    scroller.scrollTo = vi.fn();
    Object.defineProperties(scroller, {
      clientWidth: { value: 375, configurable: true },
      clientHeight: { value: 667, configurable: true },
      scrollHeight: { value: 2028 },
    });

    // 移动端字号和行宽变化，浏览器在 ResizeObserver 前已调整 scrollTop。
    fireEvent.scroll(scroller, { target: { scrollTop: 982 } });
    resize();
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 2028, behavior: "instant" });

    fireEvent.wheel(scroller, { deltaY: -100 });
    Object.defineProperty(scroller, "clientWidth", { value: 320 });
    fireEvent.scroll(scroller, { target: { scrollTop: 882 } });
    resize();
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "滚动到底部" })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});
