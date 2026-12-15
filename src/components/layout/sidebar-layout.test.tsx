import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  prefetch: vi.fn(),
  usePathname: vi.fn(),
}));

const sidebarWorkspaces = vi.hoisted(() => ({
  chat: { data: [] as unknown[], isPending: false },
  research: { data: [] as unknown[], isPending: false },
}));

const profileDialogProps = vi.hoisted(() => ({
  current: null as null | {
    open: boolean;
    onOpenChange: (next: boolean) => void;
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, prefetch: mocks.prefetch }),
  usePathname: mocks.usePathname,
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "测试用户" } } }),
  signOut: vi.fn(),
}));
vi.mock("@/lib/hooks/use-conversations", () => ({
  useConversations: () => sidebarWorkspaces.chat,
  useRenameConversation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteConversation: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/hooks/use-projects", () => ({
  useProjects: () => ({ data: [], isPending: false }),
  useDeleteProject: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/hooks/use-conversions", () => ({
  useConversions: () => ({ data: [], isPending: false }),
  useDeleteConversion: () => ({
    mutateAsync: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/lib/hooks/use-sidebar-workspaces", () => ({
  useSidebarResearchWorkspaces: () => sidebarWorkspaces.research,
  useSidebarPaperWorkspaces: () => ({ data: [], isPending: false }),
}));
vi.mock("@/components/settings/settings-panel", () => ({
  SettingsPanel: () => null,
}));
vi.mock("@/components/user/profile-dialog", () => ({
  ProfileDialog: (props: {
    open: boolean;
    onOpenChange: (next: boolean) => void;
  }) => {
    profileDialogProps.current = props;
    return null;
  },
}));
vi.mock("@/components/search/global-search-dialog", () => ({
  GlobalSearchDialog: ({ open }: { open: boolean }) => (
    <div data-testid="global-search-dialog" data-open={open} />
  ),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

import { Sidebar } from "@/components/layout/sidebar";
import { onNewChat } from "@/lib/chat/new-chat-event";

describe("main workspace navigation layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebarWorkspaces.research.data = [];
    sidebarWorkspaces.chat.data = [];
    mocks.usePathname.mockReturnValue("/chat");
  });

  it("keeps chat, projects, and documents in vertical rows when expanded or collapsed", () => {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    const { rerender } = render(<Sidebar {...props} collapsed={false} />);

    const expanded = screen.getByRole("list", { name: "工作空间导航" });
    expect(expanded).toHaveClass("flex-col");
    expect(expanded).not.toHaveClass("grid");

    rerender(<Sidebar {...props} collapsed />);

    const collapsed = screen.getByRole("list", { name: "工作空间导航" });
    expect(collapsed).toHaveClass("flex-col");
    expect(collapsed).not.toHaveClass("grid");
  });

  it.each([false, true])("starts a new chat from the navigation with collapsed=%s", (collapsed) => {
    const onClose = vi.fn();
    const reset = vi.fn();
    const unsubscribe = onNewChat(reset);
    try {
      render(<Sidebar mobileOpen={false} collapsed={collapsed} onClose={onClose} onExpand={vi.fn()} />);
      const button = screen.getByRole("button", { name: "新对话" });
      expect(button).toHaveAttribute("aria-current", "page");
      expect(screen.queryByText(/点击右上角/)).not.toBeInTheDocument();
      fireEvent.click(button);
      expect(reset).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledOnce();
      expect(mocks.push).toHaveBeenCalledWith("/chat");
    } finally {
      unsubscribe();
    }
  });

  it("highlights only the open conversation and offers its actions without navigating", async () => {
    const title = "采样频率与频谱混叠";
    sidebarWorkspaces.chat.data = [{ id: "q1", title, updatedAt: new Date().toISOString() }];
    mocks.usePathname.mockReturnValue("/chat/q1");
    render(<Sidebar mobileOpen collapsed={false} onClose={vi.fn()} onExpand={vi.fn()} />);
    expect(screen.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "新对话" })).not.toHaveAttribute("aria-current");
    const more = screen.getByRole("button", { name: `「${title}」的更多操作` });
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "重命名" }));
    expect(await screen.findByRole("textbox", { name: "对话标题" })).toHaveValue(title);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("keeps right-click actions and deletion confirmation for a recent conversation", async () => {
    const title = "链表与顺序表";
    sidebarWorkspaces.chat.data = [{ id: "q2", title, updatedAt: new Date().toISOString() }];
    render(<Sidebar mobileOpen={false} collapsed={false} onClose={vi.fn()} onExpand={vi.fn()} />);
    fireEvent.contextMenu(screen.getByRole("link", { name: title }));
    expect(await screen.findByRole("menuitem", { name: "打开对话" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(title);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("opens global search from the sidebar button and Command-K", async () => {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed={false} />);

    fireEvent.click(screen.getAllByRole("button", { name: "全局搜索" })[0]);
    expect(await screen.findByTestId("global-search-dialog")).toHaveAttribute(
      "data-open",
      "true"
    );

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByTestId("global-search-dialog")).toHaveAttribute(
      "data-open",
      "true"
    );
  });

  it("names the document conversion workspace as conversions", () => {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed={false} />);

    expect(screen.getByRole("button", { name: "转换" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "文档" })).not.toBeInTheDocument();
  });

  it("keeps Learning hidden until the server-authorized rollout is visible", () => {
    const props = {
      mobileOpen: false,
      collapsed: false,
      onClose: vi.fn(),
      onExpand: vi.fn(),
    };
    const { rerender } = render(<Sidebar {...props} />);

    expect(
      screen.queryByRole("button", { name: "学习" })
    ).not.toBeInTheDocument();

    mocks.usePathname.mockReturnValue("/learning");
    rerender(<Sidebar {...props} learningNavigationVisible />);
    expect(screen.getByRole("button", { name: "学习" })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("maps the latest research run status to a Chinese label in the recent list", () => {
    sidebarWorkspaces.research.data = [
      {
        id: "ws-1",
        name: "MoE 路由研究",
        description: null,
        domainProfileKey: "general",
        budgetProfile: "deep",
        status: "active",
        project: null,
        runs: [
          {
            id: "run-1",
            question: "比较 MoE 路由方法",
            status: "awaiting_confirmation",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        _count: { runs: 1, sources: 0, evidence: 0 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    mocks.usePathname.mockReturnValue("/research");
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed={false} />);

    expect(screen.getByText("待确认")).toBeInTheDocument();
    expect(screen.queryByText("awaiting_confirmation")).not.toBeInTheDocument();
  });

  it("can remove the desktop main navigation while preserving the mobile drawer", () => {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed hiddenOnDesktop />);

    expect(screen.getByLabelText("主导航侧边栏")).toHaveClass("lg:w-0");
    expect(screen.getByLabelText("主导航侧边栏")).toHaveClass("lg:pointer-events-none");
  });
});

describe("sidebar dialog hash wiring", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    profileDialogProps.current = null;
    window.history.replaceState(null, "", "/chat");
  });

  async function openProfileFromAccountMenu() {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed={false} />);
    // The account trigger toggles the controlled menu from its own
    // onPointerDown (preventDefault), not via the Radix trigger handler.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "打开个人与设置" })
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "个人资料" })
    );
  }

  it("pushes #profile into the URL when the profile dialog opens from the account menu", async () => {
    await openProfileFromAccountMenu();

    await waitFor(() => expect(profileDialogProps.current?.open).toBe(true));
    expect(window.location.hash).toBe("#profile");
  });

  it("closes the dialog through closeDialog (history.back), not a bare setOpen", async () => {
    const backSpy = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => {});
    await openProfileFromAccountMenu();
    expect(window.location.hash).toBe("#profile");

    // jsdom does not reliably dispatch popstate from history.back(), so we
    // assert on the back() call itself: closeDialog() routes a pushed entry
    // through history.back() instead of flipping open state directly.
    act(() => profileDialogProps.current?.onOpenChange(false));
    expect(backSpy).toHaveBeenCalledTimes(1);
  });

  it("switches from settings to profile exclusively", async () => {
    const props = { mobileOpen: false, onClose: vi.fn(), onExpand: vi.fn() };
    render(<Sidebar {...props} collapsed={false} />);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "打开个人与设置" })
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "设置" }));
    expect(window.location.hash).toBe("#settings");

    // The open settings dialog aria-hides the sidebar, so the trigger and
    // menu items are queried with hidden: true.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "打开个人与设置", hidden: true })
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "个人资料", hidden: true })
    );

    expect(window.location.hash).toBe("#profile");
    expect(profileDialogProps.current?.open).toBe(true);
    // The settings dialog (the only real Radix dialog in the tree, since
    // ProfileDialog is mocked) must be gone: the two are mutually exclusive.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
