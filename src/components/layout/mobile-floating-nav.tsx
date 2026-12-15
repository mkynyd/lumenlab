"use client";

import { PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";

interface MobileFloatingNavProps {
  onMenuToggle?: () => void;
  mobileSidebarOpen?: boolean;
}

/**
 * 移动端悬浮导航入口：仅保留左侧菜单按钮，抽屉是唯一主导航。
 *  - 只渲染在移动端（lg:hidden）；桌面端由侧边栏承担模式切换
 *  - 不占据文档流高度，悬浮在内容上方，纵向空间全部留给正文
 *  - 项目内部页面（/projects/[id]）有自己的顶栏，由布局层决定不渲染本组件
 *  - 菜单按钮以 shadow-pill 与滚过的正文分离，顶部不做渐进式模糊
 */
export function MobileFloatingNav({
  onMenuToggle,
  mobileSidebarOpen = false,
}: MobileFloatingNavProps) {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-3 z-40 flex items-center px-3 lg:hidden"
    >
      <button
        type="button"
        onClick={onMenuToggle}
        className={cn(
          "pointer-events-auto relative inline-flex size-11 items-center justify-center rounded-full",
          "bg-[var(--color-panel)] text-[var(--color-text-secondary)] shadow-[var(--shadow-pill)]",
          "transition-[background-color,color,transform] duration-200 ease-[cubic-bezier(0.26,1.24,0.42,1)] hover:text-[var(--color-text-primary)] active:scale-[0.96] focus-visible:bg-[var(--color-interaction-hover)] focus-visible:outline-none! motion-reduce:transition-none"
        )}
        aria-label={mobileSidebarOpen ? "关闭导航" : "打开导航"}
        aria-expanded={mobileSidebarOpen}
      >
        <PanelLeftOpen size={17} strokeWidth={1.8} />
      </button>
    </div>
  );
}