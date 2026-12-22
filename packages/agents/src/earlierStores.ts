import { SERVER_KEY_LENGTH, SERVER_USER_PREFIX, isServerUserId, serverKey } from "@fadenstack/client";

import { BROWSER_LOG_DATABASE } from "./browserLog.js";
import { userDatabaseNames } from "./dataRights.js";
import { IndexedDbAppRecords, type AppRecord } from "./myData.js";
import { userStoreName, type StorePrincipal } from "./userData.js";

/**
 * What becomes of the stores an earlier SDK kept for a server's person under the tenant and user id alone (before 0.3.4):
 * - `none`: there are none;
 * - `keep`: they stay in place and stay this person's;
 * - `theirs`: another server's, left alone;
 * - `aside`: set aside, left unopened; the person is told, and "Remove my data" offers them as an earlier connection.
 */
export type EarlierStores = "none" | "keep" | "aside" | "theirs";

/**
 * Decides on `earlier`'s stores (the tenant and user id as the server gave them) for the server with `key` (`serverKey` of its
 * gateway address), whose sign-in may be at another address (`apiKey`): an earlier SDK recorded that one when the app had it.
 * Two servers can give the same ids, so stores named by the ids alone may hold another server's data. The rule is
 * Compliance's, 22 Dec 2026, OWASP ASVS 5.0 V8.2.2.
 * - They are kept only when at least one app record is there and every record names this server, by either address.
 * - They are left alone when every record names another server.
 * - Anything else sets them aside: no record (data from before 0.3.1, or a host that keeps its own stores), a record
 *   with no server, or records of this server and another.
 * - An earlier id that starts with `s.` is never kept: it could be another server's id as this SDK keeps it.
 * - When the only earlier store is the browser log (`useBrowserLog`: names, ids and counts, no content), it is deleted unopened and
 *   the answer is `none`: an app that keeps chats and approvals in memory has nothing else there, and a log set aside would never
 *   age out. Left in place when another tab holds it open; the next start tries again (Compliance, 22 Dec 2026). `logRemoved` is
 *   called when it went. Not for an earlier id that starts with `s.`: that log may be another server's person's.
 * Only the app records are read, never the data. .NET and Python decide alike (`PersonFolderPreparer`).
 */
export async function earlierStores(factory: IDBFactory | undefined, earlier: StorePrincipal, key: string, apiKey?: string,
  logRemoved?: () => void): Promise<EarlierStores> {
  if (!factory || typeof factory.databases !== "function") return "none";
  let existing: Set<string>;
  try {
    existing = new Set((await factory.databases()).map((d) => d.name).filter((n): n is string => typeof n === "string"));
  } catch {
    return "none"; // the browser does not list them: none is found, and none is opened
  }
  const names = userDatabaseNames(earlier);
  if (!Object.values(names).some((name) => existing.has(name))) return "none";
  if (earlier.userId.startsWith(SERVER_USER_PREFIX)) return "aside";
  const stores = storesOf([...existing], userStoreSuffix(earlier.tenantId, earlier.userId));
  if (stores.length === 1 && stores[0] === names.log) {
    if (await deleteUnopened(factory, names.log)) logRemoved?.();
    return "none";
  }
  if (!existing.has(names.apps)) return "aside";
  let records: AppRecord[];
  const store = new IndexedDbAppRecords({ name: names.apps, indexedDB: factory });
  try {
    records = await store.list();
  } catch {
    return "aside";
  } finally {
    (store as { close?: () => void }).close?.();
  }
  if (records.length === 0) return "aside";
  const ours = (k: string | undefined) => k !== undefined && (k === key || k === apiKey);
  const keys = await Promise.all(records.map((record) => serverKey(record.server)));
  if (keys.every(ours)) return "keep";
  if (keys.every((k) => k !== undefined && !ours(k))) return "theirs";
  return "aside";
}

/**
 * The other server keys this device keeps stores under for the same tenant and user (`s.<other key>.<user>`): the same server
 * at an earlier address, or another server that gives the same ids. None is opened; the person is told, because an address
 * change would otherwise make their data seem gone. Only the database names are read, linear in their length. Same tenant
 * and user only: never another person's (Compliance, 22 Dec 2026).
 */
export async function otherAddressStores(factory: IDBFactory | undefined, earlier: StorePrincipal, key: string,
  logRemoved?: () => void): Promise<string[]> {
  const found = new Map<string, string[]>();
  if (!factory || typeof factory.databases !== "function") return [];
  let names: string[];
  try {
    names = (await factory.databases()).map((d) => d.name).filter((n): n is string => typeof n === "string");
  } catch {
    return [];
  }
  const tail = `:${encodeURIComponent(earlier.tenantId)}:${SERVER_USER_PREFIX}`;
  const end = `.${encodeURIComponent(earlier.userId)}`;
  for (const name of names) {
    if (!name.startsWith("fadenstack-") || !name.endsWith(end)) continue;
    const at = name.length - end.length - SERVER_KEY_LENGTH - tail.length;
    if (at <= 0 || name.slice(at, at + tail.length) !== tail || name.slice(0, at).includes(":")) continue;
    const other = name.slice(at + tail.length, at + tail.length + SERVER_KEY_LENGTH);
    if (other !== key && isServerUserId(`${SERVER_USER_PREFIX}${other}.x`)) found.set(other, [...(found.get(other) ?? []), name]);
  }
  // A store there that holds only the browser log goes unopened and is not told of, as with the earlier stores (Compliance, 22 Dec
  // 2026: an administrator may change the address for everybody). Left in place when another tab holds it open.
  const told: string[] = [];
  for (const [other, stores] of found) {
    const log = `${BROWSER_LOG_DATABASE}${userStoreSuffix(earlier.tenantId, `${SERVER_USER_PREFIX}${other}.${earlier.userId}`)}`;
    if (stores.length === 1 && stores[0] === log) {
      if (await deleteUnopened(factory, log)) logRemoved?.();
    } else {
      told.push(other);
    }
  }
  return told.sort();
}

/** The `:<tenant>:<user>` end of the person's database names (`userStoreName`). */
function userStoreSuffix(tenantId: string, userId: string): string {
  return userStoreName("", { tenantId, userId });
}

/** The databases of `names` that are an SDK store (`fadenstack-…`, no colon before the person's part) of the person with `suffix`. */
function storesOf(names: readonly string[], suffix: string): string[] {
  return names.filter((name) => name.startsWith("fadenstack-") && name.endsWith(suffix) && !name.slice(0, name.length - suffix.length).includes(":"));
}

/** Deletes the database `name` without opening it: true when it went; false when another tab holds it open or the browser refused. */
function deleteUnopened(factory: IDBFactory, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.deleteDatabase(name);
    } catch {
      resolve(false);
      return;
    }
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false); // open in another tab: left now, tried again at the next start
  });
}
