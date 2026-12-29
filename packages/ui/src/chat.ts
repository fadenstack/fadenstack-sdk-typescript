import type {
  AgentEvent, ChatSession, FadenstackAgent, HostCommandResult, MarkedCopy, MessageAttachment, ReasoningLevel, TranscriptEntry,
} from "@fadenstack/agents";
import { checkPicture, isPicture, isSupportEmail } from "@fadenstack/agents";
import { EndpointCheck, EndpointPlace, FadenstackSignInRequiredError, SDK_VERSION, TOOL_MODES, isAbortError, narrowestMode, pictureRefusalOf, type PictureRefusal, type SkillOption, type ToolMode } from "@fadenstack/client";
import { failureText, hostErrorText } from "./failureText.js";

import { aboutView, footerLink, helpLink, refSource, sdkName, serverAddress, type AboutView, type PanelLink } from "./about.js";
import type { ApprovalBroker, PendingApproval } from "./approvalBroker.js";
import { AttachmentViewModel, type AttachmentChip, type AttachmentFace } from "./attachments.js";
import { chatFileName, chatToMarkdown } from "./export.js";
import type { FileToSave, SaveFile } from "./files.js";
import { RenderBatcher } from "./batcher.js";
import { formatNumber, formatWhen } from "./format.js";
import { markdownToHtml } from "./markdown/serialize.js";
import { Observable } from "./observable.js";
import { NoticePart, type CopyContent, type CopyResult, type PartContext, type SaveResult } from "./parts.js";
import { PendingMessageViewModel, readNow, type PendingKind } from "./pending.js";
import { citationsRenderer, fallbackRenderer, piiRenderer, picturesUncheckedRenderer, unmarkedRenderer, type AgentEventRenderer } from "./renderers.js";
import { timeoutScheduler, writeClipboard, type Clipboard, type UiScheduler } from "./services.js";
import { builtInStrings, stringsFor } from "./languages/index.js";
import type { PreferenceStore } from "./preferences.js";
import { GrantsViewModel } from "./grants.js";
import { ContentLoggingBandViewModel } from "./settings/contentLogging.js";
import { period } from "./period.js";
import { followsPerson } from "./person.js";
import {
  buildReport, describeSystem, errorForReport, recentLogLines, reportLabels, reportTime, supportAddress,
  type ReportMail, type ReportProblemView, type ReportedError,
} from "./reportProblem.js";
import { MAX_PROMPTS, MAX_PROMPT_LENGTH, PromptStoreError, type PromptStore, type SavedPrompt } from "./prompts.js";
import { SkillPickerViewModel, skillToken } from "./skills.js";
import { withStrings, type UiStrings } from "./strings.js";
import { buildTurn, groupTurns } from "./transcriptTurns.js";
import { ToolsViewModel } from "./tools.js";
import { TurnViewModel, type TurnHost } from "./turn.js";

/**
 * What the panel needs from its host, with no default: a forgotten one is a type error, not a silent loss (of the user's
 * choices, a download, a copy, a link). In a web page, `browserChatServices()` (`@fadenstack/ui-web`) gives the browser's
 * four; a host with its own ways (an extension's storage and tabs, Office's dialogs, a user's settings on a server) passes
 * those, alone or over the browser's: `{ ...browserChatServices(), preferences: myPreferences }`.
 */
export interface ChatHostServices {
  /** Copies (a message, a code block, a table): the browser's is `browserClipboard`; `MemoryClipboard` keeps it in memory. */
  clipboard: Clipboard;
  /**
   * Opens a link of the panel's (About, the footer): the browser's is `browserOpenLink` (a new tab, `noopener,noreferrer`);
   * a host that opens links its own way (Office's dialogs, an extension's tabs) passes its own.
   */
  openLink: (url: string) => void;
  /**
   * Saves a file the panel makes (a table as CSV, a chat as Markdown): `{ name, type, content }`, UTF-8 text. The browser's
   * is `browserSaveFile` (a download through a temporary link); a host that saves its own way (an extension's
   * `chrome.downloads`, Office) passes its own.
   */
  saveFile: SaveFile;
  /**
   * Where the user's choices are kept, such as the language picked in the panel's settings: the browser's is
   * `browserPreferences()` (localStorage); a host passes its own (an extension's storage, a user's settings on a server).
   * `MemoryPreferenceStore` forgets them when the page goes.
   */
  preferences: PreferenceStore;
}

/** How a chat view model behaves: the host's services (required), and options whose defaults suit a chat panel. */
export interface AgentChatOptions extends ChatHostServices {
  /**
   * How often streamed updates reach the view models (default 33 ms, about 30 a second). Tokens in between are
   * merged, so a fast model costs one update per frame.
   */
  renderIntervalMs?: number;
  /** Turns shown when a session is opened (default 30); older ones load on request. */
  initialTurns?: number;
  /** Turns added by "Show earlier" (default 30). */
  pageSize?: number;
  /** Characters of a tool result or argument shown (default 4 000). */
  previewLength?: number;
  scheduler?: UiScheduler;
  /** Renderers for gateway events, tried before the built-in ones. */
  renderers?: AgentEventRenderer[];
  /**
   * The languages the user can pick in the panel's settings, by BCP 47 tag: `builtInStrings` by default. Add one, or
   * change a language's words: `{ ...builtInStrings, it: italianStrings, de: withStrings({ allow: "Einmal zulassen" }, germanStrings) }`.
   */
  languages?: Readonly<Record<string, UiStrings>>;
  /**
   * What "Automatic" means: the host's language, best first (Office's, the Nextcloud user's); the browser's
   * languages by default. The panel starts in it until the user picks another.
   */
  automaticLanguage?: string | readonly string[];
  /** A language the organisation fixed (a policy): the panel uses it, and its settings show it without a choice. */
  lockedLanguage?: string;
  /**
   * The user's own saved prompts (`browserPromptStore()` from `@fadenstack/ui-web`, `MemoryPromptStore`, or the host's): with
   * a store the skill picker also lists them under "My prompts", and a sent message offers "Save as prompt". Without one the
   * feature is absent.
   */
  prompts?: PromptStore;
  /**
   * Shows the host's own Tools page (the one page with "In this app", "On this computer" and, when governed, "On your server").
   * With it the settings' "Tools" item closes the settings and calls it; without it the item opens the chat's read-only Tools panel.
   */
  openTools?: () => void;
  /**
   * Texts fixed by the host instead of a language the user picks: the panel then offers no choice. What a partial
   * set leaves out is English. Most hosts leave it out and pass `automaticLanguage`.
   */
  strings?: Partial<UiStrings>;
  /** For dates and numbers; the browser's by default. */
  locale?: string;
  now?: () => Date;
  /**
   * Runs before every message goes -- from the composer, a suggestion, Retry, or Edit and resend -- for what the
   * host does first: check it may still send, take the context its tools read, add attachments (`message.attach`:
   * they go with this message). The chat is busy meanwhile and Stop aborts `signal`. When it throws, nothing is sent:
   * the text stays in the composer and `error` says why.
   */
  beforeSend?: (message: OutgoingMessage, signal: AbortSignal) => void | Promise<void>;
  /** Runs once after every send, however it ended: its turn finished, failed or was stopped, or `beforeSend` threw. */
  afterSend?: (message: OutgoingMessage) => void;
  /** Explicit UI commands have their own host guard. They never resolve composer attachments or call `beforeSend`. */
  beforeCommand?: (command: OutgoingCommand, signal: AbortSignal) => void | Promise<void>;
  /** Runs after a command, including failed preparation and Stop. */
  afterCommand?: (command: OutgoingCommand) => void;
  /** The muted "Fadenstack" link on the line under the composer (default true). False hides it; About stays. */
  branding?: boolean;
  /**
   * The address "Report a problem" writes to when the agent is standalone (the app's own support), one plain mail address
   * (`^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$`, at most 254 characters). Without it the report goes to support@fadenstack.com.
   * The machine policy's `supportEmail` comes first, and in governed mode only the policy's key counts, never this. Anything else
   * than one plain address throws a `TypeError` here, so a value cannot add a recipient or a body to the draft. .NET: `SupportEmail`.
   */
  supportEmail?: string;
  /**
   * Your app in the links to fadenstack.com (`ref=<refSource>-panel`, `-about`): lower-case letters and digits in
   * words joined by hyphens, at most 20 characters ("my-crm"). `sdk` by default, and for anything else.
   */
  refSource?: string;
  /**
   * How often the grant markers look again, in milliseconds (default 15 000): the time left, a paused or ending grant, a
   * Bypass the server ended. 0: never, and the host calls `chat.grants.tick()`.
   */
  grantTickMs?: number;
  /**
   * A gate on running turns, for a host that runs several chats and limits how many work at the same time (.NET
   * `TurnGate`). It is awaited when a turn is about to start (the user's message is shown, nothing is sent yet) and returns
   * a lease that is released once, when the turn ends. While it waits, `isWaitingForSlot` is true; Stop aborts `signal` and
   * nothing is sent; a gate that throws fails the turn. Absent (the default): no gate.
   */
  turnGate?: (signal: AbortSignal) => Promise<TurnLease>;
}

/**
 * What a `turnGate` hands back: the slot a turn holds, released (`dispose()` or called) once when the turn ends -- .NET's
 * `IDisposable`. No `Symbol.dispose` form: the packages target ES2022, whose library does not have it.
 */
export type TurnLease = { dispose(): void } | (() => void);

function safely<T>(make: () => T): T | undefined {
  try {
    return make();
  } catch {
    return undefined;
  }
}

function releaseLease(lease: TurnLease | undefined): void {
  try {
    if (typeof lease === "function") lease();
    else if (lease && typeof lease.dispose === "function") lease.dispose();
  } catch {
    // a lease that fails to release must not break the chat
  }
}

/** A message on its way, for `beforeSend` and `afterSend`. */
export interface OutgoingMessage {
  /** What the user sent, trimmed. */
  readonly text: string;
  /**
   * While `beforeSend` runs: adds a chip to this message alone, and returns it. A message that waited (written while a turn
   * ran) takes what the composer held when it was sent, this, and what `chat.attach` adds before `beforeSend`'s first
   * `await`. A chip added to the composer later stays there for the next message, as the person's own do. 0.3.7.
   */
  attach(content: MessageAttachment | AttachmentViewModel): AttachmentViewModel;
}

/** An explicit UI action. Its arguments remain in the governed tool path, separate from a model message. */
export interface OutgoingCommand {
  readonly name: string;
  readonly origin: "user_command" | "user_history";
  readonly label?: string;
}

export interface ChatCommandOptions {
  origin?: OutgoingCommand["origin"];
  /** Human-readable local command title. Does not change governance or model history. */
  label?: string;
}

/** A picture for the next message (`attachPicture`): pasted, dropped, or taken by the host (a screenshot). */
export interface PictureInput {
  /** The picture as a `data:image/...` URL, already as small as it should go (`@fadenstack/ui-web` `readPicture`). */
  dataUrl: string;
  /** Its name on the chip; "Pasted picture" by default. */
  title?: string;
  /** Where it comes from, for the model (`screenshot`, `file`); `picture` by default. */
  kind?: string;
}

/** What saving a prompt came to: whether it was kept, and what to tell the user, in the panel's language. */
export interface PromptSaveResult {
  saved: boolean;
  message: string;
}

/** A language in the panel's settings: `"auto"` (the host's) or a tag, named in itself ("Deutsch"). */
export interface LanguageOption {
  id: string;
  label: string;
  /** The language the label is written in, for the item's `lang`. */
  lang: string;
  selected: boolean;
}

/** The settings' pick that follows the host's language. */
export const AUTOMATIC_LANGUAGE = "auto";
const LANGUAGE_PREFERENCE = "language";
/** The preference that turns on the notice for an answer without an AI mark: "1" when on, absent (off) otherwise. */
export const UNMARKED_PREFERENCE = "unmarkedNotice";
const primaryTag = (tag: string): string => tag.split("-")[0]!.toLowerCase();

/** A mode in the picker, with what it means; above the ceiling it cannot be picked. */
export interface ToolModeOption {
  mode: ToolMode;
  label: string;
  description: string;
  available: boolean;
}

/** A level of thinking in the pill's menu, with what it means (.NET `ReasoningOption`). */
export interface ReasoningOption {
  level: ReasoningLevel;
  /** "Low". */
  label: string;
  /** What the level means, in one line. */
  description: string;
  /** The level new messages think at: the menu marks it. */
  selected: boolean;
}

/** A session in the history list. */
export interface SessionItem {
  id: string;
  title: string;
  lastActivity: Date;
  whenText: string;
  isCurrent: boolean;
  /** "Bypass · 12 min left" while the chat runs in Bypass (by the server's clock); empty otherwise. */
  bypassText: string;
}

/**
 * The agent's `onStoppedHere`. It is internal to the SDK, so the build strips it from the published `FadenstackAgent` type;
 * the chat reaches it through this view. `@fadenstack/ui` pins `@fadenstack/agents` to its own version, so it is there.
 */
interface StoppedHere {
  onStoppedHere(listener: () => number | void): () => void;
}

/**
 * A chat with one agent, for any skin: the conversation as turns, the composer, the tool-mode picker, the session
 * history. The agent's events reach the view models in batches, one per `renderIntervalMs`, however fast it
 * streams. Opened sessions show their latest turns and load older ones on request, so long sessions open fast and
 * stay light. .NET: `Fadenstack.UI.ViewModels.AgentChatViewModel`.
 */
export class AgentChatViewModel extends Observable implements TurnHost {
  /** The skills list the composer opens on `$` (or `/` at the start); skins draw it while it is open. */
  readonly skillPicker: SkillPickerViewModel;
  /**
   * What the person let the agent do for longer than one call, in this chat: the grant cards, the Bypass confirmation and
   * its sign-in, the markers, Stop, and Settings -> Approvals with Revoke.
   */
  readonly grants: GrantsViewModel;
  /**
   * The band while content logging is on (8.1): "Content logging is on until 14:30. Prompts and answers are written to the app's logs." and
   * Stop. The skins show it above the composer. .NET: `AgentChatViewModel.ContentLogging`.
   */
  readonly contentLogging: ContentLoggingBandViewModel;
  /**
   * What the agent can use, read only (settings -> Tools): the app's own tools, and the organisation's server's tools for this
   * agent with whether each is available. Loaded when the view opens (`setToolsOpen`).
   */
  readonly tools: ToolsViewModel;
  readonly #agent: FadenstackAgent;
  readonly #approvals: ApprovalBroker;
  readonly #batcher: RenderBatcher;
  readonly #renderers: AgentEventRenderer[];
  readonly #context: PartContext;
  readonly #initialTurns: number;
  readonly #pageSize: number;
  readonly #unsubscribe: () => void;
  readonly #focusListeners = new Set<() => void>();
  readonly #beforeSend: AgentChatOptions["beforeSend"];
  readonly #afterSend: AgentChatOptions["afterSend"];
  readonly #beforeCommand: AgentChatOptions["beforeCommand"];
  readonly #afterCommand: AgentChatOptions["afterCommand"];
  readonly #refSource: string;
  readonly #footerLink: PanelLink | undefined;
  readonly #saveFile: SaveFile;
  readonly #promptStore: PromptStore | undefined;
  readonly #openTools: (() => void) | undefined;
  readonly #openLink: (url: string) => void;
  readonly #supportEmail: string | undefined;
  // Approvals arrive twice: as an event, in order with the turn's other events, and as the broker's request,
  // which carries the answer. Whichever comes second adds the card, so it sits where the event put it.
  readonly #waitingForEvent = new Map<string, PendingApproval>();
  readonly #eventsWithoutRequest = new Set<string>();
  #session: ChatSession | undefined;
  #stop: AbortController | undefined;
  #current: TurnViewModel | undefined;
  #history: TranscriptEntry[][] = [];
  #loadedFrom = 0;
  #title = "";
  #profileUi: Readonly<Record<string, unknown>> = {};
  readonly #languages: Readonly<Record<string, UiStrings>>;
  readonly #automatic: string | readonly string[] | undefined;
  readonly #locked: string | undefined;
  readonly #fixed: UiStrings | undefined;
  readonly #preferences: PreferenceStore;
  #language = AUTOMATIC_LANGUAGE;
  #languageLoaded = false;
  /** The preferences are kept per person: they are read once the agent has started and the person is known. */
  readonly #waitsForPerson: boolean;
  #languagePicked = false;
  #unmarkedPicked = false;
  #settingsOpen = false;
  #aboutOpen = false;
  #toolsOpen = false;
  #reportOpen = false;
  #reportError: ReportedError | undefined;
  readonly #untitled = new Set<string>();
  #turns: readonly TurnViewModel[] = [];
  #attachments: readonly AttachmentViewModel[] = [];
  #skills: readonly SkillOption[] = [];
  #sessions: readonly SessionItem[] = [];
  #input = "";
  #ready = false;
  #busy = false;
  /** The chat the person picked last while it is read; a later pick ("new chat", another chat, deleting it) drops it. */
  #opening: { readonly id: string } | undefined;
  #waitingForSlot = false;
  /** A send or command is on its way but has not started its turn yet: the host's `beforeSend` or the slot still holds it. */
  #held = false;
  /** The start failed: `isStarting` stays false although `openSession` clears the error line. */
  #startFailed = false;
  readonly #turnGate: AgentChatOptions["turnGate"];
  // Steering (sdk 0.3.7): what the person sent while the chat was busy, and how the send that runs ends.
  #pending: readonly PendingMessageViewModel[] = [];
  /** The person stopped what runs: what waits goes back into the composer, unless "Stop and send now" asked for the stop. */
  #stoppedByPerson = false;
  #sendAfterStop = false;
  #beforeSendFailed = false;
  readonly #keptBack = new WeakSet<PendingMessageViewModel>(); // waiting messages that go back into the composer, not out
  /** Until the composer's own text is taken (after `beforeSend`), a second Enter must not keep the same text as a waiting message. */
  #composerHeld = false;
  /** Counts the chats shown here: a new or opened chat is another one. */
  #chat = 0;
  #disposed = false;
  #historyOpen = false;
  #modeMenuOpen = false;
  #reasoningMenuOpen = false;
  #signInRequired = false;
  #error: string | undefined;
  #mode: ToolMode = "ask";
  #bypassAsk: AbortController | undefined;

  constructor(agent: FadenstackAgent, approvals: ApprovalBroker, options: AgentChatOptions) {
    super();
    this.#agent = agent;
    this.#approvals = approvals;
    this.#languages = options.languages ?? builtInStrings;
    this.#automatic = options.automaticLanguage;
    this.#fixed = options.strings ? withStrings(options.strings) : undefined;
    this.#locked = options.lockedLanguage === undefined ? undefined : this.#keyOf(stringsFor(options.lockedLanguage, this.#languages));
    this.#preferences = options.preferences;
    // Stores that keep their data per person (`browserPreferences()`, `browserPromptStore()`) are told whose it is: the principal of
    // the agent's profile once it has started, and nobody's until then.
    const person = () => (agent.isStarted ? { principal: agent.profile.principal } : undefined);
    this.#waitsForPerson = followsPerson(options.preferences);
    if (followsPerson(options.preferences)) options.preferences.followPerson(person);
    if (followsPerson(options.prompts)) options.prompts.followPerson(person);
    this.#batcher = new RenderBatcher(options.scheduler ?? timeoutScheduler, options.renderIntervalMs ?? 33);
    this.#renderers = [...(options.renderers ?? []), citationsRenderer, piiRenderer, picturesUncheckedRenderer, unmarkedRenderer, fallbackRenderer];
    this.#initialTurns = options.initialTurns ?? 30;
    this.#pageSize = options.pageSize ?? 30;
    this.#context = {
      strings: this.#resolve(),
      clipboard: options.clipboard,
      locale: options.locale,
      previewLength: options.previewLength ?? 4000,
      now: options.now ?? (() => new Date()),
      showUnmarked: false,
      saveFile: options.saveFile,
      copyContent: (content) => this.copyContent(content),
      saveMarkedFile: (file, turn) => this.#saveMarkedFile(file, turn),
    };
    this.#saveFile = options.saveFile;
    this.#promptStore = options.prompts;
    this.#openTools = options.openTools;
    this.#beforeSend = options.beforeSend;
    this.#turnGate = options.turnGate;
    this.#afterSend = options.afterSend;
    this.#beforeCommand = options.beforeCommand;
    this.#afterCommand = options.afterCommand;
    this.#refSource = refSource(options.refSource);
    this.#footerLink = options.branding === false ? undefined : footerLink(this.#refSource);
    this.#openLink = options.openLink;
    if (options.supportEmail !== undefined && !isSupportEmail(options.supportEmail)) {
      throw new TypeError("supportEmail must be one plain mail address (no spaces, line breaks, query, several addresses) of at most 254 characters.");
    }
    this.#supportEmail = options.supportEmail;
    this.skillPicker = new SkillPickerViewModel({
      load: (signal) => agent.listSkills(undefined, signal),
      onPick: (skill) => this.#pickSkill(skill),
      skillsAvailable: () => this.canPickSkills,
      ...(options.prompts ? {
        prompts: { list: () => options.prompts!.list(), remove: (id: string) => options.prompts!.remove(id) },
        onPickPrompt: (prompt: SavedPrompt) => this.#pickPrompt(prompt),
      } : {}),
    });
    this.tools = new ToolsViewModel({
      hostTools: () => (agent.isStarted ? agent.tools : []),
      load: (signal) => agent.listServerTools(signal),
      strings: () => this.strings,
    });
    const unsubscribeApprovals = approvals.onRequested((pending) => this.#onApprovalRequested(pending), () => this.#session?.id);
    const unsubscribeOff = agent.onTurnedOffChange(() => this.notify());
    // "Stop everything": a send this chat still holds (waiting for the host's slot, or for its chat to start) ends as stopped, as with
    // this chat's own Stop, so it never goes out after the stop. An open Bypass question ends too, so Bypass cannot switch on after it.
    // The held send counts as a stopped chat, so the result line does not say "Nothing was running."
    const unsubscribeStopped = (agent as unknown as StoppedHere).onStoppedHere(() => {
      const held = this.#held && this.#stop !== undefined && !this.#stop.signal.aborted;
      this.#stoppedByPerson = true; // as this chat's own Stop: waiting messages go back into the composer, never out after the stop
      this.#stop?.abort(abortError());
      this.#bypassAsk?.abort(abortError());
      return held ? 1 : 0;
    });
    this.#unsubscribe = () => {
      unsubscribeApprovals();
      unsubscribeOff();
      unsubscribeStopped();
    };
    this.grants = new GrantsViewModel(agent, approvals, this.#context, {
      stopTurn: () => this.stop(),
      session: () => this.#session,
      switchOnAgain: () => this.startBypass(),
    }, options.grantTickMs);
    this.contentLogging = new ContentLoggingBandViewModel({ agent, strings: () => this.strings });
    this.grants.onBypassEnded(() => void this.#onBypassEnded());
    this.grants.onTicked(() => this.#showBypassTimes());
    // A store that answers at once (localStorage) gives the user's language from the first paint (not one kept per person: whose
    // it is is known when the agent has started).
    if (!this.#waitsForPerson) try {
      const saved = this.#preferences.get(LANGUAGE_PREFERENCE);
      if (!(saved instanceof Promise)) this.#adopt(saved);
    } catch {
      // the store failed: the automatic language
    }
    if (!this.#waitsForPerson) try {
      const unmarked = this.#preferences.get(UNMARKED_PREFERENCE);
      if (!(unmarked instanceof Promise)) this.#context.showUnmarked = unmarked === "1";
    } catch {
      // the store failed: the notice stays off
    }
  }

  /** The person wants to hear of an answer without an AI mark (`faden.unmarked`): off by default, kept per user in the preferences. */
  get showUnmarkedNotice(): boolean {
    return this.#context.showUnmarked === true;
  }

  /** Turns that notice on or off and remembers it. It applies to answers that come after. */
  async setShowUnmarkedNotice(on: boolean): Promise<void> {
    this.#unmarkedPicked = true;
    this.#context.showUnmarked = on;
    this.notify();
    try {
      await this.#preferences.set(UNMARKED_PREFERENCE, on ? "1" : undefined);
    } catch {
      // not remembered: still this chat's choice
    }
  }

  // -- state ----------------------------------------------------------------------------------------

  get agent(): FadenstackAgent {
    return this.#agent;
  }

  get title(): string {
    return this.#title;
  }

  /** The chat's texts, in the language the user picked (or the host's): skins take every label from them. */
  get strings(): UiStrings {
    return this.#context.strings;
  }

  /**
   * The agent's greeting for an empty chat (profile `ui.greeting`), in the panel's language when the definition has
   * it (`ui.languages.<tag>.greeting`).
   */
  get greeting(): string {
    const greeting = this.#ui("greeting");
    return typeof greeting === "string" && greeting ? greeting : this.#title ? this.strings.greetingFallback(this.#title) : "";
  }

  /** The settings' language: `"auto"` (the host's language) or a tag of `languageOptions`. */
  get language(): string {
    return this.#locked ?? this.#language;
  }

  /** The languages to pick from, "Automatic" first; none when the host fixed the texts. */
  get languageOptions(): readonly LanguageOption[] {
    if (this.#fixed) return [];
    const current = this.strings;
    const chosen = this.language;
    return [
      { id: AUTOMATIC_LANGUAGE, label: current.languageAutomatic(stringsFor(this.#automatic, this.#languages).languageName),
        lang: current.language, selected: chosen === AUTOMATIC_LANGUAGE },
      ...Object.entries(this.#languages).map(([id, strings]) => ({ id, label: strings.languageName, lang: strings.language, selected: chosen === id })),
    ];
  }

  /** The user can pick a language: the host did not fix the texts, nor the organisation the language. */
  get canChangeLanguage(): boolean {
    return !this.#fixed && this.#locked === undefined && Object.keys(this.#languages).length > 1;
  }

  /** The organisation fixed the language: the settings show it without a choice. */
  get isLanguageLocked(): boolean {
    return !this.#fixed && this.#locked !== undefined;
  }

  get isSettingsOpen(): boolean {
    return this.#settingsOpen;
  }

  /** About is open (the settings' last item): the agent, the app, the SDK, the server, and links. */
  get isAboutOpen(): boolean {
    return this.#aboutOpen;
  }

  /** The Tools view is open (the settings' item before About): what the agent can use. It opens like About, below the settings' gear. */
  get isToolsOpen(): boolean {
    return this.#toolsOpen;
  }

  /** What About shows, in the panel's language. Links to fadenstack.com carry only `ref` and the SDK's major.minor. */
  get about(): AboutView {
    const agent = this.#agent;
    const profile = agent.isStarted ? agent.profile : undefined;
    return aboutView({
      agent: profile && { name: profile.name, version: profile.version, draft: profile.draft, model: profile.model },
      app: agent.app,
      server: agent.serverClient?.transport.serverUrl,
      refSource: this.#refSource,
    }, this.strings);
  }

  /** "Report a problem" is open: the sheet over the panel (About's button, or a failed turn's link). */
  get isReportProblemOpen(): boolean {
    return this.#reportOpen;
  }

  /**
   * The "Report a problem" sheet, in the panel's language: to whom the report goes, and the lines the mail will contain. Nothing is sent by
   * the SDK; "Write mail" hands a `mailto:` link to the host's `openLink`, "Copy details" puts the text on the clipboard.
   */
  get reportProblem(): ReportProblemView {
    const s = this.strings;
    const mail = this.#reportMail();
    const server = this.#agent.serverClient?.transport.serverUrl;
    const helpHref = mail.to === undefined && server !== undefined ? safely(() => helpLink(server)) : undefined;
    return {
      title: s.reportProblem,
      goesTo: mail.to === undefined ? s.reportAskIt : s.reportGoesTo(mail.to),
      address: mail.to,
      canWriteMail: mail.mailto !== undefined,
      help: helpHref ? { label: s.help, href: helpHref } : undefined,
      contains: s.reportContains,
      preview: mail.mailBody.replace(/\r\n/g, "\n"),
      noChats: s.reportNoChats,
      writeMail: s.reportWriteMail,
      copyDetails: s.copyDetails,
      close: s.close,
      mailto: mail.mailto,
    };
  }

  /**
   * The report as it is now: the facts of the agent, the app and the machine, never anything of the chats. `log` is the browser log's
   * last entries, for the copy only.
   */
  #reportMail(log?: readonly string[]): ReportMail {
    const agent = this.#agent;
    const s = this.strings;
    const about = this.about;
    const governed = agent.connection === "governed";
    const app = agent.app && [agent.app.name.trim(), agent.app.version?.trim()].filter(Boolean).join(" ");
    const server = governed ? agent.serverClient?.transport.serverUrl : undefined;
    const url = governed ? undefined : agent.endpointUrl;
    const dialect = governed ? undefined : agent.endpointDialectName;
    const place = url === undefined ? undefined : safely(() => EndpointCheck.placeOf(url));
    const where = place === EndpointPlace.ThisComputer ? s.reportPlaceThisComputer
      : place === EndpointPlace.LocalNetwork ? s.reportPlaceLocalNetwork : place === EndpointPlace.Internet ? s.reportPlaceInternet : undefined;
    return buildReport({
      address: supportAddress(governed, agent.machinePolicy.supportEmail, this.#supportEmail),
      labels: reportLabels(s),
      facts: {
        app: app || undefined,
        sdkVersion: SDK_VERSION,
        sdk: sdkName(),
        system: describeSystem(),
        mode: governed ? s.reportModeGoverned : s.reportModeOwnAi,
        agent: [about.agent, ...about.agentDetails].filter(Boolean).join(", ") || undefined,
        server: server === undefined ? undefined : safely(() => serverAddress(server)),
        endpoint: dialect && where ? `${dialect}, ${where}` : undefined,
        time: reportTime(this.#context.now()),
        error: this.#reportError,
      },
      log,
    });
  }

  /** The muted "Fadenstack" link on the AI-notice line; undefined when the host turned `branding` off. */
  get footerLink(): PanelLink | undefined {
    return this.#footerLink;
  }

  /** Prompts to start with (profile `ui.suggestions`), in the panel's language when the definition has them. */
  get suggestions(): readonly string[] {
    const suggestions = this.#ui("suggestions");
    return Array.isArray(suggestions) ? suggestions.filter((s): s is string => typeof s === "string").slice(0, 6) : [];
  }

  get turns(): readonly TurnViewModel[] {
    return this.#turns;
  }

  /** Context that goes with the next message (chips in the composer). */
  get attachments(): readonly AttachmentViewModel[] {
    return this.#attachments;
  }

  /** The skills picked for the next message (chips in the composer). */
  get pickedSkills(): readonly SkillOption[] {
    return this.#skills;
  }

  /** The server offers skills: typing `$` in the composer lists them. */
  get canPickSkills(): boolean {
    return this.#agent.isStarted && this.#agent.profile.skills;
  }

  /** The host gave the chat a prompt store (`prompts`): the picker lists the user's prompts and sent messages can be saved as prompts. */
  get canSavePrompts(): boolean {
    return this.#promptStore !== undefined;
  }

  /** The composer can open its list: the server offers skills, or the user has a prompt store. Typing `$` (or `/` at the start) opens it. */
  get canPick(): boolean {
    return this.canPickSkills || this.canSavePrompts;
  }

  /**
   * Keeps a sent message's text as one of the user's prompts. Never throws: the result says whether it was kept and what to
   * tell the user -- "Saved as a prompt", or why not (empty, longer than `MAX_PROMPT_LENGTH`, more than `MAX_PROMPTS`).
   */
  async savePrompt(text: string): Promise<PromptSaveResult> {
    const s = this.strings;
    const store = this.#promptStore;
    if (!store) return { saved: false, message: s.promptNotSaved };
    try {
      await store.save(text);
      return { saved: true, message: s.promptSaved };
    } catch (error) {
      const code = error instanceof PromptStoreError ? error.code : undefined;
      return {
        saved: false,
        message: code === "too_long" ? s.promptTooLong(formatNumber(MAX_PROMPT_LENGTH, this.#context.locale))
          : code === "too_many" ? s.promptsFull(formatNumber(MAX_PROMPTS, this.#context.locale))
          : s.promptNotSaved,
      };
    }
  }

  /**
   * The agent's model sees pictures: a picture can go with a message (`attachPicture`). An agent on the person's own model
   * (standalone) whose vision is not known (null: a connection saved before the check looked at pictures) lets a picture
   * through; only a "no" (false) refuses. With a Fadenstack server the server's word stands: only a "yes" does.
   */
  get canAttachPictures(): boolean {
    if (!this.#agent.isStarted) return false;
    const vision = this.#agent.profile.vision;
    return vision === true || (vision === null && this.#agent.connection === "standalone");
  }

  get isEmpty(): boolean {
    return this.#turns.length === 0;
  }

  /** The chat has something to export: at least one message. */
  get canExport(): boolean {
    return !this.isEmpty;
  }

  /**
   * The open chat as a Markdown document: its title (a translated "Chat" without one), the date in the chat's locale, then every
   * turn in order -- the person's message, the titles of the skills and attachments that went with it, the agent's answer, and one
   * line per tool call. Reasoning, approval cards and the content of attachments are not in it. Earlier turns that are not
   * shown yet are in it too.
   */
  exportMarkdown(): string {
    const earlier = this.#history.slice(0, this.#loadedFrom).map((t) => buildTurn(t, this.#context, this));
    const turns = [...earlier, ...this.#turns];
    return chatToMarkdown({
      title: this.#chatTitle(), agent: this.#title, date: turns[0]?.timestamp ?? this.#context.now(),
      locale: this.#context.locale, strings: this.strings, turns,
    });
  }

  /** The file name `saveChatMarkdown` uses: the title's letters and digits, spaces as hyphens, at most 60 characters, `.md`; `chat.md` without a title. */
  get exportFileName(): string {
    return chatFileName(this.#chatTitle());
  }

  /** Saves `exportMarkdown()` through the host's `saveFile` (`text/markdown`). Nothing happens for an empty chat. The settings close. */
  async saveChatMarkdown(): Promise<void> {
    this.#settingsOpen = false;
    this.notify();
    if (!this.canExport) return;
    try {
      // The file is handed on like a copy: marked in its front matter through the agent's marking; refused, or the marking failed
      // on its own, it is not saved (0.3.4: a failed marking saved the file as it was).
      let content = this.exportMarkdown();
      let marked: MarkedCopy | undefined;
      try {
        marked = await this.#agent.markCopy({
          text: content, file: true, ...(this.#session ? { chat: this.#session.id } : {}), ...(this.#turns.at(-1)?.id ? { turn: this.#turns.at(-1)!.id! } : {}),
        });
      } catch {
        marked = undefined;
      }
      if (!marked || marked.refused) {
        this.#error = this.strings.exportRefused;
        this.notify();
        return;
      }
      content = marked.text;
      await this.#saveFile({ name: this.exportFileName, type: "text/markdown", content });
      if (marked.markingOff || marked.unsigned) {
        // saved without the mark (the organisation's server adds none, or the own AI's device could not sign it): the person is told
        this.#error = marked.unsigned ? this.strings.unsignedNote : this.strings.unmarkedNote;
        this.notify();
      }
    } catch {
      // the host could not save: the person sees what the host shows
    }
  }

  /**
   * Saves a file that cannot carry the mark (a table as CSV) through the agent's marking: as it is, once its signed record is made;
   * refused when that record cannot be made or the marking failed (nothing is saved).
   */
  async #saveMarkedFile(file: FileToSave, turn: string | undefined): Promise<SaveResult> {
    let marked: MarkedCopy;
    try {
      marked = await this.#agent.markCopy({
        text: file.content, file: true, mediaType: file.type, ...(this.#session ? { chat: this.#session.id } : {}), ...(turn ? { turn } : {}),
      });
    } catch {
      return "refused";
    }
    if (marked.refused) return "refused";
    try {
      await this.#saveFile(file);
      return marked.markingOff ? "unmarked" : marked.unsigned ? "unsigned" : "saved";
    } catch {
      return "failed";
    }
  }

  /** The chat's own title: the history's name for it, or the first message; empty before there is one. */
  #chatTitle(): string {
    const id = this.#session?.id;
    const item = id ? this.#sessions.find((s) => s.id === id) : undefined;
    const title = item && !this.#untitled.has(item.id) ? item.title : this.#turns[0]?.userText ?? "";
    return (title.split(/\r?\n/).find((line) => line.trim()) ?? "").trim().slice(0, 60);
  }

  /** Older turns of an opened session that are not shown yet. */
  get hasEarlierTurns(): boolean {
    return this.#loadedFrom > 0;
  }

  get sessions(): readonly SessionItem[] {
    return this.#sessions;
  }

  get currentSessionId(): string | undefined {
    return this.#session?.id;
  }

  /**
   * The session this chat shows; undefined before its first message and after "new chat". A host that offers a grant in
   * this chat (`session.offerWork`, `session.startBypass`) uses this one, so the card lands in this chat and the grant
   * belongs to its conversation.
   */
  get session(): ChatSession | undefined {
    return this.#session;
  }

  get input(): string {
    return this.#input;
  }

  get canSend(): boolean {
    return this.#ready && !this.#busy && !this.#opening && !this.isAgentOff && this.#input.trim().length > 0;
  }

  /**
   * Whether the composer's message can be sent while a turn runs (steering, sdk 0.3.7, after VS Code Copilot): after the turn's
   * current step (`steer`, what Enter does then), when the answer is finished (`queue`), or at once after a stop (`stopAndSend`).
   */
  get canSteer(): boolean {
    return this.#ready && this.#busy && !this.#composerHeld && !this.#opening && !this.isAgentOff && this.#input.trim().length > 0;
  }

  /**
   * The messages sent while the chat was busy, in the order they go out: those for after the current step first, then those for
   * when the answer is finished. When the turn ends they are sent. After a plain Stop they go back into the composer instead, so
   * nothing the person stopped runs on, and nothing they wrote is lost.
   */
  get pending(): readonly PendingMessageViewModel[] {
    return this.#pending;
  }

  get hasPending(): boolean {
    return this.#pending.length > 0;
  }

  /**
   * The organisation turned this agent off (`FadenstackAgent.turnedOff`): the chat shows `agentOffText` with "Check again"
   * (`checkAgain()`), and the composer is disabled. .NET: `AgentChatViewModel.IsAgentOff`.
   */
  get isAgentOff(): boolean {
    return this.#agent.turnedOff;
  }

  /** The notice: "Your organisation turned this agent off." in the panel's language. */
  get agentOffText(): string {
    return this.strings.agentTurnedOff;
  }

  /** The label of the button under the notice. */
  get checkAgainText(): string {
    return this.strings.agentTurnedOffCheckAgain;
  }

  /** The composer takes input: the chat is ready and the agent is not off. */
  get isInputEnabled(): boolean {
    return this.#ready && !this.isAgentOff;
  }

  /** "Check again": reads the agent's profile again (`FadenstackAgent.checkAgain`); `enabled: true` clears the notice. */
  async checkAgain(): Promise<void> {
    try {
      await this.#agent.checkAgain();
    } catch {
      // the server cannot be reached: the notice stays, and the person can try again
    }
    this.notify();
  }

  /**
   * The notices about earlier data on this device that the agent did not open, in the panel's language: earlier data that may
   * belong to more than one sign-in (`FadenstackAgent.earlierDataSetAside`), and the same sign-in's data under another server
   * address (`earlierDataOtherAddress`). The panel shows them above the composer with one OK button (`dismissEarlierData`).
   * .NET: `AgentChatViewModel.EarlierDataSetAside`.
   */
  get earlierDataNotices(): readonly string[] {
    if (!this.#agent.isStarted) return [];
    return [
      ...(this.#agent.earlierDataSetAside ? [this.strings.earlierDataSetAside] : []),
      ...(this.#agent.earlierDataOtherAddress ? [this.strings.earlierDataOtherAddress] : []),
    ];
  }

  /** The label of the button under those notices. */
  get earlierDataDismissText(): string {
    return this.strings.earlierDataDismiss;
  }

  /** The panel has drawn the notices: each counts as told (`FadenstackAgent.earlierDataShown`). The SDK's panels call it. */
  earlierDataShown(): void {
    this.#agent.earlierDataShown();
  }

  /** OK: the notices go (`FadenstackAgent.acknowledgeEarlierDataSetAside`). */
  dismissEarlierData(): void {
    this.#agent.acknowledgeEarlierDataSetAside();
    this.notify();
  }

  get isReady(): boolean {
    return this.#ready;
  }

  /**
   * The panel is still starting: not ready, no start error and the agent is not off. The composer shows `toolsStateStarting`
   * beside the disabled Send button, so a person knows why. It changes with `notify()`. .NET: `AgentChatViewModel.IsStarting`.
   */
  get isStarting(): boolean {
    return !this.#ready && !this.#startFailed && this.#error === undefined && !this.isAgentOff;
  }

  /** A message is on its way: the host's `beforeSend` or its turn is running. */
  get isBusy(): boolean {
    return this.#busy;
  }

  /** The turn is held back by the host's `turnGate` until a slot is free. */
  get isWaitingForSlot(): boolean {
    return this.#waitingForSlot;
  }

  get isHistoryOpen(): boolean {
    return this.#historyOpen;
  }

  get isModeMenuOpen(): boolean {
    return this.#modeMenuOpen;
  }

  /** The agent needs a sign-in first (the host shows its sign-in, then calls `initialize`). */
  get signInRequired(): boolean {
    return this.#signInRequired;
  }

  get error(): string | undefined {
    return this.#error;
  }

  get toolMode(): ToolMode {
    return this.#mode;
  }

  /**
   * The picker's modes; those above the ceiling the server sets cannot be picked. Bypass is listed only where the server
   * offers it to this agent now (and within the ceiling), or while this chat runs in it.
   */
  get toolModes(): readonly ToolModeOption[] {
    const ceiling = this.#agent.ceiling;
    const modes: readonly ToolMode[] = this.#agent.isStarted && (this.#mode === "bypass"
      || (this.#agent.bypassOffered && narrowestMode("bypass", ceiling) === "bypass")) ? [...TOOL_MODES, "bypass"] : TOOL_MODES;
    return modes.map((mode) => ({
      mode,
      label: this.strings.modes[mode].label,
      description: this.strings.modes[mode].description,
      available: narrowestMode(mode, ceiling) === mode,
    }));
  }

  #modeText(mode: ToolMode): { label: string; description: string } {
    return this.strings.modes[mode];
  }

  /** What the current mode means, without a ceiling. */
  get toolModeDescription(): string {
    return this.#modeText(this.#mode).description;
  }

  /**
   * What the pick means here, including a limit the server sets: the agent's own highest level (its author's word) or the
   * organisation's ceiling, each said as what it is (38 §7).
   */
  get toolModeHint(): string {
    const ceiling = this.#agent.ceiling;
    const effective = narrowestMode(this.#mode, ceiling);
    const description = this.toolModeDescription;
    if (effective === this.#mode) return description;
    const label = this.#modeText(effective).label;
    const max = this.#agent.isStarted ? this.#agent.profile.toolModes?.max : undefined;
    return max === ceiling ? this.strings.limitedByAgent(description, label) : this.strings.limitedTo(description, label);
  }

  // -- how long the agent thinks (.NET `AgentChatViewModel.Reasoning*`) ----------------------------------

  /**
   * Whether the thinking pill and its menu show: not for an agent that offers no level (a standalone agent whose dialect sends no
   * thinking switch, so a pick would change nothing). Before the agent started the pill shows, as before.
   */
  get offersReasoning(): boolean {
    return !this.#agent.isStarted || this.#agent.reasoningChoices.levels.length > 0;
  }

  /**
   * The levels of thinking the agent offers (Auto, Off, and Low, Medium and High up to the maximum its profile's
   * `ui.reasoning` sets); empty until it started. Each carries its text in the panel's language.
   */
  get reasoningOptions(): readonly ReasoningOption[] {
    if (!this.#agent.isStarted) return [];
    const level = this.reasoningLevel;
    return this.#agent.reasoningChoices.levels.map((l) => this.#reasoningOption(l, l === level));
  }

  /**
   * The level new messages think at: this chat's (fixed at its turn's start, else the person's pick, kept for them and this agent
   * on this device, else Auto), each lowered to the server's maximum. A change applies from the next message.
   */
  get reasoningLevel(): ReasoningLevel {
    return this.#session ? this.#session.reasoning : this.#agent.reasoning;
  }

  /** The option for `reasoningLevel`; undefined until the agent started. A level the agent starts at but does not list still shows as it is. */
  get selectedReasoning(): ReasoningOption | undefined {
    if (!this.#agent.isStarted) return undefined;
    return this.reasoningOptions.find((o) => o.selected) ?? this.#reasoningOption(this.reasoningLevel, true);
  }

  /** The thinking menu is open (presentation state, so a skin needs no state of its own). */
  get isReasoningMenuOpen(): boolean {
    return this.#reasoningMenuOpen;
  }

  /** The bare level beside the pill's icon: "Low". The full wording is `reasoningAutomationName` and `reasoningToolTip`. */
  get reasoningPillText(): string {
    return this.selectedReasoning?.label ?? "";
  }

  /** The pill's name for screen readers, in full: "Thinking: Off". */
  get reasoningAutomationName(): string {
    const option = this.selectedReasoning;
    return option ? this.strings.reasoningPill(option.label) : this.strings.reasoningMenu;
  }

  /** The pill's tooltip: what it is, its state in full, and what the state means. */
  get reasoningToolTip(): string {
    const option = this.selectedReasoning;
    return option ? `${this.strings.reasoningMenu}\n${this.strings.reasoningPill(option.label)}. ${option.description}` : this.strings.reasoningMenu;
  }

  /** What the pick means, in one line. */
  get reasoningHint(): string {
    return this.selectedReasoning?.description ?? "";
  }

  setReasoningMenuOpen(open: boolean): void {
    if (this.#reasoningMenuOpen === open) return;
    this.#reasoningMenuOpen = open;
    this.notify();
  }

  /**
   * The person's pick: new messages think at `level` from the next one on (a running turn is not changed); it is kept for them
   * and this agent. The menu closes. A level the agent does not offer (above the server's maximum) changes nothing.
   */
  async selectReasoning(level: ReasoningLevel): Promise<void> {
    this.#reasoningMenuOpen = false;
    if (!this.reasoningOptions.some((o) => o.level === level) || level === this.reasoningLevel) {
      this.notify();
      return;
    }
    if (this.#session) this.#session.reasoning = level;
    this.notify();
    try {
      await this.#agent.setReasoning(level);
    } catch {
      // the pick still holds for this chat; it is just not remembered
    }
    this.notify();
  }

  #reasoningOption(level: ReasoningLevel, selected: boolean): ReasoningOption {
    const s = this.strings;
    // The check found the model thinks although Off is sent (F10): Off says what it really does.
    const thinks = level === "off" ? this.#agent.reasoningChoices.thinksWhenOff : undefined;
    const description = thinks === "lowest" ? s.reasoningOffLowest : thinks === "always" ? s.reasoningOffStillThinks : s.reasoningDescription[level];
    return { level, label: s.reasoningLabel[level], description, selected };
  }

  // -- actions --------------------------------------------------------------------------------------

  /** The language and the notice the user picked before, from the preferences; a store kept per person is read once the agent has started. */
  async #readPreferences(): Promise<void> {
    if (this.#waitsForPerson && !this.#agent.isStarted) return;
    if (!this.#languageLoaded) {
      try {
        this.#adopt(await this.#preferences.get(LANGUAGE_PREFERENCE));
      } catch {
        // the store failed: the automatic language
      }
    }
    if (!this.#unmarkedPicked) {
      try {
        this.#context.showUnmarked = (await this.#preferences.get(UNMARKED_PREFERENCE)) === "1";
      } catch {
        // the store failed: the notice stays off
      }
    }
  }

  /** Starts the agent (profile, tools) and reads the session list; first, the language the user picked before. */
  async initialize(): Promise<void> {
    await this.#readPreferences();
    this.#error = undefined;
    this.#startFailed = false;
    this.#signInRequired = false;
    this.notify();
    try {
      await this.#agent.start();
      await this.#readPreferences(); // a store kept per person knows whose it is now
      const profile = this.#agent.profile;
      this.#adoptUserLanguage(profile.user?.language ?? null);
      this.#title = profile.name;
      this.#profileUi = profile.ui;
      this.#mode = this.#startMode();
      await this.refreshSessions();
      this.#ready = true;
      await this.#refreshGrants();
    } catch (error) {
      if (error instanceof FadenstackSignInRequiredError) this.#signInRequired = true;
      this.#error = failureText(this.strings, error);
      if (!this.#ready) this.#startFailed = true;
    }
    this.notify();
  }

  /** The composer's text; a `$` at its end (or `/` as the whole of it) opens the skill picker, narrowed by what follows. */
  setInput(text: string): void {
    if (this.#input === text) return;
    this.#input = text;
    const token = this.canPick ? skillToken(text) : undefined;
    if (token) this.skillPicker.show(token.query);
    else this.skillPicker.close();
    this.notify();
  }

  /**
   * Sends a message (the composer's when none is given), after the host's `beforeSend`; settles when its turn has
   * ended and been shown. A new message clears the last `error`. Nothing is sent while a chat opens: the message stays in
   * the composer until the chat it goes to is shown.
   */
  send(text: string = this.#input): Promise<void> {
    return this.#send(text);
  }

  /** Enter in the composer: sends the message when the chat is idle, and while a turn runs sends it after the current step. */
  async submit(): Promise<void> {
    if (this.#busy) this.steer();
    else if (this.canSend) await this.send();
  }

  /** While a turn runs: the composer's message goes after the turn's current step, which ends the turn there. */
  steer(): boolean {
    return this.#addPending("steer");
  }

  /** While a turn runs: the composer's message goes when the turn has ended by itself. */
  queue(): boolean {
    return this.#addPending("queue");
  }

  /** While a turn runs: stops it and sends the composer's message at once. */
  stopAndSend(): boolean {
    if (!this.#addPending("steer", true)) return false;
    this.#sendAfterStop = true;
    this.stop();
    return true;
  }

  /** Takes a waiting message out of `pending`: it is not sent. */
  removePending(message: PendingMessageViewModel): void {
    if (!this.#pending.includes(message)) return;
    this.#pending = this.#pending.filter((p) => p !== message);
    this.notify();
  }

  // A waiting message (`taken`) brings its own attachments, context and skills; the composer's stay for the next message.
  async #send(text: string, taken?: PendingMessageViewModel): Promise<void> {
    const message = text.trim();
    if (!message || !this.#ready || this.#busy || this.#opening) return;
    const own: AttachmentViewModel[] = []; // what `beforeSend` adds to this message alone
    const outgoing: OutgoingMessage = {
      text: message,
      attach: (content) => {
        const chip = content instanceof AttachmentViewModel ? content : AttachmentViewModel.fromContent(content);
        own.push(chip);
        return chip;
      },
    };
    const stop = new AbortController();
    this.#stop = stop;
    this.#resetSteering();
    this.#composerHeld = !taken && message === this.#input.trim();
    let atOnce: readonly AttachmentViewModel[] = []; // added to the composer by `beforeSend` itself
    this.#held = true;
    this.#busy = true;
    this.#error = undefined;
    let turn: TurnViewModel | undefined;
    let lease: TurnLease | undefined;
    try {
      if (this.#beforeSend) {
        this.notify();
        try {
          const held = new Set(this.#attachments);
          const preparing = this.#beforeSend(outgoing, stop.signal);
          // Before its first await the host alone can have added: nobody else acts in between.
          atOnce = this.#attachments.filter((a) => !a.implicit && !held.has(a));
          await preparing;
          stop.signal.throwIfAborted();
        } catch (error) {
          if (!stop.signal.aborted) {
            this.#error = hostErrorText(this.strings, error);
            this.#beforeSendFailed = true; // nothing else that waits goes either
          }
          // A waiting message is not sent: after a stop it goes back now; after the host's error, with all that waits (`#afterTurn`).
          if (taken && stop.signal.aborted) this.#restore([taken]);
          else if (taken) this.#pending = [taken, ...this.#pending];
          return;
        }
      }
      let attached: readonly AttachmentViewModel[];
      let skills: readonly SkillOption[];
      if (!taken) {
        if (message === this.#input.trim()) this.#input = "";
        this.skillPicker.close();
        // A live chip whose item is also kept goes once, as the kept chip.
        const keptIds = new Set(this.#attachments.filter((a) => !a.implicit && a.id).map((a) => a.id));
        attached = this.#attachments.filter((a) => a.sends && !(a.implicit && a.id && keptIds.has(a.id)));
        this.#attachments = this.#attachments.filter((a) => a.implicit);
        skills = this.#skills;
        this.#skills = [];
      } else {
        // A waiting message takes what it took when it was sent, and what `beforeSend` added for it; the composer's other
        // chips, added meanwhile, stay for the next message.
        const added = atOnce.filter((a) => this.#attachments.includes(a));
        this.#attachments = this.#attachments.filter((a) => !added.includes(a));
        attached = [...taken.took.attachments, ...added, ...taken.took.context];
        skills = taken.took.skills;
      }
      attached = [...attached, ...own.filter((a) => a.sends && !attached.includes(a))];
      this.#composerHeld = false;
      const chips: AttachmentChip[] = [
        ...skills.map((s): AttachmentChip => ({ title: s.name, subtitle: undefined, skill: true })),
        ...attached.map((a): AttachmentChip => (a.image ? { title: a.title, subtitle: a.subtitle, image: a.image } : { title: a.title, subtitle: a.subtitle })),
      ];
      turn = new TurnViewModel(this.#context, this, message, this.#context.now(), chips);
      this.#turns = [...this.#turns, turn];
      this.#current = turn;
      this.notify();
      if (this.#turnGate) {
        this.#waitingForSlot = true;
        turn.setWaitingForSlot(true);
        this.notify();
        try {
          lease = await this.#turnGate(stop.signal);
          stop.signal.throwIfAborted();
        } catch (error) {
          const waiting = turn;
          this.#batcher.enqueue(() => stop.signal.aborted ? waiting.stop() : waiting.fail(hostErrorText(this.strings, error), errorForReport(error)));
          await this.#batcher.whenFlushed();
          return;
        } finally {
          this.#waitingForSlot = false;
          turn.setWaitingForSlot(false);
        }
      }
      this.#held = false;
      await this.#runTurn(turn, message, attached, skills, this.#mode, stop.signal);
      await this.#batcher.whenFlushed();
    } finally {
      releaseLease(lease);
      this.#current = undefined;
      this.#held = false;
      this.#stop = undefined;
      this.#composerHeld = false;
      this.#busy = false;
      this.#endSteering(); // before the host's `afterSend`: a send from it starts its own
      if (turn) this.#touchSession(message);
      this.#runAfterSend(outgoing);
      this.#afterTurn();
      this.notify();
    }
  }

  /**
   * Runs a concrete host command through the SDK's current policy/approval path without a model call.
   * Shares busy/Stop/approval rendering with chat, while preserving its draft, skills and attachments.
   * History commands cannot be retried as a prompt or replayed automatically from a transcript.
   * Undefined when nothing was started: the chat is not ready, is busy or is opening a chat.
   */
  async invokeTool(name: string, args: Record<string, unknown>, options: ChatCommandOptions = {}): Promise<HostCommandResult | undefined> {
    if (!this.#ready || this.#busy || this.#opening) return undefined;
    const label = options.label;
    if (label !== undefined && (typeof label !== "string" || !label.trim() || label.length > 200 || /[\x00-\x1f\x7f]/.test(label))) throw new TypeError("A command label must be a single line of at most 200 characters.");
    const command: OutgoingCommand = Object.freeze({ name, origin: options.origin ?? "user_command", ...(label ? { label: label.trim() } : {}) });
    const stop = new AbortController();
    this.#stop = stop;
    this.#resetSteering();
    this.#held = true;
    this.#busy = true;
    this.#error = undefined;
    let turn: TurnViewModel | undefined;
    let result: HostCommandResult | undefined;
    this.notify();
    try {
      const snapshot = structuredClone(args);
      await this.#beforeCommand?.(command, stop.signal);
      stop.signal.throwIfAborted();
      turn = new TurnViewModel(this.#context, undefined, command.label ?? name, this.#context.now());
      this.#turns = [...this.#turns, turn];
      this.#current = turn;
      this.notify();
      if (!this.#session) this.#session = await this.#agent.startSession(this.#mode);
      stop.signal.throwIfAborted();
      this.#session.toolMode = this.#mode;
      this.#held = false;
      for await (const event of this.#session.streamTool(name, snapshot, { origin: command.origin, signal: stop.signal, ...(command.label ? { label: command.label } : {}) })) {
        this.#apply(turn, event);
        if (event.type === "tool_completed") result = { turnId: event.turnId, callId: event.callId, outcome: event.outcome, result: event.result };
      }
    } catch (error) {
      if (this.#choseToStop(stop.signal, error)) this.#stoppedByPerson = true;
      if (turn) {
        const active = turn;
        this.#batcher.enqueue(() => this.#choseToStop(stop.signal, error) ? active.stop() : active.fail(this.#errorText(error), errorForReport(error), refusedByRule(error)));
      } else if (!stop.signal.aborted) this.#error = hostErrorText(this.strings, error); // no turn yet: the host's beforeCommand threw
      if (error instanceof FadenstackSignInRequiredError) this.#signInRequired = true;
    } finally {
      await this.#batcher.whenFlushed();
      this.#current = undefined;
      this.#held = false;
      this.#stop = undefined;
      this.#busy = false;
      this.#endSteering();
      if (turn) this.#touchSession(command.label ?? name);
      try { this.#afterCommand?.(command); } catch (error) { this.#error = hostErrorText(this.strings, error); }
      this.#afterTurn(); // a message sent while the command ran goes now
      this.notify();
    }
    return result;
  }

  /** Stops the running turn (Esc). What waits in `pending` goes back into the composer, with the draft, and nothing is sent. */
  stop(): void {
    this.#stoppedByPerson = true;
    if (!this.#sendAfterStop) this.#returnPending(); // at once: what the person sees in the composer is all that is left
    this.#stop?.abort(abortError());
  }

  #resetSteering(): void {
    this.#stoppedByPerson = false; // a stop belongs to the send it ended
    this.#sendAfterStop = false;
    this.#beforeSendFailed = false;
  }

  // The composer's message waits in `pending`; a steer also asks the running turn to end after its step.
  #addPending(kind: PendingKind, first = false): boolean {
    const text = this.#input.trim();
    if (!this.canSteer) return false;
    // It takes what the composer holds now: the attachments and skills, and the context read now (not when it goes out).
    const attachments = this.#attachments.filter((a) => !a.implicit);
    const keptIds = new Set(attachments.filter((a) => a.id).map((a) => a.id));
    const context = this.#attachments.filter((a) => a.implicit && a.sends && !(a.id && keptIds.has(a.id))).map(readNow);
    this.#attachments = this.#attachments.filter((a) => a.implicit);
    const skills = this.#skills;
    this.#skills = [];
    const message = new PendingMessageViewModel(text, kind, () => this.strings, { attachments, context, skills, chat: this.#chat });
    // Steers go ahead of queued messages, in the order they came.
    const at = first ? 0 : kind === "steer" ? this.#pending.filter((p) => p.kind === "steer").length : this.#pending.length;
    this.#pending = [...this.#pending.slice(0, at), message, ...this.#pending.slice(at)];
    this.#input = "";
    this.skillPicker.close();
    // Refused while the turn waits for its slot or the host: the message then goes when the turn ends.
    if (kind === "steer") this.#session?.requestYield();
    this.notify();
    return true;
  }

  // A send or command has ended. After a plain Stop, or after the host refused the message, what waits now is to go back.
  #endSteering(): void {
    if ((this.#stoppedByPerson && !this.#sendAfterStop) || this.#beforeSendFailed) for (const p of this.#pending) this.#keptBack.add(p);
    this.#resetSteering();
  }

  // Then the waiting messages go, the steers first and as one message (joined by a blank line, as VS Code joins them), then one
  // queued message per turn. What is to go back, or when the chat cannot send, goes into the composer.
  #afterTurn(): void {
    if (this.#busy) return; // the host's `afterSend` or `afterCommand` sent at once: what waits stays until that has ended
    // A stop here came from the host's own callback ("Stop everything"). Never into another chat (that callback may open one).
    const noneGo = this.#stoppedByPerson || this.#disposed || !this.#ready || this.isAgentOff || !!this.#opening
      || this.#pending.some((p) => p.took.chat !== this.#chat);
    const back = this.#pending.filter((p) => noneGo || this.#keptBack.has(p));
    if (back.length > 0) {
      this.#pending = this.#pending.filter((p) => !back.includes(p));
      this.#restore(back);
    }
    const waiting = this.#pending;
    if (waiting.length === 0) return;
    let steers = 0;
    while (waiting[steers]?.kind === "steer") steers++;
    const taken = waiting.slice(0, Math.max(1, steers));
    this.#pending = waiting.slice(taken.length);
    const text = taken.map((p) => p.text).join("\n\n");
    const skills = taken.flatMap((p) => p.took.skills);
    const message = new PendingMessageViewModel(text, taken[0]!.kind, () => this.strings, {
      attachments: taken.flatMap((p) => p.took.attachments),
      context: taken[taken.length - 1]!.took.context, // the newest reading
      skills: skills.filter((s, i) => skills.findIndex((x) => x.slug === s.slug) === i),
      chat: this.#chat,
    });
    // Started at once: `#send` is busy before its first await, so no other send can come in between.
    void this.#send(text, message);
  }

  #returnPending(): void {
    const waiting = this.#pending;
    if (waiting.length === 0) return;
    this.#pending = [];
    this.#restore(waiting);
  }

  // Waiting messages that do not go: their texts into the composer, before the draft, and their attachments and skills back.
  #restore(waiting: readonly PendingMessageViewModel[]): void {
    const draft = this.#input.trim();
    this.#input = [...waiting.map((p) => p.text), ...(draft ? [draft] : [])].join("\n\n");
    for (const a of waiting.flatMap((p) => p.took.attachments)) {
      // Its item may have been kept again while the message waited.
      if (!this.#attachments.includes(a) && !this.#keptCopy(a.id)) this.#attachments = [...this.#attachments, a];
    }
    for (const skill of waiting.flatMap((p) => p.took.skills)) {
      if (!this.#skills.some((s) => s.slug === skill.slug)) this.#skills = [...this.#skills, skill];
    }
    this.notify();
  }

  /** Starts a new chat; the session is created with its first message. */
  newChat(): void {
    if (this.#busy) return;
    this.#opening = undefined; // picked last: a chat still opening is dropped
    this.#leaveBypass();
    this.#chat++;
    this.#session = undefined;
    this.#history = [];
    this.#loadedFrom = 0;
    this.#turns = [];
    this.#stopReads(); // a keep still reading would add its chip to the new chat
    this.#attachments = this.#attachments.filter((a) => a.implicit);
    this.#skills = [];
    this.#mode = this.#startMode();
    this.#sessions = this.#sessions.map((s) => ({ ...s, isCurrent: false }));
    this.grants.tick();
    this.notify();
  }

  /**
   * Opens a session from this device: its latest turns first. The chat picked last wins: an open still running when the
   * person picks another chat or "new chat" is dropped, and nothing is sent until the open ends.
   */
  async openSession(sessionId: string): Promise<void> {
    if (this.#busy) return;
    const run = { id: sessionId };
    this.#opening = run;
    this.#error = undefined;
    this.notify();
    try {
      const session = await this.#agent.openSession(sessionId);
      if (this.#opening !== run || this.#busy) return; // checked again after the wait: a later pick won
      this.#leaveBypass();
      const grouped = groupTurns(session.transcript);
      const from = Math.max(0, grouped.length - this.#initialTurns);
      this.#chat++;
      this.#session = session;
      this.#history = grouped;
      this.#loadedFrom = from;
      this.#turns = grouped.slice(from).map((t) => buildTurn(t, this.#context, this));
      // Parallel chats never break: a chat opened again whose Bypass still lives is in Bypass; one whose Bypass is gone is not.
      this.#mode = session.toolMode === "bypass" && !session.bypass ? this.#startMode() : session.toolMode;
      if (this.#mode !== session.toolMode) session.toolMode = this.#mode;
      this.#historyOpen = false;
      this.#markCurrent();
      this.grants.tick();
    } catch (error) {
      if (this.#opening === run) this.#error = failureText(this.strings, error);
    } finally {
      if (this.#opening === run) this.#opening = undefined;
      this.notify();
    }
  }

  /** Shows the next page of older turns. */
  loadEarlier(): void {
    if (this.#loadedFrom === 0) return;
    const from = Math.max(0, this.#loadedFrom - this.#pageSize);
    const older = this.#history.slice(from, this.#loadedFrom).map((t) => buildTurn(t, this.#context, this));
    this.#turns = [...older, ...this.#turns];
    this.#loadedFrom = from;
    this.notify();
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (this.#busy && sessionId === this.#session?.id) return;
    await this.#agent.deleteSession(sessionId);
    if (sessionId === this.#opening?.id) this.#opening = undefined; // a deleted chat is not opened after all
    this.#sessions = this.#sessions.filter((s) => s.id !== sessionId);
    if (sessionId === this.#session?.id) this.newChat();
    this.notify();
  }

  async refreshSessions(): Promise<void> {
    const now = this.#context.now();
    const sessions = await this.#agent.listSessions();
    this.#untitled.clear();
    this.#sessions = sessions.map((s) => {
      const lastActivity = new Date(s.lastActivity);
      if (!s.title) this.#untitled.add(s.id);
      return {
        id: s.id,
        title: s.title ?? this.strings.newChat,
        lastActivity,
        whenText: formatWhen(lastActivity, now, this.strings.yesterday, this.#context.locale),
        isCurrent: s.id === this.#session?.id,
        bypassText: "",
      };
    });
    this.#showBypassTimes();
    this.notify();
  }

  async toggleHistory(): Promise<void> {
    this.#historyOpen = !this.#historyOpen;
    this.notify();
    if (this.#historyOpen) await this.refreshSessions();
  }

  setHistoryOpen(open: boolean): void {
    if (this.#historyOpen === open) return;
    this.#historyOpen = open;
    this.notify();
  }

  setSettingsOpen(open: boolean): void {
    if (this.#settingsOpen === open && !(open && this.#aboutOpen)) return;
    this.#settingsOpen = open;
    if (open) {
      this.#aboutOpen = false;
      this.#reportOpen = false;
      this.#closeTools();
      void this.grants.load().catch(() => undefined); // Settings -> Approvals as it is now
    }
    this.notify();
  }

  /** Opens or closes About; opening it closes the settings it is picked from. */
  setAboutOpen(open: boolean): void {
    if (this.#aboutOpen === open && !(open && (this.#settingsOpen || this.#reportOpen))) return;
    this.#aboutOpen = open;
    if (open) {
      this.#settingsOpen = false;
      this.#reportOpen = false;
      this.#reasoningMenuOpen = false;
      this.#closeTools();
    }
    this.notify();
  }

  /**
   * The settings' "Tools" item: the host's Tools page when it gave `openTools` (the settings close first), else the read-only
   * panel below the gear.
   */
  pickTools(): void {
    const open = this.#openTools;
    if (!open) {
      this.setToolsOpen(true);
      return;
    }
    this.setSettingsOpen(false);
    open();
  }

  /** Opens or closes Tools; opening closes the settings it is picked from (and About) and reads the server's list. */
  setToolsOpen(open: boolean): void {
    if (this.#toolsOpen === open && !(open && (this.#settingsOpen || this.#aboutOpen || this.#reportOpen))) return;
    if (open) {
      this.#toolsOpen = true;
      this.#settingsOpen = false;
      this.#aboutOpen = false;
      this.#reportOpen = false;
      this.#reasoningMenuOpen = false;
      void this.tools.load();
    } else {
      this.#closeTools();
    }
    this.notify();
  }

  #closeTools(): void {
    if (!this.#toolsOpen) return;
    this.#toolsOpen = false;
    this.tools.cancel();
  }

  /** Copies About as text lines (the agent, its version and model, the app, the SDK, the server); false when the clipboard refused. */
  async copyAboutDetails(): Promise<boolean> {
    try {
      await this.#context.clipboard.setText(this.about.text);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Opens "Report a problem": About's button, or a failed turn's link (`error`: its code, and the server's request id where the error has
   * one). Opening it closes the settings, About and Tools it was picked from.
   */
  openReportProblem(error?: ReportedError): void {
    this.#reportError = error && (error.code || error.requestId) ? { code: error.code, requestId: error.requestId } : undefined;
    this.#reportOpen = true;
    this.#settingsOpen = false;
    this.#aboutOpen = false;
    this.#reasoningMenuOpen = false;
    this.#closeTools();
    this.notify();
  }

  /** Closes "Report a problem"; the error it was opened for is forgotten. */
  closeReportProblem(): void {
    if (!this.#reportOpen) return;
    this.#reportOpen = false;
    this.#reportError = undefined;
    this.notify();
  }

  /**
   * Copies the report as text: the address and the subject (no address line in governed mode without the policy's key), the mail's
   * lines, and, where the agent has a browser log (`useBrowserLog`), after them its last 50 entries. False when the clipboard refused.
   * The mail never carries log entries.
   */
  async copyReportDetails(): Promise<boolean> {
    try {
      let log: string[] | undefined;
      try {
        const entries = await this.#agent.browserLog?.entries();
        if (entries) log = recentLogLines(entries);
      } catch {
        // an unreadable log: the copy goes without it
      }
      await this.#context.clipboard.setText(this.#reportMail(log).copy);
      return true;
    } catch {
      return false;
    }
  }

  /** "Write mail": hands the `mailto:` link to the host's `openLink`. False where there is no address (governed without the policy's key). */
  writeReportMail(): boolean {
    const link = this.reportProblem.mailto;
    if (link === undefined) return false;
    this.#openLink(link);
    return true;
  }

  /** Opens one of the panel's links through the host's `openLink`. */
  openLink(url: string): void {
    this.#openLink(url);
  }

  /**
   * Picks the panel's language (`"auto"` for the host's) and remembers it on this device and for the user, so all
   * their clients and the console follow it. Everything on screen, the conversation too, is drawn again in it.
   * Nothing changes when the language is fixed.
   */
  async setLanguage(id: string): Promise<void> {
    this.#settingsOpen = false;
    if (!this.canChangeLanguage || (id !== AUTOMATIC_LANGUAGE && !Object.hasOwn(this.#languages, id))) {
      this.notify();
      return;
    }
    this.#languageLoaded = true; // the user's pick wins over one still being read
    this.#languagePicked = true;
    this.#language = id;
    this.#applyLanguage();
    try {
      await this.#preferences.set(LANGUAGE_PREFERENCE, id === AUTOMATIC_LANGUAGE ? undefined : id);
    } catch {
      // not remembered: still this chat's language
    }
    try {
      await this.#agent.setUserLanguage(id === AUTOMATIC_LANGUAGE ? null : id);
    } catch {
      // not kept for the user (an older server, no network): this device still remembers it
    }
  }

  setModeMenuOpen(open: boolean): void {
    if (this.#modeMenuOpen === open) return;
    this.#modeMenuOpen = open;
    this.notify();
  }

  /**
   * Forgets what the user allowed always for this agent on this device, and what they allowed for this chat: the
   * next call of those tools asks again.
   */
  async resetApprovals(): Promise<void> {
    this.#modeMenuOpen = false;
    this.notify();
    this.#session?.resetApprovals();
    await this.#agent.resetApprovals();
  }

  /**
   * The user's pick for this chat; the next turn runs in it. New chats start in the agent's default, never in Bypass.
   * Bypass is not set here: the pick only opens its confirmation (`startBypass`), and only the person's click on it,
   * then the server's grant, switch the chat to Bypass (sdk/09 L-58, L-59). Picking another mode while in Bypass ends it.
   */
  selectToolMode(mode: ToolMode): void {
    const option = this.toolModes.find((o) => o.mode === mode);
    this.#modeMenuOpen = false;
    if (option?.available && mode === "bypass") {
      this.notify();
      void this.startBypass();
      return;
    }
    if (option?.available) {
      this.#mode = mode;
      const session = this.#session;
      if (session) {
        const bypass = session.bypass;
        session.toolMode = mode;
        if (bypass) void session.stopBypass().catch(() => undefined); // leaving Bypass ends it (L-63), not only before the next turn
      }
    }
    this.notify();
  }

  /**
   * Asks for Bypass in this chat (the mode picker's Bypass entry): the confirmation shows above the composer, and only
   * the person's click on it, then the server's grant, switch the chat to Bypass. A chat without a conversation yet gets
   * one, which goes again when nothing came of it. True once Bypass is on.
   */
  async startBypass(): Promise<boolean> {
    this.#modeMenuOpen = false;
    const available = this.toolModes.find((o) => o.mode === "bypass")?.available === true;
    if (!this.#ready || !available || this.#session?.bypass) {
      this.notify();
      return false;
    }
    this.#bypassAsk?.abort(abortError());
    const ask = new AbortController();
    this.#bypassAsk = ask;
    let made: ChatSession | undefined;
    try {
      if (!this.#session) {
        made = this.#session = await this.#agent.startSession(this.#mode);
        this.notify();
      }
      const session = this.#session;
      const { on, unsaid } = await this.grants.startBypass(session, ask.signal);
      if (on && this.#session === session) {
        this.#mode = "bypass";
        this.notify();
        return true;
      }
      if (unsaid !== undefined) this.#error = failureText(this.strings, unsaid);
      return false;
    } catch (error) {
      if (!ask.signal.aborted) this.#error = failureText(this.strings, error);
      return false;
    } finally {
      if (made && this.#session === made && !made.bypass && this.#turns.length === 0) {
        this.#session = undefined; // a declined confirmation leaves no conversation
        void this.#agent.deleteSession(made.id).catch(() => undefined);
      }
      if (this.#bypassAsk === ask) this.#bypassAsk = undefined;
      this.notify();
    }
  }

  // This chat's Bypass ended (its time, a Stop, the server): the chat goes back to the mode it had before.
  async #onBypassEnded(): Promise<void> {
    const session = this.#session;
    if (session?.toolMode === "bypass") {
      try {
        await session.stopBypass(); // nothing left to end: only the mode it had before
      } catch {
        session.toolMode = this.#startMode(); // what is left ends before its next turn
      }
    }
    if (this.#mode === "bypass") {
      const back = session?.toolMode;
      this.#mode = back && back !== "bypass" && this.toolModes.find((o) => o.mode === back)?.available ? back : this.#startMode();
    }
    this.notify();
  }

  // Leaving a chat (a new one, another one) stops a Bypass confirmation still waiting for the person. A Bypass that runs stays.
  #leaveBypass(): void {
    this.#bypassAsk?.abort(abortError());
    this.grants.leave();
  }

  /** The device's grants at start, for the marker; a server that cannot say leaves it off. */
  async #refreshGrants(): Promise<void> {
    try {
      await this.#agent.grants.refresh();
    } catch {
      // the marker shows once a stream or a grant says more
    }
    this.grants.tick();
  }

  // The chat list says which chats run in Bypass, and for how long, by the server's clock.
  #showBypassTimes(): void {
    const grants = this.#agent.grants;
    const live = grants.available ? grants.live.filter((g) => g.kind === "bypass" && g.status === "active") : [];
    let changed = false;
    this.#sessions = this.#sessions.map((s) => {
      const grant = live.find((g) => g.conversationId === s.id);
      const bypassText = grant ? this.strings.bypassListMarker(period(this.strings, grants.remaining(grant))) : "";
      if (bypassText === s.bypassText) return s;
      changed = true;
      return { ...s, bypassText };
    });
    if (changed) this.notify();
  }

  /** Adds context for the next message (a chip in the composer). An implicit chip stays until removed; change it with `update`. */
  addAttachment(attachment: AttachmentViewModel): void {
    this.#attachments = [...this.#attachments, attachment];
    this.notify();
  }

  /** Adds known content as a chip. */
  attach(content: MessageAttachment): AttachmentViewModel {
    const chip = AttachmentViewModel.fromContent(content);
    this.addAttachment(chip);
    return chip;
  }

  removeAttachment(attachment: AttachmentViewModel): void {
    this.#attachments = this.#attachments.filter((a) => a !== attachment);
    this.notify();
  }

  /** Whether a kept (explicit) chip for the same item is in the composer: one with the same non-empty `id`. The views hide "Keep attached" then. */
  isPinned(attachment: AttachmentViewModel): boolean {
    return this.#keptCopy(attachment.id) !== undefined;
  }

  #keptCopy(id: string | undefined): AttachmentViewModel | undefined {
    return id ? this.#attachments.find((a) => !a.implicit && a.id === id) : undefined;
  }

  /**
   * Keeps what an implicit chip stands for now: reads its content at this moment and adds it as a chip of its own (explicit,
   * with the live chip's title, subtitle, picture and `id`), so it stays when the host moves the live chip to another item and
   * the person can collect several. Kept chips come in the order they were kept, before the live (implicit) chips, and go
   * with the next message like any explicit chip. Nothing happens, and it returns undefined, for a chip that is not implicit
   * and `pinnable`, or is being kept already. A chip of the same item (same non-empty `id`) already kept is returned, and
   * nothing is added. When the content cannot be read (the read fails or returns nothing, or the chat is disposed or reset
   * meanwhile) nothing is added, and the live chip stays as it was. `attachment.pinning` is true while it reads.
   * .NET: `PinAttachmentAsync`.
   */
  async pinAttachment(attachment: AttachmentViewModel): Promise<AttachmentViewModel | undefined> {
    if (!attachment.implicit || !attachment.pinnable || attachment.pinning) return undefined;
    const already = this.#keptCopy(attachment.id);
    if (already) return already;
    // What the chip says now goes with the content read now, even when the host moves the chip while the read runs.
    const face: AttachmentFace = { title: attachment.title };
    if (attachment.subtitle !== undefined) face.subtitle = attachment.subtitle;
    if (attachment.image) face.image = attachment.image;
    if (attachment.id) face.id = attachment.id;
    const read = new AbortController();
    this.#reads.add(read);
    attachment.setPinning(true);
    try {
      let content: MessageAttachment | undefined;
      try {
        content = await attachment.resolve(read.signal);
      } catch {
        return undefined; // nothing about the content in a log or a message
      }
      if (!content || read.signal.aborted) return undefined;
      const twin = this.#keptCopy(face.id); // kept meanwhile, by another chip of the same item
      if (twin) return twin;
      const kept = AttachmentViewModel.fromContent(content, face);
      const firstLive = this.#attachments.findIndex((a) => a.implicit);
      this.#attachments = firstLive < 0
        ? [...this.#attachments, kept]
        : [...this.#attachments.slice(0, firstLive), kept, ...this.#attachments.slice(firstLive)];
      this.notify();
      return kept;
    } finally {
      this.#reads.delete(read);
      attachment.setPinning(false);
    }
  }

  /** The reads of `pinAttachment` still running: stopped when the chat is disposed or reset. */
  readonly #reads = new Set<AbortController>();

  #stopReads(): void {
    for (const read of [...this.#reads]) read.abort(abortError());
  }

  /** @internal The forced profile re-read a refused picture started (`attachPicture`); done when there is none. Tests await it. */
  pictureSupportCheck: Promise<void> = Promise.resolve();

  #picturesRereadAt = Number.NEGATIVE_INFINITY;

  /**
   * A picture met a profile that does not say the model sees pictures: the agent reads its profile again now, at most every 30 seconds (the
   * App Session, 21 Nov: a panel started during a gateway restart kept "does not see pictures"). When it now does, the message goes and the
   * person can add the picture again. Never for an agent that is off; a failed read keeps the profile held. .NET: `RereadForPicturesAsync`.
   */
  async #rereadForPictures(): Promise<void> {
    const now = Date.now();
    if (!this.#agent.isStarted || this.#agent.turnedOff || now - this.#picturesRereadAt < 30_000) return;
    this.#picturesRereadAt = now;
    try {
      await this.#agent.checkAgain(); // reads the profile again now, whatever its age
    } catch {
      return;
    }
    if (this.canAttachPictures && this.#error === this.strings.picturesNotSeen) this.#error = undefined;
    this.notify();
  }

  /**
   * A picture for the next message, as a chip. Only for a model that sees pictures: otherwise nothing is added,
   * `error` says why, and it returns false.
   */
  attachPicture(picture: PictureInput): boolean {
    if (!this.canAttachPictures) {
      this.#error = this.strings.picturesNotSeen;
      this.notify();
      this.pictureSupportCheck = this.#rereadForPictures();
      return false;
    }
    // The data's first bytes decide whether it is a picture the gateway takes, and which type it is: not what the URL claims. Nothing is
    // attached, and nothing sent, for a picture that would be refused (OWASP ASVS 5.0 V5, file handling).
    const checked = checkPicture(picture.dataUrl);
    if (!checked.ok) {
      this.#error = this.#pictureSentence(checked.reason);
      this.notify();
      return false;
    }
    const title = picture.title?.trim() || this.strings.pastedPicture;
    const attachment: MessageAttachment = {
      title,
      content: checked.dataUrl,
      kind: picture.kind ?? "picture",
      mediaType: checked.mediaType,
    };
    this.addAttachment(new AttachmentViewModel({
      title,
      subtitle: this.strings.picture,
      image: checked.dataUrl,
      resolve: () => Promise.resolve(attachment),
    }));
    this.requestComposerFocus();
    return true;
  }

  /** The sentence for a refused picture, in the panel's language. */
  #pictureSentence(reason: PictureRefusal | "missing" | "type"): string {
    return reason === "missing" ? this.strings.pictureMissing : reason === "embeds" ? this.strings.embedsNotAllowed : this.strings.pictureTypeNotAllowed;
  }

  /**
   * What a failed turn says, in the panel's language (`failureText`, sdk 0.3.1-rc.4): never an endpoint's raw words or an error's message,
   * which can echo what was sent; a Fadenstack server's refusal keeps the server's own words.
   */
  #errorText(error: unknown): string {
    return failureText(this.strings, error, { turn: true });
  }

  /** Says that a file the user added could not be read as a picture (`error`). */
  pictureNotRead(name: string): void {
    this.#error = this.strings.pictureNotRead(name);
    this.notify();
  }

  /** Takes a picked skill off the next message. */
  removeSkill(slug: string): void {
    this.#skills = this.#skills.filter((s) => s.slug !== slug);
    this.notify();
  }

  /** The picker's choice: the `$...` the user typed goes, the skill goes with the next message. */
  #pickSkill(skill: SkillOption): void {
    const token = skillToken(this.#input);
    if (token) {
      const before = this.#input.slice(0, token.start);
      const kept = before.trimEnd();
      this.#input = kept + (token.start > 0 ? before.slice(kept.length, kept.length + 1) : "");
    }
    if (!this.#skills.some((s) => s.slug === skill.slug)) this.#skills = [...this.#skills, skill];
    this.notify();
    this.requestComposerFocus();
  }

  /** The picker's choice of a prompt: its text takes the place of the `$...` the user typed (it is not a skill chip). */
  #pickPrompt(prompt: SavedPrompt): void {
    const token = skillToken(this.#input);
    const before = token ? this.#input.slice(0, token.start) : this.#input;
    this.#input = before + prompt.text;
    this.notify();
    this.requestComposerFocus();
  }

  /** Asks the skin to put the focus in the composer (e.g. after the host attached the selection). */
  requestComposerFocus(): void {
    for (const listener of [...this.#focusListeners]) listener();
  }

  onComposerFocus(listener: () => void): () => void {
    this.#focusListeners.add(listener);
    return () => {
      this.#focusListeners.delete(listener);
    };
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe();
    this.#bypassAsk?.abort(abortError());
    this.grants.dispose();
    this.contentLogging.dispose();
    this.#stop?.abort(abortError());
    this.#stopReads();
  }

  // -- TurnHost ---------------------------------------------------------------------------------------

  edit(text: string): void {
    this.#input = text;
    this.notify();
    this.requestComposerFocus();
  }

  retry(turn: TurnViewModel): Promise<void> {
    return this.send(turn.userText);
  }

  /**
   * Copies an answer: its Markdown as text, and as HTML, so it pastes formatted into mail and documents -- through the agent's
   * marking (`agent.markCopy`): the HTML carries the AI mark where the agent has the provenance module, the text stays as it is.
   */
  copy(text: string, turn?: string): Promise<CopyResult> {
    return this.copyContent({ text, html: markdownToHtml(text), ...(turn ? { turn } : {}) });
  }

  /**
   * Puts content on the clipboard through the agent's marking: `refused` when the content could not get the AI mark it needs, or the
   * marking failed on its own (nothing is copied; 0.3.4: a failed marking copied the content as it was), `failed` when the clipboard
   * did not take it. An agent without the provenance module copies as it is.
   */
  async copyContent(content: CopyContent): Promise<CopyResult> {
    let marked: MarkedCopy;
    try {
      marked = await this.#agent.markCopy({
        text: content.text, ...(content.html ? { html: content.html } : {}), ...(content.code ? { code: true } : {}),
        ...(this.#session ? { chat: this.#session.id } : {}), ...(content.turn ? { turn: content.turn } : {}),
      });
    } catch {
      return "refused";
    }
    if (marked.refused) return "refused";
    try {
      await writeClipboard(this.#context.clipboard, marked.html ? { text: marked.text, html: marked.html } : { text: marked.text });
      return marked.markingOff ? "unmarked" : marked.unsigned ? "unsigned" : "copied";
    } catch {
      return "failed";
    }
  }

  // -- the turn -------------------------------------------------------------------------------------

  async #runTurn(turn: TurnViewModel, text: string, attached: readonly AttachmentViewModel[], skills: readonly SkillOption[],
    mode: ToolMode, signal: AbortSignal): Promise<void> {
    try {
      const attachments: MessageAttachment[] = [];
      for (const a of attached) {
        try {
          const resolved = await a.resolve(signal);
          if (resolved && isPicture(resolved)) {
            // Whatever put a picture on the chip (the host's own attachment included): the same check as `attachPicture`, before it is sent.
            const checked = checkPicture(resolved.content);
            if (!checked.ok) {
              const title = a.title;
              const message = this.#pictureSentence(checked.reason);
              this.#batcher.enqueue(() => turn.addPart(NoticePart.localized(this.#context, "warning", (s) => ({ title: s.notAttached(title), message }))));
              continue;
            }
            attachments.push({ ...resolved, content: checked.dataUrl, mediaType: checked.mediaType });
          } else if (resolved) attachments.push(resolved);
        } catch (error) {
          if (signal.aborted) throw error;
          const title = a.title;
          const message = hostErrorText(this.strings, error);
          this.#batcher.enqueue(() => turn.addPart(NoticePart.localized(this.#context, "warning",
            (s) => ({ title: s.notAttached(title), message }))));
        }
      }
      if (!this.#session) {
        this.#session = await this.#agent.startSession(mode);
        this.#batcher.enqueue(() => this.notify());
      }
      this.#session.toolMode = mode;
      const picked = skills.map((s) => ({ slug: s.slug, name: s.name }));
      for await (const event of this.#session.stream(text, { attachments, skills: picked, signal })) this.#apply(turn, event);
    } catch (error) {
      if (this.#choseToStop(signal, error)) {
        this.#stoppedByPerson = true; // a stop from outside too (`ChatSession.stop()`): what waits goes back into the composer
        // A stop the person chose ends as stopped, never as "Something went wrong": Stop, Esc, or "Stop everything" (which stops the
        // session without this chat's signal) alike.
        this.#batcher.enqueue(() => turn.stop());
      } else if (error instanceof FadenstackSignInRequiredError) {
        this.#batcher.enqueue(() => {
          this.#signInRequired = true;
          turn.fail(this.#errorText(error), errorForReport(error));
          this.notify();
        });
      } else {
        this.#batcher.enqueue(() => turn.fail(this.#errorText(error), errorForReport(error), refusedByRule(error)));
      }
    }
  }

  /**
   * Whether a turn's error is the person's own stop: this chat's Stop (its signal), or a stop of the session from outside ("Stop
   * everything", `ChatSession.stop()`), which ends the stream with an `AbortError` while this chat's signal is untouched.
   */
  #choseToStop(signal: AbortSignal, error: unknown): boolean {
    return signal.aborted || isAbortError(error);
  }

  #apply(turn: TurnViewModel, e: AgentEvent): void {
    switch (e.type) {
      case "turn_started":
        this.#batcher.enqueue(() => turn.setId(e.turnId));
        break;
      case "text":
        this.#batcher.enqueueText(turn, e.text, (t) => turn.appendText(t));
        break;
      case "reasoning":
        this.#batcher.enqueueText(reasoningKey(turn), e.text, (t) => turn.appendReasoning(t));
        break;
      case "tool_started":
        this.#batcher.enqueue(() => turn.toolStarted(e));
        break;
      case "tool_completed":
        this.#batcher.enqueue(() => turn.toolCompleted(e));
        break;
      case "approval_requested":
        this.#onApprovalEvent(turn, e.request);
        break;
      case "approval_decided":
        this.#batcher.enqueue(() => turn.approvalDecided(e.request, e.decision));
        break;
      case "notice":
        this.#batcher.enqueue(() => turn.addNotice(e.notice));
        break;
      case "gateway_event":
        this.#batcher.enqueue(() => {
          for (const renderer of this.#renderers) if (renderer.render(e.event, turn, this.#context)) break;
        });
        break;
      case "turn_completed":
        this.#batcher.enqueue(() => turn.complete(e.result));
        break;
    }
  }

  #onApprovalEvent(turn: TurnViewModel, request: { callId: string; toolName: string }): void {
    const key = approvalKey(request);
    const pending = this.#waitingForEvent.get(key);
    if (!pending) {
      this.#eventsWithoutRequest.add(key);
      return;
    }
    this.#waitingForEvent.delete(key);
    this.#batcher.enqueue(() => turn.addApproval(pending));
  }

  #onApprovalRequested(pending: PendingApproval): void {
    const key = approvalKey(pending.request);
    if (!this.#eventsWithoutRequest.delete(key)) {
      this.#waitingForEvent.set(key, pending);
      return;
    }
    const turn = this.#current;
    if (!turn) {
      pending.resolve({ approved: false, reason: "The chat is closed." });
      return;
    }
    this.#batcher.enqueue(() => turn.addApproval(pending));
  }

  #runAfterSend(message: OutgoingMessage): void {
    if (!this.#afterSend) return;
    try {
      this.#afterSend(message);
    } catch (error) {
      this.#error = failureText(this.strings, error);
    }
  }

  /** The texts for the language: the host's fixed ones, the organisation's, the user's pick, or the host's language. */
  #resolve(): UiStrings {
    if (this.#fixed) return this.#fixed;
    const id = this.#locked ?? this.#language;
    return (id !== AUTOMATIC_LANGUAGE ? this.#languages[id] : undefined) ?? stringsFor(this.#automatic, this.#languages);
  }

  /** A pick read back from the store, when it is still one the user can make. */
  #adopt(saved: string | undefined): void {
    if (this.#languageLoaded) return;
    this.#languageLoaded = true;
    if (!saved || !this.canChangeLanguage || !Object.hasOwn(this.#languages, saved) || saved === this.#language) return;
    this.#language = saved;
    this.#applyLanguage();
  }

  /**
   * The language the user picked in another client or the console wins over this device's, when the panel offers
   * it (`de-AT` is German, `zh` Simplified Chinese; a language it lacks changes nothing). A pick made here since
   * the panel opened stays.
   */
  #adoptUserLanguage(tag: string | null): void {
    if (!tag || this.#languagePicked || !this.canChangeLanguage) return;
    const key = this.#keyOf(stringsFor(tag, this.#languages));
    if (!key || primaryTag(key) !== primaryTag(tag) || key === this.#language) return;
    this.#languageLoaded = true;
    this.#language = key;
    this.#applyLanguage();
    try {
      void Promise.resolve(this.#preferences.set(LANGUAGE_PREFERENCE, key)).catch(() => undefined);
    } catch {
      // not remembered on this device: the profile says it again next time
    }
  }

  /** Every text on screen in the language: the conversation's, the history's, the menus'. */
  #applyLanguage(): void {
    const strings = this.#resolve();
    if (this.#context && strings !== this.#context.strings) {
      this.#context.strings = strings;
      const now = this.#context.now();
      this.#sessions = this.#sessions.map((s) => ({
        ...s,
        title: this.#untitled.has(s.id) ? strings.newChat : s.title,
        whenText: formatWhen(s.lastActivity, now, strings.yesterday, this.#context.locale),
      }));
      for (const turn of this.#turns) turn.retext();
      this.grants.retext();
      this.contentLogging.retext();
      this.#showBypassTimes();
    }
    this.notify();
  }

  /**
   * A field of the agent's `ui` in the panel's language: `ui.languages` may carry the greeting and suggestions per
   * language tag ("de", "zh-Hans"; "de" also serves "de-AT"), the definition's own are the rest's.
   */
  #ui(name: string): unknown {
    const languages = this.#profileUi["languages"];
    if (languages && typeof languages === "object" && !Array.isArray(languages)) {
      const tag = this.strings.language;
      const byTag = languages as Record<string, unknown>;
      for (const key of [tag, primaryTag(tag)]) {
        const own = byTag[key];
        if (own && typeof own === "object" && name in own) return (own as Record<string, unknown>)[name];
      }
    }
    return this.#profileUi[name];
  }

  #keyOf(strings: UiStrings): string | undefined {
    return Object.entries(this.#languages).find(([, s]) => s === strings)?.[0];
  }

  #startMode(): ToolMode {
    const start = this.#agent.defaultToolMode;
    const options = this.toolModes;
    return options.find((o) => o.mode === start && o.available)?.mode ?? [...options].reverse().find((o) => o.available)?.mode ?? "off";
  }

  #touchSession(text: string): void {
    const session = this.#session;
    if (!session) return;
    const now = this.#context.now();
    const whenText = formatWhen(now, now, this.strings.yesterday, this.#context.locale);
    const existing = this.#sessions.find((s) => s.id === session.id);
    const item: SessionItem = existing
      ? { ...existing, lastActivity: now, whenText }
      : { id: session.id, title: text.length <= 60 ? text : `${text.slice(0, 57)}...`, lastActivity: now, whenText, isCurrent: true, bypassText: "" };
    this.#sessions = [item, ...this.#sessions.filter((s) => s.id !== session.id)];
    this.#markCurrent();
    this.#showBypassTimes();
  }

  #markCurrent(): void {
    const id = this.#session?.id;
    this.#sessions = this.#sessions.map((s) => (s.isCurrent === (s.id === id) ? s : { ...s, isCurrent: s.id === id }));
  }
}

const reasoningKeys = new WeakMap<TurnViewModel, object>();

/** A batch target for a turn's reasoning, apart from its text. */
function reasoningKey(turn: TurnViewModel): object {
  let key = reasoningKeys.get(turn);
  if (!key) {
    key = {};
    reasoningKeys.set(turn, key);
  }
  return key;
}

function approvalKey(request: { callId: string; toolName: string }): string {
  return `${request.callId}\u0001${request.toolName}`;
}

function abortError(): Error {
  const error = new Error("Stopped.");
  error.name = "AbortError";
  return error;
}

/**
 * The organisation's rule refused what was sent, not a fault (sdk 0.3.1; the App Session's picture rows, 21 Nov): a 403 `pii_pictures_refused`
 * today. The turn then says "Not sent" without "Report a problem" and "Try again" (`TurnViewModel.isRefused`). .NET: `RefusedByRule`.
 */
export function refusedByRule(error: unknown): boolean {
  return pictureRefusalOf(error) === "notChecked";
}
