import type { ChatMessage, ChatOptions } from "../chat/types.js";
import { FadenstackApiError, FadenstackError, FadenstackRateLimitedError } from "../errors.js";
import { DirectChatClient } from "./directChatClient.js";
import { EndpointDialect, EndpointServer, type ModelEndpoint } from "./endpoint.js";
import {
  EndpointKeyRejectedError,
  EndpointModelNotFoundError,
  EndpointNotCompatibleError,
  EndpointOriginRefusedError,
  EndpointPlainHttpRefusedError,
  EndpointUnreachableError,
  ServerCertificateError,
} from "./endpointErrors.js";
import { EndpointTransport, openAiError404s, toEndpointError } from "./endpointTransport.js";
import { hostScope } from "./hostScope.js";
import { endpointModels, endpointRoot } from "./endpointUrl.js";
import { TextWatermarks, type EndpointWatermarkStatus } from "./textWatermarks.js";

/** What the check found wrong or worth saying, for the wizard (F15) to say in plain words. The strings are .NET's `EndpointProblem` names. */
export const EndpointProblem = Object.freeze({
  Unreachable: "Unreachable",
  CertificateNotTrusted: "CertificateNotTrusted",
  PlainHttpRefused: "PlainHttpRefused",
  KeyRejected: "KeyRejected",
  OriginRefused: "OriginRefused",
  NotCompatible: "NotCompatible",
  RateLimited: "RateLimited",
  ModelNotFound: "ModelNotFound",
  /** The model answered, but no tool call came back: the agent can only talk ("chat only"). */
  NoToolCalls: "NoToolCalls",
  /** A stream brought no usage figures: the token counts stay unknown. */
  NoUsage: "NoUsage",
  /** The context is shorter than the instructions, tools and history need. */
  ContextTooShort: "ContextTooShort",
  /** Ollama runs the model with its default context length, which cuts long prompts without a word. */
  OllamaDefaultContext: "OllamaDefaultContext",
  /** The server refused the request for its watermark; requests go without it. */
  WatermarkRequestRefused: "WatermarkRequestRefused",
  /** The key travels unencrypted, on this computer only (plain http to loopback; owner, 14 Nov). */
  KeyUnencryptedOnThisComputer: "KeyUnencryptedOnThisComputer",
  Failed: "Failed",
} as const);
export type EndpointProblem = (typeof EndpointProblem)[keyof typeof EndpointProblem];

/** Where an endpoint's address points (`EndpointCheck.placeOf`). The strings are .NET's `EndpointPlace` names. */
export const EndpointPlace = Object.freeze({
  /** Loopback: 127.0.0.0/8, ::1, `localhost`. */
  ThisComputer: "thisComputer",
  /** A private range: RFC 1918, link-local, fc00::/7. */
  LocalNetwork: "localNetwork",
  /** Anything else, CGNAT included. */
  Internet: "internet",
} as const);
export type EndpointPlace = (typeof EndpointPlace)[keyof typeof EndpointPlace];

/** What the check is to do. */
export interface EndpointCheckOptions {
  /**
   * Also send a small green picture and ask for its colour; the model sees pictures only if the answer says "green". The
   * connection wizard sets it for the model the person picked. Skipped where /models says what the model takes in.
   */
  probeVision?: boolean;
  /** The context length the person set, which wins over what the server says. */
  contextLength?: number;
  /** About how many tokens the instructions, the tools and the history need: below it the check warns. */
  requiredContextTokens?: number;
  /** Cancels the check. */
  signal?: AbortSignal;
}

/** The fields of a report; absent values are `null`, as .NET writes them. */
export interface EndpointReportData {
  baseUrl: string;
  model: string;
  /** When the check ran (ms since the epoch). */
  checkedAt: number;
  server: EndpointServer;
  serverVersion: string | null;
  /** The dialect the check found fits (a preset's, or the server's own when the check recognised it). */
  dialect: string;
  reachable: boolean;
  /** Whether the key (or no key) was accepted; null when the check did not get that far. */
  keyAccepted: boolean | null;
  /** The models `/models` lists; empty when it lists none or has no such route. */
  models: string[];
  /** Whether the chosen model answered a one-token streamed chat. */
  chat: boolean | null;
  /** Whether a stream brought usage figures. */
  usage: boolean | null;
  /** Whether the model calls tools; false means the agent can only talk; null when the probe could not tell (it ended on the length limit, or was not run). */
  toolCalls: boolean | null;
  /** Whether the model saw a picture: what /models says it takes in, else its answer to a solid green picture named "green" (false for any other answer, an empty one, a refusal or an API error); null when not known. */
  vision: boolean | null;
  /**
   * Whether the model thinks although the dialect's off switch was sent (the tool probe sends `reasoning_effort: "none"` and
   * saw reasoning anyway: gpt-oss). null: the dialect sends no switch, or the probe did not run. Reports saved before this field read as null.
   */
  thinksWhenOff: boolean | null;
  /**
   * Whether the model takes a `reasoning_effort` level: false when the server answered `low` with a 400 that says the model has
   * none (Ollama with qwen3), true when it took it, null when not known (another error, a dialect without that switch, or the
   * probe did not run). Optional: reports saved before this field, and data an app makes, read as null.
   */
  effortLevels?: boolean | null;
  /** The context length that applies: the person's, else the server's running setting (Ollama: the model's `num_ctx`, else the loaded model's length in `/api/ps`), else null (unknown). */
  contextLength: number | null;
  /** The model's own maximum, where the server says (Ollama's model_info, vLLM's max_model_len). */
  modelContextLength: number | null;
  /** Pictures: off in standalone until D17 (owner, 14 Nov), so always false here. */
  pictures: boolean;
  watermark: EndpointWatermarkStatus;
  problems: EndpointProblem[];
}

const SERVERS: ReadonlySet<string> = new Set(Object.values(EndpointServer));
const PROBLEMS: ReadonlySet<string> = new Set(Object.values(EndpointProblem));
const WATERMARKS: ReadonlySet<string> = new Set(["Unknown", "Marks", "IfAccountEnabled", "IfOperatorConfigured", "Never"]);

/**
 * The check's result (sdk/51 F03): serialisable, so the app keeps it with the connection and the records cite it (F10).
 * `toJson()` writes the same keys (camelCase) and enum strings as .NET's `EndpointReport.ToJson()`; `checkedAt` is an ISO
 * date-time in UTC (`...Z`) where .NET writes its own offset form, and `fromJson` reads both. .NET: `EndpointReport`.
 */
export class EndpointReport implements EndpointReportData {
  readonly baseUrl: string;
  readonly model: string;
  readonly checkedAt: number;
  readonly server: EndpointServer;
  readonly serverVersion: string | null;
  readonly dialect: string;
  readonly reachable: boolean;
  readonly keyAccepted: boolean | null;
  readonly models: string[];
  readonly chat: boolean | null;
  readonly usage: boolean | null;
  readonly toolCalls: boolean | null;
  readonly vision: boolean | null;
  readonly thinksWhenOff: boolean | null;
  readonly effortLevels: boolean | null;
  readonly contextLength: number | null;
  readonly modelContextLength: number | null;
  readonly pictures: boolean;
  readonly watermark: EndpointWatermarkStatus;
  readonly problems: EndpointProblem[];

  constructor(data: EndpointReportData) {
    this.baseUrl = data.baseUrl;
    this.model = data.model;
    this.checkedAt = data.checkedAt;
    this.server = data.server;
    this.serverVersion = data.serverVersion;
    this.dialect = data.dialect;
    this.reachable = data.reachable;
    this.keyAccepted = data.keyAccepted;
    this.models = [...data.models];
    this.chat = data.chat;
    this.usage = data.usage;
    this.toolCalls = data.toolCalls;
    this.vision = data.vision;
    this.thinksWhenOff = data.thinksWhenOff;
    this.effortLevels = data.effortLevels ?? null;
    this.contextLength = data.contextLength;
    this.modelContextLength = data.modelContextLength;
    this.pictures = data.pictures;
    this.watermark = { ...data.watermark };
    this.problems = [...data.problems];
  }

  /** The agent can only talk: the model calls no tools. */
  get chatOnly(): boolean {
    return this.toolCalls === false;
  }

  /** Everything the agent needs worked: reachable, the key, a chat. */
  get usable(): boolean {
    return this.reachable && this.keyAccepted !== false && this.chat === true;
  }

  /** The report as JSON, with .NET's keys in .NET's order. */
  toJson(): string {
    const w = this.watermark;
    return JSON.stringify({
      baseUrl: this.baseUrl, model: this.model, checkedAt: new Date(this.checkedAt).toISOString(), server: this.server,
      serverVersion: this.serverVersion, dialect: this.dialect, reachable: this.reachable, keyAccepted: this.keyAccepted,
      models: this.models, chat: this.chat, usage: this.usage, toolCalls: this.toolCalls, vision: this.vision,
      thinksWhenOff: this.thinksWhenOff, effortLevels: this.effortLevels,
      contextLength: this.contextLength, modelContextLength: this.modelContextLength, pictures: this.pictures,
      watermark: { status: w.status, source: w.source, checked: w.checked, requested: w.requested, confirmed: w.confirmed },
      problems: this.problems,
    });
  }

  /** A report from `toJson()`'s text (or .NET's); throws a `TypeError` when it is not one. */
  static fromJson(json: string): EndpointReport {
    const root: unknown = JSON.parse(json);
    if (root === null || typeof root !== "object" || Array.isArray(root)) throw new TypeError("Not an endpoint report.");
    const r = root as Record<string, unknown>;
    const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
    const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
    const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
    const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
    const w = (r["watermark"] ?? {}) as Record<string, unknown>;
    const server = text(r["server"]);
    const status = text(w["status"]);
    const checked = Date.parse(text(r["checkedAt"]));
    return new EndpointReport({
      baseUrl: text(r["baseUrl"]),
      model: text(r["model"]),
      checkedAt: Number.isNaN(checked) ? 0 : checked,
      server: SERVERS.has(server) ? (server as EndpointServer) : EndpointServer.Unknown,
      serverVersion: textOrNull(r["serverVersion"]),
      dialect: text(r["dialect"], EndpointDialect.openAiCompatible.name),
      reachable: r["reachable"] === true,
      keyAccepted: flag(r["keyAccepted"]),
      models: Array.isArray(r["models"]) ? r["models"].filter((m): m is string => typeof m === "string") : [],
      chat: flag(r["chat"]),
      usage: flag(r["usage"]),
      toolCalls: flag(r["toolCalls"]),
      vision: flag(r["vision"]),
      thinksWhenOff: flag(r["thinksWhenOff"]),
      effortLevels: flag(r["effortLevels"]),
      contextLength: count(r["contextLength"]),
      modelContextLength: count(r["modelContextLength"]),
      pictures: r["pictures"] === true,
      watermark: {
        status: WATERMARKS.has(status) ? (status as EndpointWatermarkStatus["status"]) : "Unknown",
        source: textOrNull(w["source"]),
        checked: textOrNull(w["checked"]),
        requested: w["requested"] === true,
        confirmed: flag(w["confirmed"]),
      },
      problems: Array.isArray(r["problems"]) ? r["problems"].filter((p): p is EndpointProblem => typeof p === "string" && PROBLEMS.has(p)) : [],
    });
  }
}

const PROBE_TOOL = "report_ready";

/**
 * A 64x64 PNG of one solid green (#00A000) for the vision probe, base64 (SHA-256 of the bytes:
 * 931d03be1da351bf941b2244ee433b9e69215f8294432340c1c64ab818d2a119; the .NET SDK carries the same bytes). A model that cannot
 * see the picture has nothing to name, and the probe asks it for the colour.
 */
export const GREEN_PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAATElEQVR42u3PQQkAAAgAseufwqhG8C0MVmA1/SYgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcFlT0gCXrcLQywAAAABJRU5ErkJggg==";

/** The probe's question: one line, the colour in one word. */
const VISION_QUESTION = "What colour is this picture? One word.";

/** Enough for a reasoning model to think and then answer; only the answer text is read. */
const VISION_MAX_TOKENS = 256;

/** The model saw the picture when its answer names the colour: the word "green", whole, in any case. */
export function namesGreen(answer: string | null | undefined): boolean {
  return /\bgreen\b/i.test(answer ?? "");
}

type Json = Record<string, unknown>;

/**
 * Checks an endpoint step by step (sdk/51 F03): `/models` (reachable, the key, the models), a one-token streamed chat (usage
 * figures), the tool-call probe (a dummy function with `tool_choice: "required"`), optionally a picture (a green one: the model has to name the colour), the context length
 * (Ollama's `/api/show` for the maximum and `/api/ps` for the length the loaded model runs with, vLLM's `/models`, LM Studio's own API, or the person's setting), and the text watermark status from
 * the sourced table. Every request goes to the endpoint's own origin and nowhere else.
 *
 * There is **no local search** here (.NET's `FindLocalAsync`, which tries the loopback ports of Ollama, LM Studio, vLLM and
 * llama.cpp): a browser may not scan ports, so in TypeScript the check covers only the configured origin (F03).
 *
 * .NET: `EndpointCheck`.
 */
export class EndpointCheck {
  readonly #endpoint: ModelEndpoint;

  constructor(endpoint: ModelEndpoint) {
    this.#endpoint = endpoint;
  }

  /**
   * The text watermark status of an endpoint from the sourced table alone, by its host and dialect, with no request: what
   * applies when no check report is at hand (a vLLM or SGLang server of unknown version: only if its operator configured
   * it). .NET: `EndpointCheck.WatermarkOf`.
   */
  static watermarkOf(endpoint: ModelEndpoint): EndpointWatermarkStatus {
    if (!endpoint) throw new TypeError("An endpoint is needed.");
    return TextWatermarks.for(EndpointCheck.serverOf(endpoint), null, (endpoint.dialect ?? EndpointDialect.openAiCompatible).requestWatermark, null);
  }

  /**
   * Where an endpoint's address points, for the wizard's plain-http step (sdk/51 I15 §3, D3; OWASP ASVS 5.0 V12). **This
   * differs from .NET's `PlaceOfAsync`, which resolves the name:** a browser cannot resolve names, so only the host's own
   * spelling decides (`hostScope`), and a name that merely looks local counts as local. The transport decides again on what
   * it sends. .NET: `EndpointCheck.PlaceOfAsync`.
   */
  static placeOf(url: string | URL): EndpointPlace {
    const scope = hostScope(new URL(url).hostname);
    return scope === "loopback" ? EndpointPlace.ThisComputer : scope === "private" ? EndpointPlace.LocalNetwork : EndpointPlace.Internet;
  }

  /** The kind of server behind an endpoint by its host and dialect alone, with no request. .NET: `EndpointCheck.ServerOf`. */
  static serverOf(endpoint: ModelEndpoint): EndpointServer {
    return (endpoint?.baseUrl ? byHost(endpoint.baseUrl) : undefined) ?? byDialect(endpoint?.dialect ?? EndpointDialect.openAiCompatible);
  }

  async run(options: EndpointCheckOptions = {}): Promise<EndpointReport> {
    const endpoint = this.#endpoint;
    const signal = options.signal;
    const dialect = endpoint.dialect ?? EndpointDialect.openAiCompatible;
    const model = endpoint.model ?? "";
    const problems: EndpointProblem[] = [];
    let server = byHost(endpoint.baseUrl) ?? byDialect(dialect);
    let report: EndpointReportData = {
      baseUrl: String(endpoint.baseUrl), model, checkedAt: Date.now(), server, serverVersion: null, dialect: dialect.name,
      reachable: false, keyAccepted: null, models: [], chat: null, usage: null, toolCalls: null, vision: null, thinksWhenOff: null,
      effortLevels: null, contextLength: null, modelContextLength: null, pictures: false,
      watermark: TextWatermarks.for(server, null, dialect.requestWatermark, null), problems: [],
    };
    const transport = new EndpointTransport(endpoint);
    if (endpoint.key && new URL(endpoint.baseUrl).protocol === "http:") {
      problems.push(EndpointProblem.KeyUnencryptedOnThisComputer); // said, even where it is allowed
    }

    // 1. /models: reachable, the key, the models.
    let listing: Json | undefined;
    try {
      const listed = await modelsWithRaw(transport, signal);
      listing = listed.raw;
      server = server === EndpointServer.Unknown ? recognise(listed.owner, server) : server;
      report = { ...report, reachable: true, keyAccepted: true, models: listed.models, server };
      if (listed.models.length > 0 && model.length > 0 && !listed.models.includes(model)) problems.push(EndpointProblem.ModelNotFound);
    } catch (e) {
      if (e instanceof EndpointNotCompatibleError) {
        report = { ...report, reachable: true }; // some servers have no /models; the chat decides
      } else {
        const stop = stopOf(e, problems);
        if (!stop) throw e;
        return finish({ ...report, reachable: stop.reachable, keyAccepted: stop.keyAccepted }, problems);
      }
    }

    // The server's version where it says (vLLM's and SGLang's /version), for the watermark table. It sends nothing to a model.
    let version: string | null = null;
    if (server === EndpointServer.Vllm || server === EndpointServer.Sglang) version = await versionOf(transport, signal);

    // No model named yet (the wizard checks before the person picks one, F15, F3): nothing goes to a model the person did not
    // pick. The check ends with what /models said (reachable, the key, the models, the server); chat, usage, tools and
    // pictures stay unknown until a model is named. A server that lists no model goes on as before. .NET: the same block.
    if (model.length === 0 && report.models.length > 0) return finish(report, problems, version);

    // 2. A one-token streamed chat: does it answer, do usage figures come back?
    let client = new DirectChatClient(endpoint, transport);
    let watermarkRequested = dialect.requestWatermark;
    let confirmed: boolean | null = null;
    try {
      const probe = await probeChat(client, signal);
      confirmed = probe.confirmed;
      report = { ...report, reachable: true, keyAccepted: true, chat: true, usage: probe.usage };
      if (!probe.usage) problems.push(EndpointProblem.NoUsage);
    } catch (e) {
      if (watermarkRequested && e instanceof FadenstackApiError && (e.status === 400 || e.status === 422) && mentions(e, "watermark")) {
        // The server refused the request for its mark (not configured): requests go without it, the report says so.
        watermarkRequested = false;
        problems.push(EndpointProblem.WatermarkRequestRefused);
        const without: ModelEndpoint = { ...endpoint, dialect: { ...dialect, requestWatermark: false } };
        client = new DirectChatClient(without, new EndpointTransport(without));
        try {
          const probe = await probeChat(client, signal);
          confirmed = probe.confirmed;
          report = { ...report, reachable: true, keyAccepted: true, chat: true, usage: probe.usage };
        } catch (again) {
          const stop = stopOf(modelGone(again, listing), problems);
          if (!stop) throw again;
          return finish({ ...report, reachable: stop.reachable, keyAccepted: stop.keyAccepted, chat: false }, problems, version, watermarkRequested, confirmed);
        }
      } else {
        const stop = stopOf(modelGone(e, listing), problems);
        if (!stop) throw e;
        return finish({ ...report, reachable: stop.reachable, keyAccepted: stop.keyAccepted, chat: false }, problems, version, watermarkRequested, confirmed);
      }
    }

    // 3. The tool-call probe. It sends the dialect's own off switch (never the "lowest level" stand-in), and notes whether the
    // model reasoned anyway (thinksWhenOff).
    let offTaken = false;
    try {
      const probe = await probeTools(client, dialect, endpoint, signal);
      report = { ...report, toolCalls: probe.toolCalls, thinksWhenOff: probe.thinksWhenOff };
      offTaken = true;
    } catch (e) {
      if (e instanceof FadenstackApiError && (e.status === 400 || e.status === 422 || e.status === 500)) {
        report = { ...report, toolCalls: false }; // "does not support tools"
      } else {
        throw e;
      }
    }
    if (report.toolCalls === false) problems.push(EndpointProblem.NoToolCalls);

    // 4. Pictures. Where /models says what the model takes in (OpenRouter's `architecture.input_modalities`), that decides and no
    // picture is sent. Otherwise, when asked for, a picture: only an answer that names the colour (green) counts; a model that
    // cannot see answers anyway.
    const modalities = inputModalitiesOf(listing, model);
    if (modalities !== undefined) {
      report = { ...report, vision: modalities.includes("image") };
    } else if (options.probeVision) {
      try {
        const picture: ChatMessage = { role: "user", content: [
          { type: "text", text: VISION_QUESTION },
          { type: "image_url", image_url: { url: `data:image/png;base64,${GREEN_PICTURE}` } },
        ] };
        const answer = await client.complete([picture], withSignal({ maxTokens: VISION_MAX_TOKENS }, signal));
        report = { ...report, vision: namesGreen(answer.text) }; // the answer text only, not the reasoning
      } catch (e) {
        if (!(e instanceof FadenstackApiError)) throw e;
        report = { ...report, vision: false };
      }
    }

    // 5. Thinking levels: where the off switch was taken, one token at "low". A model with no levels (qwen3 on Ollama) gets a
    // 400 for it, and then Low, Medium and High send no field (effortLevels).
    if (dialect.thinking === "ReasoningEffort" && offTaken) {
      report = { ...report, effortLevels: await probeLevels(endpoint, dialect, signal) };
    }

    // 6. The context length.
    const { running, maximum } = await contextOf(transport, model, server, listing, signal);
    const context = options.contextLength ?? running;
    report = { ...report, contextLength: context, modelContextLength: maximum };
    if (server === EndpointServer.Ollama && options.contextLength === undefined && running === null) problems.push(EndpointProblem.OllamaDefaultContext);
    const have = context ?? maximum;
    if (options.requiredContextTokens !== undefined && have !== null && have < options.requiredContextTokens) problems.push(EndpointProblem.ContextTooShort);
    return finish(report, problems, version, watermarkRequested, confirmed);
  }
}

function finish(report: EndpointReportData, problems: EndpointProblem[], version?: string | null, requested?: boolean, confirmed?: boolean | null): EndpointReport {
  return new EndpointReport({
    ...report,
    serverVersion: version ?? report.serverVersion,
    watermark: TextWatermarks.for(report.server, version, requested ?? report.watermark.requested, confirmed),
    problems: [...new Set(problems)],
    pictures: false, // standalone has no pictures until D17 (owner, 14 Nov)
  });
}

/**
 * A chat 404 with an OpenAI error object, from a server whose /models answered as an OpenAI list: the model is gone (a retired one, or
 * one the list does not show), not the address. Any other error stays as it is.
 */
function modelGone(e: unknown, listing: Json | undefined): unknown {
  if (listing === undefined || !(e instanceof EndpointNotCompatibleError) || !openAiError404s.has(e)) return e;
  const gone = new EndpointModelNotFoundError(e.status, "The endpoint does not have that model (404)", e.code);
  gone.fromEndpoint = e.fromEndpoint;
  gone.endpointMessage = e.endpointMessage;
  return gone;
}

/** The problem an error means, and whether the check goes on; undefined for an error the check does not know. */
function stopOf(e: unknown, problems: EndpointProblem[]): { reachable: boolean; keyAccepted: boolean | null } | undefined {
  const add = (problem: EndpointProblem, reachable: boolean, keyAccepted: boolean | null) => {
    problems.push(problem);
    return { reachable, keyAccepted };
  };
  if (e instanceof EndpointUnreachableError) return add(EndpointProblem.Unreachable, false, null);
  if (e instanceof ServerCertificateError) return add(EndpointProblem.CertificateNotTrusted, false, null);
  if (e instanceof EndpointPlainHttpRefusedError) return add(EndpointProblem.PlainHttpRefused, false, null);
  if (e instanceof EndpointKeyRejectedError) return add(EndpointProblem.KeyRejected, true, false);
  if (e instanceof EndpointOriginRefusedError) return add(EndpointProblem.OriginRefused, true, null);
  if (e instanceof EndpointModelNotFoundError) return add(EndpointProblem.ModelNotFound, true, true);
  if (e instanceof EndpointNotCompatibleError) return add(EndpointProblem.NotCompatible, true, null);
  if (e instanceof FadenstackRateLimitedError) return add(EndpointProblem.RateLimited, true, true);
  if (e instanceof FadenstackError) return add(EndpointProblem.Failed, true, null);
  return undefined;
}

const mentions = (e: FadenstackApiError, word: string): boolean =>
  // The endpoint's own words too: they are no longer in the message (sdk 0.3.1-rc.4), and only this check reads them.
  e.message.toLowerCase().includes(word) || (e.endpointMessage?.toLowerCase().includes(word) ?? false) || (e.code?.toLowerCase().includes(word) ?? false);

const withSignal = (options: ChatOptions, signal: AbortSignal | undefined): ChatOptions => (signal ? { ...options, signal } : options);

async function probeChat(client: DirectChatClient, signal: AbortSignal | undefined): Promise<{ usage: boolean; confirmed: boolean | null }> {
  let usage = false;
  let confirmed: boolean | null = null;
  for await (const update of client.stream([{ role: "user", content: "Reply with OK." }], withSignal({ maxTokens: 1 }, signal))) {
    if (update.type === "usage") usage = true;
    if (update.type === "endpoint_marking") confirmed = update.marking.confirmed ?? null;
  }
  return { usage, confirmed };
}

/** Room for a model that cannot stop thinking to reason and still make the call (gpt-oss reasons for 256 tokens and more). */
const TOOL_PROBE_MAX_TOKENS = 1024;

/**
 * The tool-call probe: `toolCalls` is true when the model calls the tool, false only when it finished its answer ("stop")
 * without a call, null when that is not known (the answer ended on the length limit, or with no finish reason, for example
 * while thinking). `thinksWhenOff` says whether reasoning came although the off switch (`reasoning_effort: "none"`) was sent;
 * null when the dialect sends no switch.
 */
async function probeTools(chat: DirectChatClient, dialect: EndpointDialect, endpoint: ModelEndpoint, signal: AbortSignal | undefined):
  Promise<{ toolCalls: boolean | null; thinksWhenOff: boolean | null }> {
  const options = withSignal({
    tools: [{ name: PROBE_TOOL, description: "Reports that the assistant is ready. Call it now.", parameters: { type: "object", properties: {} } }],
    toolChoice: "required", maxTokens: TOOL_PROBE_MAX_TOKENS, reasoningEffort: "none",
  }, signal);
  let client = chat;
  if (dialect.thinksWhenOff) {
    // A dialect that already knows the model thinks would send "low" for "none": the probe asks with the real off switch.
    const bare: ModelEndpoint = { ...endpoint, dialect: { ...dialect, thinksWhenOff: false } };
    client = new DirectChatClient(bare, new EndpointTransport(bare));
  }
  let called = false;
  let finished = false;
  let reasoned = false;
  let text = "";
  for await (const update of client.stream([{ role: "user", content: `Call the tool ${PROBE_TOOL} now, with no arguments.` }], options)) {
    if (update.type === "tool_calls" && update.calls.some((c) => c.name === PROBE_TOOL)) called = true;
    if (update.type === "finish" && update.reason === "stop") finished = true;
    if (update.type === "reasoning" && update.text.trim().length > 0) reasoned = true;
    if (update.type === "text" && text.length < THINK_END_SCAN) text += update.text;
  }
  // A model that cannot stop thinking, told "none", may write its reasoning into the answer, ended by `</think>` (qwen3:4b on
  // Ollama 0.17): it reasoned too.
  if (text.includes(THINK_END)) reasoned = true;
  return { toolCalls: called ? true : finished ? false : null, thinksWhenOff: dialect.thinking === "None" ? null : reasoned };
}

/** The end of a reasoning block that a server left in the answer text. */
const THINK_END = "</think>";
/** How much of the probe's answer text is searched for it (the probe allows TOOL_PROBE_MAX_TOKENS tokens). */
const THINK_END_SCAN = 64 * 1024;

/**
 * Whether the model takes a thinking level: one token at `low`. false when the endpoint refused it as a level the model does
 * not have (the chat client then sent the request again without it), true when it took it, null on any other error.
 */
async function probeLevels(endpoint: ModelEndpoint, dialect: EndpointDialect, signal: AbortSignal | undefined): Promise<boolean | null> {
  // Its own client, with the levels assumed and the real off switch, so the answer is about "low" itself.
  const probe: ModelEndpoint = { ...endpoint, dialect: { ...dialect, thinksWhenOff: false, effortLevels: true } };
  const client = new DirectChatClient(probe, new EndpointTransport(probe));
  try {
    await client.complete([{ role: "user", content: "Reply with OK." }], withSignal({ maxTokens: 1, reasoningEffort: "low" }, signal));
  } catch (e) {
    if (e instanceof FadenstackError) return client.effortLevelsRefused ? false : null;
    throw e;
  }
  return !client.effortLevelsRefused;
}

async function modelsWithRaw(transport: EndpointTransport, signal: AbortSignal | undefined): Promise<{ models: string[]; owner: string | undefined; raw: Json }> {
  const json = await getJson(transport, endpointModels(transport.base), signal);
  const data = isObject(json) ? json["data"] : undefined;
  if (!isObject(json) || !Array.isArray(data)) throw new EndpointNotCompatibleError(200, "The endpoint's /models is not an OpenAI model list.");
  const models: string[] = [];
  let owner: string | undefined;
  for (const model of data) {
    if (isObject(model) && typeof model["id"] === "string") {
      models.push(model["id"]);
      owner ??= typeof model["owned_by"] === "string" ? model["owned_by"] : undefined;
    }
  }
  return { models, owner, raw: json };
}

/**
 * What a model takes in, as /models says it (`architecture.input_modalities`, e.g. `["text", "image"]`); undefined where the
 * listing does not say, so the probe decides.
 */
function inputModalitiesOf(listing: Json | undefined, model: string): string[] | undefined {
  const data = listing?.["data"];
  for (const entry of Array.isArray(data) ? data : []) {
    if (!isObject(entry) || entry["id"] !== model) continue;
    const architecture = entry["architecture"];
    const modalities = isObject(architecture) ? architecture["input_modalities"] : undefined;
    return Array.isArray(modalities) ? modalities.filter((m): m is string => typeof m === "string").map((m) => m.toLowerCase()) : undefined;
  }
  return undefined;
}

const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);

async function getJson(transport: EndpointTransport, url: URL, signal: AbortSignal | undefined, body?: unknown): Promise<unknown> {
  const { response, text } = await transport.request(url, () => ({
    method: body === undefined ? "GET" : "POST",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) } as Record<string, string>,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), signal);
  if (!response.ok) throw toEndpointError(response, text, transport.endpoint.key !== undefined);
  try {
    return JSON.parse(text);
  } catch {
    throw new EndpointNotCompatibleError(response.status, "The endpoint's answer is not JSON.");
  }
}

async function versionOf(transport: EndpointTransport, signal: AbortSignal | undefined): Promise<string | null> {
  try {
    const json = await getJson(transport, endpointRoot(transport.base, "version"), signal);
    return isObject(json) && typeof json["version"] === "string" ? json["version"] : null;
  } catch (e) {
    if (e instanceof FadenstackError) return null;
    throw e;
  }
}

const int32 = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= 2_147_483_647 ? v : null);

/** The running context length and the model's maximum, where the server says. */
async function contextOf(transport: EndpointTransport, model: string, server: EndpointServer, listing: Json | undefined, signal: AbortSignal | undefined):
  Promise<{ running: number | null; maximum: number | null }> {
  const none = { running: null, maximum: null };
  try {
    switch (server) {
      case EndpointServer.Ollama: {
        const show = await getJson(transport, endpointRoot(transport.base, "api/show"), signal, { model });
        if (!isObject(show)) return none;
        let maximum: number | null = null;
        const info = show["model_info"];
        if (isObject(info)) {
          for (const [name, value] of Object.entries(info)) {
            if (name.endsWith(".context_length") && int32(value) !== null) maximum = int32(value);
          }
        }
        let running: number | null = null;
        const parameters = show["parameters"];
        if (typeof parameters === "string") {
          for (const line of parameters.split("\n")) {
            const parts = line.split(/[ \t]+/).filter((p) => p !== "");
            if (parts.length === 2 && parts[0] === "num_ctx" && /^[+-]?\d+$/.test(parts[1]!)) running = Number.parseInt(parts[1]!, 10);
          }
        }
        // No num_ctx in the model: the server's own default (OLLAMA_CONTEXT_LENGTH) applies, which only /api/ps of the loaded model shows.
        running ??= await ollamaRunning(transport, model, signal);
        return { running, maximum };
      }
      case EndpointServer.Vllm:
      case EndpointServer.Sglang: {
        if (!listing) return none;
        const data = listing["data"];
        for (const entry of Array.isArray(data) ? data : []) {
          if (isObject(entry) && entry["id"] === model && int32(entry["max_model_len"]) !== null) {
            const n = int32(entry["max_model_len"]);
            return { running: n, maximum: n }; // the server runs with it
          }
        }
        return none;
      }
      case EndpointServer.LMStudio: {
        const escaped = encodeURIComponent(model).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        const info = await getJson(transport, endpointRoot(transport.base, `api/v0/models/${escaped}`), signal);
        const read = (name: string): number | null => (isObject(info) ? int32(info[name]) : null);
        return { running: read("loaded_context_length"), maximum: read("max_context_length") };
      }
      default:
        return none;
    }
  } catch (e) {
    if (e instanceof FadenstackError) return none;
    throw e;
  }
}

/** The length Ollama runs the loaded model with (`/api/ps`, after the chat probe loaded it); null when it does not say. */
async function ollamaRunning(transport: EndpointTransport, model: string, signal: AbortSignal | undefined): Promise<number | null> {
  try {
    const ps = await getJson(transport, endpointRoot(transport.base, "api/ps"), signal);
    const models = isObject(ps) ? ps["models"] : undefined;
    const same = (a: unknown) => typeof a === "string" && (a === model || a === `${model}:latest`);
    for (const entry of Array.isArray(models) ? models : []) {
      if (isObject(entry) && (same(entry["name"]) || same(entry["model"])) && int32(entry["context_length"]) !== null) return int32(entry["context_length"]);
    }
    return null;
  } catch (e) {
    if (e instanceof FadenstackError) return null;
    throw e;
  }
}

/** The server by the endpoint's host, for the clouds whose host says it. */
export function byHost(baseUrl: string | URL): EndpointServer | undefined {
  const host = new URL(baseUrl).hostname.toLowerCase();
  const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (is("api.openai.com")) return EndpointServer.OpenAI;
  if (is("openai.azure.com") || is("cognitiveservices.azure.com") || is("services.ai.azure.com")) return EndpointServer.AzureOpenAI;
  if (is("api.anthropic.com")) return EndpointServer.Anthropic;
  if (is("api.x.ai")) return EndpointServer.XAi;
  if (is("generativelanguage.googleapis.com")) return EndpointServer.Google;
  if (is("api.mistral.ai")) return EndpointServer.Mistral;
  if (is("openrouter.ai")) return EndpointServer.OpenRouter;
  return undefined;
}

function byDialect(dialect: EndpointDialect): EndpointServer {
  switch (dialect.name) {
    case "openai": return EndpointServer.OpenAI;
    case "azure-openai": return EndpointServer.AzureOpenAI;
    case "ollama": return EndpointServer.Ollama;
    case "lm-studio": return EndpointServer.LMStudio;
    case "vllm": return EndpointServer.Vllm;
    case "sglang": return EndpointServer.Sglang;
    case "llama.cpp": return EndpointServer.LlamaCpp;
    case "litellm": return EndpointServer.LiteLlm;
    case "openrouter": return EndpointServer.OpenRouter;
    case "mistral": return EndpointServer.Mistral;
    default: return EndpointServer.Unknown;
  }
}

/** The server by `/models`' `owned_by`, where it says one. */
function recognise(owner: string | undefined, fallback: EndpointServer): EndpointServer {
  switch (owner?.toLowerCase()) {
    case "vllm": return EndpointServer.Vllm;
    case "sglang": return EndpointServer.Sglang;
    case "llamacpp": case "llama.cpp": return EndpointServer.LlamaCpp;
    default: return fallback;
  }
}
