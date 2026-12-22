import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { toAgentPrincipal } from "../../client/src/models.js";
import {
  ApprovalDecision, FadenstackAgent, IndexedDbApprovalStore, IndexedDbAppRecords, IndexedDbReasoningStore, IndexedDbSessionStore,
  STANDALONE_PRINCIPAL, hostKeyPrefix, userStoreName, type HostDataRemoval, type MyDataIdentity, type StorePrincipal,
} from "@fadenstack/agents";
import { FakeGateway, keptUserId } from "@fadenstack/testing";

import { parseStoreName, principalOf } from "../src/myDataIdentities.js";

/**
 * "Remove my data" also offers this browser profile's other identities (owner, 20 Nov 2026; the apps session found the own AI's 85
 * chats left after a removal while Word was signed in to a server): the own AI and earlier server accounts are listed, named by the
 * own AI or the server's address, never the one in use; only the ticked ones lose data, in the scope chosen; an identity a fresh listing
 * does not hold is refused before anything goes; the host learns which ones went. tenant-1/user-1 (Anna, on https://faden.test) is the
 * identity in use; the others are written to the databases as an app writes them. Port of the .NET MyDataIdentitiesTests.
 */
describe("my data: the device's other identities", () => {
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

  const APP_A = "Word add-in";
  const APP_B = "Desktop agent";
  const AGENT_A = "docs";
  const AGENT_B = "desktop-assistant";
  const EARLIER = "https://ai.example.test/";
  const LONG_AGO = "2026-10-01T09:00:00.000Z";
  const RECENT = "2026-11-12T09:00:00.000Z";
  const IN_USE: StorePrincipal = { tenantId: "tenant-1", userId: keptUserId("user-1") };
  const SERVER_USER: StorePrincipal = { tenantId: "tenant-1", userId: "user-2" };
  const OLD_USER: StorePrincipal = { tenantId: "tenant-1", userId: "user-3" };
  const OTHER_APP_USER: StorePrincipal = { tenantId: "tenant-1", userId: "user-4" };
  const users = [{ email: "anna@example.com", password: "secret" }];
  const gateway = (): FakeGateway => new FakeGateway({ users, principal: true, model: () => ({ text: "Done." }), agents: [{ slug: AGENT_A }, { slug: AGENT_B }] });

  /** Anna on https://faden.test, the identity in use, with a removal callback for the host when given. */
  async function anna(gw: FakeGateway, host?: (scope: string, removal: HostDataRemoval | undefined) => void): Promise<FadenstackAgent> {
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, agent: AGENT_A, fetch: gw.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
    const builder = FadenstackAgent.createBuilder().useClient(client).useApprovals(() => Promise.resolve(ApprovalDecision.approveAlways())).describeApp({ name: APP_A });
    if (host) builder.useHostData({ remove: (scope, _signal, removal) => { host(scope, removal); return Promise.resolve(0); } });
    return builder.build();
  }

  const name = (base: string, p: StorePrincipal) => userStoreName(base, p);

  /** What an app wrote for an identity: `chats` sessions of `agent`, its record (with the server, when given), an approval and a thinking level. */
  async function seed(p: StorePrincipal, app: string, agent: string, chats: number, options: { server?: string; seen?: string } = {}): Promise<void> {
    const sessions = new IndexedDbSessionStore({ name: name("fadenstack-sessions", p) });
    for (let i = 0; i < chats; i++) {
      await sessions.append(agent, `s${i}`, { id: `e${i}`, parentId: null, timestamp: "2026-11-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    }
    await sessions.closeAsync();
    const approvals = new IndexedDbApprovalStore({ name: name("fadenstack-approvals", p) });
    await approvals.add(agent, { tool: "write_page", toolClass: "write", approvedAt: "2026-11-01T10:00:00.000Z" });
    await approvals.closeAsync();
    const picks = new IndexedDbReasoningStore({ name: name("fadenstack-preferences", p) });
    await picks.set(agent, "high");
    picks.close();
    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", p) });
    await records.record(app, agent, options.seen ?? RECENT, undefined, options.server);
    await records.closeAsync();
  }

  /** Something shared: a skills database of the identity. */
  async function seedShared(p: StorePrincipal): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name("fadenstack-skills", p), 1);
      open.onupgradeneeded = () => { open.result.createObjectStore("skills", { keyPath: "name" }).put({ name: "notes" }); };
      open.onsuccess = () => { open.result.close(); resolve(); };
      open.onerror = () => reject(open.error);
    });
  }

  const databases = async () => (await indexedDB.databases()).map((d) => d.name!).sort();
  const has = async (n: string) => (await databases()).includes(n);
  const chatsOf = async (p: StorePrincipal, agent: string): Promise<number> => {
    const store = new IndexedDbSessionStore({ name: name("fadenstack-sessions", p) });
    try { return (await store.list(agent)).length; } finally { await store.closeAsync(); }
  };

  /** The own AI (3 chats of app A, no server), a server account (2 chats, recorded server), an earlier connection (1 chat, no address), another app's only (4 chats). */
  async function seedAll(): Promise<void> {
    await seed(STANDALONE_PRINCIPAL, APP_A, AGENT_A, 3);
    await seed(SERVER_USER, APP_A, AGENT_A, 2, { server: EARLIER });
    await seed(OLD_USER, APP_A, AGENT_A, 1, { seen: LONG_AGO });
    await seed(OTHER_APP_USER, APP_B, AGENT_B, 4, { seen: LONG_AGO });
  }

  it("this app's removal lists the own AI first, then the server accounts, never the identity in use or one this app never ran for", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();

    const listed = await a.myDataIdentities("thisApp");

    expect(listed.map((i) => [i.isOwnAi, i.server, i.chats, i.lastSeen])).toEqual([
      [true, undefined, 3, RECENT],
      [false, EARLIER, 2, RECENT],
      [false, undefined, 1, LONG_AGO], // an earlier connection: no address
    ]);
    for (const identity of listed) expect(identity.agents).toEqual([AGENT_A]);
    expect(await a.myDataIdentities("thisApp")).toHaveLength(3); // listing changes nothing
    expect(await databases()).toContain(name("fadenstack-sessions", OTHER_APP_USER));
  });

  it("removing everything lists every identity with data and counts all their chats", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();

    const listed = await a.myDataIdentities("allApps");

    expect(listed.map((i) => i.chats)).toEqual([3, 2, 1, 4]); // the own AI first, then the newest used first
    expect(listed.at(-1)!.agents).toEqual([]); // this app has no agent there
  });

  it("an identity never carries its tenant or user id where a panel could show them", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();

    const listed = await a.myDataIdentities("allApps");

    const text = JSON.stringify(listed) + listed.map((i) => Object.getOwnPropertyNames(i).join(",")).join(";");
    expect(text).not.toMatch(/user-\d|tenant-1|tenantId|userId/);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(principalOf(listed[1])).toEqual(SERVER_USER); // the SDK alone can read it back
    expect(principalOf({ ...listed[1]! })).toBeUndefined(); // a copy is not a listing's identity
  });

  it("the agent records the server it connects to, and the own AI records none", async () => {
    const a = await anna(gateway());
    await a.start();

    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", IN_USE) });
    expect((await records.list())[0]).toMatchObject({ app: APP_A, server: "https://faden.test/" });
    await records.closeAsync();
    await seed(STANDALONE_PRINCIPAL, APP_A, AGENT_A, 1);
    const own = new IndexedDbAppRecords({ name: name("fadenstack-apps", STANDALONE_PRINCIPAL) });
    expect((await own.list())[0]!.server).toBeUndefined();
    await own.closeAsync();
  });

  it("only http and https addresses are kept in a record, and a start without a server keeps the earlier one", async () => {
    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", SERVER_USER) });
    await records.record(APP_A, AGENT_A, RECENT, undefined, "javascript:alert(1)");
    expect((await records.list())[0]!.server).toBeUndefined();
    await records.record(APP_A, AGENT_A, RECENT, undefined, "https://ai.example.test:8443/x");
    await records.record(APP_A, AGENT_A, RECENT);
    expect((await records.list())[0]!.server).toBe("https://ai.example.test:8443/x");
    await records.closeAsync();
  });

  it("only the ticked identity loses this app's data, the others keep theirs", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    const ticked = (await a.myDataIdentities("thisApp")).find((i) => i.server === EARLIER)!;

    const deletion = await a.deleteMyData({ scope: "thisApp", alsoFor: [ticked] });

    expect(deletion.otherIdentitiesRemoved).toBe(1);
    expect((await databases()).filter((n) => n.endsWith(":tenant-1:user-2"))).toEqual([]); // no other app used it: all of it went
    expect(await chatsOf(STANDALONE_PRINCIPAL, AGENT_A)).toBe(3); // not ticked: kept
    expect(await chatsOf(OLD_USER, AGENT_A)).toBe(1);
    expect(await chatsOf(OTHER_APP_USER, AGENT_B)).toBe(4);
  });

  it("a ticked identity keeps another app's data when only this app's goes", async () => {
    const a = await anna(gateway());
    await a.start();
    await seed(SERVER_USER, APP_A, AGENT_A, 2, { server: EARLIER });
    await seed(SERVER_USER, APP_B, AGENT_B, 3, { server: EARLIER });
    await seedShared(SERVER_USER);
    const ticked = (await a.myDataIdentities("thisApp"))[0]!;

    await a.deleteMyData({ scope: "thisApp", alsoFor: [ticked] });

    expect(await chatsOf(SERVER_USER, AGENT_A)).toBe(0);
    expect(await chatsOf(SERVER_USER, AGENT_B)).toBe(3); // app B's stays
    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", SERVER_USER) });
    expect((await records.list()).map((r) => r.app)).toEqual([APP_B]);
    await records.closeAsync();
    expect(await has(name("fadenstack-skills", SERVER_USER))).toBe(true); // shared: another app uses it
    const approvals = new IndexedDbApprovalStore({ name: name("fadenstack-approvals", SERVER_USER) });
    expect(await approvals.agents()).toEqual([AGENT_B]);
    await approvals.closeAsync();
    const picks = new IndexedDbReasoningStore({ name: name("fadenstack-preferences", SERVER_USER) });
    expect(await picks.agents()).toEqual([AGENT_B]);
    picks.close();
  });

  it("a ticked identity whose removal fails stops none of the others, and the result says it stayed (0.3.4)", async () => {
    const a = await anna(gateway());
    await a.start();
    await seed(SERVER_USER, APP_A, AGENT_A, 2, { server: EARLIER });
    await seed(SERVER_USER, APP_B, AGENT_B, 3, { server: EARLIER }); // another app's too: only this app's part goes, from its stores
    await seed(OLD_USER, APP_A, AGENT_A, 1, { seen: LONG_AGO });
    const ticked = await a.myDataIdentities("thisApp");
    expect(ticked).toHaveLength(2);
    // the server account's chats cannot be opened now
    const factory = indexedDB;
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((n: string, v?: number) => {
      if (n === name("fadenstack-sessions", SERVER_USER)) throw new Error("not now");
      return open(n, v);
    });

    const deletion = await a.deleteMyData({ scope: "thisApp", alsoFor: ticked });

    expect(deletion.left).toEqual({ databases: 0, identities: 1 });
    expect(deletion.otherIdentitiesRemoved).toBe(1);
    expect((await databases()).filter((n) => n.endsWith(":tenant-1:user-3"))).toEqual([]); // the other one went all the same
    vi.restoreAllMocks();
    expect(await chatsOf(SERVER_USER, AGENT_A)).toBe(2);
  });

  it("removing everything takes the ticked identities' databases and localStorage keys, and only theirs", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    localStorage.setItem(`fadenstack.language:tenant-1:user-4`, "de");
    localStorage.setItem(`fadenstack.language:tenant-1:user-2`, "fr");
    const listed = await a.myDataIdentities("allApps");
    const ticked = listed.filter((i) => i.chats === 4 || i.server === EARLIER);

    const deletion = await a.deleteMyData({ scope: "allApps", alsoFor: ticked });

    expect(deletion.otherIdentitiesRemoved).toBe(2);
    const left = await databases();
    expect(left.filter((n) => n.endsWith(":user-2") || n.endsWith(":user-4"))).toEqual([]);
    expect(left.some((n) => n.endsWith(":user-3"))).toBe(true);
    expect(left.some((n) => n.endsWith(":standalone:standalone"))).toBe(true);
    expect(localStorage.length).toBe(0);
  });

  it("the host's own data per identity goes for the identity in use and the ticked ones, never the SDK's names (rc.4)", async () => {
    // The Nextcloud session's point: another Nextcloud user's panel preferences stayed when that identity was ticked.
    const gw = gateway();
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, agent: AGENT_A, fetch: gw.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
    const asked: unknown[] = [];
    const a = FadenstackAgent.createBuilder().useClient(client).useApprovals(() => Promise.resolve(ApprovalDecision.approveAlways())).describeApp({ name: APP_A })
      .useHostData({
        perIdentity: (identity) => {
          asked.push({ ...identity });
          return { localStoragePrefixes: [`nc.${identity.userId}.`, "fadenstack.", "", "fade"], indexedDb: [`nc-files-${identity.userId}`, name("fadenstack-skills", OLD_USER)] };
        },
      }).build();
    await a.start();
    await seedAll();
    await seedShared(OLD_USER);
    // The host keys its data by the id the SDK gives it: for Anna, who had nothing here before, the kept id (051).
    for (const user of [keptUserId("user-1"), "user-2", "user-3"]) localStorage.setItem(`nc.${user}.panel`, "wide");
    localStorage.setItem("fadenstack.language:tenant-1:user-3", "de");
    await new Promise<void>((resolve) => { const open = indexedDB.open("nc-files-user-2"); open.onsuccess = () => { open.result.close(); resolve(); }; });
    const ticked = (await a.myDataIdentities("thisApp")).find((i) => i.server === EARLIER)!;

    await a.deleteMyData({ scope: "thisApp", alsoFor: [ticked] });

    expect(asked.filter((i) => (i as { removing: boolean }).removing)).toEqual([
      { tenantId: "tenant-1", userId: keptUserId("user-1"), inUse: true, removing: true, isOwnAi: false },
      { tenantId: "tenant-1", userId: "user-2", inUse: false, removing: true, isOwnAi: false },
    ]);
    // The device's other identities are asked too, only so that their keys stay (0.3.4).
    expect(asked.filter((i) => !(i as { removing: boolean }).removing).map((i) => (i as { userId: string }).userId).sort())
      .toEqual(["standalone", "user-3", "user-4"]);
    expect(localStorage.getItem(`nc.${keptUserId("user-1")}.panel`)).toBeNull();
    expect(localStorage.getItem("nc.user-2.panel")).toBeNull();
    expect(localStorage.getItem("nc.user-3.panel")).toBe("wide"); // not ticked
    expect(localStorage.getItem("fadenstack.language:tenant-1:user-3")).toBe("de"); // the SDK's namespace: never through the host
    expect(await has("nc-files-user-2")).toBe(false);
    expect(await has(name("fadenstack-skills", OLD_USER))).toBe(true); // an SDK database: never through the host
  });

  describe("keys of identities whose prefixes overlap (0.3.4)", () => {
    const SMITH: StorePrincipal = { tenantId: "tenant-1", userId: "user-1.smith" };
    const SERVER_SMITH: StorePrincipal = { tenantId: "tenant-1", userId: "user-2.smith" };

    async function annaWith(perIdentity: (identity: { tenantId: string; userId: string }) => { localStoragePrefixes: string[] }, plain: string[] = []): Promise<FadenstackAgent> {
      const gw = gateway();
      const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, agent: AGENT_A, fetch: gw.fetch });
      await tokens.signIn(await loginWithPassword({ apiUrl: gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
      const a = FadenstackAgent.createBuilder().useClient(client).useApprovals(() => Promise.resolve(ApprovalDecision.approveAlways())).describeApp({ name: APP_A })
        .useHostData({ localStoragePrefixes: plain, perIdentity }).build();
      await a.start();
      await seedAll();
      await seed(SMITH, APP_A, AGENT_A, 1, { seen: LONG_AGO });
      await seed(SERVER_SMITH, APP_A, AGENT_A, 1, { seen: LONG_AGO });
      return a;
    }

    it("the identity in use's prefix leaves the keys of a longer prefix another identity on the device claims", async () => {
      const a = await annaWith((identity) => ({ localStoragePrefixes: [`nc.${identity.userId}.`] }), ["nc.user-1."]);
      localStorage.setItem("nc.user-1.panel", "wide");
      localStorage.setItem("nc.user-1.smith.panel", "narrow");

      const result = await a.deleteMyData({ scope: "thisApp" });

      expect(localStorage.getItem("nc.user-1.panel")).toBeNull();
      expect(localStorage.getItem("nc.user-1.smith.panel")).toBe("narrow");
      expect(result.storesCleared).toBeGreaterThan(0);
    });

    it("a ticked identity's prefix leaves the keys of a longer prefix another identity on the device claims", async () => {
      const a = await annaWith((identity) => ({ localStoragePrefixes: [`nc.${identity.userId}.`] }));
      localStorage.setItem("nc.user-2.panel", "wide");
      localStorage.setItem("nc.user-2.smith.panel", "narrow");
      const ticked = (await a.myDataIdentities("thisApp")).find((i) => i.server === EARLIER)!;

      await a.deleteMyData({ scope: "thisApp", alsoFor: [ticked] });

      expect(localStorage.getItem("nc.user-2.panel")).toBeNull();
      expect(localStorage.getItem("nc.user-2.smith.panel")).toBe("narrow");
    });

    it("keys that another identity's prefix claims as much stay", async () => {
      const a = await annaWith(() => ({ localStoragePrefixes: ["nc.everyone."] }));
      localStorage.setItem("nc.everyone.panel", "wide");

      await a.deleteMyData({ scope: "thisApp" });

      expect(localStorage.getItem("nc.everyone.panel")).toBe("wide");
    });

    it("a host that moves to hostKeyPrefix and still lists its older prefix loses no one's old or new keys but the person's", async () => {
      const a = await annaWith((identity) => ({ localStoragePrefixes: [hostKeyPrefix("nc", identity), `nc.${identity.userId}.`] }));
      for (const p of [{ tenantId: "tenant-1", userId: keptUserId("user-1") }, SMITH]) {
        localStorage.setItem(`${hostKeyPrefix("nc", p)}panel`, "new");
        localStorage.setItem(`nc.${p.userId}.panel`, "old");
      }

      await a.deleteMyData({ scope: "thisApp" });

      expect(localStorage.getItem(`${hostKeyPrefix("nc", { tenantId: "tenant-1", userId: keptUserId("user-1") })}panel`)).toBeNull();
      expect(localStorage.getItem("nc.user-1.panel")).toBeNull();
      expect(localStorage.getItem(`${hostKeyPrefix("nc", SMITH)}panel`)).toBe("new");
      expect(localStorage.getItem("nc.user-1.smith.panel")).toBe("old");
    }, 30_000); // slow only on a loaded machine: it passes alone in under 5 s
  });

  it("hostKeyPrefix gives each identity a prefix that starts no other identity's", () => {
    const ids: StorePrincipal[] = [
      { tenantId: "t", userId: "alice" }, { tenantId: "t", userId: "alice.smith" }, { tenantId: "t", userId: "alice:smith" },
      { tenantId: "t", userId: "alice%3Asmith" }, { tenantId: "t:alice", userId: "smith" }, { tenantId: "t", userId: "governed:standalone" },
      { tenantId: "standalone", userId: "governed" }, { tenantId: "t", userId: "" }, { tenantId: "", userId: "t" }, { tenantId: "T", userId: "alice" },
    ];
    let seed = 7;
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
    const alphabet = ["a", ".", ":", "%", "3", "A", " ", "/", "\u00e9", "\u0000"];
    for (let i = 0; i < 300; i++) {
      const part = () => Array.from({ length: next() % 6 }, () => alphabet[next() % alphabet.length]).join("");
      ids.push({ tenantId: part(), userId: part() });
    }
    for (const x of ids) {
      for (const y of ids) {
        if (x.tenantId === y.tenantId && x.userId === y.userId) continue;
        expect(hostKeyPrefix("nc", y).startsWith(hostKeyPrefix("nc", x))).toBe(false);
      }
    }
    expect(hostKeyPrefix("nc", { tenantId: "t", userId: "alice.smith" })).toBe("nc:t:alice.smith:");
    expect(() => hostKeyPrefix("", { tenantId: "t", userId: "u" })).toThrow(TypeError);
  });

  it("without a tick nothing of another identity goes", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    const before = await databases();

    const deletion = await a.deleteMyData({ scope: "allApps" });

    expect(deletion.otherIdentitiesRemoved).toBe(0);
    const annas = `:tenant-1:${keptUserId("user-1")}`;
    expect((await databases()).filter((n) => !n.endsWith(annas))).toEqual(before.filter((n) => !n.endsWith(annas)));
  });

  it("an identity a fresh listing does not hold is refused and nothing is removed", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    await seed(IN_USE, APP_A, AGENT_A, 2);
    const listed = await a.myDataIdentities("thisApp");
    const before = await databases();
    const made = { isOwnAi: false, chats: 0, agents: [] } as unknown as MyDataIdentity;

    for (const bad of [{ ...listed[1]! }, made, "u-2" as unknown as MyDataIdentity, null as unknown as MyDataIdentity]) {
      await expect(a.deleteMyData({ scope: "allApps", alsoFor: [listed[0]!, bad] })).rejects.toBeInstanceOf(TypeError);
    }
    expect(await databases()).toEqual(before); // not even the identity in use, or the valid one before the refused one
    expect(await chatsOf(IN_USE, AGENT_A)).toBe(2);
  });

  it("an identity whose data went since the listing is refused, with nothing removed", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    const listed = await a.myDataIdentities("thisApp");
    for (const base of ["fadenstack-sessions", "fadenstack-approvals", "fadenstack-preferences", "fadenstack-apps"]) {
      await new Promise<void>((resolve, reject) => { const req = indexedDB.deleteDatabase(name(base, SERVER_USER)); req.onsuccess = () => resolve(); req.onerror = () => reject(req.error); });
    }
    const before = await databases();

    await expect(a.deleteMyData({ scope: "thisApp", alsoFor: [listed[0]!, listed[1]!] })).rejects.toBeInstanceOf(TypeError);

    expect(await databases()).toEqual(before);
    expect(await chatsOf(STANDALONE_PRINCIPAL, AGENT_A)).toBe(3);
  });

  it("an identity must be in the fresh listing of the scope it is removed in", async () => {
    const a = await anna(gateway());
    await a.start();
    await seedAll();
    const forThisApp = await a.myDataIdentities("thisApp");

    // Every identity of this app's listing is also in the all-apps listing: the wider scope holds them.
    await expect(a.deleteMyData({ scope: "allApps", alsoFor: [forThisApp[2]!] })).resolves.toMatchObject({ otherIdentitiesRemoved: 1 });
    // The other app's identity is not in this app's listing: a thisApp removal refuses it.
    const forAll = await a.myDataIdentities("allApps");
    const otherApps = forAll.find((i) => i.chats === 4)!;
    await expect(a.deleteMyData({ scope: "thisApp", alsoFor: [otherApps] })).rejects.toBeInstanceOf(TypeError);
    expect(await chatsOf(OTHER_APP_USER, AGENT_B)).toBe(4);
  });

  it("the host learns which identities went, with their server and agents, and a plain removal tells it of none", async () => {
    const told: { scope: string; removal: HostDataRemoval | undefined }[] = [];
    const a = await anna(gateway(), (scope, removal) => told.push({ scope, removal }));
    await a.start();
    await seedAll();
    const ticked = (await a.myDataIdentities("thisApp")).filter((i) => i.server === EARLIER);

    await a.deleteMyData({ scope: "thisApp", alsoFor: ticked });
    await a.deleteMyData({ scope: "thisApp" });

    expect(told[0]!.removal!.scope).toBe("thisApp");
    expect(told[0]!.removal!.otherIdentities.map((i) => [i.server, i.agents])).toEqual([[EARLIER, [AGENT_A]]]);
    expect(told[1]!.removal!.otherIdentities).toEqual([]);
  });

  it("an identity this app ran for without a chat still names its agent, so a host can forget the sign-in", async () => {
    const a = await anna(gateway());
    await a.start();
    const records = new IndexedDbAppRecords({ name: name("fadenstack-apps", SERVER_USER) });
    await records.record(APP_A, AGENT_A, RECENT, undefined, EARLIER); // signed in, no chat
    await records.closeAsync();

    const listed = await a.myDataIdentities("thisApp");

    expect(listed.map((i) => [i.server, i.chats, i.agents])).toEqual([[EARLIER, 0, [AGENT_A]]]);
  });

  it("an identity on the server in use is marked, because its kept sign-in is the one in use", async () => {
    const a = await anna(gateway()); // connected to https://faden.test
    await a.start();
    await seedAll();
    const SAME_SERVER: StorePrincipal = { tenantId: "tenant-1", userId: "user-7" };
    await seed(SAME_SERVER, APP_A, AGENT_A, 1, { server: "https://FADEN.test" });

    const listed = await a.myDataIdentities("allApps");

    expect(listed.filter((i) => i.sharesSignInWithCurrent).map((i) => principalOf(i))).toEqual([SAME_SERVER]);
    expect(listed.every((i) => typeof i.sharesSignInWithCurrent === "boolean")).toBe(true); // the own AI, another server, no address: false
  });

  it("the host learns that a removed identity shares the sign-in in use", async () => {
    const told: (HostDataRemoval | undefined)[] = [];
    const a = await anna(gateway(), (_scope, removal) => told.push(removal));
    await a.start();
    const SAME_SERVER: StorePrincipal = { tenantId: "tenant-1", userId: "user-7" };
    await seed(SAME_SERVER, APP_A, AGENT_A, 1, { server: "https://faden.test/" });

    await a.deleteMyData({ scope: "thisApp", alsoFor: await a.myDataIdentities("thisApp") });

    expect(told[0]!.otherIdentities.map((i) => i.sharesSignInWithCurrent)).toEqual([true]);
  });

  it("a host callback written for the earlier two arguments still works", async () => {
    const seen: string[] = [];
    const gw = gateway();
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gw.serverUrl, agent: AGENT_A, fetch: gw.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gw.serverUrl, email: "anna@example.com", password: "secret", fetch: gw.fetch }));
    const a = FadenstackAgent.createBuilder().useClient(client).useApprovals(() => Promise.resolve(ApprovalDecision.approveAlways()))
      .useHostData({ remove: (scope) => { seen.push(scope); return Promise.resolve(2); } }).build();

    const deletion = await a.deleteMyData({ scope: "allApps" });

    expect(seen).toEqual(["allApps"]);
    expect(deletion.storesCleared).toBeGreaterThanOrEqual(2);
  });

  describe("the names of the databases it reads", () => {
    it("parses what userStoreName writes, for every kind of user", () => {
      for (const p of [SERVER_USER, STANDALONE_PRINCIPAL, { tenantId: "t:1", userId: "a/b c" }, { tenantId: "t", userId: "governed:standalone" },
        { tenantId: "standalone", userId: "governed:governed:standalone" }, { tenantId: "ünï", userId: "u" }]) {
        expect(parseStoreName(userStoreName("fadenstack-sessions", p))).toEqual({ base: "fadenstack-sessions", principal: p });
      }
    });

    it("gives a server id that starts with the marker its own stores, apart from the governed standalone person's", () => {
      // The lanes session's review, 21 Nov: tenant "standalone" and a user id literally "governed:standalone" made the same names as the
      // governed person standalone/standalone. The client marks such an id once more (sdk 0.3.1-rc.4).
      const principal = (user: string) => toAgentPrincipal({ tenant_id: "standalone", user_id: user, agent_id: "a" })!;
      const literal = principal("governed:standalone");
      const governed = principal("standalone");
      expect(literal.userId).toBe("governed:governed:standalone");
      expect(governed.userId).toBe("governed:standalone");
      expect(userStoreName("fadenstack-sessions", literal)).not.toBe(userStoreName("fadenstack-sessions", governed));
      expect(parseStoreName(userStoreName("fadenstack-sessions", literal))?.principal).toEqual({ tenantId: "standalone", userId: "governed:governed:standalone" });
      expect(principal("u-1").userId).toBe("u-1"); // any other id as before
    });

    it("refuses anything that is not exactly such a name", () => {
      for (const bad of ["fadenstack-sessions", "fadenstack-sessions:", "fadenstack-sessions::u", "fadenstack-sessions:t:", "fadenstack-sessions:t:u:v",
        "fadenstack-sessions:t:%zz", "fadenstack-sessions:%41:u",  "fadenstack-unknown:t:u", "x-fadenstack-sessions:t:u",
        "fadenstack-sessions:t:governed:", "fadenstack-skill:t:u"]) {
        expect(parseStoreName(bad), bad).toBeUndefined();
      }
    });
  });
});
