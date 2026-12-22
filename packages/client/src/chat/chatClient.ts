import { FadenstackStreamError } from "../errors.js";
import { cleanEndpointText, safeEndpointCode } from "../endpoints/endpointText.js";
import { ClientLog, writeLog, type FadenstackLogger } from "../logging.js";
import { isRefusal, readNotice, type GovernanceNotice } from "../governance.js";
import { parseError, toApiError } from "../http/errorReader.js";
import { readBodyText } from "../http/boundedBody.js";
import type { FadenstackTransport, RequestSpec } from "../http/transport.js";
import { RECEIPT_EVENT, RECEIPT_HEADER, readReceiptEvent, readReceiptHeader } from "../provenance/receipts.js";
import { TOOL_MODE_HEADER, type ToolMode } from "../tools/toolModes.js";
import { readSse, streamTooLarge, type SseEvent } from "./sse.js";
import type { ReceiptNote } from "../provenance/receipts.js";
import type {
  ChatMessage,
  ChatOptions,
  ChatResponse,
  ChatStreamer,
  ChatUpdate,
  FadenstackEvent,
  FinishReason,
  ToolCall,
  Usage,
} from "./types.js";

export interface ChatClientSettings {
  /** The agent this client works for: chat goes to `/v1/agents/{agent}/chat/completions`. */
  agent?: string;
  model?: string;
  toolMode: ToolMode;
  /** Ask for the gateway's events (`X-Faden-Events: ag-ui`). */
  gatewayEvents: boolean;
}

type Json = Record<string, unknown>;

/**
 * The gateway's chat completions, over `fetch` -- not the OpenAI SDK: the gateway's events (tool rounds,
 * approvals, notices) arrive as `event` updates, and a refused prompt or answer as a `refused` update, not
 * an error. For an agent it calls `/v1/agents/{agent}/chat/completions`; otherwise `/v1/chat/completions`.
 */
export class FadenstackChatClient implements ChatStreamer {
  readonly endpoint: URL;
  readonly #transport: FadenstackTransport;
  readonly #settings: ChatClientSettings;

  constructor(transport: FadenstackTransport, settings: ChatClientSettings) {
    this.#transport = transport;
    this.#settings = settings;
    this.endpoint = settings.agent
      ? transport.gateway(`v1/agents/${encodeURIComponent(settings.agent)}/chat/completions`)
      : transport.gateway("v1/chat/completions");
  }

  /** The whole answer at once. */
  async complete(messages: readonly ChatMessage[], options: ChatOptions = {}): Promise<ChatResponse> {
    const body = JSON.stringify(requestBody(messages, options, this.#model(options), false));
    const { response, text } = await this.#transport.request(() => this.#build(body, options), options.signal);
    if (!response.ok) {
      const refused = refusal(response, text);
      if (refused) return { text: "", reasoning: "", toolCalls: [], events: [], receipts: [], refused, finishReason: "content_filter" };
      throw toApiError(response, text);
    }
    const answer = toResponse(JSON.parse(text) as Json);
    answer.receipts.unshift(...readReceiptHeader(response.headers.get(RECEIPT_HEADER)));
    return answer;
  }

  /** The answer as it streams: text, reasoning, whole tool calls, the gateway's events, usage, the finish. */
  async *stream(messages: readonly ChatMessage[], options: ChatOptions = {}): AsyncGenerator<ChatUpdate> {
    const body = JSON.stringify(requestBody(messages, options, this.#model(options), true));
    const response = await this.#transport.open(() => this.#build(body, options), options.signal);
    if (!response.ok) {
      const text = await readBodyText(response);
      const refused = refusal(response, text);
      if (!refused) throw toApiError(response, text);
      yield { type: "refused", notice: refused };
      yield { type: "finish", reason: "content_filter" };
      return;
    }
    if (!response.body) throw new FadenstackStreamError("The answer had no body.");
    for (const receipt of readReceiptHeader(response.headers.get(RECEIPT_HEADER))) yield { type: "receipt", receipt };
    const assembler = new StreamAssembler(this.#transport.logger);
    for await (const sse of readSse(response.body, options.signal, this.#transport.streamIdleTimeoutMs)) {
      yield* assembler.read(sse);
      if (assembler.done) break;
    }
    yield* assembler.flush();
  }

  #model(options: ChatOptions): string {
    const model = options.model ?? this.#settings.model ?? (this.#settings.agent ? "agent" : undefined);
    // An agent's model is the agent's; the field is required by the API, so it says "agent".
    if (!model) throw new TypeError("Set the client's model or ChatOptions.model.");
    return model;
  }

  #build(body: string, options: ChatOptions): RequestSpec {
    const headers: Record<string, string> = {
      accept: "text/event-stream, application/json",
      "content-type": "application/json",
      [TOOL_MODE_HEADER]: options.toolMode ?? this.#settings.toolMode,
    };
    if (this.#settings.gatewayEvents) headers["X-Faden-Events"] = "ag-ui";
    if (options.conversationId) headers["X-Faden-Conversation-Id"] = options.conversationId;
    if (options.turnId) headers["X-Faden-Turn-Id"] = options.turnId;
    return { method: "POST", url: this.endpoint, headers, body };
  }
}

/**
 * The request body in the OpenAI shape, with the gateway's own fields. `options.instructions`, when there is one, becomes
 * the leading system message (.NET: `ChatWire.Messages`).
 */
export function requestBody(messages: readonly ChatMessage[], options: ChatOptions, model: string, stream: boolean): Json {
  const body: Json = { model, messages: options.instructions ? [{ role: "system", content: options.instructions }, ...messages] : messages };
  if (stream) {
    body["stream"] = true;
    body["stream_options"] = { include_usage: true };
  }
  const put = (key: string, value: unknown) => {
    if (value !== undefined) body[key] = value;
  };
  put("temperature", options.temperature);
  put("top_p", options.topP);
  put("max_tokens", options.maxTokens);
  put("seed", options.seed);
  if (options.stop?.length) body["stop"] = options.stop;
  // OpenAI's field; the gateway turns "none" into a vLLM template's own switch (Qwen's enable_thinking).
  put("reasoning_effort", options.reasoningEffort);
  if (options.responseFormat) {
    body["response_format"] = options.responseFormat.type === "json_schema"
      ? { type: "json_schema", json_schema: { name: options.responseFormat.name ?? "response", schema: options.responseFormat.schema } }
      : { type: "json_object" };
  }
  if (options.tools?.length) {
    body["tools"] = options.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        parameters: tool.parameters ?? { type: "object", properties: {} },
      },
    }));
    const choice = options.toolChoice;
    if (choice) {
      body["tool_choice"] = typeof choice === "string" ? choice : { type: "function", function: { name: choice.name } };
    }
  }
  put("session_id", options.sessionId);
  if (options.skills?.length) body["skills"] = options.skills;
  for (const [key, value] of Object.entries(options.extra ?? {})) body[key] = value;
  return body;
}

/** A prompt the gateway refused (422 `policy_blocked`) is an answer, not an error. */
function refusal(response: Response, body: string): GovernanceNotice | undefined {
  if (response.status !== 422) return undefined;
  const parsed = parseError(body, "The prompt was refused.");
  if (parsed.code !== "policy_blocked") return undefined;
  const notice: GovernanceNotice = parsed.faden?.["governance"]
    ? readNotice(parsed.faden["governance"])
    : { outcome: "prompt_blocked", stage: "input", message: parsed.message };
  if (!notice.outcome) notice.outcome = "prompt_blocked";
  if (!notice.message) notice.message = parsed.message;
  return notice;
}

const str = (o: unknown, key: string): string | undefined => {
  const v = o && typeof o === "object" ? (o as Json)[key] : undefined;
  return typeof v === "string" ? v : undefined;
};

/** An error's `code` as text: a string as it is, a number as its digits (OpenRouter sends `502`); anything else is no code. */
const codeText = (o: unknown): string | undefined => {
  const v = o && typeof o === "object" ? (o as Json)["code"] : undefined;
  return typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined;
};

export function toFadenstackEvent(raw: Json): FadenstackEvent {
  const event: FadenstackEvent = { type: str(raw, "type") ?? "", raw };
  const name = str(raw, "name");
  if (name !== undefined) event.name = name;
  if ("value" in raw) event.value = raw["value"];
  return event;
}

/** The receipt a `faden.provenance` event carries, or undefined for any other event. */
function receiptOf(event: FadenstackEvent): ReceiptNote | undefined {
  return event.type === "CUSTOM" && event.name === RECEIPT_EVENT ? readReceiptEvent(event.value) : undefined;
}

export function toolCall(id: string, name: string, argumentsJson: string, index?: number): ToolCall {
  const call: ToolCall = { id, name, argumentsJson, arguments: undefined };
  if (index !== undefined) call.index = index;
  if (argumentsJson.trim() === "") {
    call.arguments = {};
    return call;
  }
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) call.arguments = parsed as Json;
    else call.argumentsError = "Tool arguments are not a JSON object.";
  } catch (error) {
    call.argumentsError = (error as Error).message;
  }
  return call;
}

function usage(root: Json): Usage | undefined {
  const u = root["usage"];
  if (!u || typeof u !== "object") return undefined;
  const n = (key: string) => (typeof (u as Json)[key] === "number" ? ((u as Json)[key] as number) : 0);
  const result: Usage = { promptTokens: n("prompt_tokens"), completionTokens: n("completion_tokens"), totalTokens: n("total_tokens") };
  const details = (u as Json)["prompt_tokens_details"];
  const cached = details && typeof details === "object" ? (details as Json)["cached_tokens"] : undefined;
  if (typeof cached === "number") result.cachedPromptTokens = cached;
  return result;
}

/**
 * A whole answer. With `gateway` false (a person's own endpoint, which may be anything) its `faden` block is not read: an
 * endpoint cannot hand the session a refusal, an event or a receipt.
 */
export function toResponse(root: Json, gateway = true): ChatResponse {
  const response: ChatResponse = { text: "", reasoning: "", toolCalls: [], events: [], receipts: [] };
  const id = str(root, "id");
  const model = str(root, "model");
  if (id) response.id = id;
  if (model) response.model = model;
  const faden = gateway ? (root["faden"] as Json | undefined) : undefined;
  if (faden && Array.isArray(faden["events"])) {
    response.events = (faden["events"] as Json[]).filter((e) => e && typeof e === "object").map(toFadenstackEvent);
    for (const event of response.events) {
      const receipt = receiptOf(event);
      if (receipt) response.receipts.push(receipt);
    }
  }
  const choice = Array.isArray(root["choices"]) ? (root["choices"] as Json[])[0] : undefined;
  if (choice) {
    const finish = str(choice, "finish_reason");
    if (finish) response.finishReason = finish;
    const message = choice["message"] as Json | undefined;
    if (message) {
      response.reasoning = str(message, "reasoning_content") ?? str(message, "reasoning") ?? "";
      response.text = str(message, "content") ?? "";
      if (Array.isArray(message["tool_calls"])) {
        response.toolCalls = (message["tool_calls"] as Json[]).map((c, i) => {
          const fn = (c["function"] ?? {}) as Json;
          return toolCall(str(c, "id") ?? "", str(fn, "name") ?? "", str(fn, "arguments") ?? "", i);
        });
      }
    }
  }
  const u = usage(root);
  if (u) response.usage = u;
  if (faden?.["governance"]) {
    // Only a refusal refuses; any other outcome informs (it stays in the events).
    const notice = readNotice(faden["governance"]);
    if (isRefusal(notice.outcome)) {
      response.refused = notice;
      response.finishReason = "content_filter";
    }
  }
  return response;
}

/**
 * Turns the chunks of a stream into updates; tool calls come out whole, at their end. Used for the gateway and, with
 * `gateway` false, for a person's own endpoint (sdk/51 F03), which may be anything: it cannot speak the gateway's own
 * events (a forged refusal, approval or receipt), and what is not an OpenAI chunk ends the answer with a typed error.
 * .NET: `StreamAssembler`.
 */
export class StreamAssembler {
  /** The longest a tool call's arguments may grow, in characters (N9). */
  static readonly maxArgumentChars = 8 * 1024 * 1024;

  done = false;
  readonly #logger: FadenstackLogger | undefined;
  readonly #gateway: boolean;
  readonly #calls = new Map<number, { id: string; name: string; args: string }>();
  /** The wire's `index` -> the slot its call lives in (they differ only when a server reuses an index). */
  readonly #slots = new Map<number, number>();
  #current = -1;
  #responseId: string | undefined;
  #model: string | undefined;

  constructor(logger: FadenstackLogger | undefined, gateway = true) {
    this.#logger = logger;
    this.#gateway = gateway;
  }

  /**
   * An error inside the stream. The gateway's words are the server's own, as before. An endpoint's are kept out of the message
   * (sdk 0.3.1-rc.4; ASVS 5.0 V16): they can echo what was sent, so they go to `endpointMessage`.
   */
  #streamError(text: string | undefined, code: string | undefined): FadenstackStreamError {
    if (this.#gateway) return new FadenstackStreamError(text || "The answer broke off.", code);
    const safe = safeEndpointCode(code);
    const error = new FadenstackStreamError(`The endpoint's answer broke off${safe === undefined ? "." : `: ${safe}`}`, safe);
    error.fromEndpoint = true;
    error.endpointMessage = cleanEndpointText(text);
    return error;
  }

  *read(sse: SseEvent): Generator<ChatUpdate> {
    if (sse.name && sse.name !== "message" && !this.#gateway) return; // an endpoint's own named events (a ping, its progress) are no part of the answer
    if (sse.name === "faden") {
      let raw: Json;
      try {
        raw = JSON.parse(sse.data) as Json;
      } catch {
        writeLog(this.#logger, ClientLog.eventSkipped, { Reason: "not valid JSON" });
        return; // a malformed event is skipped, as clients that do not know it do
      }
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        writeLog(this.#logger, ClientLog.eventSkipped, { Reason: "not a JSON object" });
        return;
      }
      const event = toFadenstackEvent(raw);
      yield { type: "event", event };
      if (event.type === "CUSTOM" && event.name === "faden.governance" && event.value) {
        // Only a refusal refuses; any other outcome is for the session to show, and the turn goes on.
        const notice = readNotice(event.value);
        if (isRefusal(notice.outcome)) yield { type: "refused", notice };
      }
      const receipt = receiptOf(event);
      if (receipt) yield { type: "receipt", receipt };
      return;
    }
    if (sse.data === "[DONE]") {
      this.done = true;
      return;
    }
    let root: Json;
    try {
      root = JSON.parse(sse.data) as Json;
    } catch {
      throw notAnAnswer(); // the parser's message could quote what was sent
    }
    if (root === null || typeof root !== "object" || Array.isArray(root)) throw notAnAnswer();
    const choices = Array.isArray(root["choices"]) ? (root["choices"] as Json[]) : [];
    const error = root["error"];
    if (error !== undefined && error !== null && choices.length === 0) {
      // OpenAI's {"error": {...}}; Ollama's {"error": "..."}
      if (typeof error === "string") throw this.#streamError(error, undefined);
      if (typeof error === "object") throw this.#streamError(str(error, "message"), codeText(error));
    }
    if (!this.#gateway && str(root, "object") === "error" && choices.length === 0) {
      // vLLM's and SGLang's {"object": "error", "message": ...}
      throw this.#streamError(str(root, "message"), str(root, "type"));
    }
    this.#responseId ??= str(root, "id");
    this.#model ??= str(root, "model");
    const u = usage(root);
    if (u) yield { type: "usage", usage: u };
    for (const choice of choices) {
      const delta = choice["delta"] as Json | undefined;
      if (delta) {
        const reasoning = str(delta, "reasoning_content") ?? str(delta, "reasoning");
        if (reasoning) yield { type: "reasoning", text: reasoning };
        const text = str(delta, "content");
        if (text) yield { type: "text", text };
        if (Array.isArray(delta["tool_calls"])) {
          for (const call of delta["tool_calls"] as Json[]) this.#collect(call);
        }
      }
      const finish = str(choice, "finish_reason");
      if (finish) {
        const calls = this.#takeCalls();
        if (calls.length) yield { type: "tool_calls", calls };
        yield this.#finish(finish);
      }
    }
  }

  *flush(): Generator<ChatUpdate> {
    const calls = this.#takeCalls();
    if (calls.length) yield { type: "tool_calls", calls };
  }

  /**
   * Adds a tool call's chunk. A chunk names its call by `index` (the gateway always does); one without an index belongs to
   * the call before it unless it brings a new id, which starts the next call (servers that omit the index), and a new id
   * under an index already used starts a new call too (review R2), so parallel calls are never merged into one.
   */
  #collect(call: Json): void {
    const id = str(call, "id");
    const hasId = !!id;
    const wire = call["index"];
    let slot: number;
    if (typeof wire === "number" && Number.isInteger(wire)) {
      const known = this.#slots.get(wire);
      if (known === undefined) {
        slot = this.#calls.has(wire) ? this.#next() : wire; // the gateway's own index whenever it is free
        this.#slots.set(wire, slot);
      } else {
        slot = known;
        const had = this.#calls.get(slot)?.id;
        if (hasId && had && had !== id) {
          slot = this.#next();
          this.#slots.set(wire, slot);
        }
      }
    } else {
      const had = this.#current >= 0 ? this.#calls.get(this.#current)?.id : undefined;
      slot = this.#current >= 0 && !(hasId && had && had !== id) ? this.#current : this.#next();
    }
    this.#current = slot;
    const entry = this.#calls.get(slot) ?? { id: "", name: "", args: "" };
    const fn = call["function"];
    const name = fn && typeof fn === "object" ? str(fn, "name") : undefined;
    const args = fn && typeof fn === "object" ? str(fn, "arguments") : undefined;
    if (entry.args.length + (args?.length ?? 0) > StreamAssembler.maxArgumentChars) throw streamTooLarge("a tool call's arguments");
    entry.id = hasId ? id : entry.id;
    entry.name = name || entry.name;
    entry.args += args ?? "";
    this.#calls.set(slot, entry);
  }

  #next(): number {
    return this.#calls.size === 0 ? 0 : Math.max(...this.#calls.keys()) + 1;
  }

  #takeCalls(): ToolCall[] {
    this.#slots.clear();
    this.#current = -1;
    const calls = [...this.#calls.entries()].sort(([a], [b]) => a - b).map(([index, c]) => toolCall(c.id, c.name, c.args, index));
    this.#calls.clear();
    return calls;
  }

  #finish(reason: FinishReason): ChatUpdate {
    const update: ChatUpdate = { type: "finish", reason };
    if (this.#responseId) update.responseId = this.#responseId;
    if (this.#model) update.model = this.#model;
    return update;
  }
}

function notAnAnswer(): FadenstackStreamError {
  return new FadenstackStreamError("The answer broke off: the server sent something that is not part of an answer.", "invalid_stream");
}
