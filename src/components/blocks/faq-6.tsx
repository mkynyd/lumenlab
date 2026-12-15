"use client";

import { useState } from "react";
import { ArrowUpRight, BookOpen, ChevronDown, Mail, ShieldCheck } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import layout from "@/components/landing/landing-frame.module.css";

const faqs = [
  {
    question: "支持哪些文件？",
    answer:
      "PDF、Word、Excel、PPT、WPS 和 iWork 文档，PNG / JPG / WebP 图片，MP4 / MOV / WebM 视频，以及常见代码与文本文件（txt、md、csv、json、ts、py、c、cpp、java、sql、html、css 等）。单个文件不超过 50 MB，一次最多上传 50 个，合计不超过 300 MB。",
  },
  {
    question: "我的项目和资料别人看得到吗？",
    answer:
      "看不到。项目、文件和对话都按账号归属在服务端校验，检索只在当前项目的资料范围内进行，回答里的引用指向的是你自己的资料。",
  },
  {
    question: "成果能导出成什么格式？",
    answer: "Markdown、Word、PDF、Excel 和 PPT，图表和公式会一起导出。",
  },
  {
    question: "我的资料存在哪里，怎么保护？",
    answer:
      "存储在中国境内，传输走 HTTPS。密码以加盐哈希保存，第三方服务密钥加密存储。为提供服务所必需时，你提交的内容才会传给模型、文档解析、邮件、文件存储和搜索服务商；除此之外不会共享给无关第三方，也不会用于商业推广。详见隐私政策。",
  },
  {
    question: "怎么开始用？需要自己准备 API Key 吗？",
    answer:
      "注册后就能用，不需要自己准备 API Key。模型调用密钥由平台统一配置，Alpha 测试阶段在设置里用注册码绑定密钥组。",
  },
];

const channels = [
  {
    icon: BookOpen,
    label: "使用文档",
    detail: "按功能写的使用指南",
    href: "/docs",
  },
  {
    icon: Mail,
    label: "联系邮箱",
    detail: "mkynstudio@zohomail.cn",
    href: "mailto:mkynstudio@zohomail.cn",
  },
  {
    icon: ShieldCheck,
    label: "隐私政策",
    detail: "资料怎么处理、存在哪里",
    href: "/legal/privacy",
  },
];

export default function FAQ6() {
  const reduce = useReducedMotion();
  const [openIndex, setOpenIndex] = useState(0);

  return (
    <section id="faq" data-home-section="scroll" className={`${layout.frame} scroll-mt-20 py-12 sm:py-16`}>
      <div className={layout.glassPanel}>
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-10">
          <div className="p-6 sm:p-8 lg:p-10">
            <h2 className="text-2xl font-semibold tracking-tight text-[var(--color-text-primary)]">
              用之前，先看这几个问题。
            </h2>
            <p className="mt-3 max-w-md text-base font-normal leading-7 text-[var(--color-text-secondary)]">
              文件格式、隐私和导出，都按实际实现回答。
            </p>
            <div className="mt-6 divide-y divide-[var(--color-border-light)] sm:mt-8">
              {channels.map((channel) => (
                <a
                  key={channel.label}
                  href={channel.href}
                  className="group flex items-center gap-4 rounded-2xl py-4 transition-colors duration-200 hover:bg-[var(--color-interaction-hover)] focus-visible:bg-[var(--color-accent-soft)] focus-visible:outline-none!"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
                    <channel.icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    <span className="block text-sm font-medium text-[var(--color-text-primary)]">
                      {channel.label}
                    </span>
                    <span className="mt-0.5 block text-sm font-normal text-[var(--color-text-secondary)]">
                      {channel.detail}
                    </span>
                  </span>
                  <ArrowUpRight className="size-4 shrink-0 text-[var(--color-text-secondary)] transition-colors duration-200 group-hover:text-[var(--color-accent)]" />
                </a>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-[28px] bg-[var(--color-panel)] shadow-[var(--shadow-lift)]">
            <div className="divide-y divide-[var(--color-border-light)] px-5 sm:px-7">
            {faqs.map((faq, index) => {
              const isOpen = openIndex === index;
              return (
                <div key={faq.question}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`faq6-panel-${index}`}
                    onClick={() => setOpenIndex(isOpen ? -1 : index)}
                    className="group flex w-full items-start gap-5 py-6 text-left focus-visible:bg-[var(--color-interaction-hover)] focus-visible:outline-none! sm:gap-8 sm:py-7"
                  >
                    <span
                      className={`w-8 shrink-0 pt-1 text-sm tabular-nums text-[var(--color-text-secondary)] ${
                        isOpen ? "font-semibold" : "font-normal"
                      }`}
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span
                      className={`min-w-0 flex-1 text-base leading-snug text-[var(--color-text-primary)] sm:text-lg ${
                        isOpen ? "font-semibold" : "font-medium"
                      }`}
                    >
                      {faq.question}
                    </span>
                    <motion.span
                      animate={{ rotate: isOpen ? 180 : 0 }}
                      transition={reduce ? { duration: 0 } : { duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
                      className={`flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-200 ${
                        isOpen
                          ? "bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
                          : "bg-[var(--color-interaction-hover)] text-[var(--color-text-secondary)] group-hover:bg-[var(--color-accent-soft)] group-hover:text-[var(--color-accent)]"
                      }`}
                    >
                      <ChevronDown className="size-4" />
                    </motion.span>
                  </button>
                  <AnimatePresence initial={false}>
                    {isOpen && (
                      <motion.div
                        id={`faq6-panel-${index}`}
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{
                          height: { duration: 0.4, ease: [0.22, 1, 0.36, 1] },
                          opacity: { duration: 0.3, ease: [0.22, 1, 0.36, 1] },
                        }}
                        className="overflow-hidden"
                      >
                        <p className="max-w-2xl pb-6 pl-13 text-sm font-normal leading-7 text-[var(--color-text-primary)] sm:pb-7 sm:pl-16 sm:text-base">
                          {faq.answer}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
