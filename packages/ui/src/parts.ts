import { ApprovalDecision, cleanReason, type ApprovalRequest } from "@fadenstack/agents";
import type { GovernanceNotice, ToolClass } from "@fadenstack/client";

import type { BypassPart, GrantPart } from "./grantCards.js";
import type { PendingApproval } from "./approvalBroker.js";
import { formatDuration, preview } from "./format.js";
import { MarkdownDocument } from "./markdown/document.js";
import type { MarkdownBlock } from "./markdown/model.js";
import { tableToTsv, tablesIn, toHtml } from "./markdown/serialize.js";
import { csvFileName, tableToCsv } from "./csv.js";
import type { FileToSave, SaveFile } from "./files.js";
import { Observable } from "./observable.js";
import { writeClipboard, type Clipboard } from "./services.js";
import { sourceRow, type SourceRow } from "./sources.js";
import type { UiStrings } from "./strings.js";

/**
 * What every part can reach: the texts, the clipboard, the locale, the preview length. The chat's parts share one,
 * so when the user picks another language, `strings` changes for all of them at once.
 */
export interface PartContext {
  strings: UiStrings;
  clipboard: Clipboard;
  locale: string | undefined;
  previewLength: number;
  now: () => Date;
  /** The person turned on the notice for an answer without an AI mark (`faden.unmarked`); off when absent. */
  showUnmarked?: boolean;
  /** Saves a file (a table as CSV); the host's, else the browser's download. */
  saveFile?: SaveFile;
  /**
   * Saves a file through the agent's marking (`agent.markCopy` with `file` and its `mediaType`): the file goes as it is, once its
   * signed record is made; `refused` when it cannot be, or the marking failed (nothing is saved). The chat sets it; without it a
   * part saves through `saveFile` as it is. 0.3.4.
   */
  saveMarkedFile?(file: FileToSave, turn: string | undefined): Promise<SaveResult>;
  /**
   * Copies through the agent's marking (`agent.markCopy`): the HTML gets its mark where the agent has the provenance module, the
   * text stays as it is; a copy the policy refuses is not made. The chat sets it; without it a part writes to `clipboard` as it is.
   */
  copyContent?(content: CopyContent): Promise<CopyResult>;
}

/** What is copied: text, and the same as HTML; `code` marks a code block (exempt from marking); `turn` is the answer's turn. */
export interface CopyContent {
  text: string;
  html?: string;
  code?: boolean;
  turn?: string;
}

/**
 * How a copy ended: on the clipboard; on the clipboard without its AI mark, because the organisation's server adds none
 * (`unmarked`, 0.3.4: the panel says so) or because the own AI's device could not sign it (`unsigned`, 0.3.4: the panel says so);
 * refused (it could not get its AI mark: nothing copied); or the clipboard failed.
 */
export type CopyResult = "copied" | "unmarked" | "unsigned" | "refused" | "failed";

/**
 * How a saved file ended: handed to the host; handed to the host without its record, because the organisation's server adds
 * no AI marks (`unmarked`) or the own AI's device could not sign it (`unsigned`); refused (its signed record could not be made:
 * nothing saved); or the host failed. 0.3.4.
 */
export type SaveResult = "saved" | "unmarked" | "unsigned" | "refused" | "failed";

/**
 * One piece of an answer, in the order it happened: text, a tool call, an approval, a notice, citations. Skins
 * pick a view by `kind`. Features and modules add their own through the primitives (card, table, progress,
 * diff), so a feature needs no view of its own.
 */
export abstract class ResponsePart extends Observable {
  abstract readonly kind: string;
  /** A stable key for the skin's list. */
  readonly key: string = `p${++partCounter}`;

  /** @internal The language changed: the part's texts read the new one, its views draw them again. */
  retext(): void {
    this.notify();
  }
}

let partCounter = 0;

/** Answer text as Markdown blocks, growing while it streams. */
export class MarkdownPart extends ResponsePart {
  readonly kind = "markdown";
  readonly document: MarkdownDocument;
  #streaming: boolean;
  readonly #context: PartContext;
  readonly #turn: (() => string | undefined) | undefined;

  /** `turn`: the id of the turn the text is in, for the record of a copy (the receipt of its answer). */
  constructor(context: PartContext, text?: string, streaming = false, turn?: () => string | undefined) {
    super();
    this.#context = context;
    this.#turn = turn;
    this.document = new MarkdownDocument(text);
    this.#streaming = streaming;
  }

  get blocks(): readonly MarkdownBlock[] {
    return this.document.blocks;
  }

  get text(): string {
    return this.document.text;
  }

  get isStreaming(): boolean {
    return this.#streaming;
  }

  /** @internal */
  setStreaming(streaming: boolean): void {
    if (this.#streaming === streaming) return;
    this.#streaming = streaming;
    this.notify();
  }

  /** @internal */
  append(text: string): void {
    if (this.document.append(text)) this.notify();
  }

  /** Copies a code block as it is: code is exempt from marking, and the agent records the copy as exempt. */
  copyCode(code: string): Promise<CopyResult> {
    return this.#copy({ text: code, code: true });
  }

  /** Copies a table: tab-separated for spreadsheets, and as an HTML table (marked as AI-generated where the agent marks) for mail and documents. */
  copyTable(table: Extract<MarkdownBlock, { kind: "table" }>): Promise<CopyResult> {
    return this.#copy({ text: tableToTsv(table), html: toHtml([table]) });
  }

  async #copy(content: CopyContent): Promise<CopyResult> {
    const copy = this.#context.copyContent;
    try {
      if (copy) return await copy.call(this.#context, { ...content, ...(this.#turn?.() ? { turn: this.#turn() } : {}) } as CopyContent);
      await writeClipboard(this.#context.clipboard, content.html ? { text: content.text, html: content.html } : { text: content.text });
      return "copied";
    } catch {
      return "failed";
    }
  }

  /**
   * Saves a table as a CSV file (RFC 4180, UTF-8 with a byte order mark) through the host's `saveFile`: `table.csv`, or
   * `table-2.csv` for the second table of this text.
   */
  async downloadTableCsv(table: Extract<MarkdownBlock, { kind: "table" }>): Promise<SaveResult> {
    const save = this.#context.saveFile;
    if (!save) return "failed";
    const position = tablesIn(this.document.blocks).indexOf(table) + 1;
    const file: FileToSave = { name: csvFileName(position), type: "text/csv", content: tableToCsv(table) };
    try {
      // Through the agent's marking where the chat has an agent: the CSV stays as it is, and is saved only with its signed record.
      const marked = this.#context.saveMarkedFile;
      if (marked) return await marked.call(this.#context, file, this.#turn?.());
      await save(file);
      return "saved";
    } catch {
      // a host that fails to save must not break the chat
      return "failed";
    }
  }
}

/** The model's reasoning: collapsed, "Thinking..." while it streams, then "Thought for 4 s". */
export class ReasoningPart extends ResponsePart {
  readonly kind = "reasoning";
  readonly #context: PartContext;
  readonly #started: Date;
  #text = "";
  #streaming = true;
  #expanded = false;
  #seconds: number | undefined;

  constructor(context: PartContext, started: Date) {
    super();
    this.#context = context;
    this.#started = started;
  }

  get title(): string {
    return this.#seconds === undefined ? this.#context.strings.thinking : this.#context.strings.thoughtFor(this.#seconds);
  }

  get isStreaming(): boolean {
    return this.#streaming;
  }

  get isExpanded(): boolean {
    return this.#expanded;
  }

  /** The text, once expanded. */
  get text(): string {
    return this.#expanded ? this.#text : "";
  }

  toggle(): void {
    this.#expanded = !this.#expanded;
    this.notify();
  }

  /** @internal */
  append(text: string): void {
    this.#text += text;
    if (this.#expanded) this.notify();
  }

  /** @internal */
  complete(now: Date): void {
    if (!this.#streaming) return;
    this.#streaming = false;
    this.#seconds = Math.max(1, Math.round((now.getTime() - this.#started.getTime()) / 1000));
    this.notify();
  }
}

export type ToolCallState = "running" | "waiting_for_approval" | "succeeded" | "failed" | "denied" | "cancelled";

/** One tool call: a line ("Ran read_page"), expandable to its input and output. */
export class ToolCallPart extends ResponsePart {
  readonly kind = "tool";
  readonly callId: string;
  readonly name: string;
  /** `host`, `mcp` or `gateway`. */
  readonly source: string;
  readonly toolClass: ToolClass;
  readonly #context: PartContext;
  readonly #arguments: Readonly<Record<string, unknown>> | undefined;
  #state: ToolCallState = "running";
  #durationMs: number | undefined;
  #result: string | undefined;
  #expanded = false;
  #approval: ApprovalPart | undefined;
  #unwatchApproval: (() => void) | undefined;

  constructor(context: PartContext, callId: string, name: string, source: string, toolClass: ToolClass,
    args: Readonly<Record<string, unknown>> | undefined) {
    super();
    this.#context = context;
    this.callId = callId;
    this.name = name;
    this.source = source;
    this.toolClass = toolClass;
    this.#arguments = args;
  }

  get state(): ToolCallState {
    return this.#state;
  }

  get isRunning(): boolean {
    return this.#state === "running" || this.#state === "waiting_for_approval";
  }

  get classLabel(): string {
    return this.#context.strings.toolClass[this.toolClass];
  }

  /** What the line says: "Running read_page", "Ran read_page", "read_page was not run". */
  get title(): string {
    const s = this.#context.strings;
    switch (this.#state) {
      case "running":
        return s.toolRunning(this.name);
      case "waiting_for_approval":
        return s.toolWaiting(this.name);
      case "succeeded":
        return s.toolRan(this.name);
      case "failed":
        return s.toolFailed(this.name);
      case "denied":
        return s.toolDenied(this.name);
      default:
        return s.toolStopped(this.name);
    }
  }

  get durationText(): string {
    return this.#durationMs === undefined ? "" : formatDuration(this.#durationMs, this.#context.locale);
  }

  get isExpanded(): boolean {
    return this.#expanded;
  }

  get hasDetails(): boolean {
    return this.#hasArguments || !!this.#result || !!this.#cardArguments?.argumentsText || this.dangerLabel !== ""
      || this.sourceLine !== "" || this.whyAsked !== "" || this.target !== "" || this.declinedReasonText !== "";
  }

  /**
   * The approval card asked for this call, if any (0.3.7). Once answered, the card folds into this line
   * (`ApprovalPart.isFolded`): the line says the decision, and opened it shows what the card said. .NET: `Approval`.
   */
  get approval(): ApprovalPart | undefined {
    return this.#approval;
  }

  /** The folded card's answer, in its words ("Allowed", "Allowed for this chat", "Denied", "No answer"); "" otherwise. .NET: `Decision`. */
  get decision(): string {
    return this.#folded?.stateText ?? "";
  }

  get hasDecision(): boolean {
    return this.decision !== "";
  }

  /** The answer kept the call from running (denied, no answer in time, stopped): a skin shows it as a warning. .NET: `IsDecisionRefused`. */
  get isDecisionRefused(): boolean {
    const state = this.#folded?.state;
    return state === "denied" || state === "expired";
  }

  /**
   * The folded card's badge words for a destructive or unclassified call (`ApprovalPart.isDangerous`), for the opened line; ""
   * otherwise. 0.3.7.
   */
  get dangerLabel(): string {
    const card = this.#folded;
    return card?.isDangerous ? card.classLabel : "";
  }

  /** "From Files, an MCP server on this computer" of a folded card, for the opened line; "" otherwise. 0.3.7. */
  get sourceLine(): string {
    return this.#folded?.sourceLine ?? "";
  }

  /** Why the folded card asked (`ApprovalPart.reason`), for the opened line; "" otherwise. .NET: `WhyAsked`. */
  get whyAsked(): string {
    return this.#folded?.reason ?? "";
  }

  /** What the call acted on, as the folded card said it (`ApprovalPart.target`); "" otherwise. .NET: `Target`. */
  get target(): string {
    return this.#folded?.target ?? "";
  }

  /** "Your reason: ..." of a declined, folded card; "" otherwise. .NET: `DeclinedReasonText`. */
  get declinedReasonText(): string {
    return this.#folded?.declinedReasonText ?? "";
  }

  /** What a screen reader says for the line: its title, then the decision when a card folded into it. .NET: `AccessibleName`. */
  get accessibleName(): string {
    return this.hasDecision ? `${this.title}, ${this.decision}` : this.title;
  }

  /** @internal The call's approval card. The line watches it, so it says the answer as soon as the card has one. */
  setApproval(card: ApprovalPart): void {
    if (this.#approval === card) return;
    this.#unwatchApproval?.();
    const earlier = this.#approval;
    this.#approval = card;
    this.#unwatchApproval = card.subscribe(() => {
      if (card.isFolded) this.notify(); // a waiting card shows nothing on the line (typing a reason redraws the card only)
    });
    earlier?.setTool(undefined); // a line holds one card: an earlier one shows as a card again
    this.notify();
  }

  get #folded(): ApprovalPart | undefined {
    return this.#approval?.isFolded ? this.#approval : undefined;
  }

  /**
   * Formatted only when expanded. A line with no arguments of its own (a server tool's) shows those its folded card showed
   * (`ApprovalPart.argumentsText`).
   */
  get argumentsText(): string {
    if (!this.#expanded) return "";
    if (this.#hasArguments) return JSON.stringify(this.#arguments, null, 2);
    return this.#cardArguments?.argumentsText ?? "";
  }

  /** "The arguments are shortened." under a folded card's arguments that were, when the line shows them; "" otherwise. 0.3.7. */
  get argumentsNote(): string {
    return this.#expanded ? (this.#cardArguments?.argumentsNote ?? "") : "";
  }

  get #hasArguments(): boolean {
    return Object.keys(this.#arguments ?? {}).length > 0;
  }

  // The folded card whose arguments the line shows: one whose call's arguments the line does not have itself.
  get #cardArguments(): ApprovalPart | undefined {
    return this.#hasArguments ? undefined : this.#folded;
  }

  get resultText(): string {
    return this.#expanded ? preview(this.#result, this.#context.previewLength, this.#context.strings.moreCharacters, this.#context.locale) : "";
  }

  toggle(): void {
    this.#expanded = !this.#expanded;
    this.notify();
  }

  /** @internal */
  setState(state: ToolCallState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.notify();
  }

  /** @internal */
  complete(outcome: string, result: string | undefined, durationMs: number): void {
    this.#result = result;
    this.#durationMs = durationMs;
    this.#state = outcome === "ok" ? "succeeded" : outcome === "denied" ? "denied" : outcome === "cancelled" ? "cancelled" : "failed";
    this.notify();
  }
}

export type ApprovalState = "pending" | "confirming" | "approved" | "approved_for_time" | "approved_by_grant" | "approved_for_session" | "approved_always" | "denied" | "expired";

/**
 * "Run delete_page?" with Allow, Allow for this chat, Allow always and Deny -- answered in place, like Copilot.
 * Destructive and unclassified tools, and calls an admin's rule covers, offer Allow and Deny only.
 */
export class ApprovalPart extends ResponsePart {
  readonly kind = "approval";
  readonly request: ApprovalRequest;
  readonly argumentsText: string;
  readonly #context: PartContext;
  readonly #pending: PendingApproval | undefined;
  #state: ApprovalState;
  #confirmedMinutes: number | undefined;
  #stopped = false;
  #denyReason = "";
  #isReasonOpen = false;
  #declinedReason: string | undefined;
  #tool: ToolCallPart | undefined;

  constructor(context: PartContext, request: ApprovalRequest, state: ApprovalState, pending?: PendingApproval) {
    super();
    this.#context = context;
    this.request = request;
    this.#state = state;
    this.#pending = pending;
    // A shortened text (cut, or not a JSON object) is one read-only value: its text alone, no name before it.
    const entries = Object.entries(request.arguments);
    const alone = request.argumentsShortened === true && entries.length === 1 && entries[0]![0] === "arguments" && typeof entries[0]![1] === "string";
    const lines = alone ? [entries[0]![1] as string] : entries.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
    this.argumentsText = preview(lines.join("\n"), context.previewLength, context.strings.moreCharacters, context.locale);
  }

  /** "The arguments are shortened." under a held call's arguments that were cut or are not a JSON object; else "". .NET: `ArgumentsNote`. */
  get argumentsNote(): string {
    return this.request.argumentsShortened === true && this.argumentsText ? this.#context.strings.approvalArgumentsShortened : "";
  }

  /** Whether the card shows `argumentsNote`. */
  get hasArgumentsNote(): boolean {
    return this.argumentsNote.length > 0;
  }

  get toolName(): string {
    return this.request.toolName;
  }

  get title(): string {
    return this.#context.strings.approvalTitle(this.request.toolName);
  }

  /**
   * The title as parts, the tool's name apart from the words around it, so a skin sets the name in its mono font and the
   * title stands on a row of its own (a narrow panel no longer breaks the name mid-word). .NET: `TitleInlines`.
   */
  get titleParts(): readonly { text: string; code: boolean }[] {
    const MARK = "\u0001"; // a character no title has
    const parts = this.#context.strings.approvalTitle(MARK).split(MARK);
    const out: { text: string; code: boolean }[] = [];
    parts.forEach((text, i) => {
      if (i > 0) out.push({ text: this.request.toolName, code: true });
      if (text) out.push({ text, code: false });
    });
    return out;
  }

  /** For a tool from a local MCP server: "From Files, an MCP server on this computer"; else "". */
  get sourceLine(): string {
    return this.isMcpTool ? this.#context.strings.approvalFromMcp(this.request.server!) : "";
  }

  get hasSourceLine(): boolean {
    return this.isMcpTool;
  }

  get isMcpTool(): boolean {
    return this.request.source === "mcp" && !!this.request.server;
  }

  /** What the call acts on, as the tool describes it (`button "Send" on mail.example.com`), or "". */
  get target(): string {
    return this.request.target ?? "";
  }

  /** Destructive or unclassified: the card says so plainly. */
  get isDangerous(): boolean {
    return this.request.toolClass === "destructive" || this.request.toolClass === "unknown";
  }

  get classLabel(): string {
    if (this.request.source === "gateway") return this.#context.strings.serverTool;
    // Reaching outside matters more than changing nothing here: a destructive one still says what it is.
    if (this.request.openWorld && this.request.toolClass !== "destructive") return this.#context.strings.approvalOutside;
    return this.#context.strings.approvalClass[this.request.toolClass];
  }

  /**
   * Why it asks: the admin's message for a gateway tool or a rule; for the agent's own tools, that what it is given
   * leaves the organisation (a web search) or what its class means.
   */
  get reason(): string {
    if (this.request.source === "gateway" || this.request.requiredByRule) return this.request.reason;
    if (this.request.openWorld && this.request.toolClass !== "destructive") return this.#context.strings.approvalOutsideWhy;
    if (this.isMcpTool && this.request.toolClass === "unknown") return this.#mcpReason();
    return this.#context.strings.approvalWhy[this.request.toolClass];
  }

  /** An MCP tool nobody classified: that the organisation has not checked it, then what the server itself says (the warning wins). */
  #mcpReason(): string {
    const strings = this.#context.strings;
    return this.request.destructiveHint === true ? `${strings.approvalUnchecked} ${strings.approvalServerDestructive}`
      : this.request.readOnlyHint === true ? `${strings.approvalUnchecked} ${strings.approvalServerReadOnly}`
      : strings.approvalUnchecked;
  }

  /** Whether the card offers "Allow for this chat". */
  get canAllowForSession(): boolean {
    return this.request.canAllowForSession === true;
  }

  /** Whether the card offers "Allow always". */
  get canAllowAlways(): boolean {
    return this.request.canAllowAlways === true;
  }

  get timeGrantChoices(): readonly { minutes: number; label: string }[] {
    if (this.isDangerous || this.request.requiredByRule) return [];
    const values = [...new Set(this.request.grantDurations ?? [])].filter(n => Number.isSafeInteger(n) && n > 0 && n <= 1440 * 60_000).map(duration => Math.ceil(duration / 60_000));
    return values.map(minutes => ({ minutes, label: this.#context.strings.allowForTime(minutes) }));
  }

  get timeGrantHint(): string { return this.#context.strings.timeGrantHint; }

  get state(): ApprovalState {
    return this.#state;
  }

  get isPending(): boolean {
    return this.#state === "pending";
  }

  get isUnsettled(): boolean { return this.isPending || this.#state === "confirming"; }

  /**
   * Answered, and its call's line holds it: a skin hides the card, and the line says the decision (`ToolCallPart.decision`) and,
   * opened, what the card said (0.3.7). A card that waits, or one without a line, stays a card. The card stays in
   * `TurnViewModel.parts`, so a host that reads the cards still finds it. .NET: `IsFolded`.
   */
  get isFolded(): boolean { return this.#tool?.approval === this && !this.isUnsettled; }

  /** @internal The line of the call this card asks about, when the turn shows one. */
  get tool(): ToolCallPart | undefined { return this.#tool; }

  /** @internal */
  setTool(tool: ToolCallPart | undefined): void {
    if (this.#tool === tool) return;
    this.#tool = tool;
    this.notify();
  }

  get stateText(): string {
    const s = this.#context.strings;
    switch (this.#state) {
      case "confirming":
        return s.confirmingGrant;
      case "approved_for_time":
        return this.#confirmedMinutes === undefined ? s.allowed : s.allowedForTime(this.#confirmedMinutes);
      case "approved_by_grant":
        return s.allowedByGrant;
      case "approved":
        return s.allowed;
      case "approved_for_session":
        return s.allowedForChat;
      case "approved_always":
        return s.allowedAlways;
      case "denied":
        return s.denied;
      case "expired":
        return this.#stopped ? s.stopped : s.noAnswer;
      default:
        return "";
    }
  }

  allow(): void {
    this.#decide(ApprovalDecision.approve(), "approved");
  }

  allowForSession(): void {
    if (!this.canAllowForSession) return;
    this.#decide(ApprovalDecision.approveForSession(), "approved_for_session");
  }

  allowAlways(): void {
    if (!this.canAllowAlways) return;
    this.#decide(ApprovalDecision.approveAlways(), "approved_always");
  }

  allowForTime(minutes: number): void {
    if (!this.timeGrantChoices.some(choice => choice.minutes === minutes) || !this.#pending?.resolve(ApprovalDecision.approveFor(minutes * 60_000))) return;
    this.setState("confirming"); // no claim that a server-held grant exists before the server answers
  }

  /** @internal Actual server-narrowed duration, also used when restoring a confirmed receipt. */
  confirmTime(minutes: number): void {
    if (!Number.isSafeInteger(minutes) || minutes <= 0 || minutes > 1440) return;
    this.#confirmedMinutes = minutes;
    this.setState("approved_for_time");
  }

  /** @internal Preserve the legacy state while distinguishing Stop from an approval timeout. */
  stop(): void { this.#stopped = true; this.setState("expired"); }

  /** What the person typed into the reason field; sent with Deny, trimmed. */
  get denyReason(): string { return this.#denyReason; }

  setDenyReason(text: string): void {
    if (!this.isPending || text === this.#denyReason) return;
    this.#denyReason = text;
    this.notify();
  }

  /** Whether the reason field is open: only while the card waits. */
  get isReasonOpen(): boolean { return this.#isReasonOpen && this.isPending; }

  /** "Say why" opens the field; Esc in it closes it again without deciding. */
  toggleReason(): void {
    if (!this.isPending) return;
    this.#isReasonOpen = !this.#isReasonOpen;
    this.notify();
  }

  /** "Your reason: ..." on a declined card (plain text), or "" when it has none. */
  get declinedReasonText(): string {
    return this.#state === "denied" && this.#declinedReason ? this.#context.strings.yourReason(this.#declinedReason) : "";
  }

  /** @internal A card rebuilt from the transcript keeps the reason its entry carries. */
  restoreReason(reason: string | undefined): void {
    this.#declinedReason = cleanReason(reason);
  }

  deny(): void {
    const reason = this.#denyReason.trim();
    this.#decide(ApprovalDecision.deny(reason === "" ? undefined : reason), "denied");
  }

  /** @internal */
  setState(state: ApprovalState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.notify();
  }

  #decide(decision: ApprovalDecision, state: ApprovalState): void {
    if (!this.#pending?.resolve(decision)) return;
    if (state === "denied") this.#declinedReason = cleanReason(decision.reason);
    this.setState(state);
  }
}

export type NoticeSeverity = "info" | "warning" | "blocked" | "error";

/** A notice's texts in a language: the chat's own notices work them out again when the language changes. */
export interface NoticeTexts {
  title: string;
  message: string;
  detail?: string | undefined;
}

/** A refusal, a limit, an error, or a feature's notice ("3 names masked locally"). */
export class NoticePart extends ResponsePart {
  readonly kind = "notice";
  readonly severity: NoticeSeverity;
  #fixed: NoticeTexts;
  #texts: ((strings: UiStrings) => NoticeTexts) | undefined;
  #context: PartContext | undefined;
  #outcome: string | undefined;
  #code: string | undefined;

  /** A notice with its own texts (a module's: in the module's words). */
  constructor(severity: NoticeSeverity, title: string, message: string, detail?: string) {
    super();
    this.severity = severity;
    this.#fixed = { title, message, detail };
  }

  /** @internal A notice in the panel's words: in its language, and again in the next one the user picks. */
  static localized(context: PartContext, severity: NoticeSeverity, texts: (strings: UiStrings) => NoticeTexts): NoticePart {
    const part = new NoticePart(severity, "", "");
    part.#texts = texts;
    part.#context = context;
    return part;
  }

  get title(): string {
    return this.#current().title;
  }

  get message(): string {
    return this.#current().message;
  }

  /** For support: the decision id of a refusal. */
  get detail(): string | undefined {
    return this.#current().detail;
  }

  /** A turn's notice: its outcome (`rate_limited`, `prompt_blocked`, ...). Undefined for a module's own notice. */
  get outcome(): string | undefined {
    return this.#outcome;
  }

  /**
   * For a limit (429): which limit applied (`GovernanceNotice.code`, such as `shared_ai_busy`), so an app can say it in the person's
   * language; also on a reopened chat. `message` stays the SDK's English line. .NET: `NoticePart.Code`.
   */
  get code(): string | undefined {
    return this.#code;
  }

  /** @internal */
  static from(notice: GovernanceNotice, context: PartContext): NoticePart {
    const severity: NoticeSeverity = notice.outcome === "prompt_blocked" || notice.outcome === "response_blocked" ? "blocked"
      : notice.outcome === "tool_denied" || notice.outcome === "rate_limited" || notice.outcome === "empty_answer" || notice.outcome === "images_disabled" || notice.outcome === "agent_disabled" ? "warning"
      : "info";
    const part = NoticePart.localized(context, severity, (strings) => ({
      title: strings.noticeTitles[notice.outcome] ?? strings.noticeFallback,
      // An empty answer is the SDK's own notice, not a policy's: no admin's message to show, the panel's words instead.
      message: notice.outcome === "empty_answer" ? (notice.category === "length" ? strings.emptyAnswerLength : strings.emptyAnswer)
        // Image generation off: the owner's note, in the panel's language, not the server's message.
        : notice.outcome === "images_disabled" ? strings.imagesDisabled
        // The organisation turned the agent off: the server console's words in the panel's language.
        : notice.outcome === "agent_disabled" ? strings.agentTurnedOff
        // Marking switched off on the organisation's server: the panel's words, in its language.
        : notice.outcome === "provenance_off" ? strings.markingSwitchedOff
        // The own AI's device could not sign what the agent wrote: the panel's words, in its language.
        : notice.outcome === "provenance_unsigned" ? strings.markingUnsigned
        : notice.retryAfterMs !== undefined ? `${notice.message} ${strings.tryAgainIn(Math.ceil(notice.retryAfterMs / 1000))}`
        : notice.message,
      detail: notice.decisionId ? strings.decision(notice.decisionId) : undefined,
    }));
    part.#outcome = notice.outcome;
    part.#code = notice.code;
    return part;
  }

  #current(): NoticeTexts {
    return this.#texts && this.#context ? this.#texts(this.#context.strings) : this.#fixed;
  }
}

/** One reference an answer used. */
export interface Citation {
  title: string;
  detail?: string;
  score?: number;
  /** The page the source came from, when it has one. Only an `http` or `https` address without a user name becomes a link. 0.3.7. */
  address?: string;
  /**
   * The part of a document the source is, when the gateway says: the card writes "Part 3" from it in the panel's language,
   * so a language switch reaches it (`detail` is that text as it was written when the source came in). 0.3.7.
   */
  chunk?: number;
}

/**
 * "Sources · 3 sites": the pages and documents an answer used, each with its number, title and site. A source with an
 * address opens in one click. Without any address (a knowledge source of documents) it is "Used 3 references".
 */
export class CitationsPart extends ResponsePart {
  /** The most rows one card shows. 0.3.7. */
  static readonly maxRows = 100;
  /** Up to this many sources the card opens by itself; a longer list starts folded, so the answer stays in view. 0.3.7. */
  static readonly openRows = 5;

  readonly kind = "citations";
  readonly #context: PartContext;
  #citations: readonly Citation[];
  #expanded: boolean;
  #openedByPerson = false; // the person opened or closed it: a growing list no longer folds it on its own
  #rows: { readonly strings: UiStrings; readonly rows: readonly SourceRow[] } | undefined;

  constructor(context: PartContext, citations: readonly Citation[]) {
    super();
    this.#context = context;
    this.#citations = citations.slice(0, CitationsPart.maxRows);
    this.#expanded = this.hasSites && this.#citations.length <= CitationsPart.openRows;
  }

  get citations(): readonly Citation[] {
    return this.#citations;
  }

  /** The same references as lines of the card, numbered from 1, in the panel's language. 0.3.7. */
  get rows(): readonly SourceRow[] {
    const strings = this.#context.strings;
    if (this.#rows?.strings !== strings) {
      this.#rows = { strings, rows: this.#citations.map((c, i) => sourceRow(i + 1, c, strings)) };
    }
    return this.#rows.rows;
  }

  /**
   * At least one source has an address: the card is "Sources · 3 sites" with the sites. Otherwise it is "Used 3
   * references", folded. 0.3.7.
   */
  get hasSites(): boolean {
    return this.rows.some((r) => r.address !== undefined);
  }

  /** How many different sites the sources are from. 0.3.7. */
  get siteCount(): number {
    return new Set(this.rows.flatMap((r) => (r.site === undefined ? [] : [r.site]))).size;
  }

  get title(): string {
    const strings = this.#context.strings;
    return this.hasSites ? strings.sourcesTitle(this.siteCount) : strings.usedReferences(this.#citations.length);
  }

  get isExpanded(): boolean {
    return this.#expanded;
  }

  toggle(): void {
    this.#openedByPerson = true;
    this.#expanded = !this.#expanded;
    this.notify();
  }

  /** @internal */
  add(more: readonly Citation[]): void {
    const hadSites = this.hasSites;
    this.#citations = [...this.#citations, ...more].slice(0, CitationsPart.maxRows);
    this.#rows = undefined;
    const long = this.#citations.length > CitationsPart.openRows;
    if (!hadSites && this.hasSites && !long) this.#expanded = true;
    else if (long && !this.#openedByPerson) this.#expanded = false;
    this.notify();
  }
}

// -- primitives for features and modules ------------------------------------------

/** A titled card with fields. */
export class CardPart extends ResponsePart {
  readonly kind = "card";

  constructor(readonly title: string, readonly fields: readonly { label: string; value: string }[], readonly subtitle?: string) {
    super();
  }
}

/** A plain table. */
export class TablePart extends ResponsePart {
  readonly kind = "table";

  constructor(readonly headers: readonly string[], readonly rows: readonly (readonly string[])[], readonly title?: string) {
    super();
  }
}

/** Progress: a value from 0 to 1, or none for "working". */
export class ProgressPart extends ResponsePart {
  readonly kind = "progress";
  #label: string;
  #value: number | undefined;

  constructor(label: string, value?: number) {
    super();
    this.#label = label;
    this.#value = value;
  }

  get label(): string {
    return this.#label;
  }

  get value(): number | undefined {
    return this.#value;
  }

  update(label: string, value?: number): void {
    this.#label = label;
    this.#value = value;
    this.notify();
  }
}

export interface DiffLine {
  kind: "context" | "added" | "removed";
  text: string;
}

/** A change, line by line (e.g. what a write tool would do). */
export class DiffPart extends ResponsePart {
  readonly kind = "diff";

  constructor(readonly title: string, readonly lines: readonly DiffLine[]) {
    super();
  }
}

export type AnyPart =
  | MarkdownPart
  | ReasoningPart
  | ToolCallPart
  | ApprovalPart
  | NoticePart
  | CitationsPart
  | CardPart
  | TablePart
  | ProgressPart
  | DiffPart
  | GrantPart
  | BypassPart;
