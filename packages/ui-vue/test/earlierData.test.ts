// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, IndexedDbSessionStore, MemorySessionStore, userStoreName } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, MemoryClipboard, builtInStrings, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-vue";
import { FakeGateway } from "@fadenstack/testing";

import { testServices } from "./helpers.js";

// The same checks as @fadenstack/ui-react's earlierData.test.tsx, on the Vue skin (parity), over the real view model.

const wrappers: VueWrapper[] = [];
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  localStorage.clear(); // what was told in another test
});
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount();
  vi.unstubAllGlobals();
});

async function chatPanel(): Promise<{ agent: FadenstackAgent; wrapper: VueWrapper }> {
  const gateway = new FakeGateway({ principal: true, agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "ok" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, clipboard: new MemoryClipboard() });
  await chat.initialize();
  const wrapper = mount(ChatPanel, { props: { chat }, attachTo: document.body });
  wrappers.push(wrapper);
  await flushPromises();
  return { agent, wrapper };
}

describe("the earlier-data notice in the chat panel (Vue)", () => {
  it("shows nothing when this device held no earlier data", async () => {
    const { wrapper } = await chatPanel();
    expect(wrapper.find(".fdn-earlier-data").exists()).toBe(false);
  });

  it("says earlier data was set aside, above the composer, and its OK takes it away", async () => {
    // What an SDK before 051 kept under the ids alone, with no app record: it may be another server's, so it is not opened.
    const earlier = new IndexedDbSessionStore({ name: userStoreName("fadenstack-sessions", { tenantId: "tenant-1", userId: "user-1" }) });
    await earlier.append("page", "s0", { id: "e0", parentId: null, timestamp: "2026-12-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    await earlier.closeAsync();
    const strings = builtInStrings.en!;

    const { agent, wrapper } = await chatPanel();

    const notice = wrapper.find(".fdn-earlier-data");
    expect(notice.attributes("role")).toBe("status");
    expect(notice.text()).toContain(strings.earlierDataSetAside);
    expect(notice.element.compareDocumentPosition(document.querySelector(".fdn-composer")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await notice.find("button").trigger("click");
    await flushPromises();
    expect(agent.earlierDataSetAside).toBe(false);
    expect(wrapper.find(".fdn-earlier-data").exists()).toBe(false);
  });

  it("drawing the notice counts as told: the next start shows none, even without OK", async () => {
    const earlier = new IndexedDbSessionStore({ name: userStoreName("fadenstack-sessions", { tenantId: "tenant-1", userId: "user-1" }) });
    await earlier.append("page", "s0", { id: "e0", parentId: null, timestamp: "2026-12-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    await earlier.closeAsync();

    const first = await chatPanel();
    expect(first.agent.earlierDataSetAside).toBe(true);
    for (const w of wrappers.splice(0)) w.unmount(); // the page goes; the notice was drawn
    const next = await chatPanel();
    expect(next.agent.earlierDataSetAside).toBe(false);
  });
});
