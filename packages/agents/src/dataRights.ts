import { BROWSER_LOG_DATABASE } from "./browserLog.js";
import { MemoryApprovalStore, IndexedDbApprovalStore, type ApprovalStore, type StoredApproval } from "./approvalStore.js";
import { IndexedDbAuditLog, MemoryAuditLog, type AuditLog, type AuditVerification } from "./audit.js";
import { IndexedDbSessionStore } from "./indexedDbSessionStore.js";
import { browserSecretProtector, type IndexedDbKeyStore, type SecretProtector } from "./secretProtection.js";
import { MemorySessionStore, type SessionRetention, type SessionStore } from "./sessionStore.js";
import { listsAgents, removeDatabase, RemovalLeft, type StoreProblemHandler } from "./storeSupport.js";
import type { TranscriptEntry } from "./transcript.js";
import { readPersonalDatabases, type PersonalDatabases } from "./personalData.js";
import type { DataScope, MyDataApp, MyDataPlan } from "./myData.js";
import type { HostDataRemoval, MyDataIdentity } from "./myDataIdentities.js";
import { STANDALONE_PRINCIPAL, deletePersonalLocalEntries, pageLocalStorage, personalLocalEntries, userStoreName, type StorePrincipal } from "./userData.js";

/**
 * What `FadenstackAgent.deleteMyData` did: how many of the SDK's own stores it removed, and whether a store the host passed was
 * left to the host (it may hold other people's data, so the SDK does not empty it; the host deletes this person's part).
 * .NET: `DataDeletion` (`FoldersRemoved` is `storesCleared` here: IndexedDB databases, not folders).
 */
export interface DataDeletion {
  /**
   * How many of the person's things the SDK removed: their IndexedDB databases that existed (up to twelve: sessions, "Allow always",
   * their key, preferences, provenance, skills, skill switches, MCP servers, web search, apps, the record of tool calls, the browser
   * log) and their `localStorage` keys (the panel's language
   * and notice, the saved prompts; one count per key), plus what the host's own data held (`HostData`).
   */
  storesCleared: number;
  hostSessionStoreLeft: boolean;
  hostApprovalStoreLeft: boolean;
  /** Whether the person's data may still be in a store the host passed. */
  hostStoresLeft: boolean;
  /** What was removed: this app's data, or all of the person's (the default is this app's, since 0.3.0). */
  scope: DataScope;
  /**
   * For `thisApp`: the other apps that use the person's data in this browser, for which the shared data (skills, the MCP list, keys,
   * provenance records, the person's other preferences and the data key) stayed. Empty: it went too.
   */
  otherApps: string[];
  /** Whether the shared data stayed because other apps use it. */
  sharedDataKept: boolean;
  /** This app's agents whose data stayed because another app uses the same agent. */
  agentsKept: string[];
  /**
   * How many other identities' data the removal took as well: the ones the person ticked (`alsoFor`; `MyDataIdentity`), less those whose
   * removal failed (`left`); absent counts as none. 0.3.1. .NET: `OtherIdentitiesRemoved`.
   */
  otherIdentitiesRemoved?: number;
  /**
   * What stayed, when part of the removal failed (0.3.4); absent when everything went. The removal goes on past each failure, so
   * only these stayed. A host tells the person that part of their data is still on the device: closing the app's other tabs and
   * windows and removing again takes the rest. .NET: `Left`.
   */
  left?: DataLeft;
}

/** What "Remove my data" could not take (`DataDeletion.left`). .NET: `DataLeft`. */
export interface DataLeft {
  /**
   * IndexedDB databases that did not go: another tab or window keeps them open, or the browser failed. A blocked deletion stays
   * queued and finishes when that tab closes the database; until then the data is there.
   */
  databases: number;
  /** Ticked identities (`alsoFor`) whose removal failed part way; `otherIdentitiesRemoved` does not count them. */
  identities: number;
}

/**
 * The host's own data that "Remove my data" takes with the SDK's (`AgentBuilder.useHostData`): what the page keeps beside the SDK's
 * stores, such as the sample's key store. The SDK removes it for both scopes (it is the host's own data, one app's), and the removal's
 * `storesCleared` counts it like the SDK's own. A name that does not exist counts nothing. Names in the SDK's own namespaces
 * (`fadenstack-…`, `fadenstack.…`) and empty prefixes are left alone, in these lists as in `perIdentity`'s. .NET: `AgentBuilder.UseHostData`
 * (a callback only; the .NET SDK has no IndexedDB or `localStorage`).
 */
export interface HostData {
  /** Names of IndexedDB databases to delete; one count per database that existed. Close the host's connections on `versionchange`. */
  indexedDb?: readonly string[];
  /**
   * Prefixes of `localStorage` keys to delete; one count per key. A key that a longer prefix of another identity's
   * (`perIdentity`, `removing: false`) also matches is that identity's, and stays.
   */
  localStoragePrefixes?: readonly string[];
  /**
   * What the host keeps per identity (sdk 0.3.1-rc.4; the Nextcloud session's point, and the TS half of the desktop's Ask 3): the SDK
   * asks it for the identity in use and for each other identity the person ticked, inside the removal, and deletes the databases and
   * `localStorage` keys it names, whatever the scope. It also asks it for every other identity it knows on the device (`removing:
   * false`) and only reads those lists: a key belongs to the identity whose prefix matches the most of it, and a database or key that
   * another identity's list claims stays. The identity's tenant and user reach only this function, never a panel. Names in the SDK's
   * own namespaces (`fadenstack-…`, `fadenstack.…`) and empty prefixes are left alone. Build each prefix with `hostKeyPrefix`, so no
   * identity's prefix starts another's; while older keys exist, return their prefix too. .NET: `AgentBuilder.UsePersonFolders`.
   */
  perIdentity?(identity: HostIdentity): HostIdentityData | undefined;
  /**
   * The host's own removal, for what the lists above cannot name: returns how many things it removed. Runs after the lists. `removal`
   * (0.3.1) also says which other identities the person ticked, whose data the SDK removed (`otherIdentities`: none for a plain
   * removal), so the host removes what it keeps for them (`forgetSignIn`); a callback written for two arguments works as before.
   * .NET: `UseHostDataRemoval`.
   */
  remove?(scope: DataScope, signal?: AbortSignal, removal?: HostDataRemoval): Promise<number>;
}

/** An identity a host keeps data for (`HostData.perIdentity`): its tenant and user as the server named them, the own AI, the one in use. */
export interface HostIdentity {
  readonly tenantId: string;
  readonly userId: string;
  /** The person's own AI (standalone mode). */
  readonly isOwnAi: boolean;
  /** The identity in use, not one the person ticked. */
  readonly inUse: boolean;
  /**
   * Whether this removal takes this identity's data (the identity in use, or one the person ticked). False: an identity the SDK asks
   * about only to keep its keys and databases (0.3.4).
   */
  readonly removing: boolean;
}

/**
 * A `localStorage` key prefix for what a host keeps for one identity (0.3.4): `<base>:<tenant>:<user>:`, the tenant and the user
 * each escaped with `encodeURIComponent`, which always escapes the colon. So no identity's prefix starts another's: `alice`'s
 * never takes `alice.smith`'s keys. Use it in `HostIdentityData.localStoragePrefixes` and for the keys themselves. `TypeError` for an
 * empty base.
 */
export function hostKeyPrefix(base: string, identity: Pick<HostIdentity, "tenantId" | "userId">): string {
  if (typeof base !== "string" || base === "") throw new TypeError("hostKeyPrefix needs a base.");
  return `${base}:${encodeURIComponent(identity.tenantId)}:${encodeURIComponent(identity.userId)}:`;
}

/** What a host keeps for one identity (`HostData.perIdentity`). */
export interface HostIdentityData {
  /** Names of IndexedDB databases; one count per database that existed. */
  indexedDb?: readonly string[];
  /** Prefixes of `localStorage` keys; one count per key. */
  localStoragePrefixes?: readonly string[];
}

/** The SDK's own databases (`fadenstack-…`) and `localStorage` keys (`fadenstack.…`). */
const SDK_NAMESPACES = ["fadenstack-", "fadenstack."];

/** A host's name that may be deleted per identity: not empty, not in the SDK's namespaces nor a start of one (so no SDK database or key goes this way). */
const hostsOwn = (name: string): boolean => {
  const lower = name.toLowerCase();
  return name !== "" && !SDK_NAMESPACES.some((ns) => lower.startsWith(ns) || ns.startsWith(lower));
};

/** What the host's lists name for the identities a removal keeps: their databases and `localStorage` key prefixes. */
export interface HostDataKept {
  readonly indexedDb: ReadonlySet<string>;
  readonly localStoragePrefixes: readonly string[];
}

const NOTHING_KEPT: HostDataKept = Object.freeze({ indexedDb: new Set<string>(), localStoragePrefixes: [] });

/** The host's lists for one identity; undefined when the host keeps none or its function throws. */
function hostListsOf(host: HostData, principal: StorePrincipal, inUse: boolean, removing: boolean): HostIdentityData | undefined {
  try {
    return host.perIdentity?.(Object.freeze({
      tenantId: principal.tenantId, userId: principal.userId, inUse, removing,
      isOwnAi: principal.tenantId === STANDALONE_PRINCIPAL.tenantId && principal.userId === STANDALONE_PRINCIPAL.userId,
    }));
  } catch {
    return undefined;
  }
}

/**
 * What the host's lists name for the device's other identities, those a removal does not take (0.3.4): read, never removed, so a
 * prefix of the removed identity's that also matches their keys (`alice.` and `alice.smith.`) leaves those keys alone.
 */
export function hostDataKept(host: HostData | undefined, kept: readonly StorePrincipal[]): HostDataKept {
  if (!host?.perIdentity || kept.length === 0) return NOTHING_KEPT;
  const indexedDb = new Set<string>();
  const localStoragePrefixes: string[] = [];
  for (const principal of kept) {
    const lists = hostListsOf(host, principal, false, false);
    for (const name of (lists?.indexedDb ?? []).filter(hostsOwn)) indexedDb.add(name);
    localStoragePrefixes.push(...(lists?.localStoragePrefixes ?? []).filter(hostsOwn));
  }
  return { indexedDb, localStoragePrefixes };
}

/**
 * Removes what the host keeps per identity (`HostData.perIdentity`) for the identity in use and the ticked ones; how many things went.
 * What the kept identities' lists claim stays (`hostDataKept`). A host's function that throws stops nothing else: that identity's lists
 * count as none.
 */
export async function deleteHostIdentityData(
  host: HostData | undefined, identities: readonly { principal: StorePrincipal; inUse: boolean }[],
  factory: IDBFactory | undefined = globalThis.indexedDB, storage: Storage | undefined = pageLocalStorage(),
  kept: HostDataKept = NOTHING_KEPT, left: RemovalLeft = new RemovalLeft(),
): Promise<number> {
  if (!host?.perIdentity) return 0;
  let removed = 0;
  for (const { principal, inUse } of identities) {
    const lists = hostListsOf(host, principal, inUse, true);
    if (!lists) continue;
    if (factory) for (const name of (lists.indexedDb ?? []).filter(hostsOwn)) if (!kept.indexedDb.has(name) && await removeDatabase(factory, name, left)) removed++;
    if (storage) removed += removeLocalStorage(storage, (lists.localStoragePrefixes ?? []).filter(hostsOwn), kept.localStoragePrefixes);
  }
  return removed;
}

/** The longest of `prefixes` that `key` starts with; 0 for none. */
function longestMatch(key: string, prefixes: readonly string[]): number {
  let longest = 0;
  for (const prefix of prefixes) if (prefix.length > longest && key.startsWith(prefix)) longest = prefix.length;
  return longest;
}

/**
 * Removes the keys that one of `prefixes` matches, one count per key. A key belongs to the identity whose prefix matches the most of it:
 * where a kept prefix matches as much or more, the key stays.
 */
function removeLocalStorage(storage: Storage, prefixes: readonly string[], kept: readonly string[] = []): number {
  const names: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (name === null) continue;
    const ours = longestMatch(name, prefixes);
    if (ours > 0 && ours > longestMatch(name, kept)) names.push(name);
  }
  for (const name of names) storage.removeItem(name);
  return names.length;
}

/**
 * Removes the host's data (`HostData`); how many things went. `factory` and `storage` default to the page's (where there is none, the
 * lists remove nothing).
 */
export async function deleteHostData(
  host: HostData | undefined, scope: DataScope, signal?: AbortSignal,
  factory: IDBFactory | undefined = globalThis.indexedDB, storage: Storage | undefined = pageLocalStorage(),
  otherIdentities: readonly MyDataIdentity[] = [], kept: HostDataKept = NOTHING_KEPT, left: RemovalLeft = new RemovalLeft(),
): Promise<number> {
  if (!host) return 0;
  let removed = 0;
  // only the host's own names: an empty prefix would take every key of the page, and an SDK name every identity's data
  if (factory) for (const name of (host.indexedDb ?? []).filter(hostsOwn)) if (!kept.indexedDb.has(name) && await removeDatabase(factory, name, left)) removed++;
  if (storage) removed += removeLocalStorage(storage, (host.localStoragePrefixes ?? []).filter(hostsOwn), kept.localStoragePrefixes);
  if (host.remove) removed += await host.remove(scope, signal, { scope, otherIdentities: [...otherIdentities] });
  return removed;
}

/** One session in an export. */
export interface ExportedSession {
  agent: string;
  id: string;
  started: string;
  lastActivity: string;
  title: string | null;
  /** Every entry of the transcript, decrypted. */
  entries: TranscriptEntry[];
}

/** What an access request (GDPR Art. 15 and 20) gets: the person's data on this device as one JSON document. */
export interface MyDataExport {
  format: "fadenstack-my-data";
  version: 1;
  /** ISO 8601, UTC. */
  exportedAt: string;
  sessions: ExportedSession[];
  approvals: { agent: string; approvals: StoredApproval[] }[];
  counts: { agents: number; sessions: number; approvals: number; unreadable: number; databases?: number; records?: number; localStorage?: number };
  /**
   * The person's other databases, by an allowlist per database and object store (new in this version; absent from an older
   * export): `preferences`, `skills`, `skill-switches`, `provenance` (records and placement log, never the key), `provenance-policy`
   * (the last marking rule each server gave, by server address and agent; 0.3.4), `mcp` (the
   * servers without header values, with a clean address, and the audit log). A database that does not exist is absent. Rows of an
   * object store without a key path come as `{ key, value }`. The `keys` database is never read.
   */
  databases?: Record<string, Record<string, unknown[]>>;
  /** The person's `localStorage` entries (the panel's language and notice, the saved prompts), by name, as text. Absent where there is none. */
  localStorage?: { name: string; value: string }[];
  /**
   * The person's record of tool calls (sdk/51 8.10): `csv` is what `AuditLog.export("csv")` gives, with the verification result at the
   * top; `verification` says the same as a value. Absent for an export of `thisApp` while other apps use the person's data: the record
   * is shared data, like the provenance records, and goes with "Remove all" or when no other app uses the browser. No prompt, answer,
   * argument or result text is in it, only a hash of each call's arguments. .NET: `audit/tool-calls.csv` in the ZIP.
   */
  auditLog?: { csv: string; verification: AuditVerification };
  /** What is not in it, and why (as .NET's README says). */
  notIncluded: string[];
  /** What the export covers (the default is this app's, since 0.3.0). Absent from an older export, which held everything. */
  scope?: DataScope;
  /** For `thisApp`: the app. */
  app?: string;
  /** For `thisApp` while other apps use the person's data: the apps whose data (and the shared data) is not in it. */
  otherApps?: string[];
  /** For `thisApp`: this app's agents whose chats are not in it because another app uses the same agent. */
  agentsKept?: string[];
}

/** The calling app and what a removal of its data takes, for an export of `thisApp`. */
export interface ExportScope {
  app: string;
  plan: MyDataPlan;
}

const NOT_INCLUDED = [
  "Sign-in tokens and other secrets: they give access to your account and are never exported.",
  'Earlier data that was set aside unopened, and data for another address of your server, if this device has any. It may belong to another sign-in, so it is not exported. "Remove my data" can remove it.',
  "The keys that protect your data on this device (the encryption key of your chats and the device's signing key for provenance records), and the values of your MCP servers' headers, which can hold tokens.",
  "Anything the server keeps (accounts, requests it served, audit and usage records): ask the operator of your Fadenstack server for it.",
];

/**
 * Reads everything the stores hold -- through the stores, so decrypted the way they decrypt -- into one document. A store that
 * cannot name its agents (the host's own) is read for `slug` only. `unreadable` counts what could not be read.
 */
export async function buildExport(sessions: SessionStore, approvals: ApprovalStore, slug: string, unreadable: () => number, personal?: { principal: StorePrincipal | undefined }, scope?: ExportScope, audit?: AuditLog): Promise<MyDataExport> {
  const before = unreadable();
  let failed = 0;
  // This app only, while other apps use the person's data: exactly what its removal takes (owner, 16 Nov).
  const only = scope && !scope.plan.sharedGoes ? new Set(scope.plan.ownAgents) : undefined;
  const sessionAgents = (listsAgents(sessions) ? await sessions.agents() : [slug]).filter((a) => !only || only.has(a));
  const approvalAgents = (listsAgents(approvals) ? await approvals.agents() : [slug]).filter((a) => !only || only.has(a));
  const exportedSessions: ExportedSession[] = [];
  for (const agent of sessionAgents) {
    for (const info of await sessions.list(agent)) {
      try {
        const entries = await sessions.read(agent, info.id);
        exportedSessions.push({ agent, id: info.id, started: info.started, lastActivity: info.lastActivity, title: info.title, entries });
      } catch {
        failed++; // damaged: it cannot be read, so it cannot be handed over
      }
    }
  }
  const exportedApprovals: MyDataExport["approvals"] = [];
  let approvalCount = 0;
  for (const agent of approvalAgents) {
    const list = await approvals.list(agent);
    if (list.length > 0) {
      exportedApprovals.push({ agent, approvals: list });
      approvalCount += list.length;
    }
  }
  // The person's other databases and their localStorage keys: everything `deleteMyData` removes, without secrets.
  let others = personal ? await readPersonalDatabases(personal.principal) : undefined;
  if (others && scope && only) others = ownDatabases(others, scope);
  // The person's localStorage keys are shared by every app of the browser: they stay with the other apps.
  const local = personal && !only ? personalLocalEntries(pageLocalStorage(), personal.principal).map((e) => ({ name: e.name, value: e.value })) : undefined;
  // The record of tool calls is shared data: in this app's export only when no other app uses the browser (the rule of its removal).
  let auditLog: MyDataExport["auditLog"];
  if (audit && !only) {
    try {
      auditLog = { csv: await audit.export("csv"), verification: await audit.verify() };
    } catch {
      failed++; // it cannot be read, so it cannot be handed over
    }
  }
  return {
    format: "fadenstack-my-data",
    version: 1,
    exportedAt: new Date().toISOString(),
    sessions: exportedSessions,
    approvals: exportedApprovals,
    counts: {
      agents: new Set([...sessionAgents, ...approvalAgents]).size,
      sessions: exportedSessions.length,
      approvals: approvalCount,
      unreadable: failed + (unreadable() - before) + (others?.unreadable ?? 0),
      ...(others ? { databases: others.found, records: others.records } : {}),
      ...(local ? { localStorage: local.length } : {}),
    },
    ...(others ? { databases: others.databases } : {}),
    ...(local && local.length > 0 ? { localStorage: local } : {}),
    ...(auditLog ? { auditLog } : {}),
    notIncluded: [...NOT_INCLUDED, ...(scope && only ? stayed(scope.plan) : [])],
    scope: scope ? "thisApp" : "allApps",
    ...(scope ? { app: scope.app } : {}),
    ...(scope && only ? { otherApps: scope.plan.otherApps.map((a) => a.name), agentsKept: [...scope.plan.keptAgents] } : {}),
  };
}

function stayed(plan: MyDataPlan): string[] {
  const lines = [plan.otherApps.length > 0
    ? `What other Fadenstack apps in this browser use (${plan.otherApps.map((a) => a.name).join(", ")}): your skills, your MCP servers, your provenance records, your record of tool calls and your other settings. Export all of your Fadenstack data to get them.`
    // A server that names no user: the data is this browser's, shared by every agent in it.
    : "The other agents' chats and the settings this browser shares between Fadenstack apps. Export all of your Fadenstack data to get them."];
  if (plan.keptAgents.length > 0) lines.push(`The chats of ${plan.keptAgents.join(", ")}, which another app uses too.`);
  return lines;
}

/** This app's part of the person's other databases: its record, and its agents' thinking levels (the rest stays, other apps use it). */
function ownDatabases(all: PersonalDatabases, scope: ExportScope): PersonalDatabases {
  const databases: PersonalDatabases["databases"] = {};
  let records = 0;
  const mine = (all.databases["apps"]?.["apps"] ?? []).filter((r) => (r as { app?: unknown }).app === scope.app);
  if (mine.length > 0) {
    databases["apps"] = { apps: mine };
    records += mine.length;
  }
  const own = new Set(scope.plan.ownAgents);
  const picks = (all.databases["preferences"]?.["reasoning"] ?? []).filter((r) => own.has(String((r as { agent?: unknown }).agent)));
  if (picks.length > 0) {
    databases["preferences"] = { reasoning: picks };
    records += picks.length;
  }
  return { databases, found: Object.keys(databases).length, records, unreadable: all.unreadable };
}

/**
 * The names of the databases a user has on this device: sessions, "Allow always", their key, their preferences and their provenance key and log (the
 * thinking level picked per agent, `reasoningStoreName`).
 */
export function userDatabaseNames(principal: StorePrincipal | undefined): { sessions: string; approvals: string; keys: string; preferences: string; provenance: string; provenancePolicy: string; skills: string; skillSwitches: string; mcp: string; webSearch: string; apps: string; audit: string; log: string } {
  return {
    sessions: userStoreName("fadenstack-sessions", principal),
    approvals: userStoreName("fadenstack-approvals", principal),
    keys: userStoreName("fadenstack-keys", principal),
    preferences: userStoreName("fadenstack-preferences", principal),
    provenance: userStoreName("fadenstack-provenance", principal),
    // The last marking rule each server gave (the provenance module's KEPT_POLICIES_DATABASE).
    provenancePolicy: userStoreName("fadenstack-provenance-policy", principal),
    // The person's own skills (@fadenstack/skills, sdk/51 F04): their data, so they go with it.
    skills: userStoreName("fadenstack-skills", principal),
    // The person's on/off switches for skills, in a database of their own beside the skills.
    skillSwitches: userStoreName("fadenstack-skill-switches", principal),
    // The person's own MCP servers (@fadenstack/mcp, sdk/51 F05): their header values are sealed under the person's key, and go with it.
    mcp: userStoreName("fadenstack-mcp", principal),
    // The person's web search provider and their sealed Brave key (sdk/51 F06).
    webSearch: userStoreName("fadenstack-web-search", principal),
    // Which apps use the person's data (names, agent slugs and times; no content): the per-app removal reads it (0.3.0).
    apps: userStoreName("fadenstack-apps", principal),
    // The person's record of tool calls (sdk/51 8.10): shared by every app of the browser, so it goes with the person's whole data.
    audit: userStoreName("fadenstack-audit", principal),
    // The small log of the SDK's own entries on the device (`AgentBuilder.useBrowserLog`): names, ids, counts, no content; it goes with the person's data.
    log: userStoreName(BROWSER_LOG_DATABASE, principal),
  };
}

/**
 * Deletes the user's databases (their key with them, so no copy can ever be read again, and their preferences, as .NET's
 * `DeleteMyDataAsync` removes the user's whole folder); returns how many existed. Close them first: an open one blocks.
 */
export async function deleteUserDatabases(
  principal: StorePrincipal | undefined, factory: IDBFactory | undefined = globalThis.indexedDB, left: RemovalLeft = new RemovalLeft(),
): Promise<number> {
  if (!factory) return 0;
  const names = userDatabaseNames(principal);
  let removed = 0;
  // Each one is tried: a database another tab keeps open is counted in `left`, and the others still go.
  for (const name of [names.sessions, names.approvals, names.keys, names.preferences, names.provenance, names.provenancePolicy, names.skills, names.skillSwitches, names.mcp, names.webSearch, names.apps, names.audit, names.log]) if (await removeDatabase(factory, name, left)) removed++;
  return removed;
}

export interface DefaultStoresOptions {
  principal: StorePrincipal | undefined;
  retention: SessionRetention;
  /** The host's protector; without one the SDK makes a WebCrypto key for the user (browsers only). */
  protector?: SecretProtector | undefined;
  onProblem: StoreProblemHandler;
  /** Which stores the host did not pass. */
  sessions: boolean;
  approvals: boolean;
  /** Whether the SDK keeps the record of tool calls itself (the host passed none, and not both of the stores above). */
  audit?: boolean;
}

/**
 * The stores the host did not pass: in the signed-in user's own IndexedDB databases, encrypted with their key -- or in
 * memory where there is no IndexedDB (Node), where the SDK writes nothing and keeps no key.
 */
export class DefaultStores {
  readonly sessions: SessionStore | undefined;
  readonly approvals: ApprovalStore | undefined;
  /** The record of tool calls, where the SDK keeps it. */
  readonly audit: AuditLog | undefined;
  readonly #keys: IndexedDbKeyStore | undefined;

  constructor(options: DefaultStoresOptions) {
    const indexed = !!globalThis.indexedDB;
    const names = userDatabaseNames(options.principal);
    let protector = options.protector;
    if (!protector && indexed && (options.sessions || options.approvals || options.audit)) {
      const made = browserSecretProtector(names.keys);
      protector = made?.protector;
      this.#keys = made?.keys;
    }
    const common = { ...(protector ? { protector } : {}), onProblem: options.onProblem };
    this.sessions = !options.sessions ? undefined
      : indexed ? new IndexedDbSessionStore({ name: names.sessions, retention: options.retention, ...common }) : new MemorySessionStore();
    this.approvals = !options.approvals ? undefined
      : indexed ? new IndexedDbApprovalStore({ name: names.approvals, ...common }) : new MemoryApprovalStore();
    this.audit = !options.audit ? undefined
      : indexed ? new IndexedDbAuditLog({ name: names.audit, ...(protector ? { protector } : {}) }) : new MemoryAuditLog();
  }

  /** The limits chats are pruned by; undefined: pruning is off. */
  setRetention(retention: SessionRetention | undefined): void {
    if (this.sessions instanceof IndexedDbSessionStore) this.sessions.setRetention(retention);
  }

  close(): void {
    (this.sessions as { close?: () => void } | undefined)?.close?.();
    (this.approvals as { close?: () => void } | undefined)?.close?.();
    (this.audit as { close?: () => void } | undefined)?.close?.();
    void this.#keys?.closeAsync();
  }

  /** Closes every connection and waits, so the databases can be deleted. */
  async closeAsync(): Promise<void> {
    await (this.sessions as { closeAsync?: () => Promise<void> } | undefined)?.closeAsync?.();
    await (this.approvals as { closeAsync?: () => Promise<void> } | undefined)?.closeAsync?.();
    await (this.audit as { closeAsync?: () => Promise<void> } | undefined)?.closeAsync?.();
    await this.#keys?.closeAsync();
  }
}

/** Removes the person's `localStorage` keys (see `personalLocalEntries`); how many. Where there is none: 0. */
export function deleteUserLocalStorage(principal: StorePrincipal | undefined, storage: Storage | undefined = pageLocalStorage()): number {
  return deletePersonalLocalEntries(storage, principal);
}
