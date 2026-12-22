import {
  DEFAULT_PROVENANCE_POLICY,
  EndpointServer,
  SDK_VERSION,
  type ChatStreamer,
  type EndpointMarking,
  type PlacementReport,
  type ProvenancePolicy,
  type ReceiptNote,
} from "@fadenstack/client";
import {
  PolicyAccess,
  StageOrder,
  outputEditKind,
  toolServiceKey,
  type AnswerCopy,
  type AnswerCopyHost,
  type AnswerCopyMarker,
  type FadenstackModule,
  type MarkedCopy,
  type ToolCallContext,
  type ToolOutput,
  type ToolServiceCall,
  type ToolStage,
} from "@fadenstack/agents";

import { ServerBackend } from "./backend.js";
import { LocalProvenanceBackend, type LocalProvenanceOptions } from "./localBackend.js";
import { isCode, isLabel, lengthClass, tokensOf } from "./content.js";
import { HtmlAttributeMarker } from "./markers/htmlAttribute.js";
import { HttpHeaderMarker } from "./markers/httpHeader.js";
import { ImageProvenanceGuard } from "./markers/imageGuard.js";
import { KeyValueMarker } from "./markers/keyValue.js";
import { MarkdownFrontMatterMarker } from "./markers/markdownFrontMatter.js";
import { ServerSignedMarker } from "./markers/serverSigned.js";
import { SidecarMarker } from "./markers/sidecar.js";
import { VisibleLabelMarker } from "./markers/visibleLabel.js";
import { WatermarkStatus } from "./markers/watermarkStatus.js";
import {
  ProvenanceEntryTypes, ProvenanceRefusedError, ProvenanceUnmarkedError, markingSwitchedOff, placeContent, type Insert, type PipelineSettings,
} from "./pipeline.js";
import { IndexedDbKeptPolicies, MemoryKeptPolicies, policyServerKey, type KeptPolicies } from "./keptPolicies.js";
import { tightenPolicy } from "./policy.js";
import type { MarkStringsOption } from "./titles.js";
import { Carriers } from "./types.js";
import type {
  ContentMarker,
  EditClassifier,
  EndpointLayer,
  Placement,
  PlacementObserver,
  PlaceRequest,
  ProvenanceBackend,
  RecordEnricher,
  SinkInfo,
} from "./types.js";

/** The module's name, as an agent profile's `required_client_modules` names it. */
export const PROVENANCE_MODULE = "provenance";

/** What a tool gets from the provenance module for its call: `context.services.get(Provenance)`, or `provenanceOf`. */
export interface Provenance {
  /**
   * Places content through the marking pipeline: `insert` is the host's own insert, given the content as the markers
   * prepared it. Returns where it went and which layers held; throws `ProvenanceRefusedError` when the policy refuses.
   */
  place<T>(request: PlaceRequest, insert: Insert<T>): Promise<Placement<Awaited<T>>>;
  /** The marking policy in force: the server's, tightened by the module's options. */
  policy(): Promise<Required<ProvenancePolicy>>;
  /** The receipt of the answer that made this call, if the server sent one. */
  readonly receipt: ReceiptNote | undefined;
}

/** The key of the provenance module's tool service. */
export const Provenance = toolServiceKey<Provenance>(PROVENANCE_MODULE);

/** The call's `Provenance`; throws when the module is not added to the builder. */
export function provenanceOf(context: ToolCallContext): Provenance {
  const provenance = context.services.get(Provenance);
  if (!provenance) throw new Error("The provenance module is not added: builder.use(provenanceModule()).");
  return provenance;
}

export interface ProvenanceOptions {
  /**
   * Markers for your hosts, after the built-in ones; one with a built-in's name replaces it. A label marker given here
   * (`VisibleLabelMarker`) is always used; without one, the built-in label is used while the policy asks for a label.
   */
  markers?: readonly ContentMarker[];
  /** Decides the edit kind for your domain (`similarityClassifier()`). */
  classifier?: EditClassifier;
  /** Add your own non-personal facts to the records. */
  enrichers?: readonly RecordEnricher[];
  /** See every placement. */
  observers?: readonly PlacementObserver[];
  /**
   * Where policies, signatures and reports go; by default the agent's server, or the device for an agent without one (a
   * standalone agent: LocalProvenanceBackend, sdk/51 F10).
   */
  backend?: ProvenanceBackend;
  /**
   * How the device's own backend works for an agent without a server: the time-stamp authority, or none; the log's size. The
   * machine policy may switch time-stamping off (F09). .NET: UseLocalBackend.
   */
  localBackend?: LocalProvenanceOptions;
  /** Local policy: it can only tighten the server's (refuse, a lower threshold, fewer exempt kinds, a label). */
  policy?: ProvenancePolicy;
  /**
   * Where the last marking rule each server gave is kept, for when it cannot be read: by default the person's own IndexedDB
   * database (`fadenstack-provenance-policy`), or memory where there is none. 0.3.4. .NET: `UseKeptPolicies`.
   * A store given here is the host's: "Remove my data" calls its `clear()` where it has one, and leaves it alone otherwise.
   */
  keptPolicies?: KeptPolicies;
  /**
   * Development: a tool that declares content (`output`) and does not place it through `place()` fails, instead of
   * only being recorded. Off by default. (A marker that throws is recorded, `failed: <error>`, in either mode.)
   */
  development?: boolean;
  /** Counts a text's tokens for the short-text threshold; four characters a token without one. */
  tokenizer?: (text: string) => number;
  /** The texts the built-in markers write (the HTML title, the visible label), in the user's language. */
  strings?: MarkStringsOption;
}

/**
 * The markers every placement may use, as both SDKs order them: the server's record (`server-record`), the picture
 * guard (`image-guard`), the watermark status (`watermark-status`), HTML (`html-attribute`), Markdown front matter
 * (`front-matter`), key-value, sidecar, HTTP header. Each applies only where the sink carries what it needs; a
 * placement runs them by layer (metadata, watermark, fingerprint, label), in this order within a layer. The visible
 * label is not among them: it applies while the policy asks for one.
 */
export function builtInMarkers(options: { strings?: MarkStringsOption } = {}): ContentMarker[] {
  return [
    new ServerSignedMarker(),
    new ImageProvenanceGuard(),
    new WatermarkStatus(),
    new HtmlAttributeMarker(options.strings ? { strings: options.strings } : {}),
    new MarkdownFrontMatterMarker(),
    new KeyValueMarker(),
    new SidecarMarker(),
    new HttpHeaderMarker(),
  ];
}

/**
 * The provenance module (`provenance`): marks content an agent's tools place, as made with AI. It keeps each turn's
 * receipts (a chat stage), gives tools `place()` (the `Provenance` tool service), and checks after each tool that
 * declares content (`output`) that it went through `place()` (a tool stage at `StageOrder.provenance`).
 */
export function provenanceModule(options: ProvenanceOptions = {}): FadenstackModule {
  return {
    name: PROVENANCE_MODULE,
    configure(builder) {
      const state = new ModuleState(options);
      builder
        .addChatStage(StageOrder.provenance, (inner) => receiptStage(inner, state.receipts))
        .addToolStage(StageOrder.provenance, checkingStage())
        .addToolService(Provenance, (call) => new CallProvenance(state, call))
        .useAnswerCopyMarker((host) => new CopyMarker(state, host))
        // "Remove my data" deleted the device's signing key with the person's data: the copy kept in memory goes too.
        .addMyDataRemoval(() => state.forget());
    },
  };
}

const POLICY_TTL_MS = 5 * 60_000;
const POLICY_RETRY_MS = 30_000;
const POLICY_TIMEOUT_MS = 10_000;
const REPORT_TIMEOUT_MS = 10_000;
const KEPT_TURNS = 32;

/** One agent's module: its pipeline, policy and receipts. */
class ModuleState {
  readonly receipts = new TurnReceipts();
  readonly settings: PipelineSettings;
  readonly options: ProvenanceOptions;
  lastReportError: unknown;
  #backend: ProvenanceBackend | undefined;
  /** The rule in use; `known` when it is the server's (read now, or kept), not the contract's defaults. */
  #policy: { value: Required<ProvenancePolicy>; until: number; known: boolean } | undefined;
  #loading: Promise<Required<ProvenancePolicy>> | undefined;
  /** The rule could not be read and none was kept for this server: placements say so (`provenance_policy_unread`). */
  #policyUnread = false;
  #kept: { policies: KeptPolicies; person: string } | undefined;
  /** The person the state is for (tenant and user); undefined before the first call. */
  #person: string | undefined;

  constructor(options: ProvenanceOptions) {
    this.options = options;
    const own = options.markers ?? [];
    const builtIns = builtInMarkers(options.strings ? { strings: options.strings } : {})
      .map((m) => own.find((o) => o.name === m.name) ?? m);
    const added = own.filter((m) => !builtIns.includes(m));
    this.settings = {
      markers: [...builtIns, ...added],
      policyLabels: [new VisibleLabelMarker(options.strings ? { strings: options.strings } : {})],
      classifier: options.classifier,
      enrichers: options.enrichers ?? [],
      observers: options.observers ?? [],
      tokenizer: options.tokenizer,
      development: options.development ?? false,
    };
  }

  /**
   * After "Remove my data": the device backend the module made is dropped with its signer and the key it holds, so nothing is signed
   * with a removed key. The next record reads the device's key again, or makes a new one where the removal took it. A host's own
   * backend (`options.backend`) stays the host's. The rule in use goes too, and the kept rules: the module's went with the person's
   * databases; a host's own store is cleared where it can be (`KeptPolicies.clear`), else it stays the host's.
   */
  async forget(): Promise<void> {
    this.#dropPerson();
    if (this.options.keptPolicies) await this.options.keptPolicies.clear?.();
  }

  /** What belongs to the person signed in: the rule in use, the backend the module made, the kept rules' store. */
  #dropPerson(): void {
    if (!this.options.backend) this.#backend = undefined;
    this.#policy = undefined;
    this.#policyUnread = false;
    this.#kept?.policies.close?.();
    this.#kept = undefined;
  }

  /** Another person signed in (the profile's principal changed): nothing of the last one's is used for them. */
  #settlePerson(call: ToolServiceCall): void {
    const principal = call.agent.profile.principal;
    const person = principal ? `${principal.tenantId}\n${principal.userId}` : "";
    if (this.#person !== undefined && this.#person !== person) this.#dropPerson();
    this.#person = person;
  }

  /** The rule could not be read, and none was kept for this server: the contract's defaults apply, with the signed record required. */
  get policyUnread(): boolean {
    return this.#policyUnread;
  }

  /** The kept rules of the person signed in: a database of their own. */
  #keptPolicies(call: ToolServiceCall): KeptPolicies {
    if (this.options.keptPolicies) return this.options.keptPolicies;
    const principal = call.agent.profile.principal;
    const person = principal ? `${principal.tenantId}\n${principal.userId}` : "";
    if (this.#kept?.person !== person) {
      this.#kept?.policies.close?.();
      const factory = globalThis.indexedDB;
      this.#kept = { policies: factory ? new IndexedDbKeptPolicies(factory, principal) : new MemoryKeptPolicies(), person };
    }
    return this.#kept.policies;
  }

  backend(call: ToolServiceCall): ProvenanceBackend {
    this.#settlePerson(call);
    return (this.#backend ??= this.options.backend ?? (call.agent.connection === "standalone" ? this.#local(call) : new ServerBackend(call.agent.client, (run) => call.agent.route?.(run) ?? run())));
  }

  #local(call: ToolServiceCall): LocalProvenanceBackend {
    const agent = call.agent;
    return new LocalProvenanceBackend(this.options.localBackend, {
      system: () => ({ name: agent.app?.name || "Fadenstack SDK", version: agent.app?.version || SDK_VERSION }),
      timestamping: () => agent.machinePolicy.timestamping,
      principal: () => agent.profile.principal,
    });
  }

  policy(call: ToolServiceCall): Promise<Required<ProvenancePolicy>> {
    this.#settlePerson(call);
    if (this.#policy && Date.now() < this.#policy.until) return Promise.resolve(this.#policy.value);
    this.#loading ??= this.#load(call).finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  async #load(call: ToolServiceCall): Promise<Required<ProvenancePolicy>> {
    const backend = this.backend(call);
    // Kept per server (the agent's server and agent); an agent without a server reads its rule on the device.
    const server = call.agent.connection === "standalone" || this.options.backend ? undefined : policyServerKey(call.agent.serverClient);
    const defaults = () => tightenPolicy(
      { ...DEFAULT_PROVENANCE_POLICY, exempt_edit_kinds: [...DEFAULT_PROVENANCE_POLICY.exempt_edit_kinds] }, this.options.policy, warnOnce);
    try {
      const read = await backend.policy(AbortSignal.timeout(POLICY_TIMEOUT_MS));
      const value = tightenPolicy(read, this.options.policy, warnOnce);
      this.#policy = { value, until: Date.now() + POLICY_TTL_MS, known: true };
      this.#policyUnread = false;
      if (server) {
        try {
          await this.#keptPolicies(call).keep(server, read);
        } catch {
          // not kept: the rule in use is still the one read
        }
      }
      return value;
    } catch (error) {
      // Marking switched off on the server the person signed in to: no rule to keep to; placements go without the mark and say so.
      if (markingSwitchedOff(backend, error)) {
        this.#policy = { value: defaults(), until: Date.now() + POLICY_RETRY_MS, known: false };
        this.#policyUnread = false;
        return this.#policy.value;
      }
      // The rule could not be read (any other fault, a 404 too): the last one this server gave, read in this run or kept from an
      // earlier one, never the defaults in silence. Without one the defaults apply, the signed record stays required, and
      // placements tell the app (056).
      let known = this.#policy?.known ? this.#policy.value : undefined;
      if (!known && server) {
        try {
          const kept = await this.#keptPolicies(call).read(server);
          if (kept) known = tightenPolicy(kept, this.options.policy, warnOnce);
        } catch {
          // nothing kept can be read: as if none was kept
        }
      }
      this.#policyUnread = known === undefined;
      this.#policy = { value: known ?? defaults(), until: Date.now() + POLICY_RETRY_MS, known: known !== undefined };
      return this.#policy.value;
    }
  }
}

/**
 * The receipts of recent turns, per tool call by the answer that made the call: a call from an answer without a
 * receipt (tool calls only) gets none, never an earlier answer's.
 */
class TurnReceipts {
  readonly #turns = new Map<string, Map<string, ReceiptNote | undefined>>();

  keep(turnId: string, notes: readonly ReceiptNote[], callIds: readonly string[]): void {
    let turn = this.#turns.get(turnId);
    if (!turn) {
      turn = new Map();
      this.#turns.set(turnId, turn);
      while (this.#turns.size > KEPT_TURNS) this.#turns.delete(this.#turns.keys().next().value!);
    }
    const answer = [...notes].reverse().find((n) => n.status === "signed") ?? notes[notes.length - 1];
    for (const id of callIds) turn.set(id, answer);
  }

  forCall(turnId: string, callId: string): ReceiptNote | undefined {
    return this.#turns.get(turnId)?.get(callId);
  }

  readonly #answers = new Map<string, ReceiptNote | undefined>();

  /** The receipt of the turn's latest model call (an answer with no receipt leaves none), for what is copied out of the answer. */
  keepAnswer(turnId: string, notes: readonly ReceiptNote[]): void {
    this.#answers.delete(turnId);
    this.#answers.set(turnId, [...notes].reverse().find((n) => n.status === "signed") ?? notes[notes.length - 1]);
    while (this.#answers.size > KEPT_TURNS) this.#answers.delete(this.#answers.keys().next().value!);
  }

  answerOf(turnId: string): ReceiptNote | undefined {
    return this.#answers.get(turnId);
  }

  readonly #markings = new Map<string, EndpointMarking>();

  /** A person's own endpoint said what it did about its watermark for the turn's latest model call (F10). */
  keepMarking(turnId: string, marking: EndpointMarking): void {
    this.#markings.delete(turnId);
    this.#markings.set(turnId, marking);
    while (this.#markings.size > KEPT_TURNS) this.#markings.delete(this.#markings.keys().next().value!);
  }

  latestMarking(turnId: string): EndpointMarking | undefined {
    return this.#markings.get(turnId);
  }
}

/** Keeps the receipts a model call's answer ends with, with the tool calls the answer made. */
function receiptStage(inner: ChatStreamer, receipts: TurnReceipts): ChatStreamer {
  return {
    async *stream(messages, options) {
      const notes: ReceiptNote[] = [];
      const calls: string[] = [];
      try {
        for await (const update of inner.stream(messages, options)) {
          if (update.type === "receipt") notes.push(update.receipt);
          else if (update.type === "endpoint_marking" && options?.turnId) receipts.keepMarking(options.turnId, update.marking);
          else if (update.type === "tool_calls") calls.push(...update.calls.map((c) => c.id));
          yield update;
        }
      } finally {
        if (options?.turnId && calls.length) receipts.keep(options.turnId, notes, calls);
        if (options?.turnId) receipts.keepAnswer(options.turnId, notes);
      }
    },
  };
}

/**
 * After a tool that declares content for people ran: did the content go through `place()`? A call its declaration
 * says writes no content (`edit` returned `null`) is not checked.
 */
function checkingStage(): ToolStage {
  return {
    async invoke(invocation, next) {
      const result = await next(invocation);
      const output = invocation.tool.output;
      if (!output || outputEditKind(output, invocation.arguments as Record<string, unknown>) === null) return result;
      const value = invocation.arguments[output.argument];
      const empty = value === undefined || value === null || (typeof value === "string" && value.trim() === "")
        || (Array.isArray(value) && value.length === 0);
      if (empty) return result;
      const provenance = invocation.context.services.get(Provenance);
      if (provenance instanceof CallProvenance && provenance.placements === 0) await provenance.unmarked(output, invocation.arguments);
      return result;
    },
  };
}

/** One call's `Provenance`. */
class CallProvenance implements Provenance {
  placements = 0;
  readonly #state: ModuleState;
  readonly #call: ToolServiceCall;
  readonly #ofAnswer: boolean;

  /** `ofAnswer`: a copy out of the chat, not a tool call: the receipt is the one of the turn's answer. */
  constructor(state: ModuleState, call: ToolServiceCall, ofAnswer = false) {
    this.#state = state;
    this.#call = call;
    this.#ofAnswer = ofAnswer;
  }

  get receipt(): ReceiptNote | undefined {
    return this.#ofAnswer ? this.#state.receipts.answerOf(this.#call.turnId) : this.#state.receipts.forCall(this.#call.turnId, this.#call.callId);
  }

  policy(): Promise<Required<ProvenancePolicy>> {
    return this.#state.policy(this.#call);
  }

  async place<T>(request: PlaceRequest, insert: Insert<T>): Promise<Placement<Awaited<T>>> {
    this.placements += 1;
    const call = this.#call;
    const output = call.tool.output;
    const receipt = this.receipt;
    const connection = call.agent.endpointWatermark;
    const endpoint: EndpointLayer | undefined = connection
      ? { connection, answer: this.#state.receipts.latestMarking(call.turnId), server: serverName(call.agent.endpointServer) } : undefined;
    const model = call.agent.profile.model;
    const backend = this.#state.backend(call);
    return placeContent<Awaited<T>>(this.#state.settings, request, insert as Insert<Awaited<T>>, {
      tool: call.tool.name,
      callId: call.callId,
      ...(output ? { argument: output.argument, declaredEditKind: outputEditKind(output, call.arguments) } : {}),
      ...(receipt ? { receipt } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(model ? { model } : {}),
      signal: call.signal,
      policy: () => this.policy(),
      policyUnread: () => this.#state.policyUnread,
      backend,
      ownAi: call.agent.connection === "standalone" && backend instanceof LocalProvenanceBackend,
      record: (type, data) => call.record(type, data),
      notice: (notice) => call.notice(notice),
      reportFailed: (error) => {
        this.#state.lastReportError = error;
      },
    });
  }

  /**
   * Records declared content that did not go through `place()` and reports it without a record (`sink_kind`
   * `unmarked`, no layers); in development, fails. Content exempt from marking (the policy's internal switch, an exempt
   * edit kind, code, a label) is left alone.
   */
  async unmarked(output: ToolOutput, args: Readonly<Record<string, unknown>>): Promise<void> {
    const policy = await this.policy();
    const editKind = outputEditKind(output, args as Record<string, unknown>);
    if (editKind === null) return; // the declaration says this call writes no content
    const value = args[output.argument];
    const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
    if (policy.internal_technical || policy.exempt_edit_kinds.includes(editKind) || isCode(output.mediaType)
      || (typeof value === "string" && isLabel(value, output.mediaType))) return;
    const report: PlacementReport = {
      tool: this.#call.tool.name, sink_kind: "unmarked", media_type: output.mediaType, edit_kind: editKind,
      length_class: lengthClass(text, tokensOf(text, this.#state.options.tokenizer), policy), layers: [],
    };
    let reported = true;
    try {
      await this.#state.backend(this.#call).reportPlacement(report, AbortSignal.timeout(REPORT_TIMEOUT_MS));
    } catch (error) {
      reported = false;
      this.#state.lastReportError = error;
    }
    await this.#call.record(ProvenanceEntryTypes.unmarked, {
      call_id: this.#call.callId, tool: this.#call.tool.name, argument: output.argument, media_type: output.mediaType,
      edit_kind: editKind, length_class: report.length_class, reported,
    });
    if (this.#state.settings.development) {
      throw new ProvenanceUnmarkedError(`'${this.#call.tool.name}' declares content for people in '${output.argument}' and did not `
        + "place it through place(), so it is not marked. Place it with provenanceOf(context).place(...) in the tool.");
    }
  }
}

/** The sink a copy out of the chat goes to (`clipboard`, carrying the HTML attribute only), and a saved export (`file`, front matter). */
const CLIPBOARD = "clipboard";
const FILE = "file";

/**
 * Marks what the person copies out of a chat (`agent.markCopy`), through the same pipeline a tool places content with
 * (`placeContent`): one placement per copy, outside a tool call, with the tool named `copy` in the report and in the
 * transcript's `provenance.placed` entry (never the content). The sink is `clipboard`, which keeps `html-attribute` only:
 * the HTML gets its mark, the plain text stays as it is. Without HTML the copy is Markdown text with no carrier: the record
 * is signed and reported, and the text is the person's. Code and what the policy exempts are recorded as exempt and copied
 * as they are. With the policy `refuse`, a copy that cannot get a layer it needs comes back `refused`. A saved export
 * (`file`) goes to the sink `file`, which carries `front-matter`. ASVS 5.0 V16 (security logging): the report and the
 * transcript hold names, ids and outcomes, never what was copied. .NET: `AnswerCopyMarker`.
 */
class CopyMarker implements AnswerCopyMarker {
  readonly #state: ModuleState;
  readonly #host: AnswerCopyHost;

  constructor(state: ModuleState, host: AnswerCopyHost) {
    this.#state = state;
    this.#host = host;
  }

  async mark(copy: AnswerCopy, signal: AbortSignal = new AbortController().signal): Promise<MarkedCopy> {
    const provenance = new CallProvenance(this.#state, this.#host.call(copy, signal), true);
    const html = !copy.file && copy.html !== undefined && copy.html !== "";
    // A file of another type than Markdown (a table as CSV) cannot carry the mark: it goes as it is, with its signed record.
    const plainFile = copy.file === true && copy.mediaType !== undefined && copy.mediaType !== "text/markdown";
    let landed: string | undefined;
    const sink: SinkInfo = plainFile
      ? { kind: FILE, carries: [], container: false, readBack: () => landed }
      : copy.file
      ? { kind: FILE, carries: [Carriers.frontMatter], container: true, readBack: () => landed }
      : { kind: CLIPBOARD, carries: [Carriers.htmlAttribute], container: html, readBack: () => landed };
    const mediaType = plainFile ? copy.mediaType! : copy.code ? "text/x-code" : html ? "text/html" : "text/markdown";
    let placement: Placement<string>;
    try {
      placement = await provenance.place({ content: html ? copy.html! : copy.text, mediaType, sink, editKind: "generated" }, (marked) => {
        landed = marked.content as string;
        return landed;
      });
    } catch (error) {
      if (error instanceof ProvenanceRefusedError) return { text: copy.text, marked: false, refused: true };
      throw error;
    }
    const marks = !placement.exempt && placement.signed && placement.result !== (html ? copy.html : copy.text);
    const exempt = placement.exempt ? { exemptBecause: placement.exemptBecause! } : {};
    const recordId = placement.recordId ? { recordId: placement.recordId } : {};
    const off = placement.markingOff ? { markingOff: true } : placement.unsigned ? { unsigned: true } : {};
    if (plainFile) return { text: copy.text, marked: false, ...recordId, ...exempt, ...off };
    if (copy.file) return { text: marks ? placement.result : copy.text, marked: marks, ...recordId, ...exempt, ...off };
    return {
      text: copy.text, ...(html ? { html: marks ? placement.result : copy.html! } : {}), marked: marks && html, ...recordId, ...exempt, ...off,
    };
  }
}

/** The kind of server behind a standalone agent's endpoint, lower case, for the layer's method (ndpoint-ollama). */
function serverName(server: string | undefined): string {
  return !server || server === EndpointServer.Unknown ? "unknown" : server.toLowerCase();
}

const warned = new Set<string>();

/** Local policy options that would loosen the server's are ignored, and said so once. */
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`The provenance module ignores a local policy option that would loosen the server's: ${message}`);
}
