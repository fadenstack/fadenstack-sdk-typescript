import { fencedSlice, inclusion, isBlank, partMarks } from "./contextBuilder.js";
import { defineTool, type AgentTool, type ToolCallContext } from "./tools.js";
import { EntryTypes, type TranscriptEntry } from "./transcript.js";

/** The name of the SDK's tool that reads an earlier result back (a reserved name: an app's tool cannot take it). */
export const READ_RESULT_NAME = "read_result";

/** What one call returns at most, in characters: about a quarter of a 24,000-token history. */
export const READ_RESULT_MAX_LENGTH = 16_000;
export const READ_RESULT_DEFAULT_LENGTH = 6_000;
/** The most passages one `find` returns, and about how long each is. */
export const READ_RESULT_MAX_PASSAGES = 3;
export const READ_RESULT_PASSAGE_LENGTH = 1_000;

const DESCRIPTION =
  "Reads again an earlier tool result of this conversation, or part of it: the ones the history shows only as a preview or cut. "
  + "Give the earlier call's id with find: a few words get up to three passages around them, and a part's mark such as \"[Page 10]\" "
  + "gets that part whole. Or give the id with an offset and a length in characters, to read on from where a cut or an earlier read "
  + "ended; an offset is not a page number. Without an id, find searches the whole conversation, the turns left out of the history "
  + "included. Read only the part you need.";

type Args = { id?: unknown; offset?: unknown; length?: unknown; find?: unknown };

/**
 * The SDK's `read_result` tool (sdk 0.3.1-rc.4, compaction part B; Copilot's read-file offset and limit, Amp's read_thread): the model reads
 * back an earlier tool result of this conversation, or a part of it, that the history now carries only as a preview or cut, and with `find`
 * and no id it searches the whole conversation, the turns left out of the history included. It reads only the transcript of the session the
 * call belongs to (`ToolCallContext.session`, which the session sets itself for each call; the model never names a session), and only what
 * the history itself may carry (`inclusion`): never another conversation, a host command's result or a refused turn (OWASP ASVS 5.0 V8,
 * authorization at the object level). A read on the device, with no approval. For an agent whose model's window is known. .NET: `ReadResult.Tool`.
 */
export function readResultTool(): AgentTool {
  return defineTool<Args>({
    name: READ_RESULT_NAME,
    description: DESCRIPTION,
    toolClass: "read",
    openWorld: false,
    parameters: {
      type: "object",
      properties: { id: { type: "string" }, offset: { type: "integer" }, length: { type: "integer" }, find: { type: "string" } },
    },
    run: (args, context) => runReadResult(context, args),
  });
}

/** The answer to one call, from the session the call belongs to. .NET: `ReadResult.Run(invocation, ...)`. */
export function runReadResult(context: ToolCallContext | undefined, args: Args): string {
  const session = context?.session;
  // The session is the call's own; one whose id is not the call's is not trusted.
  if (!session || session.id !== context!.sessionId) return "read_result reads only a conversation's own results, and this call has none.";
  return readFromTranscript(session.transcript, args);
}

/** The answer for a transcript: `id` with `offset` and `length`, or with `find`; or `find` alone across the conversation. .NET: `ReadResult.Run(transcript, ...)`. */
export function readFromTranscript(transcript: readonly TranscriptEntry[], args: Args): string {
  const included = inclusion(transcript);
  const entries = transcript.filter(included);
  const id = typeof args.id === "string" ? args.id : undefined;
  const words = typeof args.find === "string" && !isBlank(args.find) ? trim(args.find) : undefined;
  if (id === undefined || isBlank(id)) {
    return words === undefined ? "Give the id of an earlier tool call with an offset and a length, or find with a few words."
      : searchConversation(entries, words);
  }
  const call = trim(id);
  let result: TranscriptEntry | undefined;
  for (let i = entries.length - 1; i >= 0 && !result; i--) {
    const e = entries[i]!;
    if (e.type === EntryTypes.toolComplete && e.data["call_id"] === call) result = e;
  }
  const text = result?.data["result"];
  if (typeof text !== "string") return `No earlier result of this conversation has the id "${safe(call)}".`;
  const total = n(text.length);
  const marked = words !== undefined ? part(text, words) : undefined;
  // Every slice of a result comes back inside the fences it stands in (fencedSlice): a part of a fenced result is data, as the whole was.
  if (marked) {
    const s = fencedSlice(text, marked.start, marked.end);
    return `[read_result ${safe(call)}: the part "${safe(words!)}", characters ${n(s.start)} to ${n(s.end)} of ${total}]\n`
      + s.text + (marked.whole && s.end === marked.end ? "" : `\n[More from offset ${s.end}.]`);
  }
  if (words !== undefined) {
    const found = passages(text, words);
    return found.length === 0 ? `[read_result ${safe(call)}: "${safe(words)}" is not in its ${total} characters.]`
      : `[read_result ${safe(call)}: ${found.length} passage(s) for "${safe(words)}" in ${total} characters]\n\n`
        + found.map((p) => `[characters ${n(p.start)} to ${n(p.end)}]\n${p.text}`).join("\n\n");
  }
  const start = Math.max(0, Math.min(whole(args.offset) ?? 0, text.length));
  const take = Math.max(1, Math.min(whole(args.length) ?? READ_RESULT_DEFAULT_LENGTH, READ_RESULT_MAX_LENGTH));
  const s = fencedSlice(text, start, Math.min(text.length, start + take));
  return `[read_result ${safe(call)}: characters ${n(s.start)} to ${n(s.end)} of ${total}${spans(text, s.start, s.end)}]\n${s.text}`
    + (s.end < text.length ? `\n[More from offset ${s.end}.]` : "");
}

/**
 * The part a mark such as "[Page 10]" starts, when `words` is one of the text's own part marks (`partMarks`): from the mark to the next
 * one, at most `READ_RESULT_MAX_LENGTH` characters. Whole when the next mark, or the text's end, ends it. .NET: `ReadResult.Part`.
 */
function part(text: string, words: string): { start: number; end: number; whole: boolean } | undefined {
  const marks = partMarks(text);
  if (!marks) return undefined;
  // "[Page 10]", but also "page 10" or "Page 10" without the brackets (the Nextcloud kit's .nc3, 21 Nov: the model searched "page 10").
  const asked = MARK_ASKED.exec(words);
  const wanted = fold(asked ? `[${asked.groups!.word} ${asked.groups!.n}]` : words);
  const at = marks.all.findIndex((m) => fold(m.mark) === wanted);
  if (at < 0) return undefined;
  const start = marks.all[at]!.at;
  const next = at + 1 < marks.all.length ? marks.all[at + 1]!.at : text.length;
  const end = Math.min(next, start + READ_RESULT_MAX_LENGTH);
  return { start, end, whole: end === next };
}

/** A part's mark as a model may ask for it: a word and a number, with or without the brackets. .NET: `ReadResult.MarkAsked`. */
const MARK_ASKED = /^\[?\s*(?<word>\p{L}{1,16})\s+(?<n>[0-9]{1,5})\s*\]?$/u;

/** Which of the text's part marks a slice spans, such as `, from "[Page 6]" to "[Page 8]"`; empty when it has none. .NET: `ReadResult.Spans`. */
function spans(text: string, start: number, end: number): string {
  const marks = end > start ? partMarks(text) : undefined;
  if (!marks) return "";
  const from = [...marks.all].reverse().find((m) => m.at <= start)?.mark ?? marks.all.find((m) => m.at < end)?.mark;
  const to = [...marks.all].reverse().find((m) => m.at < end)?.mark;
  if (from === undefined || to === undefined) return "";
  return from === to ? `, within "${from}"` : `, from "${from}" to "${to}"`;
}

/** Up to three passages of the whole conversation around `words`: the questions, the answers and the tool results. */
function searchConversation(entries: readonly TranscriptEntry[], words: string): string {
  const found: string[] = [];
  let turn = 0;
  let current: string | null | undefined;
  for (const entry of entries) {
    if (entry.turnId !== current) {
      current = entry.turnId;
      turn++;
    }
    let label: string;
    let text: unknown;
    switch (entry.type) {
      case EntryTypes.userMessage:
        label = `turn ${turn}, the person`;
        text = entry.data["text"];
        break;
      case EntryTypes.assistantMessage:
        label = `turn ${turn}, the answer`;
        text = entry.data["text"];
        break;
      case EntryTypes.toolComplete:
        label = `turn ${turn}, the result with id "${safe(typeof entry.data["call_id"] === "string" ? entry.data["call_id"] : "")}"`;
        text = entry.data["result"];
        break;
      default:
        continue;
    }
    if (typeof text !== "string" || text.length === 0) continue;
    for (const passage of passages(text, words, entry.type === EntryTypes.toolComplete)) {
      found.push(`[${label}, characters ${n(passage.start)} to ${n(passage.end)}]\n${passage.text}`);
      if (found.length === READ_RESULT_MAX_PASSAGES) break;
    }
    if (found.length === READ_RESULT_MAX_PASSAGES) break;
  }
  return found.length === 0 ? `[read_result: "${safe(words)}" is nowhere in this conversation.]`
    : `[read_result: ${found.length} passage(s) for "${safe(words)}" in this conversation]\n\n${found.join("\n\n")}`;
}

/** Up to three passages around `words`; a tool result's (`fenced`) inside the fences they stand in (`fencedSlice`). */
function passages(text: string, words: string, fenced = true): { start: number; end: number; text: string }[] {
  const found: { start: number; end: number; text: string }[] = [];
  const haystack = fold(text);
  const needle = fold(words);
  let at = 0;
  while (found.length < READ_RESULT_MAX_PASSAGES && at < text.length) {
    const hit = haystack.indexOf(needle, at);
    if (hit < 0) break;
    const from = Math.max(0, hit - READ_RESULT_PASSAGE_LENGTH / 2);
    const to = Math.min(text.length, from + READ_RESULT_PASSAGE_LENGTH);
    const s = fenced ? fencedSlice(text, from, to) : { start: from, end: to, text: text.slice(from, to) };
    found.push(s);
    at = Math.max(to, s.end);
  }
  return found;
}

/** Each UTF-16 unit in upper case when that is one unit (as .NET's `OrdinalIgnoreCase` compares), so positions stay those of the text. */
function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const u = c.toUpperCase();
    out += u.length === 1 ? u : c;
  }
  return out;
}

/** A whole number from the model's argument, or undefined. */
function whole(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

/** White space off both ends, as .NET's `Trim()` counts it. */
function trim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start]!)) start++;
  while (end > start && isBlank(text[end - 1]!)) end--;
  return text.slice(start, end);
}

const n = (value: number): string => value.toLocaleString("en-US", { maximumFractionDigits: 0 });

/** A model's id or words as they go back into the answer: at most 100 characters, no quotes, no control characters. */
function safe(text: string): string {
  let out = "";
  for (let i = 0; i < text.length && out.length < 100; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x22) continue;
    out += text[i];
  }
  return out;
}
