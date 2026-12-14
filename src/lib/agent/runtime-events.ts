import type { AgentEvent as OperationalAgentEvent } from "./types";
import type { AgentUsage, ProviderName } from "./contracts";
import type { UIGroup } from "@/lib/chat/intelligent-ui/catalog";

/**
 * Runtime events include the existing operational timeline events plus model
 * deltas and terminal completion. HTTP/SSE adapters decide how each event is
 * encoded for the current client contract.
 */
export type AgentRuntimeEvent =
  | OperationalAgentEvent
  | { type: "model_started"; provider: ProviderName; model: string }
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "usage"; usage: AgentUsage }
  | { type: "ui_preview"; round: number; groups: UIGroup[]; reset: boolean; prepare?: boolean }
  | { type: "completed"; conversationId: string; messageId: string };
