import { GOVERNED_USER_MARKER } from "@fadenstack/client";

import { deleteUserDatabases, deleteUserLocalStorage, userDatabaseNames } from "./dataRights.js";
import {
  IndexedDbAppRecords, cleanServerUrl, listMyDataApps, planMyData,
  type AppDisplayNames, type AppRecord, type DataScope, type MyDataApp, type MyDataPlan,
} from "./myData.js";
import { IndexedDbApprovalStore } from "./approvalStore.js";
import { IndexedDbReasoningStore } from "./reasoning.js";
import { IndexedDbSessionStore } from "./indexedDbSessionStore.js";
import { removeDatabase, RemovalLeft } from "./storeSupport.js";
import { STANDALONE_PRINCIPAL, userStoreName, type StorePrincipal } from "./userData.js";
import { trimEndChars } from "./trimChars.js";

/**
 * Another identity of this browser profile that keeps Fadenstack data: the person's own AI (standalone), or an account on a server
 * (owner, 20 Nov 2026: "Remove my data" also offers them, none ticked). `FadenstackAgent.myDataIdentities` lists them;
 * `deleteMyData({ scope, alsoFor })` removes the data of those the person ticked. A panel never names one by its user name or id: it
 * says "Your own AI", the server's address (`server`), or "An earlier server connection" when no app recorded an address (data from
 * before 0.3.1). The device cannot tell whether another identity is the same person, so nothing of it goes without its tick.
 *
 * The identity's tenant and user are not fields of this object: they are kept apart, out of its reach (a `WeakMap`), so a panel
 * cannot show them and a copy of the object (a spread, a JSON round trip) cannot be passed back to remove anything. .NET: `MyDataIdentity`.
 */
export interface MyDataIdentity {
  /** The person's own AI (standalone mode). */
  readonly isOwnAi: boolean;
  /**
   * The server the identity uses, as an app on 0.3.1 or later recorded it (the address its client connects to; an http or https
   * address; a host forgets that identity's kept sign-in with it, `forgetSignIn`). Absent for the own AI and for older data.
   */
  readonly server?: string;
  /** Its chats in the scope it was listed for: this app's agents' (`thisApp`) or every app's (`allApps`). */
  readonly chats: number;
  /** When an app last started for it, as its records say (ISO 8601); absent when none is known. */
  readonly lastSeen?: string;
  /**
   * This app's agents for that identity: those its records name and those with data there (their slugs). A host forgets their kept
   * sign-ins with `server`; an agent can be signed in without a chat, so the records count too.
   */
  readonly agents: readonly string[];
  /**
   * The identity's server is the one the identity in use connects to: a kept sign-in is keyed by the server and the agent, not by the
   * person, so forgetting this identity's would sign the person out of the identity in use. A host skips its sign-ins. The SDK always
   * sets it; optional so a host's own doubles stay valid. .NET: `SharesSignInWithCurrent`.
   */
  readonly sharesSignInWithCurrent?: boolean;
}

/**
 * What a host's own removal (`HostData.remove`) is told: the scope, and the other identities the person ticked, whose data the SDK
 * is removing. A host that keeps something per identity (a sign-in per server) removes theirs too: `forgetSignIn` with each one's
 * `server` and `agents`, but not for one that `sharesSignInWithCurrent`: that sign-in is the one in use. .NET: `HostDataRemoval`.
 */
export interface HostDataRemoval {
  scope: DataScope;
  otherIdentities: readonly MyDataIdentity[];
}

/** The tenant and user of each listed identity: out of the public object's reach. */
const principals = new WeakMap<object, StorePrincipal>();

/** The principal a listed identity stands for; undefined for anything a listing did not make. Internal. */
export function principalOf(identity: unknown): StorePrincipal | undefined {
  return identity !== null && typeof identity === "object" ? principals.get(identity) : undefined;
}

const BASES: readonly string[] = Object.freeze(Object.values(userDatabaseNames(undefined)));

/**
 * The base and the principal a database's name stands for (`userStoreName`'s reverse), or undefined for any name that is not one of
 * the SDK's twelve bases followed by a tenant and a user exactly as `userStoreName` writes them: the name is rebuilt from what was
 * read and must come out the same, so an odd escape, an empty part or a stray colon is refused.
 */
export function parseStoreName(name: string): { base: string; principal: StorePrincipal } | undefined {
  for (const base of BASES) {
    if (!name.startsWith(`${base}:`)) continue;
    const rest = name.slice(base.length + 1);
    const cut = rest.indexOf(":");
    if (cut <= 0) return undefined;
    const user = rest.slice(cut + 1);
    if (!user || user === GOVERNED_USER_MARKER) return undefined;
    try {
      const tenantId = decodeURIComponent(rest.slice(0, cut));
      const userId = user.startsWith(GOVERNED_USER_MARKER)
        ? GOVERNED_USER_MARKER + decodeURIComponent(user.slice(GOVERNED_USER_MARKER.length))
        : decodeURIComponent(user);
      const principal: StorePrincipal = { tenantId, userId };
      return userStoreName(base, principal) === name ? { base, principal } : undefined;
    } catch {
      return undefined; // a malformed escape
    }
  }
  return undefined;
}

function keyOf(principal: StorePrincipal): string {
  return `${principal.tenantId}\n${principal.userId}`;
}

/** What a listing or a removal needs to know of the calling agent and the page. */
export interface IdentityContext {
  /** The page's IndexedDB; none: nothing is listed. */
  factory: IDBFactory | undefined;
  /** The identity in use (never listed); undefined for a server that names no user. */
  current: StorePrincipal | undefined;
  /** The address the identity in use keeps its sign-in under (`apiUrl`, else `serverUrl`; as `cleanServerUrl` keeps it); none without a server. */
  currentServer?: string | undefined;
  thisApp: string;
  thisAgent: string;
  displayNames?: AppDisplayNames | undefined;
  /** `localStorage`; none: no keys are removed. */
  storage: Storage | undefined;
}

/** One identity as a listing found it, with what a removal of it needs. */
export interface IdentityEntry {
  identity: MyDataIdentity;
  principal: StorePrincipal;
  bases: ReadonlySet<string>;
  plan: MyDataPlan;
  sessionAgents: ReadonlySet<string>;
  approvalAgents: ReadonlySet<string>;
  reasoningAgents: ReadonlySet<string>;
}

/** The keys of an object store of an existing database, read without a key and without creating anything; none when it cannot be read. */
async function storeKeys(factory: IDBFactory, name: string, store: string): Promise<IDBValidKey[]> {
  let db: IDBDatabase | undefined;
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = factory.open(name);
      open.onupgradeneeded = () => {
        open.transaction?.abort(); // it does not exist: never create it by looking
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error("IndexedDB could not be opened."));
      open.onblocked = () => reject(new Error("IndexedDB is blocked."));
    });
    if (!db.objectStoreNames.contains(store)) return [];
    const handle = db;
    return await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = handle.transaction([store], "readonly").objectStore(store).getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed."));
    });
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

const agentOfKey = (key: IDBValidKey): string => (Array.isArray(key) ? String(key[0]) : String(key));

async function readRecords(factory: IDBFactory, name: string): Promise<AppRecord[]> {
  const records = new IndexedDbAppRecords({ name, indexedDB: factory });
  try {
    return await records.list();
  } catch {
    return [];
  } finally {
    await records.closeAsync();
  }
}

function lastOf(records: readonly AppRecord[]): string | undefined {
  let best: { time: number; text: string } | undefined;
  for (const record of records) {
    const time = Date.parse(record.lastSeen);
    if (Number.isFinite(time) && (!best || time > best.time)) best = { time, text: new Date(time).toISOString() };
  }
  return best?.text;
}

/**
 * The identities other than the one in use with data in `scope`: `thisApp`, those where this app ran or its agent has data;
 * `allApps`, every one with any database. Found by the names of the page's databases (`indexedDB.databases()`); the own AI first,
 * then the newest used first. Nothing is read of what a chat says (the rows are counted by their keys).
 */
export async function listIdentityEntries(context: IdentityContext, scope: DataScope): Promise<IdentityEntry[]> {
  const factory = context.factory;
  if (!factory || typeof (factory as { databases?: unknown }).databases !== "function") return [];
  let names: string[];
  try {
    names = (await factory.databases()).map((d) => d.name).filter((n): n is string => typeof n === "string");
  } catch {
    return [];
  }
  const groups = new Map<string, { principal: StorePrincipal; bases: Set<string> }>();
  for (const name of names) {
    const parsed = parseStoreName(name);
    if (!parsed) continue;
    if (context.current && keyOf(parsed.principal) === keyOf(context.current)) continue; // the identity in use is never offered
    const key = keyOf(parsed.principal);
    const group = groups.get(key) ?? { principal: parsed.principal, bases: new Set<string>() };
    group.bases.add(parsed.base);
    groups.set(key, group);
  }
  const entries: IdentityEntry[] = [];
  for (const { principal, bases } of groups.values()) {
    const entry = await entryFor(context, scope, factory, principal, bases);
    if (entry) entries.push(entry);
  }
  return entries.sort((a, b) =>
    (a.identity.isOwnAi ? 0 : 1) - (b.identity.isOwnAi ? 0 : 1)
    || (Date.parse(b.identity.lastSeen ?? "") || 0) - (Date.parse(a.identity.lastSeen ?? "") || 0));
}

async function entryFor(context: IdentityContext, scope: DataScope, factory: IDBFactory, principal: StorePrincipal, bases: Set<string>): Promise<IdentityEntry | undefined> {
  const names = userDatabaseNames(principal);
  const records = bases.has(userDatabaseNames(undefined).apps) ? await readRecords(factory, names.apps) : [];
  const sessionKeys = bases.has(userDatabaseNames(undefined).sessions) ? await storeKeys(factory, names.sessions, "sessions") : [];
  const approvalKeys = bases.has(userDatabaseNames(undefined).approvals) ? await storeKeys(factory, names.approvals, "approvals") : [];
  const reasoningKeys = bases.has(userDatabaseNames(undefined).preferences) ? await storeKeys(factory, names.preferences, "reasoning") : [];
  const chatsOf = new Map<string, number>();
  for (const key of sessionKeys) chatsOf.set(agentOfKey(key), (chatsOf.get(agentOfKey(key)) ?? 0) + 1);
  const sessionAgents = new Set(chatsOf.keys());
  const approvalAgents = new Set(approvalKeys.map(agentOfKey));
  const reasoningAgents = new Set(reasoningKeys.map(agentOfKey));
  const withData = new Set([...sessionAgents, ...approvalAgents, ...reasoningAgents]);
  const apps: MyDataApp[] = listMyDataApps(records, [...withData], context.thisApp, context.thisAgent, context.displayNames);
  const own = apps.filter((a) => a.isThisApp);
  const ownAgents = [...new Set(own.flatMap((a) => a.agents))].filter((a) => withData.has(a));
  const ran = own.some((a) => a.recorded);
  const signInAgents = [...new Set([...own.filter((a) => a.recorded).flatMap((a) => a.agents), ...ownAgents])];
  if (scope === "thisApp" && !ran && ownAgents.length === 0) return undefined; // this app never ran for that identity
  const ownRecord = records.find((r) => r.app === context.thisApp);
  const server = cleanServerUrl(ownRecord?.server) ?? records.map((r) => cleanServerUrl(r.server)).find((s) => s !== undefined);
  const isOwnAi = principal.tenantId === STANDALONE_PRINCIPAL.tenantId && principal.userId === STANDALONE_PRINCIPAL.userId;
  const counted = scope === "thisApp" ? ownAgents : [...chatsOf.keys()];
  const lastSeen = lastOf(records);
  const identity: MyDataIdentity = Object.freeze({
    isOwnAi,
    ...(!isOwnAi && server ? { server } : {}),
    chats: counted.reduce((sum, agent) => sum + (chatsOf.get(agent) ?? 0), 0),
    ...(lastSeen ? { lastSeen } : {}),
    agents: Object.freeze(signInAgents),
    sharesSignInWithCurrent: !isOwnAi && server !== undefined && context.currentServer !== undefined && sameSignInServer(server, context.currentServer),
  });
  principals.set(identity, principal);
  return { identity, principal, bases, plan: planMyData(apps), sessionAgents, approvalAgents, reasoningAgents };
}

/** The same server as a sign-in's key sees it (`AgentTokenProvider.storeKey`: the address with one trailing slash). */
function sameSignInServer(a: string, b: string): boolean {
  return trimEndChars(a, "/").toLowerCase() === trimEndChars(b, "/").toLowerCase();
}

/**
 * The entries of `wanted` that a fresh listing in `scope` still holds. Anything else is refused before anything is removed: an object a
 * listing did not make (a copy, a made-up one), the identity in use, one that went. `TypeError`, no name or id in it.
 */
export async function confirmIdentities(context: IdentityContext, scope: DataScope, wanted: readonly MyDataIdentity[]): Promise<IdentityEntry[]> {
  if (!Array.isArray(wanted)) throw new TypeError("alsoFor must be a list of identities from myDataIdentities.");
  if (wanted.length === 0) return [];
  const fresh = new Map((await listIdentityEntries(context, scope)).map((e) => [keyOf(e.principal), e] as const));
  const confirmed = new Map<string, IdentityEntry>();
  for (const identity of wanted) {
    const principal = principalOf(identity);
    const entry = principal && !(context.current && keyOf(principal) === keyOf(context.current)) ? fresh.get(keyOf(principal)) : undefined;
    if (!entry) throw new TypeError("An identity to remove is not one this device lists now; nothing was removed.");
    confirmed.set(keyOf(entry.principal), entry);
  }
  return [...confirmed.values()];
}

/**
 * Removes a confirmed identity's data in `scope`, as for the identity in use: `allApps`, its databases (its key with them) and its
 * `localStorage` keys; `thisApp`, this app's part (its agents' chats, "Allow always" and thinking levels, its record and its log), and
 * everything when no other app uses its data. The stores are made for that identity without a protector: nothing is decrypted, and no
 * key is created for it. Returns how many things went. A database another tab keeps open is counted in `left`, and the rest still goes.
 */
export async function removeIdentity(context: IdentityContext, scope: DataScope, entry: IdentityEntry, left: RemovalLeft = new RemovalLeft()): Promise<number> {
  const factory = context.factory;
  if (!factory) return 0;
  const { principal, plan } = entry;
  if (keyOf(principal) === (context.current ? keyOf(context.current) : "")) return 0; // never the identity in use
  if (scope === "allApps" || plan.sharedGoes) {
    return await deleteUserDatabases(principal, factory, left) + deleteUserLocalStorage(principal, context.storage);
  }
  const names = userDatabaseNames(principal);
  const base = userDatabaseNames(undefined);
  let removed = 0;
  if (entry.bases.has(base.sessions)) {
    const sessions = new IndexedDbSessionStore({ name: names.sessions, indexedDB: factory, keyRange: globalThis.IDBKeyRange });
    try {
      for (const agent of plan.ownAgents) {
        await sessions.deleteAgent(agent);
        if (entry.sessionAgents.has(agent)) removed++;
      }
    } finally {
      await sessions.closeAsync();
    }
  }
  if (entry.bases.has(base.approvals)) {
    const approvals = new IndexedDbApprovalStore({ name: names.approvals, indexedDB: factory });
    try {
      for (const agent of plan.ownAgents) {
        await approvals.remove(agent);
        if (entry.approvalAgents.has(agent)) removed++;
      }
    } finally {
      await approvals.closeAsync();
    }
  }
  if (entry.bases.has(base.preferences)) {
    const picks = new IndexedDbReasoningStore({ name: names.preferences, indexedDB: factory });
    try {
      for (const agent of plan.ownAgents) {
        if (!entry.reasoningAgents.has(agent)) continue;
        await picks.set(agent, undefined);
        removed++;
      }
    } finally {
      picks.close();
    }
  }
  if (entry.bases.has(base.apps)) {
    const records = new IndexedDbAppRecords({ name: names.apps, indexedDB: factory });
    try {
      if (await records.remove(context.thisApp).catch(() => false)) removed++;
    } finally {
      await records.closeAsync();
    }
  }
  if (entry.bases.has(base.log) && await removeDatabase(factory, names.log, left)) removed++;
  return removed;
}
