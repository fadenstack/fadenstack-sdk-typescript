import type { ChatOutcome, FadenstackEvent, GovernanceNotice, ReceiptNote, ToolClass, ToolMode, Usage } from "@fadenstack/client";

import type { ApprovalDecision, ApprovalRequest } from "./approvals.js";

/**
 * What happens during a turn, in order, for a UI to render (AG-UI's vocabulary in our own types).
 * Every event names its turn.
 */
export type AgentEvent =
  | { type: "turn_started"; turnId: string; toolMode: ToolMode }
  | { type: "text"; turnId: string; text: string }
  | { type: "reasoning"; turnId: string; text: string }
  /** A tool starts: one of the agent's (`host`, `mcp`) or one the gateway runs (`gateway`). */
  | {
      type: "tool_started";
      turnId: string;
      callId: string;
      name: string;
      toolClass: ToolClass;
      source: string;
      arguments: Readonly<Record<string, unknown>>;
    }
  /** A tool ended: `ok`, `error`, `denied` or `cancelled`. Its duration leaves out the wait for an approval. */
  | {
      type: "tool_completed";
      turnId: string;
      callId: string;
      name: string;
      source: string;
      outcome: ToolOutcome;
      result: string | undefined;
      durationMs: number;
    }
  /** A call waits for the user; the approval handler is asked right after. */
  | { type: "approval_requested"; turnId: string; request: ApprovalRequest }
  | { type: "approval_decided"; turnId: string; request: ApprovalRequest; decision: ApprovalDecision }
  /** A refusal, a limit, or a model call that ended with nothing (`empty_answer`), to show on the turn. */
  | { type: "notice"; turnId: string; notice: GovernanceNotice }
  /** Any other gateway event (citations, a PII notice, events core does not know yet). */
  | { type: "gateway_event"; turnId: string; event: FadenstackEvent }
  /**
   * The model's requests leave part of the chat out to fit its window, or no longer do (sdk 0.3.1-rc.4, compaction): how many of the
   * oldest turns go (a line tells the model so), how many tool results are cut to their share, and whether the session went down to 75%
   * of its budget after the model refused a request as too long. Counts only, said when they change, never sent to a server; an app can
   * tell the person. .NET: `ContextTrimmed`.
   */
  | { type: "context_trimmed"; turnId: string; turnsDropped: number; resultsCut: number; resultsStubbed: number; retried: boolean }
  | { type: "turn_completed"; turnId: string; result: AgentResult };

export type ToolOutcome = "ok" | "error" | "denied" | "cancelled";

/** How a turn ended. A refusal is a result, not an error. */
export interface AgentResult {
  turnId: string;
  outcome: ChatOutcome;
  /** The answer's text (what was shown before a refusal, for a refused answer). */
  text: string;
  notices: readonly GovernanceNotice[];
  usage: Usage | undefined;
  /** The receipts of the turn's answers, in order: what the server said made them (none from a server that sends none). */
  receipts: readonly ReceiptNote[];
  /**
   * The turn ended after a step because the person sent a new message (`ChatSession.requestYield`, sdk 0.3.7): its calls ran and
   * their results are kept, and the model was not asked again. The app sends the new message next. Left out otherwise.
   */
  yielded?: boolean;
}
