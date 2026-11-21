import { RECEIPT_EVENT, eventKind, type FadenstackEvent } from "@fadenstack/client";

import { CitationsPart, NoticePart, type Citation, type PartContext } from "./parts.js";
import { picturesUnchecked, type UiStrings } from "./strings.js";
import type { TurnViewModel } from "./turn.js";

/**
 * Turns a gateway event into parts of the answer. Core renders citations, PII notices and, for an event it does
 * not know, a generic notice (so a UI shows an extension's events sensibly before it knows them). Modules add their own
 * through `AgentChatOptions.renderers`; the first that handles an event wins.
 */
export interface AgentEventRenderer {
  render(event: FadenstackEvent, turn: TurnViewModel, context: PartContext): boolean;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);

export const citationsRenderer: AgentEventRenderer = {
  render(event, turn, context) {
    if (eventKind(event) !== "faden.citations") return false;
    const sources = obj(event.value)?.["sources"];
    const citations: Citation[] = (Array.isArray(sources) ? sources : []).map((s: unknown) => {
      const source = obj(s) ?? {};
      const citation: Citation = {
        title: String(source["source"] ?? source["document_id"] ?? context.strings.source),
      };
      if (typeof source["chunk"] === "number") citation.detail = context.strings.part(source["chunk"]);
      if (typeof source["score"] === "number") citation.score = source["score"];
      return citation;
    });
    if (!citations.length) return true;
    const last = turn.parts[turn.parts.length - 1];
    if (last instanceof CitationsPart) last.add(citations);
    else turn.addPart(new CitationsPart(context, citations));
    return true;
  },
};

export const piiRenderer: AgentEventRenderer = {
  render(event, turn, context) {
    if (eventKind(event) !== "faden.pii") return false;
    const entities = obj(obj(event.value)?.["entities"]);
    const found = Object.entries(entities ?? {})
      .map(([type, count]) => ({ type, count: typeof count === "number" ? count : 0 }))
      .filter((f) => f.count > 0);
    if (found.length) {
      const total = found.reduce((n, f) => n + f.count, 0);
      // Built per language, so the kinds follow the panel's language too.
      const list = (s: UiStrings) => found.map((f) => s.piiItem(piiLabel(s, f.type), f.count)).join(s.piiListSeparator);
      turn.addPart(NoticePart.localized(context, "info", (s) => ({ title: s.piiTitle, message: s.piiMessage(total, list(s)) })));
    }
    return true;
  },
};

/** A PII entity type in the panel's words (`UiStrings.piiTypes`), else its key in lower case with spaces. */
function piiLabel(s: UiStrings, type: string): string {
  const key = type.toUpperCase();
  return Object.prototype.hasOwnProperty.call(s.piiTypes, key) ? s.piiTypes[key]! : type.replace(/_/g, " ").toLowerCase();
}

const picturesNoted = new WeakSet<TurnViewModel>();

/**
 * `faden.pii_pictures_unchecked` (core 0.7.2): the personal-data check ran, and the request's pictures went to the model unchecked. One
 * line in the panel's language (compliance's text of 21 Nov), never the gateway's English: the owner's "show that this is a limitation".
 * Once per answer. .NET: `PicturesUncheckedRenderer`.
 */
export const picturesUncheckedRenderer: AgentEventRenderer = {
  render(event, turn, context) {
    if (eventKind(event) !== "faden.pii_pictures_unchecked") return false;
    const given = obj(event.value)?.["count"];
    const count = typeof given === "number" && Number.isInteger(given) ? given : 1;
    if (count < 1 || picturesNoted.has(turn)) return true;
    picturesNoted.add(turn);
    turn.addPart(NoticePart.localized(context, "info", (s) => ({ title: s.piiTitle, message: picturesUnchecked(s, count) })));
    return true;
  },
};

const unmarkedShown = new WeakSet<TurnViewModel>();

/**
 * `faden.unmarked`: an administrator allowed this model route to answer without a machine-readable AI mark (EU AI Act
 * Art. 50(2)). Hidden unless the person turned the setting on; then one quiet notice per answer.
 */
export const unmarkedRenderer: AgentEventRenderer = {
  render(event, turn, context) {
    if (eventKind(event) !== "faden.unmarked") return false;
    if (!context.showUnmarked || unmarkedShown.has(turn)) return true;
    unmarkedShown.add(turn);
    turn.addPart(NoticePart.localized(context, "info", (s) => ({ title: s.unmarkedTitle, message: s.unmarkedMessage })));
    return true;
  },
};

/**
 * Events the chat shows elsewhere or not at all, and a generic notice for anything else that has a message. An answer's receipt
 * (`faden.provenance`) is kept with the turn by the session; it is no message for the user.
 */
const HANDLED = new Set(["TOOL_CALL_START", "TOOL_CALL_END", "faden.gateway_round", "faden.approval_required",
  "faden.tool_denied", "faden.governance", "faden.tool_mode", RECEIPT_EVENT]);

export const fallbackRenderer: AgentEventRenderer = {
  render(event, turn, context) {
    if (HANDLED.has(eventKind(event)) || event.type !== "CUSTOM") return true;
    const message = obj(event.value)?.["message"];
    if (typeof message !== "string" || !message) return true; // never the raw event name
    turn.addPart(NoticePart.localized(context, "info", (s) => ({ title: s.noticeFallback, message })));
    return true;
  },
};
