"use client";

import { useId, useState } from "react";
import { Check, ChevronDown, Gauge, Layers, Paperclip } from "lucide-react";
import { cn } from "@/lib/utils";
import { DEFAULT_CHAT_MODELS, MODEL_CATALOG_ENTRIES, providerForChatModel, type ModelCatalogEntry, type ReasoningEffortLevel } from "@/lib/chat/model-catalog";
import type { ExecutionProfile } from "@/lib/models/router";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ReasoningControls } from "@/components/chat/reasoning-controls";

interface ModelSelectorProps {
  model: string;
  onChange: (model: string) => void;
  selectionMode?: "auto" | "manual";
  onSelectionModeChange?: (mode: "auto" | "manual") => void;
  executionProfile?: ExecutionProfile;
  onExecutionProfileChange?: (profile: ExecutionProfile) => void;
  reasoningEffort?: ReasoningEffortLevel;
  onReasoningEffortChange?: (effort: ReasoningEffortLevel) => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  /** Authenticated server catalog; Qwen is omitted until its rollout is enabled. */
  availableModels?: readonly string[];
  /** Controlled mobile sheet, for opening from the composer's add sheet. */
  mobileDialogOpen?: boolean;
  onMobileDialogOpenChange?: (open: boolean) => void;
  hideMobileTrigger?: boolean;
}

// 选项来自服务端模型目录：活跃模型在前，历史别名保留标签供旧会话展示
const MODELS = MODEL_CATALOG_ENTRIES.map((entry) => ({
  value: entry.id,
  label: entry.displayName,
}));

function catalogEntry(id: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG_ENTRIES.find((entry) => entry.id === id);
}

function ModelDetail({ entry }: { entry: ModelCatalogEntry }) {
  return (
    <div className="flex flex-col gap-3 px-2 pb-2 pt-1">
      <div className="shrink-0">
        <p className="text-sm font-medium text-[var(--color-text-primary)]">
          {entry.detailName ?? entry.displayName}
        </p>
        <p className="text-xs text-[var(--color-text-tertiary)]">{entry.vendor}</p>
      </div>
      <p className="text-sm leading-relaxed text-[var(--color-text-secondary)]">
        {entry.description}
      </p>
      <dl className="flex shrink-0 flex-col gap-1.5 text-sm">
        <div className="flex h-5 items-center justify-between gap-3">
          <dt className="flex items-center gap-1.5 text-[var(--color-text-tertiary)]">
            <Layers className="size-4 shrink-0" strokeWidth={1.75} />
            上下文
          </dt>
          <dd className="text-[var(--color-text-primary)]">
            {entry.contextWindowTokens >= 1_000_000
              ? `${entry.contextWindowTokens / 1_000_000}M tokens`
              : `${Math.round(entry.contextWindowTokens / 1000)}K tokens`}
          </dd>
        </div>
        <div className="flex h-5 items-center justify-between gap-3">
          <dt className="flex items-center gap-1.5 text-[var(--color-text-tertiary)]">
            <Gauge className="size-4 shrink-0" strokeWidth={1.75} />
            最大输出
          </dt>
          <dd className="text-[var(--color-text-primary)]">
            {entry.maxOutputTokens >= 1_000_000
              ? `${entry.maxOutputTokens / 1_000_000}M tokens`
              : `${Math.round(entry.maxOutputTokens / 1000)}K tokens`}
          </dd>
        </div>
        {entry.inputLabel && (
          <div className="flex h-5 items-center justify-between gap-3">
            <dt className="flex items-center gap-1.5 text-[var(--color-text-tertiary)]">
              <Paperclip className="size-4 shrink-0" strokeWidth={1.75} />
              输入
            </dt>
            <dd className="text-[var(--color-text-primary)]">{entry.inputLabel}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function ModeDetail({ profile }: { profile: ExecutionProfile }) {
  const copy: Record<ExecutionProfile, { title: string; description: string; budget: string }> = {
    fast: { title: "快速", description: "优先响应速度与经济性，按需规划、必要检索与验证。", budget: "经济" },
    balanced: { title: "均衡", description: "在质量、速度与成本之间动态平衡，自主调度子任务与检索。", budget: "性价比" },
    deep: { title: "深度", description: "优先任务质量与完整性，充分规划、检索与交叉验证。", budget: "质量优先" },
  };
  const current = copy[profile];
  return (
    <div className="flex flex-col gap-3 px-2 pb-2 pt-1">
      <div className="shrink-0">
        <p className="text-sm font-medium text-[var(--color-text-primary)]">自动 · {current.title}</p>
        <p className="text-xs text-[var(--color-text-tertiary)]">LumenLab Execution Profile</p>
      </div>
      <p className="text-sm leading-relaxed text-[var(--color-text-secondary)]">{current.description}</p>
      <dl className="flex shrink-0 flex-col gap-1.5 text-sm">
        <div className="flex h-5 items-center justify-between gap-3">
          <dt className="text-[var(--color-text-tertiary)]">预算倾向</dt>
          <dd className="text-[var(--color-text-primary)]">{current.budget}</dd>
        </div>
        <div className="flex h-5 items-center justify-between gap-3">
          <dt className="text-[var(--color-text-tertiary)]">模型</dt>
          <dd className="text-[var(--color-text-primary)]">按任务动态路由</dd>
        </div>
      </dl>
    </div>
  );
}

export function ModelSelector({
  model,
  onChange,
  selectionMode = "manual",
  onSelectionModeChange,
  executionProfile = "balanced",
  onExecutionProfileChange,
  reasoningEffort = "max",
  onReasoningEffortChange,
  disabled = false,
  compact = false,
  className,
  availableModels = DEFAULT_CHAT_MODELS,
  mobileDialogOpen,
  onMobileDialogOpenChange,
  hideMobileTrigger = false,
}: ModelSelectorProps) {
  const models = MODELS.filter((item) => availableModels.includes(item.value));
  const current = models.find((item) => item.value === model) ?? MODELS.find((item) => item.value === model);
  const auto = selectionMode === "auto";
  const profileLabel = { fast: "快速", balanced: "均衡", deep: "深度" }[executionProfile];
  const triggerLabel = auto ? `自动 · ${profileLabel}` : current?.label ?? model;
  // 移动端单行坞空间有限：DeepSeek 只显示版本名，避免模型名挤掉输入区。
  const mobileTriggerLabel =
    providerForChatModel(current?.value ?? model) === "deepseek" &&
    triggerLabel.startsWith("DeepSeek ")
      ? triggerLabel.slice("DeepSeek ".length)
      : triggerLabel;
  const [desktopOpen, setDesktopOpen] = useState(false);
  const [mobileOpenState, setMobileOpenState] = useState(false);
  const mobileOpen = mobileDialogOpen ?? mobileOpenState;
  function setMobileOpen(open: boolean) {
    setMobileOpenState(open);
    onMobileDialogOpenChange?.(open);
  }
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const detailEntry = auto ? undefined : catalogEntry(current?.value ?? "");

  const triggerClassName = cn(
    "model-trigger h-9 shrink-0 rounded-full bg-transparent text-[13px] font-normal text-[var(--color-text-secondary)] transition-[background-color,color,transform] hover:bg-[var(--color-interaction-hover)] hover:text-[var(--color-text-primary)] active:scale-[0.97] focus-visible:bg-[var(--color-interaction-active)] focus-visible:text-[var(--color-text-primary)]",
    compact && "md:max-w-[14rem]",
    className
  );

  return (
    <>
    <div className="hidden md:block">
      <Popover open={desktopOpen} onOpenChange={(open) => {
        setDesktopOpen(open);
        if (!open) setDetailsOpen(false);
      }}>
        <PopoverTrigger asChild disabled={disabled}>
          <Button type="button" variant="ghost" size="sm" className={triggerClassName} aria-label="选择模型">
            <span className="truncate">{triggerLabel}</span>
            <ChevronDown
              data-icon="inline-end"
              className={cn(
                "transition-transform motion-reduce:transition-none",
                // compact 浮层向上弹出：闭合态箭头朝上指向内容方向（R-1.8）
                compact ? !desktopOpen && "rotate-180" : desktopOpen && "rotate-180"
              )}
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={12}
          side={compact ? "top" : "bottom"}
          sideOffset={16}
          aria-label="模型与思考深度"
          className="chat-composer-popover w-[19rem] max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-[16px] p-2.5"
        >
          {!auto && onSelectionModeChange && (
            <button
              type="button"
              onClick={() => onSelectionModeChange("auto")}
              className="mb-1 flex h-10 w-full items-center justify-between rounded-[10px] px-2.5 text-[13px] text-[var(--color-text-secondary)] hover:bg-[var(--color-interaction-hover)]"
            >
              自动
              <span className="text-xs text-[var(--color-text-tertiary)]">按任务路由</span>
            </button>
          )}
          <ToggleGroup
            type="single"
            value={auto ? "" : current?.value ?? ""}
            onValueChange={(value) => {
              if (!value) return;
              onSelectionModeChange?.("manual");
              onChange(value);
            }}
            aria-label="模型"
            orientation="vertical"
            spacing={1}
            className="grid w-full gap-0.5"
          >
            {models.map((item) => (
              <ToggleGroupItem
                key={item.value}
                value={item.value}
                className="h-10 w-full justify-between rounded-[10px] px-2.5 text-[13px] data-[state=on]:bg-[var(--color-interaction-active)]"
              >
                {item.label}
                {!auto && current?.value === item.value && <Check className="size-4" aria-hidden />}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {onReasoningEffortChange && (
            <div className="mt-2">
              <ReasoningControls
                model={model}
                value={reasoningEffort}
                onChange={onReasoningEffortChange}
                disabled={disabled}
                autoMode={auto}
                profile={executionProfile}
                onProfileChange={onExecutionProfileChange}
              />
            </div>
          )}
          {(auto || detailEntry) && (
            <div className="mt-1">
              <button
                type="button"
                aria-controls={detailsId}
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
                className="flex h-9 w-full items-center justify-between rounded-[var(--radius-md)] px-2 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-interaction-hover)] focus-visible:bg-[var(--color-interaction-active)] focus-visible:outline-none"
              >
                {auto ? "模式详情" : "模型详情"}
                <ChevronDown className={cn("size-4 transition-transform motion-reduce:transition-none", detailsOpen && "rotate-180")} aria-hidden />
              </button>
              <div
                id={detailsId}
                inert={!detailsOpen}
                aria-hidden={!detailsOpen}
                data-expanded={detailsOpen}
                className="chat-model-details"
              >
                <div className="min-h-0 overflow-hidden" data-testid="model-detail-card">
                  {auto ? <ModeDetail profile={executionProfile} /> : detailEntry ? <ModelDetail entry={detailEntry} /> : null}
                </div>
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>

    <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
      {!hideMobileTrigger && <DialogTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className={cn("h-9 max-w-[7.5rem] md:hidden", triggerClassName)}
          aria-label="选择模型"
        >
          <span className="truncate">{mobileTriggerLabel}</span>
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DialogTrigger>}
      <DialogContent
        className="chat-composer-sheet top-auto bottom-0 left-0 max-h-[85dvh] max-w-none -translate-x-0 -translate-y-0 gap-2 overflow-y-auto rounded-t-[24px] rounded-b-none border-0 p-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-none"
        aria-describedby={undefined}
      >
        <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-[var(--color-border-light)]" />
        <DialogHeader className="px-4 pb-1 pr-10 pt-2">
          <DialogTitle className="text-[15px] font-semibold">模型与思考</DialogTitle>
        </DialogHeader>
        {onSelectionModeChange && (
          <button
            type="button"
            onClick={() => onSelectionModeChange("auto")}
            className={cn(
              "mx-3 flex min-h-11 w-[calc(100%-1.5rem)] items-center justify-between gap-3 rounded-[var(--radius-md)] px-3 text-left hover:bg-[var(--color-interaction-hover)]",
              auto ? "bg-[var(--color-interaction-active)] text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]"
            )}
            aria-pressed={auto}
          >
            <span className="text-sm">自动</span>
            {auto && <Check className="size-4 shrink-0" strokeWidth={2} />}
          </button>
        )}
        <div className="grid gap-1 px-3">
          {models.map((item) => {
            const active = !auto && current?.value === item.value;
            return (
              <button
                key={item.value}
                type="button"
                className={cn(
                  "flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-md)] px-3 text-left hover:bg-[var(--color-interaction-hover)]",
                  active ? "bg-[var(--color-interaction-active)] text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]"
                )}
                aria-pressed={active}
                onClick={() => { onSelectionModeChange?.("manual"); onChange(item.value); }}
              >
                <span className="truncate text-sm">{item.label}</span>
                {active && <Check className="size-4 shrink-0" strokeWidth={2} />}
              </button>
            );
          })}
        </div>
        {onReasoningEffortChange && (
          <div className="px-6 pb-2">
            <ReasoningControls
              model={model}
              value={reasoningEffort}
              onChange={onReasoningEffortChange}
              disabled={disabled}
              autoMode={auto}
              profile={executionProfile}
              onProfileChange={onExecutionProfileChange}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
