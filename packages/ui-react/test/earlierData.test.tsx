// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, IndexedDbSessionStore, MemorySessionStore, userStoreName } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, MemoryClipboard, builtInStrings, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

// The notice about earlier data the agent did not open (051), in the React skin over the real view model. The same checks as
// @fadenstack/ui-vue's earlierData.test.ts (parity).

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  localStorage.clear(); // what was told in another test
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function chatPanel(): Promise<{ agent: FadenstackAgent; chat: AgentChatViewModel }> {
  const gateway = new FakeGateway({ principal: true, agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "ok" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, clipboard: new MemoryClipboard() });
  await act(() => chat.initialize());
  render(<ChatPanel chat={chat} />);
  return { agent, chat };
}

describe("the earlier-data notice in the chat panel (React)", () => {
  it("shows nothing when this device held no earlier data", async () => {
    await chatPanel();
    expect(document.querySelector(".fdn-earlier-data")).toBeNull();
  });

  it("says earlier data was set aside, above the composer, and its OK takes it away", async () => {
    // What an SDK before 051 kept under the ids alone, with no app record: it may be another server's, so it is not opened.
    const earlier = new IndexedDbSessionStore({ name: userStoreName("fadenstack-sessions", { tenantId: "tenant-1", userId: "user-1" }) });
    await earlier.append("page", "s0", { id: "e0", parentId: null, timestamp: "2026-12-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    await earlier.closeAsync();
    const strings = builtInStrings.en!;

    const { agent } = await chatPanel();

    const notice = document.querySelector(".fdn-earlier-data")!;
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain(strings.earlierDataSetAside);
    expect(notice.compareDocumentPosition(document.querySelector(".fdn-composer")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: strings.earlierDataDismiss }));
    expect(agent.earlierDataSetAside).toBe(false);
    expect(document.querySelector(".fdn-earlier-data")).toBeNull();
  });

  it("drawing the notice counts as told: the next start shows none, even without OK", async () => {
    const earlier = new IndexedDbSessionStore({ name: userStoreName("fadenstack-sessions", { tenantId: "tenant-1", userId: "user-1" }) });
    await earlier.append("page", "s0", { id: "e0", parentId: null, timestamp: "2026-12-01T10:00:00.000Z", type: "user.message", turnId: null, status: null, data: { text: "hello" } });
    await earlier.closeAsync();

    const first = await chatPanel();
    expect(first.agent.earlierDataSetAside).toBe(true);
    cleanup(); // the page goes; the notice was drawn
    const next = await chatPanel();
    expect(next.agent.earlierDataSetAside).toBe(false);
  });
});
