"use client";

/**
 * Adapted from ReactBits `modal-cards` for LumenLab.
 * Apple product-page sheet pattern: the visual stays on the card, a capsule
 * trigger below opens a detail sheet. The scrim fades dim + blur in place and
 * the sheet rises with translate + opacity only — no shared-element layout
 * scaling, so glyphs never stretch mid-transition.
 */

import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { useState, useEffect, useRef, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

export interface CardData {
  /** Unique identifier for the card */
  id: string;
  /** Title displayed on the card and modal header */
  title: string;
  /** Low-saturation hue kept for callers; scrim stays neutral */
  gradientColor?: string;
  /** Card face content (visual / component) */
  face: ReactNode;
  /** Expanded modal body */
  detail: ReactNode;
  /** Capsule trigger label */
  triggerLabel?: string;
}

export interface ModalCardsProps {
  cards: CardData[];
  className?: string;
  gridClassName?: string;
  /** Aria label for the expanded dialog */
  ariaLabel?: string;
}

const EASE = [0.32, 0.72, 0, 1] as const;

function PlusGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3V13M3 8H13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function CloseGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M12 4L4 12M4 4L12 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** Apple 式胶囊触发器：软底药丸 + 实心圆形加号，hover 有明确反馈。 */
export function CapsuleTrigger({ label, onClick, className }: {
  label: string;
  onClick: () => void;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.button
      type="button"
      aria-haspopup="dialog"
      tabIndex={0}
      onClick={onClick}
      whileTap={reduceMotion ? undefined : { scale: 0.97 }}
      transition={{ duration: 0.12 }}
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-2.5 rounded-full bg-[var(--color-interaction-hover)] pl-4 pr-1.5 text-sm font-medium text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-accent-soft)] focus-visible:bg-[var(--color-accent-soft)] outline-none",
        className
      )}
    >
      {label}
      <span className="grid size-7 place-items-center rounded-full bg-[var(--color-accent)] text-[var(--color-accent-contrast)]">
        <PlusGlyph />
      </span>
    </motion.button>
  );
}

function Sheet({ card, onClose, ariaLabel }: {
  card: CardData;
  onClose: () => void;
  ariaLabel?: string;
}) {
  const reduceMotion = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const instant = reduceMotion;

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    // Chrome 的 scrollbar-gutter 在 overflow:hidden 下不保留占位（实测），
    // 故锁定时在 html 根部补偿滚动条宽度：居中/sticky 布局零位移；
    // --lumen-lock-gutter 让 fixed 背景层右缘同步收回，stipple 图案不被拉伸。
    const html = document.documentElement;
    const gutter = Math.max(0, window.innerWidth - html.clientWidth);
    const previousOverflow = html.style.overflow;
    const previousPadding = html.style.paddingRight;
    const previousGutterVar = html.style.getPropertyValue("--lumen-lock-gutter");
    if (gutter > 0) {
      html.style.paddingRight = `${gutter}px`;
      html.style.setProperty("--lumen-lock-gutter", `${gutter}px`);
    }
    html.style.overflow = "hidden";
    closeRef.current?.focus();
    window.dispatchEvent(new CustomEvent("lumen:overlay", { detail: true }));
    return () => {
      html.style.overflow = previousOverflow;
      html.style.paddingRight = previousPadding;
      if (previousGutterVar) html.style.setProperty("--lumen-lock-gutter", previousGutterVar);
      else html.style.removeProperty("--lumen-lock-gutter");
      restoreRef.current?.focus?.();
      window.dispatchEvent(new CustomEvent("lumen:overlay", { detail: false }));
    };
  }, []);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [onClose]);

  return (
    <>
      <motion.div
        key="backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={instant ? { opacity: 0 } : { opacity: 0, transition: { duration: 0.24, ease: EASE } }}
        transition={instant ? { duration: 0 } : { duration: 0.36, ease: EASE }}
        onClick={onClose}
        className="fixed inset-0 z-[90] cursor-pointer backdrop-blur-[14px]"
        style={{ background: "color-mix(in srgb, var(--color-bg) 66%, transparent)" }}
        role="button"
        aria-label="关闭详情"
        tabIndex={-1}
      />
      <div
        key="stage"
        className="pointer-events-none fixed inset-0 z-[91] flex items-center justify-center p-3 sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel || card.title}
      >
        <motion.div
          ref={panelRef}
          initial={instant ? { opacity: 1 } : { opacity: 0, y: 64 }}
          animate={{ opacity: 1, y: 0 }}
          exit={instant ? { opacity: 0 } : { opacity: 0, y: 48, transition: { duration: 0.26, ease: EASE } }}
          transition={instant ? { duration: 0 } : { duration: 0.44, ease: EASE }}
          onClick={(event) => event.stopPropagation()}
          className="pointer-events-auto relative flex max-h-[88dvh] w-full max-w-[52rem] flex-col overflow-hidden rounded-[24px] bg-[var(--color-panel)] shadow-[var(--shadow-pill)] sm:rounded-[28px]"
        >
          <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-6 sm:px-8 sm:pt-7">
            <h3 className="text-2xl font-semibold tracking-tight text-[var(--color-text-primary)] sm:text-[1.75rem]">
              {card.title}
            </h3>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="关闭详情"
              className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--color-interaction-hover)] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-interaction-active)] hover:text-[var(--color-text-primary)] outline-none focus-visible:bg-[var(--color-interaction-active)]"
            >
              <CloseGlyph />
            </button>
          </div>
          <motion.div
            initial={instant ? { opacity: 1 } : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={instant ? { opacity: 0 } : { opacity: 0, transition: { duration: 0.16 } }}
            transition={instant ? { duration: 0 } : { duration: 0.36, delay: 0.1, ease: EASE }}
            className="min-h-0 overflow-y-auto [scrollbar-gutter:stable] px-6 pb-6 sm:px-8 sm:pb-8"
          >
            {card.detail}
          </motion.div>
        </motion.div>
      </div>
    </>
  );
}

/**
 * Portal overlay. `card` nullable so AnimatePresence can play the exit
 * (sheet slides down while the scrim blur fades out).
 */
export function ModalCardOverlay({ card, onClose, ariaLabel }: {
  card: CardData | null;
  onClose: () => void;
  ariaLabel?: string;
}) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {card && <Sheet key={card.id} card={card} onClose={onClose} ariaLabel={ariaLabel} />}
    </AnimatePresence>,
    document.body
  );
}

const ModalCards = ({ cards, className, gridClassName, ariaLabel }: ModalCardsProps) => {
  const [selected, setSelected] = useState<CardData | null>(null);
  const close = useCallback(() => setSelected(null), []);

  return (
    <div className={cn("relative w-full", className)}>
      <div className={cn("grid grid-cols-1 gap-4 md:grid-cols-3 sm:gap-5", gridClassName)}>
        {cards.map((card) => (
          <div
            key={card.id}
            className="group relative flex flex-col overflow-hidden rounded-[22px] bg-[var(--color-panel)] p-5 text-left transition-colors hover:bg-[var(--color-surface)] shadow-[0_0_0_0.5px_rgb(15_23_42/0.03),0_1px_2px_rgb(15_23_42/0.04),0_3px_8px_rgb(15_23_42/0.05),0_10px_24px_rgb(15_23_42/0.06),0_24px_48px_rgb(15_23_42/0.05)] dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.04),0_1px_2px_rgb(0_0_0/0.24),0_3px_8px_rgb(0_0_0/0.22),0_10px_24px_rgb(0_0_0/0.2),0_24px_48px_rgb(0_0_0/0.18),inset_0_1px_0_rgb(255_255_255/0.06)] sm:p-6"
          >
            <h3 className="text-lg font-semibold tracking-tight text-[var(--color-text-primary)]">
              {card.title}
            </h3>
            <div className="mt-3 min-w-0 flex-1">{card.face}</div>
            <CapsuleTrigger
              label={card.triggerLabel || "展开详情"}
              onClick={() => setSelected(card)}
              className="mt-4 w-fit"
            />
          </div>
        ))}
      </div>
      <ModalCardOverlay card={selected} onClose={close} ariaLabel={ariaLabel} />
    </div>
  );
};

ModalCards.displayName = "ModalCards";

export default ModalCards;