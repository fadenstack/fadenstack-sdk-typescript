import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword, serverKey, serverUserId } from "@fadenstack/client";
import {
  ApprovalDecision, FadenstackAgent, IndexedDbApprovalStore, IndexedDbAppRecords, IndexedDbSessionStore, userStoreName, type StorePrincipal,
} from "@fadenstack/agents";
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
});
