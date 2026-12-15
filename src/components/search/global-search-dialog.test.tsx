import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  useGlobalSearch: vi.fn(),
  useConversations: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/lib/hooks/use-conversations", () => ({
  useConversations: mocks.useConversations,
}));
vi.mock("@/lib/hooks/use-global-search", () => ({
  useGlobalSearch: mocks.useGlobalSearch,
}));

import { GlobalSearchDialog } from "./global-search-dialog";

const results = [
  {
    id: "chat-1",
    type: "conversation" as const,
    title: "数学复习",
    subtitle: "对话",
    snippet: "把高等数学重点整理成清单",
    href: "/chat/chat-1",
    updatedAt: "2026-09-16T08:00:00.000Z",
  },
  {
    id: "file-1",
    type: "document" as const,
    title: "数学讲义.pdf",
    subtitle: "期末复习",
    snippet: null,
    href: "/files/file-1",
    updatedAt: "2026-09-15T08:00:00.000Z",
    mimeType: "application/pdf",
  },
];

const recent = Array.from({ length: 8 }, (_, index) => ({
  id: `recent-${index}`,
  title: `最近的提问 ${index}`,
  updatedAt: "2026-09-16T08:00:00.000Z",
}));

function searchInput() {
  return screen.getByRole("combobox", { name: "全局搜索" });
}

describe("GlobalSearchDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useConversations.mockReturnValue({
      data: recent,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mocks.useGlobalSearch.mockReturnValue({
      data: {
        query: "数学",
        results,
        counts: { conversation: 1, image: 0, document: 1, project: 0 },
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
  });

  it("expands the mobile sheet after typing and keeps desktop results content-sized", () => {
    render(<GlobalSearchDialog open onOpenChange={vi.fn()} />);

    const dialog = screen.getByRole("dialog", { name: "全局搜索" });
    expect(dialog).toHaveClass("h-auto");
    expect(dialog).not.toHaveClass("h-[min(82dvh,42rem)]");

    fireEvent.change(searchInput(), {
      target: { value: "数学" },
    });

    expect(dialog).toHaveClass("h-[min(82dvh,42rem)]", "md:h-auto");
    expect(dialog).not.toHaveClass("h-auto");
  });

  it("renders the reference categories and filters result rows", async () => {
    render(<GlobalSearchDialog open onOpenChange={vi.fn()} />);

    const input = searchInput();
    fireEvent.change(input, { target: { value: "数学" } });

    expect(screen.getByRole("tab", { name: "全部" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "对话" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "图片" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "文档" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "项目" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "文档" }));
    expect(await screen.findByRole("option", { name: /数学讲义/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /数学复习/ })).not.toBeInTheDocument();
  });

  it("closes and navigates when a result is selected", async () => {
    const onOpenChange = vi.fn();
    render(<GlobalSearchDialog open onOpenChange={onOpenChange} />);
    fireEvent.change(searchInput(), {
      target: { value: "数学" },
    });

    fireEvent.click(await screen.findByRole("option", { name: /数学复习/ }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mocks.push).toHaveBeenCalledWith("/chat/chat-1");
  });

  it("keeps the keyboard selection visible and opens it with Enter", async () => {
    render(<GlobalSearchDialog open onOpenChange={vi.fn()} />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "数学" } });
    const second = await screen.findByRole("option", { name: /数学讲义/ });
    second.scrollIntoView = vi.fn();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(second.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(input).toHaveAttribute("aria-activedescendant", second.id);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(mocks.push).toHaveBeenCalledWith("/files/file-1");
  });

  it("focuses search and navigates the latest six conversations without a search request", () => {
    render(<GlobalSearchDialog open onOpenChange={vi.fn()} />);
    const input = searchInput();
    expect(input).toHaveFocus();
    expect(screen.getByRole("listbox", { name: "最近对话" })).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(6);
    expect(screen.queryByText("最近的提问 6")).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(mocks.useGlobalSearch).toHaveBeenLastCalledWith("", false);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.push).toHaveBeenCalledWith("/chat/recent-1");
  });

  it("distinguishes empty, loading, and failed history and retries the right query", () => {
    const props = { open: true, onOpenChange: vi.fn() };
    const refetch = vi.fn();
    mocks.useConversations.mockReturnValue({ isLoading: true });
    const { rerender } = render(<GlobalSearchDialog {...props} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在加载最近对话");

    mocks.useConversations.mockReturnValue({ isError: true, refetch });
    rerender(<GlobalSearchDialog {...props} />);
    expect(screen.getByRole("status")).toHaveTextContent("最近对话加载失败");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(refetch).toHaveBeenCalledOnce();

    mocks.useConversations.mockReturnValue({ data: [] });
    rerender(<GlobalSearchDialog {...props} />);
    expect(screen.getByRole("status")).toHaveTextContent("暂无最近对话");
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(searchInput()).not.toHaveAttribute("aria-activedescendant");

    mocks.useConversations.mockReturnValue({ data: recent });
    rerender(<GlobalSearchDialog {...props} />);
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(mocks.push).toHaveBeenCalledWith("/chat/recent-0");
  });

  it("does not navigate on IME confirmation or while results belong to a previous input", async () => {
    render(<GlobalSearchDialog open onOpenChange={vi.fn()} />);
    const input = searchInput();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.change(input, { target: { value: "数学" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByRole("option", { name: /数学复习/ });
    fireEvent.change(input, { target: { value: "数学分析" } });
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.useGlobalSearch).toHaveBeenLastCalledWith("数学分析", true));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("returns to recent conversations and resets the filter on clear and reopen", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<GlobalSearchDialog open onOpenChange={onOpenChange} />);
    const input = searchInput();
    fireEvent.change(input, { target: { value: "数学" } });
    fireEvent.click(screen.getByRole("tab", { name: "文档" }));
    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(6);

    fireEvent.change(input, { target: { value: "数学" } });
    expect(screen.getByRole("tab", { name: "全部" })).toHaveAttribute("aria-selected", "true");
    await screen.findByRole("option", { name: /数学复习/ });
    rerender(<GlobalSearchDialog open={false} onOpenChange={onOpenChange} />);
    await waitFor(() => expect(mocks.useGlobalSearch).toHaveBeenLastCalledWith("", false));
    rerender(<GlobalSearchDialog open onOpenChange={onOpenChange} />);
    expect(searchInput()).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(6);
  });
});
