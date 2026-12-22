import { appDisplayName, planMyData, type AppDisplayNames, type AuditVerification, type DataDeletion, type DataScope, type FadenstackAgent, type MyDataApp, type MyDataExport, type MyDataIdentity } from "@fadenstack/agents";

import { formatNumber } from "../format.js";
import { Observable } from "../observable.js";
import { englishStrings, type UiStrings } from "../strings.js";
import type { StringsSource } from "../skills/contracts.js";
import { trimChars } from "../trimChars.js";

/**
 * What a source adds when it keeps the person's record of tool calls (sdk/51 8.10): the check of the record and its export as a web
 * page. The agent's source does; a source without it leaves the line and its button out. .NET: `IMyDataAuditSource`.
 */
export interface MyDataAuditSource {
  /** Checks the person's record of tool calls in this browser (`FadenstackAgent.verifyAudit`). */
  verify(): Promise<AuditVerification>;
  /** The record as one self-contained HTML page, as text. */
  export(): Promise<string>;
}

/** Where the "Your data" control reads and writes: an agent (`new MyDataSettingsViewModel({ agent })`), or a test's. */
export interface MyDataSource {
  /** The record of tool calls, where the source keeps one. */
  readonly audit?: MyDataAuditSource;
  /** This app's name for the person's data (what the host described, else the agent's slug). */
  readonly appName: string;
  /** This app's names in the panel's languages (`describeApp`'s `displayNames`), for the texts only. */
  readonly appDisplayNames?: AppDisplayNames | undefined;
  /** Gets ready (an agent starts). */
  start(): Promise<void>;
  /** The apps that use the person's data, this app first. */
  apps(): Promise<MyDataApp[]>;
  /** The person's data in `scope`, as the document to hand over. */
  export(scope: DataScope): Promise<MyDataExport>;
  /** Removes the person's data in `scope`. */
  remove(scope: DataScope): Promise<DataDeletion>;
  /**
   * The device's other identities (the person's own AI, earlier server accounts) with data in `scope`, for the confirmation; a source
   * without it leaves the list out (owner, 20 Nov 2026). The agent's source has it. .NET: `IMyDataIdentitySource.IdentitiesAsync`.
   */
  identities?(scope: DataScope): Promise<readonly MyDataIdentity[]>;
  /** Removes the person's data in `scope`, and the same scope's data of `alsoFor` (the ticked ones). .NET: `IMyDataIdentitySource.DeleteAsync`. */
  delete?(scope: DataScope, alsoFor: readonly MyDataIdentity[]): Promise<DataDeletion>;
}

/**
 * One of the other identities in the removal's confirmation: its name ("Your own AI", the server's host, or "An earlier server
 * connection"; never a user name or id), its chats and when it was last used, and its tick. None is ticked when the confirmation opens
 * (owner, 21 Nov 2026): the device cannot tell whether it is the same person. .NET: `MyDataIdentityChoice`.
 */
export interface MyDataIdentityChoice {
  /** Names the choice for `setIdentityChecked`; stable while the confirmation is open. */
  readonly id: string;
  readonly name: string;
  /** "Chats: 85 · last used 20.11.26", the date in the person's regional format (`locale`). */
  readonly detail: string;
  readonly checked: boolean;
}

export interface MyDataSettingsOptions {
  /** The agent whose person's data it is. Give this or `source`. */
  agent?: FadenstackAgent;
  /** Where the data comes from and goes to (a test's). */
  source?: MyDataSource;
  /** The texts; English by default. */
  strings?: StringsSource;
  /**
   * For dates: the person's regional format, the browser's by default, as the chat's `locale` (owner, 21 Nov 2026: dates follow the
   * person's locale, not the texts' language). .NET: `UiStrings.FormatCulture`.
   */
  locale?: string;
}

/**
 * What an export hands the app to save: the app chooses where (a download, a file picker, a folder). The view model proposes the
 * file name and keeps nothing of the content.
 */
export interface MyDataSaveRequest {
  /** A suggested file name, such as `fadenstack-my-data-word-add-in-2026-11-16.json`, or `fadenstack-tool-calls-2026-11-16.html` for the record of tool calls. */
  fileName: string;
  /** What it is: the person's data (a JSON document), or their record of tool calls (an HTML page). */
  kind: "data" | "audit";
  scope: DataScope;
  /** The document as JSON (`application/json`), or the record as a web page (`text/html`). */
  content: Blob;
  /** The same document, as text. */
  text: string;
}

/** Where the control is: its actions, a question, work in progress, or an answer. */
export type MyDataPhase = "idle" | "confirmThisApp" | "confirmAll" | "busy" | "done" | "error";

/**
 * The "Your data" control an app places in its settings (GDPR Art. 15, 17 and 20): "Export my data" and "Remove my data…" for this app,
 * and "Export all my Fadenstack data" and "Remove all my Fadenstack data in this browser…" for every app. A removal asks first, in the
 * control: for this app what goes and, when other apps use shared data, that skills, MCP servers, keys and provenance records stay
 * because they are used by those apps; for all, the apps it affects. Then a result line. An export raises a save request
 * (`onSaveRequest`) with a suggested file name. A skin binds to this class and holds no logic: the texts come from `strings` (say them again
 * on `retext()`); errors show as a sentence, never as exception text. .NET: the "Your data on this device" control.
 */
export class MyDataSettingsViewModel extends Observable {
  readonly #source: MyDataSource;
  readonly #strings: StringsSource;
  readonly #locale: string | undefined;
  readonly #handlers = new Set<(request: MyDataSaveRequest) => void>();
  #phase: MyDataPhase = "idle";
  #apps: MyDataApp[] = [];
  #others: { identity: MyDataIdentity; checked: boolean }[] = [];
  #statusKind: "none" | "exported" | "removedThisApp" | "removedAll" | "exportFailed" | "removeFailed" = "none";
  #file = "";
  #deletion: DataDeletion | undefined;
  #audit: AuditVerification | undefined;
  #auditUnreadable = false;
  #loaded = false;

  constructor(options: MyDataSettingsOptions) {
    super();
    const { agent, source } = options;
    if (!agent && !source) throw new TypeError("Give an agent or a source.");
    this.#source = source ?? agentSource(agent!);
    this.#strings = options.strings ?? (() => englishStrings);
    this.#locale = options.locale;
  }

  /** A date in the person's regional format (`locale`, else the browser's). */
  #date(at: Date): string {
    try {
      return new Intl.DateTimeFormat(this.#locale, { dateStyle: "short" }).format(at);
    } catch {
      return new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(at); // a locale the browser does not know
    }
  }

  /** The texts the view model was given. */
  get strings(): UiStrings {
    return this.#strings();
  }

  /** Starts the agent and reads the apps that use the person's data. Call it once when the page opens; `refresh()` does the rest. */
  async load(): Promise<void> {
    await this.#source.start();
    this.#loaded = true;
    await this.#readApps();
    await this.#readAudit();
    this.notify();
  }

  /**
   * Reads the apps and the record of tool calls again, so the control shows what is true now (the record grows as the agents work).
   * The skins call it whenever the control is shown: when it mounts, when it becomes visible again, when the settings page opens.
   * Cheap; does nothing before `load()` has started the source, nor while an action works. .NET: `RefreshAsync`.
   */
  async refresh(): Promise<void> {
    if (!this.#loaded || this.#phase === "busy") return;
    await this.#readApps();
    await this.#readAudit();
    this.notify();
  }

  /** Whether the source keeps the person's record of tool calls: the line and the button show. .NET: `HasAudit`. */
  get hasAudit(): boolean {
    return this.#source.audit !== undefined;
  }

  /**
   * "Record of tool calls: N entries since <date>, intact", or "damaged at entry N", "no entries yet", "could not be checked"; empty until
   * the first check is done, and where the source keeps no record. .NET: `AuditLine`.
   */
  get auditLine(): string {
    const s = this.strings;
    if (this.#auditUnreadable) return s.myDataAuditUnreadable;
    const audit = this.#audit;
    if (!audit) return "";
    if (!audit.intact) return s.myDataAuditDamaged(formatNumber(audit.brokenAtSeq ?? audit.firstSeq ?? 0, s.language));
    if (audit.entries === 0) return s.myDataAuditEmpty;
    const since = audit.firstTime ? this.#date(new Date(audit.firstTime)) : "";
    return audit.entries === 1 ? s.myDataAuditIntactOne(since) : s.myDataAuditIntact(formatNumber(audit.entries, s.language), since);
  }

  get hasAuditLine(): boolean {
    return this.auditLine.length > 0;
  }

  /** The record is damaged (or could not be checked): the line shows as a warning. */
  get auditDamaged(): boolean {
    return this.#auditUnreadable || this.#audit?.intact === false;
  }

  /** "Export the record of tool calls…": raises a save request with the record as one web page. Never the reason of a failure. .NET: `ExportAuditCommand`. */
  async exportAudit(): Promise<void> {
    const audit = this.#source.audit;
    if (!audit || !this.canAct) return;
    this.#phase = "busy";
    this.#statusKind = "none";
    this.notify();
    try {
      const text = await audit.export();
      const day = new Date().toISOString().slice(0, 10);
      const request: MyDataSaveRequest = { fileName: `fadenstack-tool-calls-${day}.html`, kind: "audit", scope: "allApps",
        content: new Blob([text], { type: "text/html" }), text };
      for (const handler of [...this.#handlers]) handler(request);
      this.#file = request.fileName;
      this.#statusKind = "exported";
      this.#phase = "done";
    } catch {
      this.#statusKind = "exportFailed"; // never the exception's text
      this.#phase = "error";
    }
    this.notify();
  }

  /** The apps that use the person's data, this app first (as known at the last read). */
  get apps(): readonly MyDataApp[] {
    return this.#apps;
  }

  /** This app's name. */
  get appName(): string {
    return this.#source.appName;
  }

  /** This app's name as the texts say it: its display name in the texts' language, else `appName`. */
  get appLabel(): string {
    return appDisplayName(this.appName, this.#source.appDisplayNames, this.strings.language);
  }

  get phase(): MyDataPhase {
    return this.#phase;
  }

  /** Work is in progress: the actions are off. */
  get isBusy(): boolean {
    return this.#phase === "busy";
  }

  /** The four actions show (not while a question is open or work is in progress). */
  get showActions(): boolean {
    return this.#phase === "idle" || this.#phase === "done" || this.#phase === "error";
  }

  /** The actions can be pressed. */
  get canAct(): boolean {
    return this.showActions;
  }

  /** The removal asks first: a question is open. */
  get showConfirm(): boolean {
    return this.#phase === "confirmThisApp" || this.#phase === "confirmAll";
  }

  /** The question is for all apps (otherwise for this app). */
  get confirmsAll(): boolean {
    return this.#phase === "confirmAll";
  }

  /** The other apps that use the person's data (what keeps the shared data when this app's is removed). */
  get otherApps(): string[] {
    return this.#apps.filter((a) => !a.isThisApp).map((a) => a.name);
  }

  /** This app's agents that another app also uses: their data stays when this app's is removed. */
  get agentsKept(): string[] {
    return planMyData(this.#apps).keptAgents;
  }

  /** The device's other identities in the open question, each with its tick (none ticked at first); none outside a question. */
  get otherIdentities(): readonly MyDataIdentityChoice[] {
    if (!this.showConfirm) return [];
    return this.#others.map((o, i) => ({ id: `identity-${i}`, name: this.#identityName(o.identity), detail: this.#identityDetail(o.identity), checked: o.checked }));
  }

  get hasOtherIdentities(): boolean {
    return this.otherIdentities.length > 0;
  }

  /** "Your other connections on this device", over the list; empty without one. */
  get othersHeading(): string {
    return this.hasOtherIdentities ? this.strings.myDataOthersHeading : "";
  }

  /** "Their data stays unless you tick them:"; empty without a list. */
  get othersIntro(): string {
    return this.hasOtherIdentities ? this.strings.myDataOthersIntro : "";
  }

  /** What stays of them: "Stays on this device: Your own AI, ai.example.test."; empty when all are ticked or there are none. A live line: its text changes, the line stays. */
  get staysText(): string {
    if (!this.showConfirm) return "";
    const staying = this.#others.filter((o) => !o.checked);
    return staying.length > 0 ? this.strings.myDataStays(this.#list(staying.map((o) => this.#identityName(o.identity)))) : "";
  }

  /** Ticks or unticks one of the other identities (`otherIdentities`' `id`); an unknown id changes nothing. */
  setIdentityChecked(id: string, checked: boolean): void {
    if (!this.showConfirm) return;
    const index = Number(/^identity-(\d+)$/.exec(id)?.[1] ?? -1);
    const other = this.#others[index];
    if (!other || other.checked === checked) return;
    other.checked = checked;
    this.notify();
  }

  /** The names of every app a removal of all the data affects. */
  get affectedApps(): string[] {
    return this.#apps.map((a) => a.name);
  }

  /** The question's heading; empty when none is open. */
  get confirmTitle(): string {
    const s = this.strings;
    switch (this.#phase) {
      case "confirmThisApp": return s.myDataConfirmThisAppTitle(this.appLabel);
      case "confirmAll": return s.myDataConfirmAllTitle;
      default: return "";
    }
  }

  /** The question's sentences, in order; empty when none is open. */
  get confirmLines(): string[] {
    const s = this.strings;
    if (this.#phase === "confirmThisApp") {
      const others = this.otherApps;
      const lines = [s.myDataConfirmThisApp(this.appLabel)];
      if (others.length > 0) lines.push(s.myDataConfirmKept(this.#appList(others)));
      else lines.push(s.myDataConfirmNoOtherApps);
      const kept = this.agentsKept;
      if (kept.length > 0) lines.push(s.myDataConfirmAgentsKept(this.#list(kept)));
      return lines;
    }
    if (this.#phase === "confirmAll") {
      const apps = this.affectedApps;
      return [s.myDataConfirmAll, apps.length > 0 ? s.myDataConfirmAllApps(this.#appList(apps)) : s.myDataConfirmAllNoApps];
    }
    return [];
  }

  /** The button that carries the removal out. */
  get confirmLabel(): string {
    return this.#phase === "confirmAll" ? this.strings.myDataConfirmRemoveAll : this.strings.myDataConfirmRemove;
  }

  get confirmName(): string {
    return this.#phase === "confirmAll" ? this.strings.myDataConfirmRemoveAllName : this.strings.myDataConfirmRemoveName;
  }

  /** The result line after an export or a removal, an error sentence after a failure, "Working…" while busy; empty otherwise. */
  get statusText(): string {
    const s = this.strings;
    if (this.#phase === "busy") return s.myDataWorking;
    switch (this.#statusKind) {
      case "exported": return s.myDataExported(this.#file);
      case "exportFailed": return s.myDataExportFailed;
      case "removeFailed": return s.myDataRemoveFailed;
      case "removedAll": return [s.myDataRemovedAll, ...((this.#deletion?.otherIdentitiesRemoved ?? 0) > 0 ? [s.myDataRemovedOthers(formatNumber(this.#deletion!.otherIdentitiesRemoved!, s.language))] : []), ...this.#hostNote()].join(" ");
      case "removedThisApp": {
        const parts = [s.myDataRemoved(this.appLabel)];
        const deletion = this.#deletion;
        if (deletion && deletion.otherApps.length > 0) parts.push(s.myDataRemovedKept(this.#appList(deletion.otherApps)));
        if (deletion && (deletion.otherIdentitiesRemoved ?? 0) > 0) parts.push(s.myDataRemovedOthers(formatNumber(deletion.otherIdentitiesRemoved!, s.language)));
        if (deletion && deletion.agentsKept.length > 0) parts.push(s.myDataRemovedAgentsKept(this.#list(deletion.agentsKept)));
        return [...parts, ...this.#hostNote()].join(" ");
      }
      default: return "";
    }
  }

  /** The status line is an error. */
  get isError(): boolean {
    return this.#phase === "error";
  }

  /** Asks to be told when an export has a document to save; returns the unsubscribe. The app chooses where it goes. */
  onSaveRequest(handler: (request: MyDataSaveRequest) => void): () => void {
    this.#handlers.add(handler);
    return () => {
      this.#handlers.delete(handler);
    };
  }

  /** "Export my data": this app's data. */
  exportThisApp(): Promise<void> {
    return this.#export("thisApp");
  }

  /** "Export all my Fadenstack data". */
  exportAll(): Promise<void> {
    return this.#export("allApps");
  }

  /** "Remove my data…": asks first (reads the apps again, so the question names who uses what now). */
  async askRemoveThisApp(): Promise<void> {
    await this.#ask("confirmThisApp");
  }

  /** "Remove all my Fadenstack data…": asks first, with the apps it affects. */
  async askRemoveAll(): Promise<void> {
    await this.#ask("confirmAll");
  }

  /** The person said yes to the open question: removes. */
  async confirm(): Promise<void> {
    if (!this.showConfirm) return;
    const scope: DataScope = this.#phase === "confirmAll" ? "allApps" : "thisApp";
    this.#phase = "busy";
    this.notify();
    try {
      // Only what the person ticked goes with their own data; nothing of another identity without its tick.
      const ticked = this.#others.filter((o) => o.checked).map((o) => o.identity);
      this.#deletion = ticked.length > 0 && this.#source.delete ? await this.#source.delete(scope, ticked) : await this.#source.remove(scope);
      this.#statusKind = scope === "allApps" ? "removedAll" : "removedThisApp";
      this.#phase = "done";
    } catch {
      this.#statusKind = "removeFailed"; // never the exception's text
      this.#phase = "error";
    }
    this.#others = [];
    await this.#readApps();
    await this.#readAudit(); // a removal may have taken the record
    this.notify();
  }

  /** The person said no to the open question. */
  cancel(): void {
    if (!this.showConfirm) return;
    this.#phase = "idle";
    this.#statusKind = "none";
    this.notify();
  }

  /** The app's language changed: every text is said again. */
  retext(): void {
    this.notify();
  }

  async #ask(phase: "confirmThisApp" | "confirmAll"): Promise<void> {
    if (!this.canAct) return;
    this.#statusKind = "none";
    await this.#readApps();
    this.#others = await this.#readIdentities(phase === "confirmAll" ? "allApps" : "thisApp");
    this.#phase = phase;
    this.notify();
  }

  async #export(scope: DataScope): Promise<void> {
    if (!this.canAct) return;
    this.#phase = "busy";
    this.#statusKind = "none";
    this.notify();
    try {
      const document = await this.#source.export(scope);
      const text = JSON.stringify(document, null, 2);
      const request: MyDataSaveRequest = { fileName: this.#fileName(scope), kind: "data", scope, content: new Blob([text], { type: "application/json" }), text };
      for (const handler of [...this.#handlers]) handler(request);
      this.#file = request.fileName;
      this.#statusKind = "exported";
      this.#phase = "done";
    } catch {
      this.#statusKind = "exportFailed"; // never the exception's text
      this.#phase = "error";
    }
    this.notify();
  }

  /** Checks the record of tool calls (it changes as the agents work); a failed check is a sentence, never its reason. */
  async #readAudit(): Promise<void> {
    const audit = this.#source.audit;
    if (!audit) return;
    try {
      this.#audit = await audit.verify();
      this.#auditUnreadable = false;
    } catch {
      this.#audit = undefined;
      this.#auditUnreadable = true;
    }
  }

  /** The other identities for the question, none ticked; a source without them, or one that fails, shows none. */
  async #readIdentities(scope: DataScope): Promise<{ identity: MyDataIdentity; checked: boolean }[]> {
    if (!this.#source.identities) return [];
    try {
      return (await this.#source.identities(scope)).map((identity) => ({ identity, checked: false }));
    } catch {
      return [];
    }
  }

  /** "Your own AI", the server's host (and port, when not the default), or "An earlier server connection". Never a user name or id. */
  #identityName(identity: MyDataIdentity): string {
    const s = this.strings;
    if (identity.isOwnAi) return s.myDataOwnAi;
    if (identity.server) {
      try {
        return new URL(identity.server).host || s.myDataEarlierServer;
      } catch {
        // not an address: named as an earlier connection
      }
    }
    return s.myDataEarlierServer;
  }

  /** "Chats: 85 · last used 20.11.26": the date in the person's regional format. */
  #identityDetail(identity: MyDataIdentity): string {
    const s = this.strings;
    const chats = formatNumber(identity.chats, s.language);
    const seen = identity.lastSeen ? new Date(identity.lastSeen) : undefined;
    if (!seen || Number.isNaN(seen.getTime())) return s.myDataIdentityChats(chats);
    return s.myDataIdentityChatsUsed(chats, this.#date(seen));
  }

  async #readApps(): Promise<void> {
    try {
      this.#apps = await this.#source.apps();
    } catch {
      // the list stays as it was; a question then names who is known
    }
  }

  #fileName(scope: DataScope): string {
    const day = new Date().toISOString().slice(0, 10);
    if (scope === "allApps") return `fadenstack-all-my-data-${day}.json`;
    const slug = trimChars(this.appName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-"), "-") || "app";
    return `fadenstack-my-data-${slug}-${day}.json`;
  }

  /** The apps' names, each in the texts' language and quotation marks, as "A, B and C". */
  #appList(names: readonly string[]): string {
    const s = this.strings;
    return this.#list(names.map((name) => {
      const app = this.#apps.find((a) => a.name === name);
      return s.appQuoted(app ? appDisplayName(app.name, app.displayNames, s.language) : name);
    }));
  }

  /** "A, B and C" in the texts' language. */
  #list(names: readonly string[]): string {
    try {
      return new Intl.ListFormat(this.strings.language, { style: "long", type: "conjunction" }).format(names);
    } catch {
      return names.join(", ");
    }
  }

  #hostNote(): string[] {
    const deletion = this.#deletion;
    return deletion?.hostStoresLeft ? [this.strings.myDataHostStoresLeft] : [];
  }
}

function agentSource(agent: FadenstackAgent): MyDataSource {
  return {
    get appName() {
      return agent.appName;
    },
    get appDisplayNames() {
      return agent.appDisplayNames;
    },
    start: () => agent.start(),
    apps: () => agent.myDataApps(),
    export: (scope) => agent.exportMyData({ scope }),
    remove: (scope) => agent.deleteMyData({ scope }),
    identities: (scope) => agent.myDataIdentities(scope),
    delete: (scope, alsoFor) => agent.deleteMyData({ scope, alsoFor }),
    audit: { verify: () => agent.verifyAudit(), export: () => agent.exportAudit("html") },
  };
}
