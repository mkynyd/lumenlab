"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "@/lib/browser/copy-text";
import { cn } from "@/lib/utils";

export const messageActionClass = cn(
  "inline-flex size-11 shrink-0 items-center justify-center rounded-md md:pointer-fine:size-8",
  "text-text-tertiary hover:bg-[var(--color-interaction-hover)] hover:text-text-primary",
  "focus-visible:bg-[var(--color-accent-soft)] focus-visible:text-text-primary focus-visible:outline-none!",
  "aria-expanded:bg-[var(--color-interaction-hover)] aria-expanded:text-text-primary"
);

interface MessageProps {
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  getCopyContent?: () => Promise<string>;
  markdownRoot: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  actions?: ReactNode;
}

export function Message({ role, content, streaming = false, markdownRoot, children, actions, getCopyContent }: MessageProps) {
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const clearCopyStatus = useRef<ReturnType<typeof setTimeout>>(undefined);
  const revealed = useRef(new WeakSet<Element>());
  const tail = useRef<{ block: HTMLElement; height: number; animation?: Animation }>(null);
  const isUser = role === "user";

  useEffect(() => () => clearTimeout(clearCopyStatus.current), []);

  useLayoutEffect(() => {
    if (isUser || !streaming || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const markdown = markdownRoot.current?.querySelector(":scope > .markdown-body");
    if (!markdown) return;

    const last = markdown.lastElementChild;
    if (last instanceof HTMLElement && last.matches("p, blockquote, ul, ol")) {
      const previous = tail.current;
      const height = last.offsetHeight;
      if (previous?.block === last && height > previous.height && previous.height > 0) {
        previous.animation?.cancel();
        // Keep the already visible lines opaque while the new line fades in.
        const maskImage = "linear-gradient(#000 49%, rgb(0 0 0 / 0.42) 51%)";
        const animation = last.animate?.([
          { maskImage, maskSize: "100% 200%", maskPosition: `0 ${previous.height - height}px` },
          { maskImage, maskSize: "100% 200%", maskPosition: "0 0px" },
        ], { duration: 200, easing: "ease-out" });
        tail.current = { block: last, height, animation };
      } else if (previous?.block !== last || height !== previous.height) {
        tail.current = { block: last, height };
      }
    }

    for (const block of markdown.children) {
      // Keep tables, code controls and interactive UI slots outside the text animation.
      if (!block.matches("p, blockquote, ul, ol, h1, h2, h3, h4, h5, h6") || revealed.current.has(block)) continue;
      revealed.current.add(block);
      block.animate?.(
        [{ opacity: 0.42, filter: "blur(2px)" }, { opacity: 1, filter: "blur(0)" }],
        { duration: 260, easing: "ease-out" }
      );
    }
  }, [content, isUser, markdownRoot, streaming]);

  async function copy() {
    try {
      await copyText(getCopyContent ? await getCopyContent() : content);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
    clearTimeout(clearCopyStatus.current);
    clearCopyStatus.current = setTimeout(() => setCopyStatus(undefined), 1600);
  }

  const copyLabel = isUser ? "复制消息" : "复制回复";

  return (
    <div className={cn("min-w-0 w-full", isUser && "group/question flex flex-col items-end")}>
      {children}
      {!streaming && (content.trim() || actions) && (
        <div
          role="group"
          aria-label={isUser ? "消息操作" : "回复操作"}
          className={cn(
            "mt-1 flex min-w-0 max-w-full flex-wrap items-center gap-x-0.5",
            isUser
              ? "justify-end md:-mr-2 motion-safe:transition-opacity"
              : "-ml-2",
            isUser && !copyStatus && "md:pointer-fine:opacity-0 group-hover/question:opacity-100 group-focus-within/question:opacity-100"
          )}
        >
          {content.trim() && (
            <button type="button" className={messageActionClass} title={copyStatus === "copied" ? "已复制" : copyLabel} aria-label={copyLabel} onClick={copy}>
              {copyStatus === "copied" ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />}
            </button>
          )}
          {actions}
          <span role="status" className={copyStatus === "failed" ? "text-xs text-text-secondary" : "sr-only"}>
            {copyStatus === "copied" ? "已复制" : copyStatus === "failed" ? "复制失败" : ""}
          </span>
        </div>
      )}
    </div>
  );
}
