import type { AgentEvent, AgentResult, ApprovalDecision, ApprovalRequest } from "@fadenstack/agents";
import type { ChatOutcome, GovernanceNotice, ToolClass } from "@fadenstack/client";

import type { PendingApproval } from "./approvalBroker.js";
import type { AttachmentChip } from "./attachments.js";
import { formatDuration, formatNumber } from "./format.js";
import { Observable } from "./observable.js";
import type { ReportedError } from "./reportProblem.js";
import {
  ApprovalPart,
  MarkdownPart,
  NoticePart,
  ReasoningPart,
  ToolCallPart,
  type ApprovalState,
  type CopyResult,
  type PartContext,
  type ResponsePart,
} from "./parts.js";

/** How long "Copied" stays under the answer. A refusal or a note stays until the person closes it or copies again. */
const COPY_STATUS_MS = 3000;

export type TurnState = "running" | "waiting_for_approval" | "completed" | "blocked" | "stopped" | "failed";

/** What a turn can ask of its chat (edit, retry). */
export interface TurnHost {
  edit(text: string): void;
  retry(turn: TurnViewModel): Promise<void>;
  /** Copies an answer through the agent's marking; the turn's id links the record to its receipt. */
  copy(text: string, turn?: string): Promise<CopyResult>;
  /** The chat has a prompt store: a message can be saved as a prompt. */
  readonly canSavePrompts?: boolean;
  savePrompt?(text: string): Promise<{ saved: boolean; message: string }>;
  /** Opens "Report a problem" for a failed turn, with its error (the code, and the request id where the error has one). */
  openReportProblem?(error?: ReportedError): void;
}

type ToolStarted = Extract<AgentEvent, { type: "tool_started" }>;
type ToolCompleted = Extract<AgentEvent, { type: "tool_completed" }>;

/**
 * One exchange: the user's message and the answer's parts in the order they happened. The chat is a list of
 * turns, so a skin virtualizes whole exchanges.
 */
/**
 * Notices the app gets (the agent's event, the transcript) that the panel does not show: `provenance_policy_unread`, the
 * organisation's marking rule could not be read and none was kept. Content still goes only with its signed record. 0.3.4.
 */
const HIDDEN_NOTICES: ReadonlySet<string> = new Set(["provenance_policy_unread"]);

export class TurnViewModel extends Observable {
  readonly key = `t${++counter}`;
  readonly userText: string;
  readonly timestamp: Date;
  readonly attachments: readonly AttachmentChip[];
  readonly #context: PartContext;
  readonly #host: TurnHost | undefined;
  readonly #tools = new Map<string, ToolCallPart>();
  #id: string | undefined;
  #copyStatus = "";
  #copyRefused = false;
  #copyStays = false;
  #copyCount = 0;
  #parts: readonly ResponsePart[] = [];
  #text: MarkdownPart | undefined;
  #reasoning: ReasoningPart | undefined;
  #state: TurnState;
  #outcome: ChatOutcome | undefined;
  #error: string | undefined;
  #refused = false;
  #errorReport: ReportedError | undefined;
  #tokens: number | undefined;
  #durationText = "";
  /** A model call of the turn ended with nothing (`empty_answer`): Retry is offered, as for a failed turn. */
  #unanswered = false;
  /** The host's turn gate holds this turn back: its line says so (.NET `SetWaitingForSlot`). */
  #waitingForSlot = false;

  constructor(context: PartContext, host: TurnHost | undefined, userText: string, timestamp: Date,
    attachments: readonly AttachmentChip[] = [], state: TurnState = "running") {
    super();
    this.#context = context;
    this.#host = host;
    this.userText = userText;
    this.timestamp = timestamp;
    this.attachments = attachments;
    this.#state = state;
  }

  get id(): string | undefined {
    return this.#id;
  }

  get parts(): readonly ResponsePart[] {
    return this.#parts;
  }

  get state(): TurnState {
    return this.#state;
  }

  get isRunning(): boolean {
    return this.#state === "running" || this.#state === "waiting_for_approval";
  }

  /** The user's message was refused: shown with a mark and "Edit and resend". */
  get isPromptBlocked(): boolean {
    return this.#state === "blocked";
  }

  get outcome(): ChatOutcome | undefined {
    return this.#outcome;
  }

  /** The turn's own line, for what no part shows: nothing while tools run or a card waits. */
  get statusText(): string {
    const s = this.#context.strings;
    switch (this.#state) {
      case "running":
        if (this.#waitingForSlot) return s.waitingForSlot;
        return this.#parts.length === 0 ? s.working : "";
      case "stopped":
        return s.stopped;
      case "failed":
        return this.errorTitle;
      default:
        return "";
    }
  }

  /** @internal The chat says the host's turn gate holds this turn back (or lets it go). */
  setWaitingForSlot(waiting: boolean): void {
    if (this.#waitingForSlot === waiting) return;
    this.#waitingForSlot = waiting;
    this.notify();
  }

  get errorMessage(): string | undefined {
    return this.#error;
  }

  /** The turn failed and the chat can open "Report a problem" for it: the link next to the error. */
  get canReportProblem(): boolean {
    return this.#state === "failed" && !this.#refused && this.#host?.openReportProblem !== undefined;
  }

  /** Opens "Report a problem" with this turn's error code (and request id, where the error has one) added. Nothing of the turn's text goes with it. */
  reportProblem(): void {
    if (this.canReportProblem) this.#host?.openReportProblem?.(this.#errorReport);
  }

  get usageText(): string {
    return this.#tokens ? this.#context.strings.tokens(formatNumber(this.#tokens, this.#context.locale)) : "";
  }

  get durationText(): string {
    return this.#durationText;
  }

  /** The answer's Markdown, for copying. */
  get answerText(): string {
    return this.#parts.filter((p): p is MarkdownPart => p instanceof MarkdownPart).map((p) => p.text).filter(Boolean).join("\n\n");
  }

  /** A failed or stopped turn, or one whose answer came back empty, can be sent again. */
  get canRetry(): boolean {
    return this.#host !== undefined && !this.#refused
      && (this.#state === "failed" || this.#state === "stopped" || (this.#state === "completed" && this.#unanswered));
  }

  /**
   * The organisation's rule refused what was sent (sdk 0.3.1; a 403 such as `pii_pictures_refused`): the turn says "Not sent" with the
   * server's reason, and offers neither "Report a problem" nor "Try again" (the same message would be refused again). .NET: `IsRefused`.
   */
  get isRefused(): boolean {
    return this.#refused;
  }

  /** The heading of a failed turn: "Something went wrong", or "Not sent" for a refusal by the organisation's rule. .NET: `ErrorTitle`. */
  get errorTitle(): string {
    return this.#refused ? this.#context.strings.notSent : this.#context.strings.failed;
  }

  /** Explicit commands have no prompt to edit or resend. */
  get canEdit(): boolean { return this.#host !== undefined && !this.isRunning; }

  /**
   * Copies the answer: its Markdown as text and as HTML, marked as AI-generated where the agent marks. `copyStatus` says how it went:
   * "Copied" for a few seconds; a refusal or a note stays until `closeCopyStatus()` or the next copy. A copy that ends after a later one
   * started changes nothing: the later copy's result is the one shown.
   */
  async copy(): Promise<void> {
    if (!this.#host) return;
    const count = ++this.#copyCount;
    const result = await this.#host.copy(this.answerText, this.#id);
    if (result === "failed" || count !== this.#copyCount) return;
    const strings = this.#context.strings;
    this.#copyStatus = result === "copied" ? strings.copied : result === "unmarked" ? strings.unmarkedNote
      : result === "unsigned" ? strings.unsignedNote : strings.copyRefused;
    this.#copyRefused = result === "refused";
    this.#copyStays = result !== "copied"; // a refusal or a note is a sentence to read: no time limit (WCAG 2.2.1)
    this.notify();
    if (this.#copyStays) return;
    setTimeout(() => {
      if (count !== this.#copyCount) return;
      this.#clearCopyStatus();
    }, COPY_STATUS_MS);
  }

  /** What the last copy said: "Copied" for a few seconds, or a refusal or note until it is closed; empty otherwise. */
  get copyStatus(): string {
    return this.#copyStatus;
  }

  /** The last copy was refused by the agent's policy (`copyStatus` says why): a skin may show the line as a warning. */
  get copyRefused(): boolean {
    return this.#copyRefused;
  }

  /** `copyStatus` is a refusal or a note that stays until the person closes it: a skin shows a Close button (`strings.close`) beside it. */
  get canCloseCopyStatus(): boolean {
    return this.#copyStays && this.#copyStatus !== "";
  }

  /** Closes the refusal or note of the last copy. A copy still running when this is called shows its result when it ends. */
  closeCopyStatus(): void {
    if (this.#copyStatus === "") return;
    this.#clearCopyStatus();
  }

  #clearCopyStatus(): void {
    this.#copyStatus = "";
    this.#copyRefused = false;
    this.#copyStays = false;
    this.notify();
  }

  /** The message can be kept as one of the user's prompts: the chat has a prompt store, and this is a message the person wrote. */
  get canSavePrompt(): boolean {
    return this.#host?.canSavePrompts === true && this.#host.savePrompt !== undefined && this.userText.trim().length > 0;
  }

  /** Saves the message as a prompt; says whether it was kept and what to tell the user (translated). */
  async savePrompt(): Promise<{ saved: boolean; message: string }> {
    if (!this.canSavePrompt) return { saved: false, message: this.#context.strings.promptNotSaved };
    return this.#host!.savePrompt!(this.userText);
  }

  /** Puts the message back into the composer (e.g. to rephrase a refused prompt). */
  edit(): void {
    if (!this.isRunning) this.#host?.edit(this.userText);
  }

  retry(): Promise<void> {
    return this.canRetry ? this.#host!.retry(this) : Promise.resolve();
  }

  /** Adds a part (renderers and modules use this for their primitives). */
  addPart(part: ResponsePart): void {
    this.#closeText();
    this.#parts = [...this.#parts, part];
    this.notify();
  }

  // -- applied in the order the agent reported them --------------------------------------------------

  /** @internal */
  setId(id: string): void {
    this.#id = id;
  }

  /** @internal */
  appendText(text: string): void {
    if (!this.#text) {
      this.#closeReasoning();
      this.#text = new MarkdownPart(this.#context, undefined, true, () => this.#id);
      this.#parts = [...this.#parts, this.#text];
      this.notify();
    }
    this.#text.append(text);
  }

  /** @internal */
  appendReasoning(text: string): void {
    if (!this.#reasoning) {
      this.#reasoning = new ReasoningPart(this.#context, this.#context.now());
      this.#parts = [...this.#parts, this.#reasoning];
      this.notify();
    }
    this.#reasoning.append(text);
  }

  /** @internal */
  toolStarted(e: ToolStarted): void {
    this.#closeText();
    const part = new ToolCallPart(this.#context, e.callId, e.name, e.source, e.toolClass, e.arguments);
    this.#tools.set(key(e.callId, e.name), part);
    this.#parts = [...this.#parts, part];
    this.#linkCard(part);
    this.notify();
  }

  /** @internal */
  toolCompleted(e: ToolCompleted): void {
    let part = this.#tools.get(key(e.callId, e.name));
    if (!part) {
      part = new ToolCallPart(this.#context, e.callId, e.name, e.source, "unknown", undefined);
      this.#tools.set(key(e.callId, e.name), part);
      this.#parts = [...this.#parts, part];
      this.#linkCard(part);
      this.notify();
    }
    part.complete(e.outcome, e.result, e.durationMs);
  }

  /** @internal */
  addApproval(pending: PendingApproval): void {
    this.#closeText();
    const card = new ApprovalPart(this.#context, pending.request, "pending", pending);
    this.addApprovalPart(card);
    card.tool?.setState("waiting_for_approval");
    this.#setState("waiting_for_approval");
  }

  /** @internal The card goes above its tool's row, so the turn reads in order: asked, allowed, ran. */
  addApprovalPart(card: ApprovalPart): void {
    // Only a line of its own: one with no card yet that has not finished. A call id can come again in a later round, and the
    // line found under it is then an earlier call's: the card waits for its own line (`#linkCard`).
    const found = this.#tools.get(key(card.request.callId, card.toolName));
    const tool = found && found.approval === undefined && found.isRunning ? found : undefined;
    const at = tool ? this.#parts.indexOf(tool) : -1;
    this.#parts = at >= 0 ? [...this.#parts.slice(0, at), card, ...this.#parts.slice(at)] : [...this.#parts, card];
    if (tool && at >= 0) this.#link(tool, card);
    this.notify();
  }

  /**
   * One item per tool call (0.3.7): once answered, the card folds into its call's line. The card stays in `parts`, so a
   * host that reads the cards still finds it; a skin hides it while `isFolded`.
   */
  #link(tool: ToolCallPart, card: ApprovalPart): void {
    tool.setApproval(card); // first: the card is folded once its line holds it
    card.setTool(tool);
  }

  /**
   * A line that comes after its card (a reopened chat, a call the turn had no line for yet) takes the card: the newest one
   * without a line that was allowed, as a server tool starts only then. A card that was not allowed stays a card: a declined
   * server call has no line (`faden.tool_denied` is a notice), so a later call under the same id must not take its answer.
   */
  #linkCard(tool: ToolCallPart): void {
    const card = this.#parts.filter((p): p is ApprovalPart =>
      p instanceof ApprovalPart && p.tool === undefined && p.request.callId === tool.callId && p.toolName === tool.name)
      .reverse().find((p) => p.state.startsWith("approved"));
    if (card) this.#link(tool, card);
  }

  /** @internal */
  approvalDecided(request: ApprovalRequest, decision: ApprovalDecision): void {
    const card = [...this.#parts].reverse().find((p): p is ApprovalPart =>
      p instanceof ApprovalPart && p.request.callId === request.callId && p.toolName === request.toolName);
    if (card?.isUnsettled) {
      const state: ApprovalState = decision.approved ? (decision.always ? "approved_always" : decision.forSession ? "approved_for_session" : "approved")
        : decision.reason === "No answer in time." ? "expired" : "denied";
      card.setState(state);
      if (decision.approved && decision.forTime !== undefined) card.confirmTime(Math.ceil(decision.forTime / 60_000));
    }
    const tool = this.#tools.get(key(request.callId, request.toolName));
    if (tool?.state === "waiting_for_approval") tool.setState("running");
    if (this.#state === "waiting_for_approval" && !this.#parts.some((p) => p instanceof ApprovalPart && p.isUnsettled)) {
      this.#setState("running");
    }
  }

  /** @internal */
  addNotice(notice: GovernanceNotice): void {
    if (notice.outcome === "prompt_blocked") this.#setState("blocked");
    if (notice.outcome === "empty_answer") this.#unanswered = true;
    if (HIDDEN_NOTICES.has(notice.outcome)) return;
    this.addPart(NoticePart.from(notice, this.#context));
  }

  /** @internal */
  complete(result: AgentResult): void {
    this.#id = result.turnId;
    this.#outcome = result.outcome;
    if (result.usage && result.usage.totalTokens > 0) this.#tokens = result.usage.totalTokens;
    this.#finish(result.outcome === "prompt_blocked" ? "blocked" : "completed");
  }

  /** @internal */
  stop(): void {
    this.#finish("stopped");
  }

  /** @internal */
  fail(message: string, report?: ReportedError, refused = false): void {
    this.#refused = refused;
    this.#error = message;
    this.#errorReport = report;
    this.#finish("failed");
  }

  /** @internal For a turn read back from the transcript. */
  restore(state: TurnState, outcome: ChatOutcome | undefined, tokens: number | undefined): void {
    this.#state = state;
    this.#outcome = outcome;
    this.#tokens = tokens;
  }

  /** @internal The language changed: the turn and its parts draw their texts again. */
  retext(): void {
    for (const part of this.#parts) part.retext();
    this.notify();
  }

  /** @internal */
  addRestoredText(text: string): void {
    this.#parts = [...this.#parts, new MarkdownPart(this.#context, text, false, () => this.#id)];
  }

  /** @internal */
  addRestoredTool(callId: string, name: string, source: string, toolClass: ToolClass): ToolCallPart {
    const part = new ToolCallPart(this.#context, callId, name, source, toolClass, undefined);
    this.#tools.set(key(callId, name), part);
    this.#parts = [...this.#parts, part];
    this.#linkCard(part);
    return part;
  }

  /** @internal */
  findTool(callId: string, name: string): ToolCallPart | undefined {
    return this.#tools.get(key(callId, name));
  }

  /** @internal */
  addRestoredPart(part: ResponsePart): void {
    this.#parts = [...this.#parts, part];
  }

  /** @internal */
  addRestoredNotice(notice: GovernanceNotice): void {
    if (notice.outcome === "empty_answer") this.#unanswered = true;
    if (HIDDEN_NOTICES.has(notice.outcome)) return;
    this.addRestoredPart(NoticePart.from(notice, this.#context));
  }

  #finish(state: TurnState): void {
    this.#closeText();
    for (const part of this.#parts) {
      if (part instanceof ApprovalPart && part.isUnsettled) {
        if (state === "stopped") part.stop();
        else part.setState("expired");
      }
    }
    for (const tool of this.#tools.values()) if (tool.isRunning) tool.setState("cancelled");
    const elapsed = this.#context.now().getTime() - this.timestamp.getTime();
    this.#durationText = elapsed >= 1000 ? formatDuration(elapsed, this.#context.locale) : "";
    this.#state = state;
    this.notify();
  }

  #setState(state: TurnState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.notify();
  }

  /** Text after a tool call starts a new block of text, below it (as Copilot shows it). */
  #closeText(): void {
    if (this.#text) {
      this.#text.setStreaming(false);
      this.#text = undefined;
    }
    this.#closeReasoning();
  }

  /**
   * Thinking ends where an answer, a tool call or a part starts; thinking after it is a block of its own, below it, so
   * "Thought for" never counts a tool's run, an approval's wait or the answer's streaming (.NET `CloseReasoning`).
   */
  #closeReasoning(): void {
    if (this.#reasoning?.isStreaming) this.#reasoning.complete(this.#context.now());
    this.#reasoning = undefined;
  }
}

let counter = 0;

function key(callId: string, name: string): string {
  return `${callId}\u0001${name}`;
}
