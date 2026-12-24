import { EntryTypes, TurnStatus, type ApprovalRequest, type TranscriptEntry } from "@fadenstack/agents";
import { parseToolClass, type ChatOutcome, type GovernanceNotice } from "@fadenstack/client";

import type { AttachmentChip } from "./attachments.js";
import { ApprovalPart, type ApprovalState, type PartContext } from "./parts.js";
import { TurnViewModel, type TurnHost, type TurnState } from "./turn.js";

type Data = Record<string, unknown>;
const str = (d: unknown, k: string): string | undefined => {
  const v = d && typeof d === "object" ? (d as Data)[k] : undefined;
  return typeof v === "string" ? v : undefined;
};

/** A session's entries grouped by turn, oldest first. */
export function groupTurns(entries: readonly TranscriptEntry[]): TranscriptEntry[][] {
  const order: TranscriptEntry[][] = [];
  const byId = new Map<string, TranscriptEntry[]>();
  for (const entry of entries) {
    if (!entry.turnId) continue;
    let list = byId.get(entry.turnId);
    if (!list) {
      list = [];
      byId.set(entry.turnId, list);
      order.push(list);
    }
    list.push(entry);
  }
  return order;
}

/** One turn read back from the transcript. */
export function buildTurn(entries: readonly TranscriptEntry[], context: PartContext, host: TurnHost | undefined): TurnViewModel {
  const user = entries.find((e) => e.type === EntryTypes.userMessage);
  const command = entries.find((e) => e.type === EntryTypes.userCommand);
  const skills: AttachmentChip[] = Array.isArray(user?.data["skills"])
    ? (user!.data["skills"] as Data[]).map((s) => ({ title: str(s, "name") ?? str(s, "slug") ?? "", subtitle: undefined, skill: true }))
    : [];
  const attachments: AttachmentChip[] = Array.isArray(user?.data["attachments"])
    ? (user!.data["attachments"] as Data[]).map((a) => {
        const chip: AttachmentChip = { title: str(a, "title") ?? "", subtitle: str(a, "kind") };
        const content = str(a, "content");
        if ((str(a, "media_type") ?? "").startsWith("image/") && content?.startsWith("data:image/")) chip.image = content;
        return chip;
      })
    : [];
  const turn = new TurnViewModel(context, command ? undefined : host, str(user?.data, "text") ?? str(command?.data, "label") ?? str(command?.data, "name") ?? "", new Date((user ?? command ?? entries[0]!).timestamp),
    [...skills, ...attachments], "completed");
  turn.setId(entries[0]!.turnId!);
  let state: TurnState = "stopped"; // a turn without an end was interrupted
  let outcome: ChatOutcome | undefined;
  let tokens: number | undefined;
  // A card's class: from its own entry, or (written before entries kept it) from the call's start, which follows it.
  const startedClass = new Map<string, ReturnType<typeof parseToolClass>>();
  for (const e of entries) {
    const callId = e.type === EntryTypes.toolStart ? str(e.data, "call_id") : undefined;
    if (callId && !startedClass.has(callId)) startedClass.set(callId, parseToolClass(str(e.data, "tool_class")));
  }
  for (const entry of entries) {
    const d = entry.data;
    switch (entry.type) {
      case EntryTypes.assistantMessage: {
        const text = str(d, "text");
        if (text) turn.addRestoredText(text);
        if (str(d, "origin") === "gateway" && Array.isArray(d["tool_calls"])) {
          for (const call of d["tool_calls"] as Data[]) turn.addRestoredTool(str(call, "id") ?? "", str(call, "name") ?? "", "gateway", "read");
        }
        break;
      }
      case EntryTypes.toolStart:
        turn.addRestoredTool(str(d, "call_id") ?? "", str(d, "name") ?? "", str(d, "source") ?? "host", parseToolClass(str(d, "tool_class")));
        break;
      case EntryTypes.toolComplete: {
        const callId = str(d, "call_id") ?? "";
        const name = str(d, "name") ?? "";
        const part = turn.findTool(callId, name) ?? turn.addRestoredTool(callId, name, str(d, "source") ?? "host", "unknown");
        part.complete(str(d, "outcome") ?? "ok", str(d, "result"), typeof d["duration_ms"] === "number" ? (d["duration_ms"] as number) : 0);
        break;
      }
      case EntryTypes.approvalDecision: {
        if (d["asked"] === false) break; // let through by this chat's, an always or a bypass approval: no card, as live
        const callId = str(d, "call_id") ?? "";
        const wireClass = str(d, "tool_class");
        const server = str(d, "server");
        const request: ApprovalRequest = {
          callId, toolName: str(d, "name") ?? "",
          toolClass: wireClass !== undefined ? parseToolClass(wireClass) : startedClass.get(callId) ?? "unknown",
          source: str(d, "source") ?? "host", reason: "", arguments: {},
          ...(server ? { server } : {}),
        };
        const decided: ApprovalState = d["timed_out"] === true ? "expired" : d["approved"] !== true ? "denied"
          : d["scope"] === "always" ? "approved_always" : d["for_session"] === true ? "approved_for_session" : "approved";
        const card = new ApprovalPart(context, request, d["scope"] === "grant" && decided === "approved" ? "approved_by_grant" : decided);
        // What the server confirmed, else the time the person picked (an entry the .NET SDK wrote).
        const minutes = typeof d["grant_confirmed_minutes"] === "number" ? d["grant_confirmed_minutes"] : d["grant_minutes"];
        if (d["scope"] === "grant" && typeof minutes === "number") card.confirmTime(minutes);
        if (decided === "denied") card.restoreReason(str(d, "reason"));
        turn.addApprovalPart(card);
        break;
      }
      case EntryTypes.governanceNotice: {
        const notice: GovernanceNotice = { outcome: str(d, "outcome") ?? "", message: str(d, "message") ?? "" };
        const decisionId = str(d, "decision_id");
        if (decisionId) notice.decisionId = decisionId;
        const category = str(d, "category"); // an empty answer's `length` picks its message
        if (category) notice.category = category;
        const code = str(d, "code"); // a limit's code (429): an app says it in the person's language
        if (code) notice.code = code;
        turn.addRestoredNotice(notice);
        break;
      }
      case EntryTypes.turnEnd: {
        state = entry.status === TurnStatus.promptBlocked ? "blocked" : entry.status === TurnStatus.error ? "failed"
          : entry.status === TurnStatus.cancelled ? "stopped" : "completed";
        outcome = (str(d, "outcome") as ChatOutcome | undefined) ?? undefined;
        const total = (d["usage"] as Data | null)?.["total_tokens"];
        if (typeof total === "number" && total > 0) tokens = total;
        break;
      }
    }
  }
  turn.restore(state, outcome, tokens);
  return turn;
}
