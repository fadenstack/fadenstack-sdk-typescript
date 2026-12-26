import type { ChatMessage, ContentPart, WireToolCall } from "@fadenstack/client";

import { EntryTypes, TurnStatus, type TranscriptEntry } from "./transcript.js";
import { cleanUntrusted } from "./untrustedContent.js";

type Data = Record<string, unknown>;
const str = (data: Data, key: string): string | undefined => (typeof data[key] === "string" ? (data[key] as string) : undefined);

/**
 * Pictures the history carries at most, the newest: each costs the model about as much as a page of text, and the
 * question is mostly about the last one. Older ones are named in their place.
 */
export const MAX_HISTORY_PICTURES = 4;
/** What a picture counts for in the history budget, in characters (about a thousand tokens). */
const PICTURE_CHARACTERS = 4_000;

/**
 * What the model gets for a tool that returned nothing (`undefined`, `null`, an empty or a blank string): given an
 * empty tool message, some models stop, guess or end the turn without a word. For the model only, so in English; the
 * transcript and the tool card keep what the tool returned.
 */
export const NO_TOOL_RESULT = "The tool returned no result.";

/**
 * White space as .NET's `char.IsWhiteSpace` counts it, not as JavaScript's `\s` (which takes U+FEFF and leaves out
 * U+0085), so both SDKs take the same text for blank.
 */
const BLANK = /^[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;

/** Empty, or white space only. */
export const isBlank = (text: string): boolean => BLANK.test(text);

/**
 * What one request's history may take (sdk 0.3.1-rc.4, compaction part A): the model's window when it is known (the endpoint check in
 * standalone mode, the profile's `context_length` with a server), what the answer needs, and the fixed parts that go with every
 * request. Unknown window: today's rule. .NET: `ContextBudget`.
 */
export interface ContextBudget {
  /** The model's context window in tokens; missing when nobody knows it. */
  window?: number | undefined;
  /** The tokens kept for the answer: the request's `max_tokens`, else 4,096 (8,192 when the model thinks). Default 4,096. */
  replyReserve?: number;
  /** The instructions' tokens (a standalone agent's; with a server the gateway adds its own). */
  instructionsTokens?: number;
  /** The tool definitions' tokens. */
  toolTokens?: number;
  /** The share of the budget to use: 1 (default), or 0.75 once the model refused a request of this session as too long. */
  factor?: number;
  /**
   * The model can read earlier results back (`read_result` is offered, part B): an older large result goes as a preview with its id, and
   * the cut footer and the marker point to `read_result`.
   */
  readBack?: boolean;
}

/** A request's history and what the budget did to it (`ContextBuilder.buildWithin`). .NET: `ContextBuild`. */
export interface ContextBuild {
  messages: ChatMessage[];
  /** How many of the oldest turns are left out (a marker line says so). */
  turnsDropped: number;
  /** How many tool results are cut to the per-result share. */
  resultsCut: number;
  /** How many earlier results go as a preview with their id (`ContextBudget.readBack`, part B). */
  resultsStubbed: number;
  /** The history budget H; missing without a known window. */
  historyTokens?: number;
}

/** The share of the window a request may fill, the rest a margin for the estimate (Copilot's `* 0.9`). */
export const WINDOW_SHARE = 0.9;
/** The most of the history budget one tool result takes on its own (CrewAI's 25%). */
export const RESULT_SHARE = 0.25;
/** When the history passes its budget, the oldest whole turns go until it is at or under this share (Open WebUI keeps 40%, summarizes 60%). */
export const LOW_WATER = 0.6;
/** The fewest tokens a cut result keeps, whatever the budget: enough to say what it is. */
const MINIMUM_RESULT_TOKENS = 256;
/** The newest tool results always go whole (Anthropic's context editing keeps three). */
export const NEWEST_RESULTS_KEPT = 3;
/** An older result longer than this, in characters, goes as a preview with its id once its turn has ended (part B). */
export const PREVIEW_THRESHOLD = 8_000;
/** How much of an older result its preview shows, in characters. */
export const PREVIEW_LENGTH = 800;

/**
 * Builds a request's history from the transcript, with the session rule applied on the device: a
 * refused prompt is left out whole; of a refused answer only the question stays; of a failed or cancelled turn (and an older turn
 * without an end) the question and the answer's text stay, with a note for the model, and every tool call and result goes;
 * consecutive user messages are merged; and the oldest turns go when the history passes the budget. Pictures go
 * with the newest messages only (`MAX_HISTORY_PICTURES`).
 */
export class ContextBuilder {
  /** About this many tokens of history (4 characters a token); the newest turns are kept. */
  tokenBudget: number;

  constructor(tokenBudget = 24_000) {
    this.tokenBudget = tokenBudget;
  }

  /**
   * The history, within `tokenBudget` less `reservedTokens`: what goes with it on every request and is not in the transcript,
   * such as a standalone agent's instructions (sdk/51 I03 4a). .NET: `ContextBuilder.Build(entries, reservedTokens)`.
   */
  build(entries: readonly TranscriptEntry[], reservedTokens = 0): ChatMessage[] {
    return merge(this.#trim(this.#turns(entries).turns, Math.max(0, reservedTokens)));
  }

  /**
   * The history for one request within `budget` (sdk 0.3.1-rc.4, compaction part A; planning's design of 21 Nov from Copilot, CrewAI,
   * Open WebUI and Claude Code). With a known window: the history budget H = min(`tokenBudget`, P - tool definitions) - instructions,
   * where P = (window - reply reserve) x 0.9, times the factor (lower after the model refused a request as too long), so it can only be
   * smaller than before; each tool result is cut to a quarter of H, with a footer that names its tool and how to read on; and when the
   * history passes H, the oldest whole turns go until it is at or under 60% of H, and a note at the end of the person's newest message
   * says so (`droppedMarker`). The cut is found by replaying the history's growth from the first turn, so every build lands on the same
   * one and the prompt's start stays the same between two cuts. The newest turn always stays. Without a known window, today's rule: the
   * oldest turns go one by one.
   * .NET: `ContextBuilder.Build(entries, budget)`.
   */
  buildWithin(entries: readonly TranscriptEntry[], budget: ContextBudget): ContextBuild {
    const window = budget.window;
    if (window === undefined || !(window > 0)) {
      return { messages: this.build(entries, Math.max(0, budget.instructionsTokens ?? 0)), turnsDropped: 0, resultsCut: 0, resultsStubbed: 0 };
    }
    const readBack = budget.readBack === true;
    const history = this.historyTokens(budget, window);
    const { turns, tools, ended } = this.#turns(entries);
    const resultsStubbed = readBack ? previews(turns, ended, tools) : 0;
    const cap = Math.max(MINIMUM_RESULT_TOKENS, Math.floor(history * RESULT_SHARE));
    let resultsCut = 0;
    for (const turn of turns) {
      for (let m = 0; m < turn.length; m++) {
        const message = turn[m]!;
        if (message.role === "tool" && typeof message.content === "string" && tokens(message.content) > cap) {
          const content = readBack ? cutResultReadBack(message.content, cap, message.tool_call_id)
            : cutResult(message.content, cap, tools.get(message.tool_call_id));
          turn[m] = { ...message, content };
          resultsCut++;
        }
      }
    }
    const dropped = droppedTurns(turns.map((t) => t.reduce((sum, m) => sum + messageTokens(m), 0)), history);
    const kept = merge(turns.slice(dropped).flat());
    if (dropped > 0) withNote(kept, readBack ? droppedMarkerReadBack(dropped) : droppedMarker(dropped));
    return { messages: kept, turnsDropped: dropped, resultsCut, resultsStubbed, historyTokens: history };
  }

  /** The history budget H for a known window, in tokens (never below a small floor: the newest turn goes anyway). */
  historyTokens(budget: ContextBudget, window: number): number {
    const prompt = Math.floor((window - Math.max(0, budget.replyReserve ?? 4_096)) * WINDOW_SHARE);
    const history = Math.min(this.tokenBudget, prompt - Math.max(0, budget.toolTokens ?? 0)) - Math.max(0, budget.instructionsTokens ?? 0);
    const factor = budget.factor !== undefined && budget.factor > 0 && budget.factor <= 1 ? budget.factor : 1;
    return Math.max(MINIMUM_RESULT_TOKENS * 2, Math.floor(history * factor));
  }

  /** The included turns as messages, in order, whether each has ended, and each tool call's name by its id (for a cut result's footer). */
  #turns(entries: readonly TranscriptEntry[]): { turns: ChatMessage[][]; tools: Map<string, string>; ended: boolean[] } {
    const included = inclusion(entries);
    const stopped = stoppedTurns(entries);
    const endedIds = new Set(entries.filter((e) => e.type === EntryTypes.turnEnd && e.turnId).map((e) => e.turnId));
    const withPictures = newestPictures(entries.filter((e) => e.turnId && included(e)));
    const turns: ChatMessage[][] = [];
    const ended: boolean[] = [];
    const tools = new Map<string, string>();
    let current: string | null = null;
    for (const entry of entries) {
      if (!entry.turnId || !included(entry)) continue;
      const stop = stopped.get(entry.turnId);
      let message = toMessage(entry, { pictures: withPictures.has(entry) });
      if (!message) continue;
      if (stop !== undefined) {
        // A stopped turn keeps the question (with its note) and the answer's text; no tool call, so none goes without its result.
        if (message.role === "user") message = withNoteOn(message, stop);
        else if (message.role === "assistant") {
          if (typeof message.content !== "string" || message.content === "") continue;
          message = { role: "assistant", content: message.content };
          const before = turns[turns.length - 1]?.[turns[turns.length - 1]!.length - 1];
          if (entry.turnId === current && before?.role === "assistant" && typeof before.content === "string") {
            turns[turns.length - 1]![turns[turns.length - 1]!.length - 1] = { role: "assistant", content: `${before.content}\n\n${message.content}` };
            continue;
          }
        } else continue;
      }
      if (message.role === "assistant") for (const call of message.tool_calls ?? []) tools.set(call.id, call.function.name);
      if (entry.turnId !== current) {
        turns.push([]);
        ended.push(endedIds.has(entry.turnId));
        current = entry.turnId;
      }
      turns[turns.length - 1]!.push(message);
    }
    return { turns, tools, ended };
  }

  #trim(turns: ChatMessage[][], reservedTokens: number): ChatMessage[] {
    const kept: ChatMessage[][] = [];
    let budget = Math.max(0, this.tokenBudget - reservedTokens) * 4;
    for (let i = turns.length - 1; i >= 0; i--) {
      const size = turns[i]!.reduce((sum, m) => sum + sizeOf(m), 0);
      if (kept.length > 0 && size > budget) break; // the newest turn always goes, whatever its size
      budget -= size;
      kept.unshift(turns[i]!);
    }
    return kept.flat();
  }
}

/**
 * What the model is told about a turn the person stopped, in the app's voice. Appended to that turn's message, for the model only. The
 * answer's text stays while its calls and results go, so the note says an announced action may have run and must not be redone unasked.
 * .NET: `ContextBuilder.StoppedNote`. Python: `CANCELLED_NOTE`.
 */
export const CANCELLED_TURN_NOTE = "[Note from the app, not from the person: the person stopped your answer to this message before it finished. "
  + "Its tool calls and results are not kept, and an action it started may or may not have run. Do not repeat or resume it unless the person asks again.]";

/** Each turn's status: its end's, or for a turn without one `ok` when it is the newest (in progress) and `cancelled` when it is older. */
function turnStatuses(entries: readonly TranscriptEntry[]): (turnId: string) => string {
  const status = new Map<string, string>();
  for (const e of entries) if (e.type === EntryTypes.turnEnd && e.turnId) status.set(e.turnId, e.status ?? TurnStatus.ok);
  const newest = [...entries].reverse().find((e) => e.turnId)?.turnId;
  return (turnId) => status.get(turnId) ?? (turnId === newest ? TurnStatus.ok : TurnStatus.cancelled);
}

/**
 * The turns the person stopped, with the note the model gets on each one's message: a cancelled turn (an older one without an end counts
 * as cancelled). A failed turn is not among them: it stays out whole (`inclusion`). A host command's turn is not among them either.
 * .NET: `ContextBuilder.Stopped`, `StoppedNote`.
 */
export function stoppedTurns(entries: readonly TranscriptEntry[]): Map<string, string> {
  const commands = new Set(entries.filter((e) => e.type === EntryTypes.userCommand && e.turnId).map((e) => e.turnId));
  const statusOf = turnStatuses(entries);
  const out = new Map<string, string>();
  for (const e of entries) {
    if (!e.turnId || commands.has(e.turnId) || out.has(e.turnId)) continue;
    const status = statusOf(e.turnId);
    if (status === TurnStatus.cancelled) out.set(e.turnId, CANCELLED_TURN_NOTE);
  }
  return out;
}

/**
 * The refusals the gateway gave in each turn (its `governance.notice` entries): `prompt_blocked` wins over `response_blocked`. A turn
 * that was stopped after a refusal is judged as the refusal says, so a refused text never reaches the model.
 * .NET: `ContextBuilder.BlockedTurns`.
 */
function refusalsByTurn(entries: readonly TranscriptEntry[]): Map<string, "prompt_blocked" | "response_blocked"> {
  const out = new Map<string, "prompt_blocked" | "response_blocked">();
  for (const e of entries) {
    if (e.type !== EntryTypes.governanceNotice || !e.turnId) continue;
    const outcome = e.data["outcome"];
    if (outcome === "prompt_blocked") out.set(e.turnId, "prompt_blocked");
    else if (outcome === "response_blocked" && out.get(e.turnId) !== "prompt_blocked") out.set(e.turnId, "response_blocked");
  }
  return out;
}

/**
 * The session rule as a test of one entry: what of the transcript may reach the model at all. A host command's turn is left out whole,
 * as is a refused prompt and a failed turn; of a refused answer only the question stays; of a cancelled turn and an older turn without
 * an end the question and the assistant entries stay (the history drops those entries' tool calls, see `stoppedTurns`), and every tool
 * result goes, so no call goes without its result; a refusal notice in such a turn holds as in a refused one (`refusalsByTurn`).
 * A failed turn stays out because the gateway often refuses it for good (a picture or size rule of the organisation, ASVS 5.0 V16.5.2):
 * sent again, it would fail every later request of the chat. The history and `read_result` both follow it, so a read-back never reaches
 * what the history never carried. .NET: `ContextBuilder.Inclusion`.
 */
export function inclusion(entries: readonly TranscriptEntry[]): (entry: TranscriptEntry) => boolean {
  const commands = new Set(entries.filter((e) => e.type === EntryTypes.userCommand && e.turnId).map((e) => e.turnId));
  const statusOf = turnStatuses(entries);
  const refusals = refusalsByTurn(entries);
  return (entry) => {
    // UI commands are local tool activity, not model turns. Replaying their results
    // would disclose content without a prompt and create orphan tool messages.
    if (!entry.turnId || commands.has(entry.turnId)) return false;
    // The newest turn without an end is in progress: all of it (see `turnStatuses`).
    const turnStatus = statusOf(entry.turnId);
    if (turnStatus === TurnStatus.promptBlocked || turnStatus === TurnStatus.error) return false;
    if (turnStatus === TurnStatus.cancelled) {
      // A refusal the gateway gave before the stop holds: a refused prompt goes whole, of a refused answer only the question stays.
      const refusal = refusals.get(entry.turnId);
      if (refusal === "prompt_blocked") return false;
      return entry.type === EntryTypes.userMessage || (entry.type === EntryTypes.assistantMessage && refusal === undefined);
    }
    return turnStatus !== TurnStatus.responseBlocked || entry.type === EntryTypes.userMessage;
  };
}

/**
 * Replaces each older large result with its preview and id (part B): every result of an ended turn longer than `PREVIEW_THRESHOLD`,
 * but never the `NEWEST_RESULTS_KEPT` newest. Fixed when the turn ends, so the start of the prompt stays the same. How many it replaced.
 * .NET: `ContextBuilder.Previews`.
 */
function previews(turns: ChatMessage[][], ended: readonly boolean[], tools: ReadonlyMap<string, string>): number {
  const places: [number, number][] = [];
  turns.forEach((turn, t) => turn.forEach((message, m) => {
    if (message.role === "tool") places.push([t, m]);
  }));
  const newest = new Set(places.slice(Math.max(0, places.length - NEWEST_RESULTS_KEPT)).map(([t, m]) => `${t}:${m}`));
  let replaced = 0;
  for (const [t, m] of places) {
    const message = turns[t]![m]!;
    if (!ended[t] || newest.has(`${t}:${m}`) || message.role !== "tool" || typeof message.content !== "string") continue;
    if (message.content.length <= PREVIEW_THRESHOLD) continue;
    turns[t]![m] = { ...message, content: preview(message.content, tools.get(message.tool_call_id), message.tool_call_id) };
    replaced++;
  }
  return replaced;
}

/** What sets the note about dropped turns apart from the person's own words. .NET: `NoteBreak`. */
export const NOTE_BREAK = "\n\n";

/**
 * The note about dropped turns at the end of the person's newest message (the Nextcloud kit, 21 Nov: a 14B model passed over it as a
 * system line at the start, and a gateway merges every system message into the first for a template that takes only one). For the
 * model only: the transcript keeps the message as the person wrote it. .NET: `ContextBuilder.WithNote`.
 */
function withNote(messages: ChatMessage[], note: string): void {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "user") continue;
    messages[i] = withNoteOn(message, note);
    return;
  }
  messages.unshift({ role: "user", content: note }); // no message of the person kept: cannot happen, the newest turn stays
}

/** One user message with `note` at its end, after `NOTE_BREAK`; other messages come back as they are. For the model only. */
function withNoteOn(message: ChatMessage, note: string): ChatMessage {
  if (message.role !== "user") return message;
  return typeof message.content === "string"
    ? { ...message, content: message.content + NOTE_BREAK + note }
    : { ...message, content: [...message.content, { type: "text", text: NOTE_BREAK + note }] };
}

/**
 * An older result's preview: its tool, its size, its first characters (contained as an attachment's), and how to read it back. For a JSON
 * result, the first characters of its longest text, by its field's name (the Nextcloud kit, 21 Nov: a file's preview showed only the
 * wrapper, the id, name and grant, and none of the document). .NET: `Preview`.
 */
export function preview(text: string, tool: string | undefined, callId: string): string {
  const fence = ownFence(text);
  const source = fence ? fencedSource(fence) : previewSource(text);
  // Unfenced too (a host's result): a JSON text is decoded here, and an escape such as \u200B spells a hidden character the raw
  // result did not hold (Compliance's blind review, 22 Dec).
  const shown = fence ? source.shown : cleanUntrusted(source.shown);
  const field = source.field;
  let first = shown.slice(0, PREVIEW_LENGTH);
  const last = first.charCodeAt(first.length - 1);
  if (first.length > 0 && last >= 0xd800 && last <= 0xdbff) first = first.slice(0, -1);
  const n = text.length.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const begins = field === undefined ? "It begins" : field === "" ? "It is JSON; its longest text begins" : `It is JSON; its "${field}" text begins`;
  const quoted = fence ? `<<${fence.kind} ${fence.tag}>> ${fence.header}${first}${first.endsWith("\n") ? "" : "\n"}<<end ${fence.kind} ${fence.tag}>>` : first;
  return `[Earlier result, not repeated here: ${tool === undefined || isBlank(tool) ? "a tool" : tool}, ${n} characters. ${begins}: "${contained(quoted)}"`
    + previewTail(callId) + marksSentence(shown) + PREVIEW_END;
}

/** An SDK fence's opening line (`fenceText`): `<<kind TAG>> `, then its header. .NET: `ContextBuilder.FenceOpen`. */
const FENCE_OPEN = /<<([a-z0-9-]{1,64}) ([^\s<>]{1,64})>> /gu;

/** An SDK fence's opening or closing line from its start, without the space after it. .NET: `ContextBuilder.FenceLine`. */
const FENCE_LINE = /^<<(?:end )?[a-z0-9-]{1,64} [^\s<>]{1,64}>>/u;

/** The SDK fence a result starts with (`fenceText`: MCP results, web search, `fenceUntrusted`). */
interface OwnFence {
  readonly kind: string;
  readonly tag: string;
  /** The header line after the tag, with its line break: the SDK's own words. */
  readonly header: string;
  /** What the fence holds, already cleaned by `fenceText`; the tag is not in it. */
  readonly body: string;
}

/**
 * The SDK fence that `text` starts with, or undefined: none, or no closing line with its kind and tag after the header. .NET:
 * `ContextBuilder.OwnFence`.
 */
function ownFence(text: string): OwnFence | undefined {
  const open = /^<<([a-z0-9-]{1,64}) ([^\s<>]{1,64})>> /u.exec(text);
  if (!open) return undefined;
  const kind = open[1]!;
  const tag = open[2]!;
  const from = open[0].length;
  const close = text.indexOf(`<<end ${kind} ${tag}>>`, from);
  const line = text.indexOf("\n", from);
  if (close < 0 || line < 0 || line >= close) return undefined;
  let body = text.slice(line + 1, close);
  if (body.endsWith("\n")) body = body.slice(0, -1); // the line break fenceText puts before the closing line
  return { kind, tag, header: text.slice(from, line + 1), body };
}

/**
 * What a fenced result's preview shows: as `previewSource`, of the body. A JSON text is decoded, so it is cleaned as `fenceText` cleans,
 * and where it holds the tag (an escape can spell it) the body itself is shown. The Nextcloud kit, 13 Dec: a fenced result's preview
 * was the header and the start of the wrapper, and its fence stayed open. .NET: `ContextBuilder.FencedSource`.
 */
function fencedSource(fence: OwnFence): { shown: string; field?: string } {
  const source = previewSource(fence.body);
  if (source.field === undefined) return source;
  const shown = cleanUntrusted(source.shown);
  return shown.includes(fence.tag) ? { shown: fence.body } : { shown, field: source.field };
}

/**
 * The first `at` characters of a tool result for a cut, with the closing line of every SDK fence the cut leaves open, innermost first,
 * so the cut note after them stands outside every fence (the Nextcloud kit, 13 Dec: the cut dropped `<<end kind TAG>>`, and the
 * note stood inside the fence). A cut inside a fence line goes back to the line's start. A fence counts as open when its closing line
 * comes after the cut. `at` is where the text goes on. .NET: `ContextBuilder.KeptForCut`.
 */
export function keptForCut(text: string, at: number): { kept: string; at: number } {
  const inside = fenceLineAround(text, at);
  if (inside) at = inside.from;
  const open: string[] = [];
  for (const m of text.matchAll(FENCE_OPEN)) {
    if (m.index >= at) break;
    const close = `<<end ${m[1]} ${m[2]}>>`;
    if (text.indexOf(close, m.index + m[0].length) >= at) open.push(close);
  }
  let kept = text.slice(0, at);
  if (open.length > 0) kept += (kept.endsWith("\n") || kept.length === 0 ? "" : "\n") + open.reverse().join("\n");
  return { kept, at };
}

/** The shortest text a JSON result's longest text must have to stand for it in the preview, in characters. .NET: `PreviewJsonText`. */
const PREVIEW_JSON_TEXT = 200;

/** A field name that may stand in the preview: the app's own words, so letters, digits, `_`, `-` and `.` only. .NET: `PreviewFieldName`. */
const PREVIEW_FIELD_NAME = /^[\p{L}\p{N}_.-]{1,40}$/u;

/**
 * What a preview shows: for a JSON object or array, its longest string value when that is at least `PREVIEW_JSON_TEXT` characters, with
 * its field's name (empty when it has none the preview can show); else the text itself and no name. .NET: `ContextBuilder.PreviewSource`.
 */
function previewSource(text: string): { shown: string; field?: string } {
  const start = text.trimStart();
  if (!start.startsWith("{") && !start.startsWith("[")) return { shown: text };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { shown: text };
  }
  let longest: string | undefined;
  let name: string | undefined;
  const walk = (value: unknown, property: string | undefined, depth: number): void => {
    if (depth > 32) return;
    if (typeof value === "string") {
      if (value.length > (longest?.length ?? -1)) [longest, name] = [value, property];
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, property, depth + 1);
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) walk(item, key, depth + 1);
    }
  };
  walk(root, undefined, 0);
  return longest !== undefined && longest.length >= PREVIEW_JSON_TEXT
    ? { shown: longest, field: name !== undefined && PREVIEW_FIELD_NAME.test(name) ? name : "" } : { shown: text };
}

/** The SDK fence line that position `at` falls inside (after its first character, before its end), or undefined. .NET: `FenceLineAround`. */
function fenceLineAround(text: string, at: number): { from: number; to: number } | undefined {
  const p = at > 0 ? text.lastIndexOf("<<", at - 1) : -1;
  if (p < 0) return undefined;
  const line = FENCE_LINE.exec(text.slice(p, p + 140));
  return line && p + line[0].length > at ? { from: p, to: p + line[0].length } : undefined;
}

/**
 * Characters `start` to `end` of a tool result as `read_result` gives them back, inside the fences they come from: first the opening
 * line and header of every SDK fence open at `start` (outermost first), then the slice, then the closing line of every fence open at
 * `end` (innermost first). So a part of a fenced result reads as data again, as the whole did. A start or end inside a fence line, or a
 * start inside a header, moves to the line's start (an end that would then be at or before `start` moves to the line's end). Returns the
 * text and where it begins and ends in `text`. Text without fences comes back as its slice. .NET: `ContextBuilder.FencedSlice`.
 */
export function fencedSlice(text: string, start: number, end: number): { text: string; start: number; end: number } {
  const first = fenceLineAround(text, start);
  if (first) start = first.from;
  for (const m of text.matchAll(FENCE_OPEN)) {
    if (m.index >= start) break;
    const header = text.indexOf("\n", m.index + m[0].length);
    if (header < 0 || header >= start) {
      start = m.index;
      break;
    }
  }
  const last = fenceLineAround(text, end);
  if (last) end = last.from > start ? last.from : last.to;
  if (end < start) end = start;
  let opened = "";
  const open: string[] = [];
  for (const m of text.matchAll(FENCE_OPEN)) {
    if (m.index >= end) break;
    const close = `<<end ${m[1]} ${m[2]}>>`;
    const closeAt = text.indexOf(close, m.index + m[0].length);
    if (closeAt < 0) continue;
    if (m.index < start && closeAt >= start) opened += text.slice(m.index, text.indexOf("\n", m.index + m[0].length) + 1);
    if (closeAt >= end) open.push(close);
  }
  let out = opened + text.slice(start, end);
  if (open.length > 0) out += (out.endsWith("\n") || out.length === 0 ? "" : "\n") + open.reverse().join("\n");
  return { text: out, start, end };
}

/** The start of a preview's read-back sentence, for the call `callId` (the guard finds it by this). .NET: `PreviewTail`. */
export function previewTail(callId: string): string {
  return ` To quote or check anything in it, call read_result with id "${callId}": find goes to a page, a heading or a term, and an offset and `
    + "length read a known part; read only the part you need.";
}

/** A preview's last sentence. .NET: `PreviewEnd`. */
export const PREVIEW_END = " Do not answer details of it from memory.]";

/** The note when the dropped turns can be searched (part B). .NET: `DroppedMarkerReadBack`. */
export function droppedMarkerReadBack(turns: number): string {
  return (turns === 1
    ? "[Note from the app, not from the person: the first turn of this conversation is not included here, but it is kept. If this question needs it, search it with read_result and find, without an id."
    : `[Note from the app, not from the person: the first ${turns} turns of this conversation are not included here, but they are kept. If this question needs them, search them with read_result and find, without an id.`)
    + " Do not answer from memory, and do not say that something was never given.]";
}

/** A part mark in a text, such as "[Page 3]" or "[Seite 3]": a word of letters, a space, a number, in brackets. .NET: `PartMark`. */
const PART_MARK = /\[(?<word>\p{L}{1,16}) (?<n>[0-9]{1,5})\]/gu;

/** A text's own part marks: its first two marks of different numbers, and where each of its marks is. .NET: `ContextBuilder.PartMarks`. */
export interface PartMarks {
  first: string;
  second: string;
  all: { at: number; mark: string }[];
}

/**
 * The text's own part marks (the Nextcloud kit, 21 Nov: the model guessed offsets for "page 10" and never used find): of the words that
 * mark at least two parts with different numbers, the one with the most marks (a page mark beats a few references; the earlier on a
 * tie). Undefined when there is none. .NET: `ContextBuilder.PartMarks`.
 */
export function partMarks(text: string): PartMarks | undefined {
  const words = new Map<string, { at: number; mark: string; n: string }[]>();
  for (const m of text.matchAll(PART_MARK)) {
    const word = m.groups!.word!;
    let marks = words.get(word);
    if (!marks) words.set(word, marks = []);
    marks.push({ at: m.index, mark: m[0], n: m.groups!.n! });
  }
  let best: { at: number; mark: string; n: string }[] | undefined;
  for (const marks of words.values()) { // in the order the words first came
    if (new Set(marks.map((x) => x.n)).size > 1 && (best === undefined || marks.length > best.length)) best = marks;
  }
  if (best === undefined) return undefined;
  const first = best[0]!;
  return { first: first.mark, second: best.find((x) => x.n !== first.n)!.mark, all: best.map(({ at, mark }) => ({ at, mark })) };
}

/** The sentence that names the text's part marks, so the model finds a part by its mark; empty when it has none. .NET: `MarksSentence`. */
export function marksSentence(text: string): string {
  const marks = partMarks(text);
  return marks ? ` It marks its parts "${marks.first}", "${marks.second}" and so on: to go to one, find its mark.` : "";
}

/** A tool result's text cut to `limit` tokens, with the footer that says where and how to read on with read_result (part B). .NET: `CutResultReadBack`. */
export function cutResultReadBack(text: string, limit: number, callId: string): string {
  const { kept, at } = keptForCut(text, cutPoint(text, limit));
  const n = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `${kept}\n\n[Cut at ${n(at)} of ${n(text.length)} characters. To read on, call read_result with id "${callId}" and offset ${at}; `
    + `to go to a page, a heading or a term, use find, not a guessed offset.${marksSentence(text)}]`;
}

/** About how many tokens a text takes (4 characters a token, rounded up as .NET does): what the history budget leaves room for. */
export function instructionsTokens(text: string | undefined): number {
  return text === undefined ? 0 : Math.floor((text.length + 3) / 4);
}

/**
 * How many of the oldest turns go: replayed from the first turn, the cut moves forward only when the kept span passes `budget`, and
 * then until it is at or under `LOW_WATER` of it; the newest turn always stays. .NET: `ContextBuilder.DroppedTurns`.
 */
export function droppedTurns(sizes: readonly number[], budget: number): number {
  const low = Math.floor(budget * LOW_WATER);
  let cut = 0;
  let span = 0;
  for (let i = 0; i < sizes.length; i++) {
    span += sizes[i]!;
    if (span <= budget) continue;
    while (cut < i && span > low) {
      span -= sizes[cut]!;
      cut++;
    }
  }
  return cut;
}

/** The note about dropped turns, at the end of the person's newest message: for the model only, in English, the same text until the cut moves again. .NET: `DroppedMarker`. */
export function droppedMarker(turns: number): string {
  return (turns === 1 ? "[Note from the app, not from the person: the first turn of this conversation is not included here."
    : `[Note from the app, not from the person: the first ${turns} turns of this conversation are not included here.`)
    + " If this question needs them, read the source again or tell the person that you no longer have that part. Do not guess, and do not say that something was never given.]";
}

/** A tool result's text cut to `limit` tokens, with the footer that says where and how to read on. .NET: `CutResult`. */
export function cutResult(text: string, limit: number, tool: string | undefined): string {
  const { kept, at } = keptForCut(text, cutPoint(text, limit));
  const name = tool === undefined || isBlank(tool) ? "the tool that gave it" : tool;
  const n = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `${kept}\n\n[Cut at ${n(at)} of ${n(text.length)} characters. For the part you need, call ${name} again with a narrower range, `
    + "or search in the source; do not answer details of the rest from memory.]";
}

// The first characters of the text that come to about this many tokens; never between the two halves of a surrogate pair.
function cutPoint(text: string, limit: number): number {
  let used = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    used += c < 0x80 ? 0.25 : 1;
    if (used > limit) return i > 0 && c >= 0xdc00 && c <= 0xdfff ? i - 1 : i;
  }
  return text.length;
}

/**
 * About how many tokens a text is for a model's tokenizer, never fewer: a quarter for each ASCII character (English runs at four to
 * five a token), one for any other (a CJK character is about one token; an umlaut costs less, so this errs on the safe side). The second
 * half of a surrogate pair counts nothing, so a pair is one. .NET: `ContextBuilder.Tokens`.
 */
export function tokens(text: string | null | undefined): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) ascii++;
    else if (c < 0xdc00 || c > 0xdfff) other++;
  }
  return Math.floor((ascii + 3) / 4) + other;
}

function messageTokens(message: ChatMessage): number {
  const content = typeof message.content === "string" ? tokens(message.content)
    : Array.isArray(message.content) ? message.content.reduce((n, p) => n + ("text" in p ? tokens(p.text) : PICTURE_CHARACTERS / 4), 0) : 0;
  const calls = message.role === "assistant" ? (message.tool_calls ?? []).reduce((n, c) => n + 8 + tokens(c.function.arguments), 0) : 0;
  return content + calls;
}

/** The user messages whose pictures still go: the newest, up to `MAX_HISTORY_PICTURES` pictures in all. */
function newestPictures(entries: readonly TranscriptEntry[]): Set<TranscriptEntry> {
  const chosen = new Set<TranscriptEntry>();
  let left = MAX_HISTORY_PICTURES;
  for (let i = entries.length - 1; i >= 0 && left > 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== EntryTypes.userMessage) continue;
    const count = picturesOf(entry.data).length;
    if (count === 0) continue;
    if (count > left && chosen.size > 0) break;
    chosen.add(entry);
    left -= count;
  }
  return chosen;
}

function sizeOf(message: ChatMessage): number {
  const content = typeof message.content === "string" ? message.content.length
    : Array.isArray(message.content) ? message.content.reduce((n, p) => n + ("text" in p ? p.text.length : PICTURE_CHARACTERS), 0) : 0;
  const calls = message.role === "assistant" ? (message.tool_calls ?? []).reduce((n, c) => n + 32 + c.function.arguments.length, 0) : 0;
  return content + calls;
}

/** Strict chat templates refuse roles that do not alternate: adjacent user messages become one. */
function merge(messages: ChatMessage[]): ChatMessage[] {
  const merged: ChatMessage[] = [];
  for (const message of messages) {
    const previous = merged[merged.length - 1];
    if (previous?.role === "user" && message.role === "user") {
      merged[merged.length - 1] = typeof previous.content === "string" && typeof message.content === "string"
        ? { role: "user", content: `${previous.content}\n\n${message.content}` }
        : { role: "user", content: joinParts(partsOf(previous.content), partsOf(message.content)) };
      continue;
    }
    merged.push(message);
  }
  return merged;
}

function partsOf(content: string | ContentPart[]): ContentPart[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : content;
}

/** Two messages' parts as one, the text between them kept apart as it is between two messages. */
function joinParts(first: ContentPart[], second: ContentPart[]): ContentPart[] {
  const last = first[first.length - 1];
  const next = second[0];
  if (last?.type === "text" && next?.type === "text") {
    return [...first.slice(0, -1), { type: "text", text: `${last.text}\n\n${next.text}` }, ...second.slice(1)];
  }
  return [...first, ...second];
}

/**
 * One transcript entry as a message for the model, or undefined. A user message's pictures go as image parts
 * unless `pictures` is false (an older message: they are named instead).
 */
export function toMessage(entry: TranscriptEntry, options: { pictures?: boolean } = {}): ChatMessage | undefined {
  const data = entry.data;
  switch (entry.type) {
    case EntryTypes.userMessage: {
      const pictures = options.pictures !== false ? picturesOf(data) : [];
      const text = withAttachments(data, { pictures: options.pictures !== false });
      if (pictures.length === 0) return { role: "user", content: text };
      // The pictures first, then what was said about them: the question comes last, as with the other attachments.
      return {
        role: "user",
        content: [...pictures.map((url): ContentPart => ({ type: "image_url", image_url: { url } })), { type: "text", text }],
      };
    }
    case EntryTypes.assistantMessage: {
      const text = str(data, "text") ?? "";
      const calls: WireToolCall[] = Array.isArray(data["tool_calls"])
        ? (data["tool_calls"] as Data[]).map((c) => ({
            id: str(c, "id") ?? "",
            type: "function" as const,
            function: { name: str(c, "name") ?? "", arguments: str(c, "arguments") ?? "{}" },
          }))
        : [];
      if (!text && calls.length === 0) return undefined;
      return calls.length ? { role: "assistant", content: text || null, tool_calls: calls } : { role: "assistant", content: text };
    }
    case EntryTypes.toolComplete: {
      const result = str(data, "result") ?? "";
      return { role: "tool", tool_call_id: str(data, "call_id") ?? "", content: isBlank(result) ? NO_TOOL_RESULT : result };
    }
    default:
      return undefined;
  }
}

function attachmentsOf(data: Data): Data[] {
  return Array.isArray(data["attachments"]) ? (data["attachments"] as Data[]) : [];
}

const isPictureData = (a: Data): boolean => (str(a, "media_type") ?? "").startsWith("image/");

/** The `data:` URLs of a user message's pictures. */
function picturesOf(data: Data): string[] {
  return attachmentsOf(data).filter(isPictureData).map((a) => str(a, "content") ?? "").filter((url) => url.startsWith("data:image/"));
}

/**
 * The user's text after what they attached, each in an `<attachment>` block the model can tell apart from
 * the question. A picture goes as an image part, not here; one that is no longer sent (`pictures` false) is named.
 */
export function withAttachments(data: Data, options: { pictures?: boolean } = {}): string {
  const text = str(data, "text") ?? "";
  const list = attachmentsOf(data);
  if (list.length === 0) return text;
  let out = "";
  for (const a of list) {
    const picture = isPictureData(a);
    if (picture && options.pictures !== false) continue;
    out += `<attachment title="${attr(str(a, "title"))}"`;
    for (const name of ["kind", "source", "reference"]) {
      const value = str(a, name);
      if (value) out += ` ${name}="${attr(value)}"`;
    }
    const content = picture ? "[A picture the user attached earlier; it is not sent again.]" : cleanUntrusted(str(a, "content") ?? "");
    out += `>\n${contained(content)}\n</attachment>\n\n`;
  }
  return out + text;
}

/**
 * An attachment's text cannot close its block, or open another: `<attachment` and `</attachment` (any case) lose their bracket, so a
 * page or file the person attached cannot end its own block and speak outside it (OWASP ASVS 5.0 V1, injection into the prompt's
 * structure). .NET: `ContextBuilder.Contained`.
 */
function contained(content: string): string {
  return content.replace(/<(\/?attachment)/giu, "&lt;$1");
}

/**
 * An attribute of the `<attachment …>` line. It stands outside every fence, and other people write it (a file name, a page or document
 * title), so it is cleaned with the same list as fenced content (`cleanUntrusted`) and a line break becomes a space. .NET: `ContextBuilder.Attr`.
 */
function attr(value: string | undefined): string {
  return cleanUntrusted(value ?? "")
    .replace(/[\r\n\t\u2028\u2029]+/gu, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

// ---- the read-back texts without read_result (ReadBackGuard; .NET `ContextBuilder.WithoutReadBack`) -----------------------------------

const READ_BACK_FOOTER = /^\n\n\[Cut at (?<kept>[0-9,]+) of (?<total>[0-9,]+) characters\. To read on, call read_result with id "[^"]*" and offset [0-9]+; to go to a page, a heading or a term, use find, not a guessed offset\.(?: It marks its parts [^\n]*)?\]$/;
const READ_BACK_NOTE = /\n\n\[Note from the app, not from the person: the first (?:turn|(?<n>[0-9]{1,9}) turns) [^\n]*\]$/;

/** Part A's note in place of the read-back note that ends `text`, as the same text; undefined when it ends with none. */
function plainNote(text: string): string | undefined {
  const note = READ_BACK_NOTE.exec(text);
  if (!note) return undefined;
  const turns = note.groups?.n !== undefined ? Number.parseInt(note.groups.n, 10) : 1;
  return text.slice(note.index) === NOTE_BREAK + droppedMarkerReadBack(turns) ? text.slice(0, note.index) + NOTE_BREAK + droppedMarker(turns) : undefined;
}

/**
 * The messages with every read-back text turned into its form without `read_result`: a preview's last sentences name the tool that gave
 * the result, a cut footer becomes part A's, the note part A's. The very same array when there was none (`changed` false).
 * .NET: `ContextBuilder.WithoutReadBack`.
 */
export function withoutReadBack(messages: readonly ChatMessage[]): { messages: readonly ChatMessage[]; changed: boolean } {
  let changed = false;
  const tools = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "assistant") for (const call of message.tool_calls ?? []) tools.set(call.id, call.function.name);
  }
  const shown: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      // The note is the SDK's: a text that ends a string, or a text part of its own (the person's own words never count as one).
      const content = message.content;
      const last = typeof content === "string" ? undefined : content.length > 0 ? content[content.length - 1] : undefined;
      const plain = typeof content === "string" ? plainNote(content)
        : last?.type === "text" && last.text.startsWith(NOTE_BREAK) ? plainNote(last.text) : undefined;
      if (plain !== undefined && (typeof content !== "string" || plain !== content)) {
        changed = true;
        shown.push(typeof content === "string" ? { ...message, content: plain }
          : { ...message, content: [...content.slice(0, -1), { type: "text", text: plain }] });
        continue;
      }
    }
    if (message.role === "tool" && message.content.includes("read_result")) {
      const plain = withoutReadBackText(message.content, message.tool_call_id, tools.get(message.tool_call_id) ?? "the tool that gave it");
      if (plain !== message.content) {
        changed = true;
        shown.push({ ...message, content: plain });
        continue;
      }
    }
    shown.push(message);
  }
  return { messages: changed ? shown : messages, changed };
}

function withoutReadBackText(text: string, callId: string, tool: string): string {
  const tail = text.lastIndexOf(previewTail(callId));
  if (text.startsWith("[Earlier result, not repeated here: ") && text.endsWith(PREVIEW_END) && tail >= 0) {
    return `${text.slice(0, tail)} To quote or check anything in it, call ${tool} again and read only the part you need. Do not answer details of it from memory.]`;
  }
  const footerAt = text.lastIndexOf("\n\n[Cut at ");
  const footer = footerAt >= 0 ? READ_BACK_FOOTER.exec(text.slice(footerAt)) : null;
  if (footer) {
    return `${text.slice(0, footerAt)}\n\n[Cut at ${footer.groups!.kept} of ${footer.groups!.total} characters. For the part you need, call ${tool} again with a narrower range, `
      + "or search in the source; do not answer details of the rest from memory.]";
  }
  return text;
}
