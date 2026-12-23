// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

// The header and the composer's bottom row (rc3): the header holds the title, the host's badge (`titleExtra`), history, new chat, the host's
// buttons and settings; the tool mode and the thinking pill are in the composer row. The Vue skin's test is the same list.

afterEach(cleanup);

async function panel() {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant", ui: { greeting: "Hi." } }], model: () => ({ text: "ok" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await act(() => chat.initialize());
  const view = render(
    <ChatPanel chat={chat} titleExtra={<span className="host-badge" title="Standalone">S</span>}
      headerExtra={<button type="button" className="host-stop">Stop everything</button>}
      composerAccessory={<button type="button" className="host-context">Context</button>} />,
  );
  return { chat, container: view.container };
}

describe("the header and the composer's bottom row (React)", () => {
  it("has the tool mode and the thinking pill in the composer row, with their names and tooltips, and not in the header", async () => {
    const { chat, container } = await panel();
    const bar = container.querySelector(".fdn-composer-bar")!;
    const header = container.querySelector(".fdn-header")!;
    const mode = bar.querySelector(".fdn-mode-button:not(.fdn-reasoning-button)")!;
    const pill = bar.querySelector(".fdn-reasoning-button")!;
    expect(header.querySelector(".fdn-mode-button")).toBeNull();
    expect(mode.getAttribute("aria-label")).toBe(`${chat.strings.toolMode}: ${chat.toolModes.find((o) => o.mode === chat.toolMode)!.label}`);
    expect(mode.getAttribute("title")).toBe(`${chat.strings.toolMode}: ${chat.toolModeHint}`);
    expect(pill.getAttribute("aria-label")).toBe(chat.reasoningAutomationName);
    expect(pill.getAttribute("title")).toBe(chat.reasoningToolTip);
    // Host buttons, the tool mode, (space), the thinking pill, send.
    const order = [".host-context", ".fdn-mode-button:not(.fdn-reasoning-button)", ".fdn-reasoning-button", ".fdn-send"]
      .map((s) => bar.querySelector(s)!);
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("shows the host's badge right after the title, before the history, and keeps the host's buttons and the settings", async () => {
    const { chat, container } = await panel();
    const header = container.querySelector(".fdn-header")!;
    const title = header.querySelector(".fdn-header-title")!;
    const badge = header.querySelector(".host-badge")!;
    expect(title.nextElementSibling).toBe(badge);
    expect(badge.closest(".fdn-header-heading")).toBe(title.parentElement);
    const history = header.querySelector(`button[aria-label="${chat.strings.history}"]`)!;
    expect(badge.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const stop = header.querySelector(".host-stop")!;
    const settings = header.querySelector(`button[aria-label="${chat.strings.settings}"]`)!;
    expect(history.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stop.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says Starting beside the disabled Send button while the chat starts, and not once it is ready", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "ok" }) });
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
    const approvals = new ApprovalBroker();
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
    const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
    const { container } = render(<ChatPanel chat={chat} />);
    const note = container.querySelector('.fdn-composer-bar [role="status"]')!;
    expect(note.textContent).toBe("Starting");
    expect(container.querySelector<HTMLButtonElement>(".fdn-send")!.disabled).toBe(true);
    expect(container.querySelector(".fdn-send")!.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(() => chat.initialize());
    expect(container.querySelector('.fdn-composer-bar [role="status"]')).toBeNull();
  });

  it("takes no room for the badge slot when the host gives none", async () => {
    const { chat } = await panel();
    const { container } = render(<ChatPanel chat={chat} />);
    expect(container.querySelector(".fdn-header-heading")!.children).toHaveLength(1);
  });
});
