"use client";

import Link from "next/link";
import { ArrowUp, Mail } from "lucide-react";

import { BrandWordmark } from "@/components/brand/brand-wordmark";
import layout from "@/components/landing/landing-frame.module.css";
import { usePrefersReducedMotion } from "@/components/landing/prefers-motion";

const CONTACT_EMAIL = "mkynstudio@zohomail.cn";

const columns: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  {
    title: "工作台",
    links: [
      { label: "实验示例", href: "/home#features" },
      { label: "学习与研究", href: "/home#learning-how-to" },
      { label: "交互图示", href: "/home#smart-ui" },
    ],
  },
  {
    title: "使用指南",
    links: [
      { label: "项目资料", href: "/docs/guides/files-and-rag" },
      { label: "深度研究", href: "/docs/guides/deep-research" },
      { label: "技术架构", href: "/technology" },
    ],
  },
  {
    title: "关于",
    links: [
      { label: "隐私政策", href: "/legal/privacy" },
      { label: "用户协议", href: "/legal/terms" },
      { label: "联系邮箱", href: `mailto:${CONTACT_EMAIL}`, external: true },
    ],
  },
];

const linkClass =
  "text-[var(--color-text-secondary)] underline-offset-4 transition-colors duration-200 hover:text-[var(--color-text-primary)] hover:underline focus-visible:underline focus-visible:outline-none!";

export default function Footer5({ homeSection = false }: { homeSection?: boolean }) {
  const reduced = usePrefersReducedMotion();

  return (
    <footer
      data-home-section={homeSection ? "scroll" : undefined}
      className={`${layout.frame} pb-6 pt-8`}
    >
      <div className={`${layout.glassPanel} p-8 sm:p-12 lg:p-16`}>
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-2 lg:gap-8">
          <div className="flex flex-col space-y-6 sm:space-y-8">
            <Link href="/home" aria-label="LumenLab 首页" className="text-3xl">
              <BrandWordmark />
            </Link>
            <p className="max-w-sm text-base font-normal leading-relaxed text-[var(--color-text-secondary)] sm:text-lg">
              把课程资料问成答案，存成成果。
            </p>
            <div className="flex items-center gap-4">
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                aria-label={`联系邮箱 ${CONTACT_EMAIL}`}
                className="flex size-10 items-center justify-center rounded-full bg-[var(--color-control)] text-[var(--color-text-primary)] transition-colors duration-200 hover:bg-[var(--color-accent-soft)] focus-visible:outline-none!"
              >
                <Mail className="size-4" />
              </a>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 sm:gap-12 lg:gap-16">
            {columns.map((column) => (
              <nav key={column.title} aria-label={column.title} className="flex flex-col space-y-4">
                <h2 className="text-lg font-medium tracking-tight text-[var(--color-text-primary)]">{column.title}</h2>
                <ul className="space-y-3">
                  {column.links.map((link) => (
                    <li key={link.href}>
                      {link.external ? (
                        <a href={link.href} className={linkClass}>
                          {link.label}
                        </a>
                      ) : (
                        <Link href={link.href} className={linkClass}>
                          {link.label}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm font-normal text-[var(--color-text-primary)]">
        <span>© 2026 LumenLab</span>
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: reduced ? "instant" : "smooth" })}
          className="inline-flex min-h-11 items-center gap-1.5 underline-offset-4 transition-opacity duration-200 hover:underline focus-visible:underline focus-visible:outline-none!"
        >
          回到顶部
          <ArrowUp className="size-3.5" />
        </button>
      </div>
    </footer>
  );
}
