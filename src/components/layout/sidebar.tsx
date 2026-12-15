"use client";

import { useCallback, useEffect, useLayoutEffect, useState, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { BrandMark } from "@/components/brand/brand-mark";
import Link from "next/link";
import dynamic from "next/dynamic";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import type { ConversationSummary } from "@/lib/api/types";
import { emitNewChat } from "@/lib/chat/new-chat-event";
import { BrandWordmark } from "@/components/brand/brand-wordmark";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { SettingsTabId } from "@/components/settings/settings-panel";
import { useHashDialog } from "@/lib/hooks/use-hash-dialog";
import { AvatarMark } from "@/components/user/avatar-mark";
import { researchRunStatusLabel } from "@/components/research/status-label";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import {
  BookStack,
  BrainResearch,
  ChatLines,
  Folder,
  MultiplePages,
  PageEdit,
  Plus,
  Search,
  Trash,
  Xmark,
} from "iconoir-react";
import {
  CalendarCheck2,
  ChevronDown,
  Ellipsis,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  SquarePen,
  UserRound,
} from "lucide-react";
import {
  useConversations,
  useDeleteConversation,
} from "@/lib/hooks/use-conversations";
import { RenameConversationDialog } from "@/components/chat/rename-conversation-dialog";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { useDeleteProject, useProjects } from "@/lib/hooks/use-projects";
import {
  useConversions,
  useDeleteConversion,
} from "@/lib/hooks/use-conversions";
import { DEFAULT_AVATAR_PRESET } from "@/lib/user-profile";
import { useSidebarPaperWorkspaces, useSidebarResearchWorkspaces } from "@/lib/hooks/use-sidebar-workspaces";

const SettingsPanel = dynamic(() => import("@/components/settings/settings-panel").then((m) => m.SettingsPanel));
const ProfileDialog = dynamic(() => import("@/components/user/profile-dialog").then((m) => m.ProfileDialog));
const GlobalSearchDialog = dynamic(() => import("@/components/search/global-search-dialog").then((m) => m.GlobalSearchDialog));

const SIDEBAR_PROJECT_TYPE_LABELS: Record<string, string> = {
  experiment: "实验工作台",
  review: "资料复习",
  coding: "代码项目",
  general: "通用项目",
};

/** 悬停预览只给当前视角需要的字段：相对时间足以回答「要不要点进去」。 */
function formatSidebarRelative(value: string): string {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "";
  const diff = Date.now() - time;
  const day = 24 * 60 * 60 * 1000;
  if (diff < day) return "今天";
  if (diff < 2 * day) return "昨天";
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  const date = new Date(time);
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

interface SidebarProps {
  mobileOpen: boolean;
  collapsed: boolean;
  hiddenOnDesktop?: boolean;
  learningNavigationVisible?: boolean;
  onClose: () => void;
  onExpand: () => void;
  onCollapse?: () => void;
}

/**
 * 工作空间导航选中态的滑动高亮（与 HeroUI Tabs.Indicator 同构）：
 * 整个列表只有这一个指示器元素，切换时测量目标按钮的位置并用弹簧
 * 连续移动过去——跨多项跳转也是同一段位移，不是新旧按钮各自出现/消失。
 */
interface WorkspaceNavPillBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 指示器弹簧参数。刻意压到与按钮自身的 `transition-colors`（150ms）同一量级：
 * 文字配色由 data-active 驱动、指示器由本弹簧驱动，两者是两条独立的时钟。
 * 指示器若走得比配色慢太多，就会出现「新选中项已经变白、指示器还没滑到」
 * 的白字白底窗口。实测 520/42 走完 152px 要约 440ms，窗口近 300ms 肉眼可见；
 * 1300/70 约 250ms，窗口收敛到一帧以内。
 */
const WORKSPACE_NAV_PILL_SPRING = {
  type: "spring" as const,
  stiffness: 1300,
  damping: 70,
};

/**
 * 工作空间导航按钮的配色（参考 HeroUI Tabs 的自定义模式）：
 *  - 选中项背景完全交给滑动的 accent pill，按钮自身保持透明，避免 hover/选中底色与 pill 重叠
 *  - 仅未选中项有 hover / pressed 反馈（accent-soft 浅蓝底 + accent 文字），选中项不再响应 hover
 *  - data-active=false 也会被 React 渲染到 DOM，选择器必须显式区分 true / false
 *  - 按钮保持 relative：pill 在 DOM 中位于列表之前，按钮需定位才能压在 pill 上方
 */
const WORKSPACE_NAV_BUTTON_CLASS = cn(
  "relative [&[data-active=true]]:bg-transparent focus-visible:bg-[var(--color-accent-soft)]! focus-visible:outline-none!",
  "text-[var(--color-text-secondary)]",
  // 选中态＝浅灰填充（滑动 pill）+ 文字加深 + 图标强调色，不用实心品牌蓝底。
  "[&[data-active=true]]:text-[var(--color-text-primary)] [&[data-active=true]_svg]:text-[var(--color-accent)] [&[data-active=true]_svg]:opacity-100",
  "[&[data-active=false]]:hover:bg-[var(--color-surface-hover)] [&[data-active=false]]:hover:text-[var(--color-text-primary)]",
  "[&[data-active=false]]:active:bg-[var(--color-surface-active)]"
);

export function Sidebar({
  mobileOpen,
  collapsed,
  hiddenOnDesktop = false,
  learningNavigationVisible = false,
  onClose,
  onExpand,
  onCollapse,
}: SidebarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session } = useSession();
  const activeSection =
    pathname.startsWith("/learning")
      ? "learning"
    : pathname.startsWith("/research")
      ? "research"
    : pathname.startsWith("/papers")
      ? "papers"
    : pathname.startsWith("/projects")
      ? "projects"
    : pathname.startsWith("/files")
      ? "files"
      : pathname.startsWith("/tools")
        ? "tools"
        : "chat";
  const isNewChat = pathname === "/chat";
  const reduceMotion = useReducedMotion();
  // 滑动选中指示器：全列表共享一个元素，activeSection 变化后测量目标按钮
  // 的位置并弹簧移动过去；ResizeObserver 让侧边栏宽度动画期间也能跟随。
  const workspaceNavRef = useRef<HTMLDivElement>(null);
  const [workspaceNavPill, setWorkspaceNavPill] =
    useState<WorkspaceNavPillBox | null>(null);
  useLayoutEffect(() => {
    const container = workspaceNavRef.current;
    if (!container) return;
    const measure = () => {
      const active = container.querySelector<HTMLElement>(
        '[data-active="true"]'
      );
      // 不能用 offsetLeft/offsetTop：SidebarMenuItem 是 relative，
      // offsetTop 永远是相对 li 的 0。改用视口 rect 与容器的差值。
      const containerRect = container.getBoundingClientRect();
      const activeRect = active?.getBoundingClientRect();
      setWorkspaceNavPill(
        activeRect
          ? {
              x: activeRect.left - containerRect.left,
              y: activeRect.top - containerRect.top,
              width: activeRect.width,
              height: activeRect.height,
            }
          : null
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeSection, isNewChat, learningNavigationVisible, collapsed]);
  const conversationsQuery = useConversations();
  const projectsQuery = useProjects();
  const conversionsQuery = useConversions();
  const researchWorkspacesQuery = useSidebarResearchWorkspaces();
  const paperWorkspacesQuery = useSidebarPaperWorkspaces();
  const deleteConversationMutation = useDeleteConversation();
  const deleteProjectMutation = useDeleteProject();
  const deleteConversionMutation = useDeleteConversion();
  // 两个 useHashDialog 的声明顺序影响互斥切换时的 strip/push 时序：
  // 先声明者的 effect 先执行（先清旧 hash 再 push 新 hash），不要调换。
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] =
    useState<SettingsTabId | undefined>(undefined);
  const [profileOpen, setProfileOpenState] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpenState] = useState(false);
  // Keep dialog portals mounted after first use so their close transitions stay intact.
  const [openedDialogs, setOpenedDialogs] = useState({ profile: false, search: false });
  const setProfileOpen = useCallback((next: boolean) => {
    if (next) setOpenedDialogs((current) => ({ ...current, profile: true }));
    setProfileOpenState(next);
  }, []);
  const setGlobalSearchOpen = useCallback((next: boolean) => {
    if (next) setOpenedDialogs((current) => ({ ...current, search: true }));
    setGlobalSearchOpenState(next);
  }, []);
  useEffect(() => {
    function handleGlobalSearchShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setGlobalSearchOpen(true);
      }
    }
    window.addEventListener("keydown", handleGlobalSearchShortcut);
    return () => window.removeEventListener("keydown", handleGlobalSearchShortcut);
  }, [setGlobalSearchOpen]);
  const { closeDialog: closeSettingsDialog } = useHashDialog(
    "#settings",
    settingsOpen,
    (open) => {
      if (open) setSettingsInitialTab(window.location.hash === "#settings-usage" ? "tokens" : undefined);
      setSettingsOpen(open);
    },
    "#settings-usage"
  );
  const { closeDialog: closeProfileDialog } = useHashDialog(
    "#profile",
    profileOpen,
    setProfileOpen
  );
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountPointerHandledRef = useRef(false);
  const [conversationDeleteTarget, setConversationDeleteTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [conversationRenameTarget, setConversationRenameTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [projectDeleteTarget, setProjectDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [conversionDeleteTarget, setConversionDeleteTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const conversations = conversationsQuery.data || [];
  const projects = projectsQuery.data || [];
  const conversions = conversionsQuery.data || [];
  const researchWorkspaces = researchWorkspacesQuery.data || [];
  const paperWorkspaces = paperWorkspacesQuery.data || [];
  const isLoading =
    activeSection === "chat"
      ? conversationsQuery.isPending
      : activeSection === "projects"
        ? projectsQuery.isPending
        : activeSection === "research"
          ? researchWorkspacesQuery.isPending
        : activeSection === "papers"
          ? paperWorkspacesQuery.isPending
        : conversionsQuery.isPending;

  async function deleteConversation(id: string) {
    await deleteConversationMutation.mutateAsync(id);
    if (pathname === `/chat/${id}`) router.push("/chat");
  }

  async function deleteProject(id: string) {
    await deleteProjectMutation.mutateAsync(id);
    if (pathname === `/projects/${id}`) router.push("/projects");
  }

  async function deleteConversion(id: string) {
    try {
      await deleteConversionMutation.mutateAsync(id);
      if (pathname === `/tools/${id}`) router.push("/tools");
      setConversionDeleteTarget(null);
    } catch {
      // Mutation state keeps the confirmation dialog open with a retry message.
    }
  }

  function requestDeleteConversion(conversion: { id: string; title: string }) {
    deleteConversionMutation.reset();
    setConversionDeleteTarget(conversion);
  }

  function startNewChat() {
    onClose();
    // 首条消息通过 replaceState 更新地址，同路由 push 不一定会重挂载。
    emitNewChat();
    router.push("/chat");
  }

  function openSection(section: "learning" | "projects" | "tools" | "research" | "papers" | "files") {
    onExpand();
    onClose();
    if (section === "learning") router.push("/learning");
    else if (section === "projects") router.push("/projects");
    else if (section === "research") router.push("/research");
    else if (section === "papers") router.push("/papers");
    else if (section === "files") router.push("/files");
    else router.push("/tools");
  }

  function createItem() {
    onClose();
    if (activeSection === "tools") {
      router.push("/tools");
      return;
    }
    if (activeSection === "research") {
      router.push("/research?new=1");
      return;
    }
    if (activeSection === "papers") {
      router.push("/papers?new=1");
      return;
    }
    router.push("/projects/new");
  }

  function conversationActions(
    conversation: ConversationSummary,
    Item: typeof DropdownMenuItem | typeof ContextMenuItem
  ) {
    return (
      <>
        <Item
          className="min-h-11 lg:pointer-fine:min-h-9"
          onSelect={() => setConversationRenameTarget(conversation)}
        >
          <PageEdit strokeWidth={2} />
          重命名
        </Item>
        <Item
          className="min-h-11 lg:pointer-fine:min-h-9"
          variant="destructive"
          onSelect={() => setConversationDeleteTarget(conversation)}
        >
          <Trash strokeWidth={2} />
          删除
        </Item>
      </>
    );
  }

  function projectDestination(projectId: string) {
    return `/projects/${projectId}`;
  }

  function openAccountSurface(surface: "profile" | "settings") {
    setAccountMenuOpen(false);
    onClose();
    if (surface === "profile") {
      setSettingsOpen(false);
      setProfileOpen(true);
      return;
    }
    setProfileOpen(false);
    setSettingsInitialTab(undefined);
    setSettingsOpen(true);
  }

  const activeConversationId = pathname.startsWith("/chat/")
    ? pathname.split("/").pop()
    : null;
  const activeProjectId = pathname.startsWith("/projects/")
    ? pathname.split("/")[2]
    : null;
  const activeResearchWorkspaceId = pathname.startsWith("/research/") ? pathname.split("/")[2] : null;
  const activePaperWorkspaceId = pathname.startsWith("/papers/") ? pathname.split("/")[2] : null;
  const activeConversionId = pathname.startsWith("/tools/")
    ? pathname.split("/")[2]
    : null;
  const accountName =
    session?.user?.name || session?.user?.email || "账户";
  const accountAvatarPreset =
    session?.user?.avatarPreset || DEFAULT_AVATAR_PRESET;
  const accountAvatarUrl = session?.user?.image || null;

  return (
    <SidebarProvider
      open={!collapsed}
      onOpenChange={(open) => {
        if (open) onExpand();
      }}
      className="contents"
    >
      <button
        type="button"
        className={cn(
          "fixed inset-0 z-40 overflow-hidden bg-transparent lg:hidden",
          mobileOpen ? "pointer-events-auto" : "pointer-events-none"
        )}
        onClick={onClose}
        aria-label="关闭侧边栏遮罩"
        aria-hidden={!mobileOpen}
        tabIndex={mobileOpen ? 0 : -1}
      />

      <aside
        className={cn(
          "sidebar-drawer fixed inset-y-0 left-0 z-50 flex w-[min(20rem,85vw)] flex-col overflow-hidden",
          // 收边禁止边框：只用 --shadow-lift 多层细浅阴影与正文分离。
          "bg-[var(--sidebar)] shadow-[var(--shadow-lift)]",
          // Tailwind v4 的 translate-* 走独立 translate 属性，过渡列表必须包含它，
          // 否则抽屉瞬移而内容慢半拍。
          "transition-[transform,translate,width,opacity,visibility] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none",
          mobileOpen
            ? "visible translate-x-0"
            : "invisible -translate-x-full",
          "lg:static lg:translate-x-0",
          hiddenOnDesktop
            ? "lg:invisible lg:pointer-events-none lg:w-0 lg:opacity-0"
            : collapsed
              ? "lg:visible lg:w-16"
              : "lg:visible lg:w-64"
        )}
        aria-label="主导航侧边栏"
      >
        <SidebarHeader className="flex h-[52px] shrink-0 flex-row items-center justify-between px-3 py-0">
          <Link
            href="/chat"
            onClick={onClose}
            className={cn(
              "inline-flex min-h-11 min-w-0 items-center gap-2 rounded-[var(--radius-sm)] text-sm font-semibold tracking-[-0.02em] text-[var(--color-text-primary)] transition-colors hover:text-[var(--color-accent)]",
              collapsed && "lg:hidden"
            )}
            aria-label="LumenLab 首页"
          >
            <span className="relative flex size-7 shrink-0 items-center justify-center">
              <BrandMark size={28} />
            </span>
            <BrandWordmark />
          </Link>
          <div className="hidden items-center gap-0.5 lg:flex">
            <button
              type="button"
              onClick={() => setGlobalSearchOpen(true)}
              className={cn(
                "inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-tertiary)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--color-interaction-hover)] hover:text-[var(--color-text-primary)] active:scale-[0.97]",
                collapsed && "lg:hidden"
              )}
              aria-label="全局搜索"
              title="全局搜索 (⌘K)"
            >
              <Search width={18} height={18} strokeWidth={1.8} />
            </button>
            {collapsed && (
              <button
                type="button"
                onClick={onExpand}
                className="group relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] transition-colors hover:bg-[var(--color-interaction-hover)]"
                aria-label="展开侧边栏"
                aria-expanded="false"
                title="展开侧边栏"
              >
                <PanelLeftOpen
                  size={17}
                  strokeWidth={1.8}
                  className="text-[var(--color-text-tertiary)]"
                />
              </button>
            )}
            {!collapsed && onCollapse && (
              <button
                type="button"
                onClick={onCollapse}
                className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-tertiary)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--color-interaction-hover)] hover:text-[var(--color-text-primary)] active:scale-[0.97]"
                aria-label="收起侧边栏"
                aria-expanded="true"
              >
                <PanelLeftClose size={17} strokeWidth={1.8} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setGlobalSearchOpen(true);
              onClose();
            }}
            className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] lg:hidden"
            aria-label="全局搜索"
          >
            <Search width={19} height={19} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] lg:hidden"
            aria-label="关闭侧边栏"
          >
            <Xmark width={15} height={15} strokeWidth={2} />
          </button>
        </SidebarHeader>

        {/* 短屏让主导航与历史一起滚动，首尾的搜索和账户入口固定。 */}
        <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-contain">
        <SidebarGroup
          className="mx-2 mb-1 mt-1 w-auto shrink-0 p-0"
          ref={workspaceNavRef}
        >
          {workspaceNavPill && (
            <motion.span
              initial={false}
              animate={{
                x: workspaceNavPill.x,
                y: workspaceNavPill.y,
                width: workspaceNavPill.width,
                height: workspaceNavPill.height,
              }}
              transition={
                reduceMotion ? { duration: 0 } : WORKSPACE_NAV_PILL_SPRING
              }
              className="pointer-events-none absolute left-0 top-0 rounded-md bg-[var(--color-interaction-active)]"
              aria-hidden
            />
          )}
          <SidebarMenu aria-label="工作空间导航" className="gap-0.5">
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={startNewChat}
                isActive={isNewChat}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={isNewChat ? "page" : undefined}
                aria-label="新对话"
                title={collapsed ? "新对话" : undefined}
              >
                <SquarePen strokeWidth={1.8} aria-hidden />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>
                  新对话
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {learningNavigationVisible && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  type="button"
                  onClick={() => openSection("learning")}
                  isActive={activeSection === "learning"}
                  className={cn(
                    WORKSPACE_NAV_BUTTON_CLASS,
                    "h-11 font-normal lg:h-9",
                    collapsed && "lg:justify-center lg:px-0"
                  )}
                  aria-current={
                    activeSection === "learning" ? "page" : undefined
                  }
                  title={collapsed ? "学习" : undefined}
                >
                  <CalendarCheck2 strokeWidth={1.8} />
                  <span
                    className={cn(
                      "whitespace-nowrap",
                      collapsed && "lg:hidden"
                    )}
                  >
                    学习
                  </span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={() => openSection("research")}
                isActive={activeSection === "research"}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={activeSection === "research" ? "page" : undefined}
                title={collapsed ? "深度研究" : undefined}
              >
                <BrainResearch strokeWidth={1.8} />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>深度研究</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={() => openSection("papers")}
                isActive={activeSection === "papers"}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={activeSection === "papers" ? "page" : undefined}
                title={collapsed ? "论文" : undefined}
              >
                <BookStack strokeWidth={1.8} />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>论文</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={() => openSection("projects")}
                isActive={activeSection === "projects"}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={activeSection === "projects" ? "page" : undefined}
                title={collapsed ? "展开项目" : undefined}
              >
                <Folder strokeWidth={1.8} />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>
                  项目
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={() => openSection("files")}
                isActive={activeSection === "files"}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={activeSection === "files" ? "page" : undefined}
                title={collapsed ? "资料" : undefined}
              >
                <MultiplePages strokeWidth={1.8} />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>
                  资料
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={() => openSection("tools")}
                isActive={activeSection === "tools"}
                className={cn(WORKSPACE_NAV_BUTTON_CLASS, "h-11 font-normal lg:h-9", collapsed && "lg:justify-center lg:px-0")}
                aria-current={activeSection === "tools" ? "page" : undefined}
                title={collapsed ? "展开转换" : undefined}
              >
                <PageEdit strokeWidth={1.8} />
                <span className={cn("whitespace-nowrap", collapsed && "lg:hidden")}>
                  转换
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <div
          className={cn(
            "flex min-w-[min(16rem,85vw)] flex-1 flex-col overflow-hidden",
            collapsed && !mobileOpen ? "min-h-0" : "[@media(max-height:38rem)]:flex-none",
            "transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
            collapsed
              ? "lg:pointer-events-none lg:-translate-x-3 lg:opacity-0"
              : "opacity-100"
          )}
          aria-hidden={collapsed && !mobileOpen}
          inert={collapsed && !mobileOpen ? true : undefined}
        >
          {activeSection !== "learning" && <>
          <SidebarGroup className="shrink-0 px-2 pb-1 pt-1">
            <div className="flex items-center justify-between gap-1">
              <SidebarGroupLabel className="h-8 px-2 pb-0 text-xs font-medium text-[var(--color-text-secondary)]">
                {activeSection === "chat"
                  ? "最近对话"
                  : activeSection === "research"
                    ? "最近研究"
                  : activeSection === "papers"
                    ? "我的论文"
                  : activeSection === "tools"
                    ? "最近转换"
                    : "最近项目"}
              </SidebarGroupLabel>
              {activeSection !== "chat" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={createItem}
                  className="shrink-0 rounded-full"
                  aria-label={
                    activeSection === "research"
                      ? "新建研究"
                      : activeSection === "papers"
                        ? "新建论文"
                        : activeSection === "tools"
                          ? "新转换"
                          : "新建项目"
                  }
                >
                  <Plus strokeWidth={2} />
                </Button>
              )}
            </div>
          </SidebarGroup>

          <SidebarContent className="flex-1 overscroll-y-contain px-2 pb-1">
            {isLoading ? (
              <div className="flex flex-col gap-1 px-2" role="status" aria-label="正在加载工作区列表">
                {[1, 2, 3].map((item) => (
                  <Skeleton
                    key={item}
                    className="h-9 rounded-[var(--radius-md)]"
                  />
                ))}
              </div>
            ) : activeSection === "chat" ? (
              conversations.length > 0 ? (
                <SidebarMenu aria-label="最近对话" className="gap-0.5">
                  {conversations.map((conversation) => (
                    <HoverCard key={conversation.id}>
                      <ContextMenu>
                        <ContextMenuTrigger asChild>
                          <SidebarMenuItem className="group min-w-0">
                            <SidebarMenuButton
                              asChild
                              isActive={activeConversationId === conversation.id}
                              className={cn(
                                "h-11 pr-12 text-[var(--color-text-secondary)] transition-colors lg:pointer-fine:h-9 lg:pointer-fine:pr-10",
                                "group-hover/menu-item:bg-[var(--color-interaction-hover)]",
                                "focus-visible:bg-[var(--color-accent-soft)]! focus-visible:text-[var(--color-text-primary)] focus-visible:outline-none!"
                              )}
                            >
                              <HoverCardTrigger asChild>
                                <Link
                                  href={`/chat/${conversation.id}`}
                                  aria-current={activeConversationId === conversation.id ? "page" : undefined}
                                  prefetch={false}
                                  onMouseEnter={() => router.prefetch(`/chat/${conversation.id}`)}
                                  onFocus={() => router.prefetch(`/chat/${conversation.id}`)}
                                  onClick={onClose}
                                >
                                  <span>{conversation.title}</span>
                                </Link>
                              </HoverCardTrigger>
                            </SidebarMenuButton>
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                aria-label={`「${conversation.title}」的更多操作`}
                                className={cn(
                                  "row-control absolute right-0 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-md lg:pointer-fine:right-1 lg:pointer-fine:size-7",
                                  "text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-interaction-active)] hover:text-[var(--color-text-primary)]",
                                  "focus-visible:bg-[var(--color-accent-soft)] focus-visible:outline-none! data-[state=open]:bg-[var(--color-interaction-active)]"
                                )}
                              >
                                <Ellipsis size={17} strokeWidth={2} aria-hidden />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="min-w-36">
                                {conversationActions(conversation, DropdownMenuItem)}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </SidebarMenuItem>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="min-w-36">
                          <ContextMenuItem
                            className="min-h-11 lg:pointer-fine:min-h-9"
                            onSelect={() => {
                              onClose();
                              router.push(`/chat/${conversation.id}`);
                            }}
                          >
                            <ChatLines strokeWidth={2} />
                            打开对话
                          </ContextMenuItem>
                          {conversationActions(conversation, ContextMenuItem)}
                        </ContextMenuContent>
                      </ContextMenu>
                      <HoverCardContent side="right" align="start" className="w-60">
                        <p className="wrap-anywhere text-sm font-medium text-[var(--color-text-primary)]">
                          {conversation.title}
                        </p>
                        <dl className="mt-2 space-y-1 text-xs text-[var(--color-text-secondary)]">
                          <div className="flex justify-between gap-2">
                            <dt className="shrink-0 text-[var(--color-text-tertiary)]">最近活动</dt>
                            <dd>{formatSidebarRelative(conversation.updatedAt)}</dd>
                          </div>
                          <div className="flex justify-between gap-2">
                            <dt className="shrink-0 text-[var(--color-text-tertiary)]">模型</dt>
                            <dd className="truncate">{conversation.model}</dd>
                          </div>
                        </dl>
                      </HoverCardContent>
                    </HoverCard>
                  ))}
                </SidebarMenu>
              ) : (
                <p className="px-2 py-2 text-sm text-[var(--color-text-secondary)]">
                  暂无对话
                </p>
              )
            ) : activeSection === "research" ? (
              researchWorkspaces.length > 0 ? (
                <SidebarMenu className="gap-0.5">
                  {researchWorkspaces.slice(0, 5).map((workspace) => (
                    <SidebarMenuItem key={workspace.id}>
                      <SidebarMenuButton asChild isActive={activeResearchWorkspaceId === workspace.id} className="min-h-10">
                        <Link href={`/research/${workspace.id}`} prefetch={false} onMouseEnter={() => router.prefetch(`/research/${workspace.id}`)} onFocus={() => router.prefetch(`/research/${workspace.id}`)} onClick={onClose}>
                          <BrainResearch strokeWidth={2} />
                          <span className="min-w-0">
                            <span className="block truncate">{workspace.name}</span>
                            {workspace.runs[0] ? <span className="block truncate text-[11px] text-[var(--color-text-tertiary)]">{workspace.runs[0]?.deliveryLabel ?? researchRunStatusLabel(workspace.runs[0].status)}</span> : null}
                          </span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                  <SidebarMenuItem><SidebarMenuButton asChild><Link href="/research#history" onClick={onClose}>全部研究</Link></SidebarMenuButton></SidebarMenuItem>
                </SidebarMenu>
              ) : (
                <p className="px-2 py-8 text-center text-xs leading-5 text-[var(--color-text-secondary)]">暂无研究工作区<br />点击右上角 + 开始研究</p>
              )
            ) : activeSection === "papers" ? (
              paperWorkspaces.length > 0 ? (
                <SidebarMenu className="gap-0.5">
                  {paperWorkspaces.map((workspace) => (
                    <SidebarMenuItem key={workspace.id}>
                      <SidebarMenuButton asChild isActive={activePaperWorkspaceId === workspace.id} className="min-h-10">
                        <Link href={`/papers/${workspace.id}`} prefetch={false} onMouseEnter={() => router.prefetch(`/papers/${workspace.id}`)} onFocus={() => router.prefetch(`/papers/${workspace.id}`)} onClick={onClose}>
                          <BookStack strokeWidth={2} />
                          <span>{workspace.name}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              ) : (
                <p className="px-2 py-8 text-center text-xs leading-5 text-[var(--color-text-secondary)]">暂无论文<br />点击右上角 + 创建论文</p>
              )
            ) : activeSection === "tools" ? (
              conversions.length > 0 ? (
                <SidebarMenu className="gap-0.5">
                  {conversions.map((conversion) => (
                    <ContextMenu key={conversion.id}>
                      <ContextMenuTrigger asChild>
                        <SidebarMenuItem>
                          <SidebarMenuButton
                            asChild
                            isActive={activeConversionId === conversion.id}
                            className="min-h-10"
                          >
                            <Link href={`/tools/${conversion.id}`} prefetch={false} onMouseEnter={() => router.prefetch(`/tools/${conversion.id}`)} onFocus={() => router.prefetch(`/tools/${conversion.id}`)} onClick={onClose}>
                              <PageEdit strokeWidth={2} />
                              <span>{conversion.title}</span>
                            </Link>
                          </SidebarMenuButton>
                          <SidebarMenuAction
                            type="button"
                            showOnHover
                            onClick={(event) => {
                              event.stopPropagation();
                              requestDeleteConversion(conversion);
                            }}
                            className="hover:text-destructive"
                            aria-label={`删除「${conversion.title}」`}
                          >
                            <Trash strokeWidth={2} />
                          </SidebarMenuAction>
                        </SidebarMenuItem>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="min-w-36">
                        <ContextMenuItem
                          onSelect={() => {
                            onClose();
                            router.push(`/tools/${conversion.id}`);
                          }}
                        >
                          <PageEdit strokeWidth={2} />
                          查看内容
                        </ContextMenuItem>
                        <ContextMenuItem
                          variant="destructive"
                          onSelect={() => requestDeleteConversion(conversion)}
                        >
                          <Trash strokeWidth={2} />
                          删除
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  ))}
                </SidebarMenu>
              ) : (
                <p className="px-2 py-8 text-center text-xs leading-5 text-[var(--color-text-secondary)]">
                  暂无转换记录
                  <br />
                  上传 PDF 开始转换
                </p>
              )
            ) : projects.length > 0 ? (
              <SidebarMenu className="gap-0.5">
                {projects.map((project) => (
                  <HoverCard key={project.id}>
                    <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <SidebarMenuItem>
                        <SidebarMenuButton asChild isActive={activeProjectId === project.id} className="min-h-10">
                          <HoverCardTrigger asChild>
                          <Link href={projectDestination(project.id)} prefetch={false} onMouseEnter={() => router.prefetch(projectDestination(project.id))} onFocus={() => router.prefetch(projectDestination(project.id))} onClick={onClose}>
                            <Folder strokeWidth={2} />
                            <span>{project.name}</span>
                          </Link>
                          </HoverCardTrigger>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="min-w-36">
                      <ContextMenuItem
                        onSelect={() => {
                          onClose();
                          router.push(projectDestination(project.id));
                        }}
                      >
                        <Folder strokeWidth={2} />
                        打开项目
                      </ContextMenuItem>
                      <ContextMenuItem
                        variant="destructive"
                        onSelect={() => setProjectDeleteTarget(project)}
                      >
                        <Trash strokeWidth={2} />
                        删除
                      </ContextMenuItem>
                    </ContextMenuContent>
                    </ContextMenu>
                    <HoverCardContent side="right" align="start" className="w-60">
                      <p className="truncate text-sm font-medium text-[var(--color-text-primary)]">
                        {project.name}
                      </p>
                      <dl className="mt-2 space-y-1 text-xs text-[var(--color-text-secondary)]">
                        <div className="flex justify-between gap-2">
                          <dt className="shrink-0 text-[var(--color-text-tertiary)]">类型</dt>
                          <dd>{SIDEBAR_PROJECT_TYPE_LABELS[project.type] ?? project.type}</dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="shrink-0 text-[var(--color-text-tertiary)]">资料 / 对话</dt>
                          <dd className="tabular-nums">
                            {project._count.files} / {project._count.conversations}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="shrink-0 text-[var(--color-text-tertiary)]">最近活动</dt>
                          <dd>{formatSidebarRelative(project.updatedAt)}</dd>
                        </div>
                      </dl>
                    </HoverCardContent>
                  </HoverCard>
                ))}
              </SidebarMenu>
            ) : (
              <p className="px-2 py-8 text-center text-xs leading-5 text-[var(--color-text-secondary)]">
                暂无项目
                <br />
                点击「新建项目」创建空间
              </p>
            )}
          </SidebarContent>
          </>}
        </div>
        </div>

        <SidebarFooter
          className={cn(
            "shrink-0 px-2 pb-2 pt-1",
            "transition-opacity duration-200 ease-out motion-reduce:transition-none",
            collapsed ? "lg:px-2" : "lg:px-3"
          )}
        >
          {/* 移动端：账户行（进入个人资料）+ 悬浮设置按钮，不用下拉菜单 */}
          <div className="flex items-center gap-1 lg:hidden">
            <button
              type="button"
              onClick={() => openAccountSurface("profile")}
              className="flex h-11 min-w-0 flex-1 items-center justify-start gap-2 rounded-[var(--radius-md)] px-2 text-left text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
              aria-label="编辑个人资料"
            >
              <AvatarMark
                presetId={accountAvatarPreset}
                src={accountAvatarUrl}
                alt={`${accountName} 的头像`}
                className="size-7"
              />
              <span className="block min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-[var(--color-text-primary)]">
                  {accountName}
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => openAccountSurface("settings")}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-panel)] text-[var(--color-text-secondary)] shadow-[var(--shadow-pill)] transition-[color,transform] duration-150 hover:text-[var(--color-text-primary)] active:scale-[0.96] motion-reduce:transition-none"
              aria-label="打开设置"
            >
              <Settings size={17} strokeWidth={1.8} />
            </button>
          </div>

          {/* 桌面端：保留下拉菜单 */}
          <div className="hidden lg:block">
          <DropdownMenu open={accountMenuOpen} onOpenChange={setAccountMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  "relative z-10 flex h-11 w-full min-w-0 items-center justify-start gap-2 rounded-[var(--radius-md)] px-2 text-left lg:h-10",
                  "text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]",
                  collapsed && "lg:w-11 lg:justify-center lg:px-0"
                )}
                aria-label="打开个人与设置"
                aria-haspopup="menu"
                data-dropdown-menu-trigger
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  accountPointerHandledRef.current = true;
                  setAccountMenuOpen((prev) => !prev);
                  event.currentTarget.focus();
                }}
                onClick={() => {
                  if (accountPointerHandledRef.current) {
                    accountPointerHandledRef.current = false;
                    return;
                  }
                  setAccountMenuOpen((prev) => !prev);
                }}
              >
                <AvatarMark
                  presetId={accountAvatarPreset}
                  src={accountAvatarUrl}
                  alt={`${accountName} 的头像`}
                  className="size-7"
                />
                <span
                  className={cn(
                    "block min-w-0 flex-1",
                    collapsed && "lg:hidden"
                  )}
                >
                  <span className="block truncate text-xs font-medium text-[var(--color-text-primary)]">
                    {accountName}
                  </span>
                </span>
                <ChevronDown
                  size={14}
                  strokeWidth={2}
                  className={cn("shrink-0", collapsed && "lg:hidden")}
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side={mobileOpen ? "top" : "right"}
              align="end"
              className="w-48"
            >
              <DropdownMenuItem
                onSelect={() => openAccountSurface("profile")}
              >
                <UserRound size={14} strokeWidth={2} />
                个人资料
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => openAccountSurface("settings")}
              >
                <Settings size={14} strokeWidth={2} />
                设置
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setAccountMenuOpen(false);
                  onClose();
                  void signOut({ callbackUrl: "/login" });
                }}
              >
                <LogOut size={14} strokeWidth={2} />
                退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>
        </SidebarFooter>
        <RenameConversationDialog
          conversation={conversationRenameTarget}
          onOpenChange={(open) => {
            if (!open) setConversationRenameTarget(null);
          }}
        />
        <AlertDialog
          open={conversationDeleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setConversationDeleteTarget(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除对话</AlertDialogTitle>
              <AlertDialogDescription>
                确定要删除「{conversationDeleteTarget?.title}」吗？这条对话记录将无法恢复。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (conversationDeleteTarget) {
                    void deleteConversation(conversationDeleteTarget.id);
                    setConversationDeleteTarget(null);
                  }
                }}
              >
                删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog
          open={projectDeleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setProjectDeleteTarget(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除项目</AlertDialogTitle>
              <AlertDialogDescription>
                确定要删除「{projectDeleteTarget?.name}」吗？相关文件和对话将被一并删除。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  if (projectDeleteTarget) {
                    void deleteProject(projectDeleteTarget.id);
                    setProjectDeleteTarget(null);
                  }
                }}
              >
                删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog
          open={conversionDeleteTarget !== null}
          onOpenChange={(open) => {
            if (!open && !deleteConversionMutation.isPending) {
              setConversionDeleteTarget(null);
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除转换记录</AlertDialogTitle>
              <AlertDialogDescription>
                确定要删除「{conversionDeleteTarget?.title}」吗？已保存到项目的文件不会受到影响。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteConversionMutation.isError && (
              <p className="text-sm text-[var(--color-error)]" role="alert">
                删除失败，请稍后重试。
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteConversionMutation.isPending}>
                取消
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deleteConversionMutation.isPending}
                onClick={(event) => {
                  event.preventDefault();
                  if (conversionDeleteTarget) {
                    void deleteConversion(conversionDeleteTarget.id);
                  }
                }}
              >
                {deleteConversionMutation.isPending && (
                  <Spinner data-icon="inline-start" />
                )}
                {deleteConversionMutation.isPending ? "正在删除" : "删除"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <Dialog
          open={settingsOpen}
          onOpenChange={(next) => {
            // 防御性：受控 Dialog 不会自行触发 open=true，此处兜底互斥。
            if (next) {
              setProfileOpen(false);
              setSettingsOpen(true);
            } else {
              closeSettingsDialog();
            }
          }}
        >
          <DialogContent className="inset-0 h-dvh max-w-none translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-none p-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-none [&>[data-slot=dialog-close]]:z-20 [&>[data-slot=dialog-close]]:right-[max(0.5rem,env(safe-area-inset-right))] [&>[data-slot=dialog-close]]:top-[max(0.5rem,env(safe-area-inset-top))] sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:h-auto sm:max-w-[860px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[16px] sm:pb-0 sm:pt-0 sm:[&>[data-slot=dialog-close]]:right-2 sm:[&>[data-slot=dialog-close]]:top-2">
            <DialogTitle className="sr-only">设置</DialogTitle>
            <SettingsPanel
              key={settingsInitialTab ?? "default"}
              initialTab={settingsInitialTab}
              onOpenProfile={() => openAccountSurface("profile")}
            />
          </DialogContent>
        </Dialog>
        {(profileOpen || openedDialogs.profile) ? <ProfileDialog
          open={profileOpen}
          onOpenChange={(next) => {
            // 防御性：受控 Dialog 不会自行触发 open=true，此处兜底互斥。
            if (next) {
              setSettingsOpen(false);
              setProfileOpen(true);
            } else {
              closeProfileDialog();
            }
          }}
        /> : null}
        {(globalSearchOpen || openedDialogs.search) ? <GlobalSearchDialog
          open={globalSearchOpen}
          onOpenChange={setGlobalSearchOpen}
        /> : null}
      </aside>
    </SidebarProvider>
  );
}
