import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword, serverKey, serverUserId } from "@fadenstack/client";
import {
  ApprovalDecision, BROWSER_LOG_DATABASE, FadenstackAgent, IndexedDbApprovalStore, IndexedDbAppRecords, IndexedDbSessionStore, userStoreName,
  type StorePrincipal,
} from "@fadenstack/agents";
import { earlierStores, otherAddressStores } from "../src/earlierStores.js";
import { FakeGateway } from "@fadenstack/testing";

/**
 * Two servers can give a person the same tenant and user id, so the SDK keeps a server's person on this device under an id of
 * its own: `s.<key>.<user id>`, where the key comes from the gateway's address (051; OWASP ASVS 5.0 V8.2.2). The stores an
 * earlier SDK kept under the ids alone stay in place only when every app record there names this server; otherwise the person
 * starts fresh and is told once. These tests answer what a person keeps after updating from the public version (TS 0.3.3).
 * .NET: ServerFoldersTests; Python: test_server_folders.
 */
describe("a server's person on this device (051)", () => {
  class FakeStorage {
    readonly #map = new Map<string, string>();
    get length(): number { return this.#map.size; }
    key(i: number): string | null { return [...this.#map.keys()][i] ?? null; }
    getItem(k: string): string | null { return this.#map.get(k) ?? null; }
    setItem(k: string, v: string): void { this.#map.set(k, v); }
    removeItem(k: string): void { this.#map.delete(k); }
  }

  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("localStorage", new FakeStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const AGENT = "docs";
  const APP = "Word add-in";
  const A = "https://faden.test";
  const B = "https://other.test";
  /** The ids both servers give Anna: the first user of a fake gateway. */
  const EARLIER: StorePrincipal = { tenantId: "tenant-1", userId: "user-1" };
  const users = [{ email: "anna@example.com", password: "secret" }];
  const gateway = (serverUrl: string, extra: { id?: string } = {}): FakeGateway =>
    new FakeGateway({ serverUrl, users: [{ ...users[0]!, ...extra }], principal: true, model: () => ({ text: "Done." }), agents: [{ slug: AGENT }] });

  async function anna(gw: FakeGateway, apiUrl?: string): Promise<FadenstackAgent> {
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, ...(apiUrl ? { apiUrl } : {}), agent: AGENT, fetch: gw.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: apiUrl ?? gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
    return FadenstackAgent.createBuilder().useClient(client).useApprovals(() => Promise.resolve(ApprovalDecision.approveAlways())).describeApp({ name: APP }).build();
  }

  const name = (base: string, p: StorePrincipal) => userStoreName(base, p);
  const databases = async () => (await indexedDB.databases()).map((d) => d.name!).sort();
  const kept = async (server: string, userId = "user-1") => serverUserId((await serverKey(server))!, userId);

  /** What the public version wrote for Anna under the ids alone: `chats` chats, an "Allow always", and app records naming `servers`. */
  async function earlier(chats: number, servers: (string | undefined)[] | "no record", p: StorePrincipal = EARLIER): Promise<void> {
    const sessions = new IndexedDbSessionStore({ name: name("fadenstack-sessions", p) });
    for (let i = 0; i < chats; i++) {
      await sessions.append(AGENT, `s${i}`, { id: `e${i}`, parentId: null, timestamp: "2026-12-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    }
    await sessions.closeAsync();
    const approvals = new IndexedDbApprovalStore({ name: name("fadenstack-approvals", p) });
    await approvals.add(AGENT, { tool: "write_page", toolClass: "write", approvedAt: "2026-12-01T10:00:00.000Z" });
    await approvals.closeAsync();
    if (servers === "no record") return;
    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", p) });
    for (const [i, server] of servers.entries()) await records.record(i === 0 ? APP : `Other app ${i}`, AGENT, "2026-12-01T10:00:00.000Z", undefined, server);
    await records.closeAsync();
  }

  it("two servers that give the same tenant and user id keep separate data: one never sees the other's", async () => {
    const onA = await anna(gateway(A));
    await onA.start();
    const chat = await onA.startSession("ask");
    await chat.send("A's question");
    await onA.approvalStore.add(AGENT, { tool: "write_page", toolClass: "write", approvedAt: "2026-12-22T10:00:00.000Z" });

    const onB = await anna(gateway(B));
    await onB.start();

    expect(onA.profile.principal?.userId).toBe(await kept(A));
    expect(onB.profile.principal?.userId).toBe(await kept(B));
    expect(await onB.listSessions()).toEqual([]);
    expect(await onB.approvalStore.list(AGENT)).toEqual([]);
    expect((await onA.listSessions()).map((s) => s.id)).toEqual([chat.id]);
    expect(await databases()).not.toContain(name("fadenstack-sessions", EARLIER)); // nothing is kept under the ids alone any more
  });

  it("an update keeps the earlier data in place when every app record names this server: the chats and approvals stay", async () => {
    await earlier(2, [A, `${A}/`]);
    const before = await databases();

    const agent = await anna(gateway(A));
    await agent.start();

    expect(agent.profile.principal?.userId).toBe("user-1"); // the earlier id stays: the older version still opens the same data
    expect(await agent.listSessions()).toHaveLength(2);
    expect(await agent.approvalStore.list(AGENT)).toHaveLength(1);
    expect(agent.earlierDataSetAside).toBe(false);
    expect(agent.earlierDataOtherAddress).toBe(false);
    expect((await databases()).filter((n) => n.includes(":s."))).toEqual([]);
    expect((await databases()).filter((n) => !before.includes(n)).every((n) => n.endsWith(":tenant-1:user-1"))).toBe(true);
  });

  it("an app with a separate sign-in address shares the person's data with an app that has none", async () => {
    await earlier(1, [`https://api.faden.test/`, A]); // as Office (sign-in address) and Desktop (gateway address) recorded it
    const office = await anna(gateway(A), "https://api.faden.test");
    await office.start();
    expect(office.profile.principal?.userId).toBe("user-1");
    expect(await office.listSessions()).toHaveLength(1);

    vi.stubGlobal("indexedDB", new IDBFactory()); // a fresh person: both apps get one kept id from the gateway's address
    const withApi = await anna(gateway(A), "https://api.faden.test");
    await withApi.start();
    const without = await anna(gateway(A));
    await without.start();
    expect(withApi.profile.principal?.userId).toBe(await kept(A));
    expect(without.profile.principal?.userId).toBe(await kept(A));
  });

  it.each([
    ["no app record (data from before 0.3.1)", "no record" as const],
    ["a record without a server", [undefined]],
    ["records of this server and another", [A, B]],
  ])("earlier data with %s is set aside unopened: a fresh start, and the person is told once", async (_, servers) => {
    await earlier(3, servers);

    const agent = await anna(gateway(A));
    await agent.start();

    expect(agent.profile.principal?.userId).toBe(await kept(A));
    expect(await agent.listSessions()).toEqual([]);
    expect(agent.earlierDataSetAside).toBe(true);
    expect(await databases()).toContain(name("fadenstack-sessions", EARLIER)); // left where it was, for "Remove my data"
    const left = new IndexedDbSessionStore({ name: name("fadenstack-sessions", EARLIER) });
    expect(await left.list(AGENT)).toHaveLength(3);
    await left.closeAsync();
    agent.acknowledgeEarlierDataSetAside();
    expect(agent.earlierDataSetAside).toBe(false);

    const again = await anna(gateway(A));
    await again.start();
    expect(again.earlierDataSetAside).toBe(false); // told once per earlier store, not at every start
  });

  it("earlier data whose records name only another server is that server's: left alone, and the other-address notice shows once", async () => {
    await earlier(2, [B]);

    const agent = await anna(gateway(A));
    await agent.start();

    expect(agent.profile.principal?.userId).toBe(await kept(A));
    expect(await agent.listSessions()).toEqual([]);
    expect(agent.earlierDataSetAside).toBe(false);
    expect(agent.earlierDataOtherAddress).toBe(true);
    const theirs = new IndexedDbSessionStore({ name: name("fadenstack-sessions", EARLIER) });
    expect(await theirs.list(AGENT)).toHaveLength(2);
    await theirs.closeAsync();
    agent.earlierDataShown(); // the panel drew it

    const again = await anna(gateway(A));
    await again.start();
    expect(again.earlierDataOtherAddress).toBe(false);
  });

  it("data this SDK kept for the same ids under another server address raises the other-address notice, and is not opened", async () => {
    const onB = await anna(gateway(B));
    await onB.start();
    await (await onB.startSession("ask")).send("on B");

    const onA = await anna(gateway(A));
    await onA.start();

    expect(onA.earlierDataOtherAddress).toBe(true);
    expect(await onA.listSessions()).toEqual([]);
  });

  it("\"Remove my data\" lists the data it did not open under its address, and takes it only when ticked", async () => {
    await earlier(2, [B]); // another server's, under the ids alone
    const onB = await anna(gateway(B));
    await onB.start(); // keeps the earlier stores in place for B
    const onOther = await anna(gateway("https://third.test"));
    await onOther.start();
    await (await onOther.startSession("ask")).send("on the third address"); // under that address's key

    const onA = await anna(gateway(A));
    await onA.start();
    const listed = await onA.myDataIdentities("allApps");

    expect(listed.map((i) => i.server && new URL(i.server).host).sort()).toEqual(["other.test", "third.test"]);
    expect(listed.find((i) => i.server?.includes("other.test"))!.chats).toBe(2);
    await onA.deleteMyData({ scope: "allApps" });
    expect(await databases()).toContain(name("fadenstack-sessions", EARLIER)); // not ticked: it stays
    await onA.deleteMyData({ scope: "allApps", alsoFor: listed.filter((i) => i.server?.includes("other.test")) });
    expect(await databases()).not.toContain(name("fadenstack-sessions", EARLIER));
  });

  it("a notice is told when the app shows it: one never shown (a reload before the panel drew it) comes again", async () => {
    await earlier(1, "no record");
    const first = await anna(gateway(A));
    await first.start();
    expect(first.earlierDataSetAside).toBe(true);

    const reloaded = await anna(gateway(A)); // the page reloaded before the panel drew the notice
    await reloaded.start();
    expect(reloaded.earlierDataSetAside).toBe(true);
    reloaded.earlierDataShown();

    const later = await anna(gateway(A));
    await later.start();
    expect(later.earlierDataSetAside).toBe(false);
  });

  it("where localStorage refuses, the agent starts and the notice shows, again at the next start", async () => {
    const refusing = { get length(): number { throw new Error("denied"); }, key: () => { throw new Error("denied"); },
      getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
    vi.stubGlobal("localStorage", refusing);
    await earlier(1, "no record");
    for (let run = 0; run < 2; run++) {
      const agent = await anna(gateway(A));
      await agent.start();
      expect(agent.profile.principal?.userId).toBe(await kept(A));
      expect(agent.earlierDataSetAside).toBe(true);
      agent.earlierDataShown();
    }
  });

  describe("what cannot be read sets aside, and opens nothing", () => {
    it("an app records database the SDK cannot open (a newer version): set aside", async () => {
      await earlier(2, "no record");
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name("fadenstack-apps", EARLIER), 7);
        open.onupgradeneeded = () => { open.result.createObjectStore("apps", { keyPath: "app" }).put({ app: APP, agents: [AGENT], server: A }); };
        open.onsuccess = () => { open.result.close(); resolve(); };
        open.onerror = () => reject(open.error);
      });

      const agent = await anna(gateway(A));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe(await kept(A));
      expect(agent.earlierDataSetAside).toBe(true);
      expect(await agent.listSessions()).toEqual([]);
    });

    it("a browser that cannot list its databases: nothing is found, nothing is opened, a fresh start", async () => {
      await earlier(2, [A]);
      const real = indexedDB;
      vi.stubGlobal("indexedDB", Object.assign(Object.create(Object.getPrototypeOf(real) as object) as IDBFactory, {
        open: real.open.bind(real), deleteDatabase: real.deleteDatabase.bind(real), cmp: real.cmp.bind(real),
        databases: () => Promise.reject(new Error("not allowed")),
      }));

      const agent = await anna(gateway(A));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe(await kept(A));
      expect(agent.earlierDataSetAside).toBe(false);
      expect(agent.earlierDataOtherAddress).toBe(false);
    });

    it.each([
      ["rows that are no records", [{ nothing: true }, 42, null]],
      ["a server that is no web address", [{ app: APP, agents: [AGENT], server: "not an address" }]],
      ["a server of another scheme", [{ app: APP, agents: [AGENT], server: "ftp://faden.test/" }]],
      ["a server that is not text", [{ app: APP, agents: [AGENT], server: 42 }]],
      ["a good record beside a damaged one", [{ app: APP, agents: [AGENT], server: A }, { app: "Other", agents: [AGENT], server: "javascript:alert(1)" }]],
    ])("app records with %s: set aside", async (_, rows) => {
      await earlier(2, "no record");
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name("fadenstack-apps", EARLIER), 1);
        open.onupgradeneeded = () => { const store = open.result.createObjectStore("apps", { keyPath: "app" }); void store; };
        open.onsuccess = () => {
          const tx = open.result.transaction(["apps"], "readwrite");
          for (const [i, row] of (rows as unknown[]).entries()) tx.objectStore("apps").put(row !== null && typeof row === "object" && "app" in row ? row : { app: `damaged-${i}`, damaged: row }, undefined);
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });

      const agent = await anna(gateway(A));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe(await kept(A));
      expect(agent.earlierDataSetAside).toBe(true);
      expect(await agent.listSessions()).toEqual([]);
    });
  });

  describe("the other-address scan reads only this person's names", () => {
    const store = async (dbName: string) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(dbName, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore("x"); };
      open.onsuccess = () => { open.result.close(); resolve(); };
      open.onerror = () => reject(open.error);
    });

    it("another tenant, another user, a user whose id ends the same, a key that is no key: no notice", async () => {
      const kB = (await serverKey(B))!;
      for (const n of [
        `fadenstack-sessions:tenant-2:s.${kB}.user-1`, // another tenant
        `fadenstack-sessions:tenant-1:s.${kB}.user-2`, // another user
        `fadenstack-sessions:tenant-1:s.${kB}.xuser-1`, // ends the same
        `fadenstack-sessions:tenant-1:s.${kB}.s.${kB}.user-1`, // another person whose id holds this one's
        `fadenstack-sessions:tenant-1:s.${kB.slice(1)}z.user-1`, // no key
        `fadenstack-sessions:tenant-1:s.${kB.toUpperCase()}.user-1`, // no key: keys are lower case
        `other-sessions:tenant-1:s.${kB}.user-1`, // not the SDK's
        `fadenstack-a:b:tenant-1:s.${kB}.user-1`, // a base with a colon
      ]) await store(n);

      const agent = await anna(gateway(A));
      await agent.start();

      expect(agent.earlierDataOtherAddress).toBe(false);
    });

    it("an id a server chose to look like another server's kept id is found only for that exact person", async () => {
      // Server A names its person "<key of B>.user-1", so that its kept id ends like B's person "user-1": B's stores stay unseen.
      const kB = (await serverKey(B))!;
      await store(`fadenstack-sessions:tenant-1:s.${kB}.user-1`);

      const agent = await anna(gateway(A, { id: `${kB}.user-1` }));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe(await kept(A, `${kB}.user-1`));
      expect(agent.earlierDataOtherAddress).toBe(false);
      expect(await agent.listSessions()).toEqual([]);
    });

    it("an id with characters a name escapes cannot reach another person's names", async () => {
      const kB = (await serverKey(B))!;
      await store(`fadenstack-sessions:tenant-1:s.${kB}.user-1`);

      const agent = await anna(gateway(A, { id: "x:tenant-1:s.user-1" }));
      await agent.start();

      expect(agent.earlierDataOtherAddress).toBe(false);
    });
  });

  it("an earlier id that starts with s. is never kept in place, even when its records name this server", async () => {
    // A server could pick the id another server's person gets on this device; the earlier stores under it are never taken over.
    const tricky = `s.${(await serverKey(B))!}.user-1`;
    const p: StorePrincipal = { tenantId: "tenant-1", userId: tricky };
    await earlier(2, [A], p);

    const agent = await anna(gateway(A, { id: tricky }));
    await agent.start();

    expect(agent.profile.principal?.userId).toBe(await kept(A, tricky));
    expect(await agent.listSessions()).toEqual([]);
    expect(agent.earlierDataSetAside).toBe(true);
  });

  it("requests to the server carry the ids it gave, never the one kept on this device", async () => {
    const gw = gateway(A);
    const agent = await anna(gw);
    await agent.start();
    await (await agent.startSession("ask")).send("hello");

    expect(agent.profile.principal?.userId).toBe(await kept(A));
    expect(agent.serverPrincipal?.userId).toBe("user-1");
    expect(JSON.stringify(gw.requests)).not.toContain(await kept(A));
  });

  describe("an earlier store that holds only the browser log goes unopened, with no notice (Compliance, 22 Dec 2026)", () => {
    /** The log an earlier SDK kept for `p` (`useBrowserLog`), and nothing else of `p`'s. */
    async function logOnly(p: StorePrincipal): Promise<string> {
      const log = name(BROWSER_LOG_DATABASE, p);
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(log, 1);
        open.onupgradeneeded = () => { open.result.createObjectStore("entries", { autoIncrement: true }); };
        open.onsuccess = () => {
          const tx = open.result.transaction(["entries"], "readwrite");
          tx.objectStore("entries").add({ level: "information", category: "Fadenstack.Agents", eventId: 2000, name: "ProfileLoaded", message: "Agent docs loaded", at: "2026-12-20T10:00:00.000Z" });
          tx.oncomplete = () => { open.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });
      return log;
    }

    async function withLog(gw: FakeGateway): Promise<FadenstackAgent> {
      const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, agent: AGENT, fetch: gw.fetch });
      await tokens.signIn(await loginWithPassword({ apiUrl: gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
      return FadenstackAgent.createBuilder().useClient(client).useBrowserLog({ flushMs: 1 }).describeApp({ name: APP }).build();
    }

    const removedLines = async (agent: FadenstackAgent) =>
      (await agent.browserLog!.entries()).filter((e) => e.eventName === "EarlierLogRemoved");

    it("the earlier log alone (an app that keeps chats in memory): deleted unopened, no notice, one line without content in the new log", async () => {
      const log = await logOnly(EARLIER);

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe(await kept(A));
      expect(agent.earlierDataSetAside).toBe(false);
      expect(agent.earlierDataOtherAddress).toBe(false);
      expect(await databases()).not.toContain(log);
      const lines = await removedLines(agent);
      expect(lines).toHaveLength(1);
      expect(JSON.stringify(lines)).not.toMatch(/user-1|tenant-1|anna|ProfileLoaded/u);
      expect(agent.browserLog!.databaseName).toBe(name(BROWSER_LOG_DATABASE, { tenantId: "tenant-1", userId: await kept(A) }));
    });

    it.each([
      ["chats beside it, no record", "no record" as const],
      ["a record of this server and another beside it", [A, B]],
    ])("the log beside other earlier data (%s) stays, and the 051 rule decides: set aside with the notice", async (_, servers) => {
      await earlier(2, servers);
      const log = await logOnly(EARLIER);

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.earlierDataSetAside).toBe(true);
      expect(await databases()).toContain(log);
      expect(await removedLines(agent)).toHaveLength(0);
    });

    it("the log beside stores this server keeps: kept in place with them", async () => {
      await earlier(1, [A]);
      const log = await logOnly(EARLIER);

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.profile.principal?.userId).toBe("user-1");
      expect(await databases()).toContain(log);
    });

    it("a log held open in another tab is left, with no notice, and goes once that tab lets it", async () => {
      const log = await logOnly(EARLIER);
      const other = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(log, 1);
        open.onsuccess = () => resolve(open.result); // an older SDK's tab that does not close on a delete
        open.onerror = () => reject(open.error);
      });

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.earlierDataSetAside).toBe(false);
      expect(agent.earlierDataOtherAddress).toBe(false);
      expect(await databases()).toContain(log);
      expect(await removedLines(agent)).toHaveLength(0);
      other.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const again = await withLog(gateway(A));
      await again.start();
      expect(await databases()).not.toContain(log);
      expect(again.earlierDataSetAside).toBe(false);
    });

    it("a browser that cannot list its databases deletes nothing", async () => {
      const log = await logOnly(EARLIER);
      const deleted: string[] = [];
      const factory = { databases: () => Promise.reject(new Error("not allowed")), deleteDatabase: (n: string) => { deleted.push(n); return indexedDB.deleteDatabase(n); } };

      expect(await earlierStores(factory as unknown as IDBFactory, EARLIER, (await serverKey(A))!)).toBe("none");
      expect(await otherAddressStores(factory as unknown as IDBFactory, EARLIER, (await serverKey(A))!)).toEqual([]);
      expect(deleted).toEqual([]);
      expect(await databases()).toContain(log);
    });

    it("an earlier id that starts with s.: its log may be another server's person's, so it is never deleted", async () => {
      const tricky = `s.${(await serverKey(B))!}.user-1`;
      const log = await logOnly({ tenantId: "tenant-1", userId: tricky });

      const agent = await withLog(gateway(A, { id: tricky }));
      await agent.start();

      expect(await databases()).toContain(log);
      expect(agent.earlierDataSetAside).toBe(true);
    });

    it("under another server address (an administrator changed it): the log alone goes unopened, with no notice, and one line", async () => {
      const log = await logOnly({ tenantId: "tenant-1", userId: await kept(B) });

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.earlierDataOtherAddress).toBe(false);
      expect(agent.earlierDataSetAside).toBe(false);
      expect(await databases()).not.toContain(log);
      expect(await removedLines(agent)).toHaveLength(1);
    });

    it("under another server address, the log beside chats stays and the other-address notice shows", async () => {
      const atB: StorePrincipal = { tenantId: "tenant-1", userId: await kept(B) };
      await earlier(1, [B], atB);
      const log = await logOnly(atB);

      const agent = await withLog(gateway(A));
      await agent.start();

      expect(agent.earlierDataOtherAddress).toBe(true);
      expect(await databases()).toContain(log);
      expect(await removedLines(agent)).toHaveLength(0);
    });

    it("the earlier log and a log under another address both go, and the new log says so once, counting both", async () => {
      const first = await logOnly(EARLIER);
      const second = await logOnly({ tenantId: "tenant-1", userId: await kept(B) });

      const agent = await withLog(gateway(A));
      await agent.start();

      const names = await databases();
      expect(names).not.toContain(first);
      expect(names).not.toContain(second);
      const lines = await removedLines(agent);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.fields).toEqual({ Logs: 2 });
    });
  });
});
