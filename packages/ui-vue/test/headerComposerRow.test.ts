// @vitest-environment jsdom
import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { h, nextTick } from "vue";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, immediateScheduler } from "@fadenstack/ui";
import { FakeGateway } from "@fadenstack/testing";
import { ChatPanel } from "@fadenstack/ui-vue";

import { chatWith, testServices } from "./helpers.js";

// The header and the composer's bottom row (rc3): the header holds the title, the host's badge (`title-extra` slot), history, new chat, the
// host's buttons and settings; the tool mode and the thinking pill are in the composer row. The React skin's test is the same list.

let wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const w of wrappers) w.unmount();
  wrappers = [];
});

async function panel(withBadge = true) {
  const setup = await chatWith(() => ({ text: "ok" }), {}, "write", true, { ui: { greeting: "Hi." } });
  const wrapper = mount(ChatPanel, {
    props: { chat: setup.chat },
    slots: {
      ...(withBadge ? { "title-extra": () => h("span", { class: "host-badge", title: "Standalone" }, "S") } : {}),
      "header-extra": () => h("button", { class: "host-stop" }, "Stop everything"),
      "composer-accessory": () => h("button", { class: "host-context" }, "Context"),
    },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return { chat: setup.chat, root: wrapper.element as HTMLElement };
}

const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("the header and the composer's bottom row (Vue)", () => {
  it("has the tool mode and the thinking pill in the composer row, with their names and tooltips, and not in the header", async () => {
    const { chat, root } = await panel();
    const bar = root.querySelector(".fdn-composer-bar")!;
    const mode = bar.querySelector(".fdn-mode-button:not(.fdn-reasoning-button)")!;
    const pill = bar.querySelector(".fdn-reasoning-button")!;
    expect(root.querySelector(".fdn-header .fdn-mode-button")).toBeNull();
    expect(mode.getAttribute("aria-label")).toBe(`${chat.strings.toolMode}: ${chat.toolModes.find((o) => o.mode === chat.toolMode)!.label}`);
    expect(mode.getAttribute("title")).toBe(`${chat.strings.toolMode}: ${chat.toolModeHint}`);
    expect(pill.getAttribute("aria-label")).toBe(chat.reasoningAutomationName);
    expect(pill.getAttribute("title")).toBe(chat.reasoningToolTip);
    // Host buttons, the tool mode, (space), the thinking pill, send.
    const order = [".host-context", ".fdn-mode-button:not(.fdn-reasoning-button)", ".fdn-reasoning-button", ".fdn-send"].map((s) => bar.querySelector(s)!);
    for (let i = 1; i < order.length; i++) expect(follows(order[i - 1]!, order[i]!)).toBe(true);
  });

  it("shows the host's badge right after the title, before the history, and keeps the host's buttons and the settings", async () => {
    const { chat, root } = await panel();
    const header = root.querySelector(".fdn-header")!;
    const title = header.querySelector(".fdn-header-title")!;
    const badge = header.querySelector(".host-badge")!;
    expect(title.nextElementSibling).toBe(badge);
    const history = header.querySelector(`button[aria-label="${chat.strings.history}"]`)!;
    expect(follows(badge, history)).toBe(true);
    expect(follows(history, header.querySelector(".host-stop")!)).toBe(true);
    expect(follows(header.querySelector(".host-stop")!, header.querySelector(`button[aria-label="${chat.strings.settings}"]`)!)).toBe(true);
  });

  it("says Starting beside the disabled Send button while the chat starts, and not once it is ready", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }] });
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
    const approvals = new ApprovalBroker();
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
    const starting = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, locale: "en-GB" });
    const wrapper = mount(ChatPanel, { props: { chat: starting }, attachTo: document.body });
    wrappers.push(wrapper);
    const root = wrapper.element as HTMLElement;
    const note = root.querySelector('.fdn-composer-bar [role="status"]')!;
    expect(note.textContent).toBe("Starting");
    expect(root.querySelector<HTMLButtonElement>(".fdn-send")!.disabled).toBe(true);
    expect(follows(root.querySelector(".fdn-send")!, note)).toBe(true);
    await starting.initialize();
    await nextTick();
    expect(root.querySelector('.fdn-composer-bar [role="status"]')).toBeNull();
  });

  it("takes no room for the badge slot when the host gives none", async () => {
    const { root } = await panel(false);
    expect(root.querySelector(".fdn-header-heading")!.children).toHaveLength(1);
  });
});
