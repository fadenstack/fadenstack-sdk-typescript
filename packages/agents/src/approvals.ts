import type { ToolClass } from "@fadenstack/client";
import { removeHidden } from "./untrustedContent.js";

/** A tool call that waits for the user. */
export interface ApprovalRequest {
  /**
   * The session (`ChatSession.id`) the call belongs to. The SDK always sets it; it is absent only on a request a caller
   * made by hand. A screen that shows several chats at once hands the request to the chat that owns it.
   */
  sessionId?: string;
  /** The turn within that session the call belongs to. */
  turnId?: string;
  callId: string;
  toolName: string;
  toolClass: ToolClass;
  /** `host`, `mcp`, or `gateway` (a gateway tool the gateway holds for the user). */
  source: string;
  /** Why it asks: the tool mode, or the admin's message for a tool rule. */
  reason: string;
  /** The MCP server's label, for a tool from a local MCP server (`AgentTool.server`): the card names it. */
  server?: string;
  /** The server's own hint that the tool only reads (`AgentTool.readOnlyHint`); absent when it gave none. */
  readOnlyHint?: boolean;
  /** The server's own hint that the tool may delete or overwrite (`AgentTool.destructiveHint`); absent when it gave none. */
  destructiveHint?: boolean;
  /**
   * The call's arguments, for the prompt. For a gateway tool: what the gateway's event carried (core 0.7.1 rc22), the JSON object's members, or,
   * when the text was cut or is not a JSON object, one member `arguments` holding the text (see `argumentsShortened`); empty from an older
   * gateway. .NET: `ApprovalRequest.Arguments`.
   */
  arguments: Readonly<Record<string, unknown>>;
  /**
   * `arguments` holds the call's text as one read-only value because it was cut (at most 8000 characters from the gateway) or is not a JSON
   * object: the card says "The arguments are shortened." .NET: `ApprovalRequest.ArgumentsShortened`.
   */
  argumentsShortened?: boolean;
  /** @internal SHA-256 of the arguments' JSON text for the audit log and the server's events; absent where the SDK never had the text. */
  argumentsSha256?: string;
  /**
   * Whether "Allow for this chat" may be offered. Never for a destructive or unclassified tool, nor for a call an
   * admin's "Ask first" rule covers: those ask every time.
   */
  canAllowForSession?: boolean;
  /** Whether "Allow always" may be offered: where "Allow for this chat" may. */
  canAllowAlways?: boolean;
  /** Durations in milliseconds offered for a server-held grant; absent for individual/floor/destructive actions. */
  grantDurations?: readonly number[];
  /** An admin's "Ask first" rule covers the call: `reason` is the admin's message. It asks every time. */
  requiredByRule?: boolean;
  /**
   * The tool reaches outside the organisation (a web search, opening a page): what it is given goes to another
   * site. The card says so instead of what its class means.
   */
  openWorld?: boolean;
  /**
   * What the call acts on, as the tool describes it (`button "Send" on mail.example.com`): the card shows it, so the
   * user sees what they allow, not only the arguments. None for a tool that does not say.
   */
  target?: string;
  /**
   * A link, a junction or a mount point led the place this call acts on out of the places of a work grant the gateway said
   * covers it: this is where it really leads (`outside_grant` in the record). The card says so; the person is asked.
   */
  leadsOutside?: string;
}

/** What the user decided. */
export interface ApprovalDecision {
  approved: boolean;
  /**
   * Approve this tool for the rest of this session (in memory: not when the session is opened again). Taken only
   * where the request offers it (`canAllowForSession`); otherwise it approves this call only.
   */
  forSession?: boolean;
  /**
   * Approve this tool on this device for good, until the approvals are reset. Taken only where the request offers
   * it (`canAllowAlways`); otherwise it approves this call only.
   */
  always?: boolean;
  /** Milliseconds, matching .NET's ForTime TimeSpan; JSON grant requests use whole minutes. */
  forTime?: number;
  reason?: string;
}

export const ApprovalDecision = {
  approve: (): ApprovalDecision => ({ approved: true }),
  approveForSession: (): ApprovalDecision => ({ approved: true, forSession: true }),
  approveAlways: (): ApprovalDecision => ({ approved: true, always: true }),
  approveFor: (duration: number): ApprovalDecision => ({ approved: true, forTime: duration }),
  deny: (reason?: string): ApprovalDecision => (reason === undefined ? { approved: false } : { approved: false, reason }),
};

/** The longest reason for declining that reaches the model and the transcript, in characters (sdk/51 F08 §3). .NET: `ApprovalDecision.MaxReasonChars`. */
export const MAX_REASON_CHARS = 500;

// Control characters (line breaks kept); the invisible or direction marks a text can hide something in go with `removeHidden`.
// eslint-disable-next-line no-control-regex
const CONTROL_IN_A_REASON = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/gu;

/**
 * The person's reason for declining as the model and the transcript get it: control characters and invisible or direction marks out
 * (line breaks kept), trimmed, cut to `MAX_REASON_CHARS`; undefined when nothing is left. .NET: `ApprovalDecision.CleanReason`.
 */
export function cleanReason(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined;
  const text = removeHidden(reason).replace(CONTROL_IN_A_REASON, "").trim();
  if (text.length === 0) return undefined;
  if (text.length <= MAX_REASON_CHARS) return text;
  let keep = MAX_REASON_CHARS;
  const last = text.charCodeAt(keep - 1);
  if (last >= 0xd800 && last <= 0xdbff) keep--;
  return text.slice(0, keep);
}

/** What let a call that needed approval through: the user for this call, this chat, always, or a grant the server holds (Bypass too). */
export type ApprovalScope = "once" | "chat" | "always" | "bypass" | "grant";

/**
 * Whether the SDK asks (`ask`, the default) or asks the server for its Bypass (`bypass`): approvals off in the
 * conversation, destructive and unclassified calls too, for a while, held by the server after a second sign-in
 * (`AgentBuilder.useStepUpHandler`). Set in the app's code for development and trusted automation, never by a user; an
 * admin's "Ask first" rule and a tool that asks every time still ask. Where the server does not offer Bypass, or there is
 * no second sign-in, a session that would ask runs in `auto`.
 */
export type PermissionMode = "ask" | "bypass";

/** Shows the prompt (a dialog, a card in the chat) and returns what the user decided. */
export interface ApprovalHandler {
  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>;
}

/** Nobody to ask: every call that needs approval is declined. The default. */
export const denyAllApprovals: ApprovalHandler = {
  request: () => Promise.resolve(ApprovalDecision.deny("Nobody is here to approve it.")),
};

/** An approval handler from a function. */
export function approvalsFrom(ask: (request: ApprovalRequest, signal: AbortSignal) => Promise<ApprovalDecision>): ApprovalHandler {
  return { request: ask };
}
