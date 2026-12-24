/**
 * How a turn ended. A refusal is part of the result, not an error: the user sees the notice on the
 * turn and goes on in the same session.
 */
export type ChatOutcome =
  | "completed"
  /** An input check refused the prompt; nothing of it reached a model. */
  | "prompt_blocked"
  /** An output check stopped the answer; tool calls in it are never run. */
  | "response_blocked"
  /** At least one tool call was refused (the answer may still be complete). */
  | "tool_denied"
  /** A limit applied (429); the notice carries the server's message. */
  | "rate_limited"
  /** The organisation turned the agent off (`agent_disabled`): the turn ended at once, or was refused without a request. .NET: `AgentDisabled`. */
  | "agent_disabled";

/** What the user is told about a refusal, and what an auditor finds it by. */
export interface GovernanceNotice {
  /** `prompt_blocked`, `response_blocked`, `tool_denied`, `rate_limited`, `round_limit`, `empty_answer`, ... */
  outcome: string;
  /** `input`, `output`, `tool`. */
  stage?: string;
  category?: string;
  /** The admin's message for the policy: what the user is told. */
  message: string;
  decisionId?: string;
  requestId?: string;
  /** For a limit (429): when to try again. */
  retryAfterMs?: number;
  /**
   * For a limit (429): which limit applied, the server's or the endpoint's own code (`shared_ai_busy`, `rate_limit_exceeded`, ...),
   * only when it is a plain token (`A-Za-z0-9_.:-`, at most 64 characters). An app can say it in the person's language; `message` stays
   * the SDK's English line. Kept in the chat's history, so a reopened chat has it too. .NET: `GovernanceNotice.Code`.
   */
  code?: string;
}

/** A notice from the gateway's `governance` object (snake_case on the wire). */
export function readNotice(value: unknown, retryAfterMs?: number): GovernanceNotice {
  const g = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const s = (key: string) => (typeof g[key] === "string" ? (g[key] as string) : undefined);
  const notice: GovernanceNotice = { outcome: s("outcome") ?? "", message: s("message") ?? "" };
  const stage = s("stage");
  const category = s("category");
  const decisionId = s("decision_id");
  const requestId = s("request_id");
  if (stage !== undefined) notice.stage = stage;
  if (category !== undefined) notice.category = category;
  if (decisionId !== undefined) notice.decisionId = decisionId;
  if (requestId !== undefined) notice.requestId = requestId;
  if (retryAfterMs !== undefined) notice.retryAfterMs = retryAfterMs;
  return notice;
}

/**
 * Only these two outcomes refuse a turn (the prompt, or the answer). Any other outcome the gateway may send later
 * informs and the turn goes on; an outcome nobody knows is not a refusal.
 */
export function isRefusal(outcome: string | undefined): boolean {
  return outcome === "prompt_blocked" || outcome === "response_blocked";
}
