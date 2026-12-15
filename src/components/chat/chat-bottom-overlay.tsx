"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 贴底输入区overlay：消息滚动区全高铺到视口底，本组件覆盖其上。
 * 不做渐进式模糊：输入坞以自身半透明材质＋抬升阴影与正文分离，无背景硬边。
 */
export function ChatBottomOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const dockRef = useRef<HTMLDivElement>(null);

  // 输入、多附件、项目快捷任务都会改变浮层高度。只向同一聊天区的消息列表传递占位。
  useLayoutEffect(() => {
    const dock = dockRef.current;
    const area = dock?.parentElement;
    if (!dock || !area || typeof ResizeObserver === "undefined") return;
    const syncHeight = () => area.style.setProperty("--chat-dock-height", `${dock.offsetHeight}px`);
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(dock, { box: "border-box" });
    return () => {
      observer.disconnect();
      area.style.removeProperty("--chat-dock-height");
    };
  }, []);

  return (
    <div
      ref={dockRef}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 z-10",
        className
      )}
    >
      <div className="pointer-events-auto relative">{children}</div>
    </div>
  );
}
