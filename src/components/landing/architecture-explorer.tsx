"use client";

import { useState } from "react";
import { ArrowDown, ArrowRight, BookOpen, Boxes, ChartColumn, Database, FileInput, FileOutput, Layers3, ListTree, MessageSquare, Plug, Search, Workflow } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

const journeys = [
  {
    name: "一次对话",
    nodes: [
      { title: "聊天输入", tag: "React / Next.js", icon: MessageSquare, detail: "输入框处理草稿、附件和模型偏好。发送后，服务端验证用户、会话与项目权限。" },
      { title: "任务路由", tag: "Model Registry", icon: Workflow, detail: "统一的模型注册表维护能力和部署映射。自动模式按任务选择模型，手动模式保留主模型选择。" },
      { title: "Agent 执行", tag: "Responses API", icon: Plug, detail: "主 Agent 使用阿里云百炼的 Responses 接口。只有经过授权的工具才能读取项目资源、检索网页或执行专用任务。" },
      { title: "响应与回放", tag: "SSE / PostgreSQL", icon: ListTree, detail: "回答和工具进度通过 SSE 逐步返回，消息与长期执行状态持久化，便于断线后查看。" },
    ],
  },
  {
    name: "一份资料",
    nodes: [
      { title: "文件入库", tag: "项目文件", icon: FileInput, detail: "文件归属到项目或资料库，处理任务记录解析阶段及失败原因。" },
      { title: "解析与索引", tag: "页 / 块 / 对象", icon: Layers3, detail: "文档解析保留页面、分块和可提取的对象信息，支持回看来源与后续检索。" },
      { title: "范围检索", tag: "PostgreSQL / pgvector", icon: Search, detail: "项目中的关键词和向量检索遵循当前可访问的资料范围。" },
      { title: "引用回查", tag: "证据与出处", icon: BookOpen, detail: "被选入上下文的资料片段可作为回答依据，用户可以回到对应来源检查。" },
    ],
  },
  {
    name: "一份成果",
    nodes: [
      { title: "生成内容", tag: "任务与工具", icon: Boxes, detail: "项目里可以保存对话片段和完整成果，独立于原始资料保存。" },
      { title: "检查图示", tag: "结构化组件", icon: ChartColumn, detail: "智能界面声明校验组件、属性和变量引用，图示随回答渲染。" },
      { title: "持久化", tag: "Artifact", icon: Database, detail: "成果记录保存在项目内。支持的图示可以保存状态快照，供后续复查或静态导出。" },
      { title: "导出文件", tag: "Markdown / Office / PDF", icon: FileOutput, detail: "根据成果类型构建 Markdown、Word、PDF、Excel 或 PPTX，可用格式以成果的导出菜单为准。" },
    ],
  },
] as const;

export function ArchitectureExplorer() {
  const [journey, setJourney] = useState(0);
  const [node, setNode] = useState(0);
  const current = journeys[journey];
  const detail = current.nodes[node];
  return (
    <section aria-label="架构流程">
      <div className="flex flex-wrap gap-1 rounded-2xl bg-[var(--color-interaction-hover)] p-1 sm:w-fit">
        {journeys.map(({ name }, index) => (
          <button key={name} type="button" aria-pressed={journey === index} onClick={() => { setJourney(index); setNode(0); }} className="relative isolate min-h-10 flex-1 whitespace-nowrap rounded-xl px-2.5 text-sm font-medium text-[var(--color-text-secondary)] aria-pressed:text-[var(--color-text-primary)] sm:px-5">
            {journey === index && <motion.span layoutId="architecture-journey" transition={{ type: "spring", stiffness: 520, damping: 40 }} className="absolute inset-0 -z-10 rounded-xl bg-[var(--color-surface)] shadow-[0_0_0_0.5px_rgb(15_23_42/0.03),0_1px_2px_rgb(15_23_42/0.05),0_2px_6px_rgb(15_23_42/0.06)] dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.05),0_1px_2px_rgb(0_0_0/0.26),0_2px_6px_rgb(0_0_0/0.24),inset_0_1px_0_rgb(255_255_255/0.06)]" />}
            {name}
          </button>
        ))}
      </div>
      <div className="relative mt-3 py-3 sm:mt-5 sm:py-6">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(var(--color-border-light)_1px,transparent_1px)] [background-size:16px_16px] opacity-70" />
        <motion.ol key={current.name} initial="start" animate="ready" variants={{ ready: { transition: { staggerChildren: 0.09 } } }} className="relative grid gap-5 sm:grid-cols-2 lg:grid-cols-4 lg:gap-7">
          {current.nodes.map(({ title, tag, icon: Icon }, index) => (
            <motion.li key={title} variants={{ start: { opacity: 0, y: 12 }, ready: { opacity: 1, y: 0 } }} className="relative min-w-0">
              <button type="button" aria-pressed={index === node} onClick={() => setNode(index)} className="relative flex min-h-[78px] w-full items-center gap-3 rounded-2xl bg-[var(--color-panel)] px-3 text-left text-[var(--color-text-primary)] shadow-[0_0_0_0.5px_rgb(15_23_42/0.03),0_1px_2px_rgb(15_23_42/0.05),0_2px_6px_rgb(15_23_42/0.06)] transition-colors hover:bg-[var(--color-interaction-hover)] aria-pressed:bg-[var(--color-accent-soft)] aria-pressed:text-[var(--color-accent-hover)] lg:min-h-28 lg:flex-col lg:items-start lg:justify-center lg:px-4 dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.05),0_1px_2px_rgb(0_0_0/0.26),0_2px_6px_rgb(0_0_0/0.24)]">
                <Icon size={20} className="shrink-0 text-[var(--color-accent)]" />
                <span className="min-w-0">
                  <span className="block font-semibold">{title}</span>
                  <span className="mt-0.5 block break-words font-mono text-[11px] text-[var(--color-text-secondary)]">{tag}</span>
                </span>
              </button>
              {index < current.nodes.length - 1 && (
                <motion.span initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.18 + index * 0.1 }} className="pointer-events-none absolute left-1/2 top-full z-10 -translate-x-1/2 text-[var(--color-accent)] sm:hidden lg:left-full lg:top-1/2 lg:block lg:translate-x-1.5 lg:-translate-y-1/2">
                  <ArrowDown size={18} className="lg:hidden" /><ArrowRight size={17} className="hidden lg:block" />
                </motion.span>
              )}
            </motion.li>
          ))}
        </motion.ol>
      </div>
      <div className="grid min-h-24 items-start pb-1 pt-4 sm:pt-6">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={detail.title} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }} transition={{ duration: 0.17 }} className="min-w-0">
            <h2 className="font-semibold text-[var(--color-text-primary)]">{detail.title}</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--color-text-secondary)]">{detail.detail}</p>
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}
