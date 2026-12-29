// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, englishStrings, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-vue";
import { FakeGateway, lastUserText, type FakeReply } from "@fadenstack/testing";
import { testServices, waitUntil } from "./helpers.js";

// The composer while a turn runs (steering, sdk 0.3.7): "Send after this step" and its menu beside Stop, and the messages waiting
// above the text. The React skin's test is the same list.

let wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const w of wrappers) w.unmount();
  wrappers = [];
});

async function panel() {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let step = false;
  const replies: FakeReply[] = [{ toolCalls: [{ name: "read_sheet" }] }, { text: "Sheet 3 then." }];
  let at = 0;
  const gateway = new FakeGateway({
    agents: [{ slug: "page", name: "Page assistant", contract: [{ name: "read_sheet", risk: "read" }] }],
    model: () => replies[Math.min(at++, replies.length - 1)]!,
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals)
    .addTools(defineTool({ name: "read_sheet", toolClass: "read", run: async () => {
      step = true;
      await held;
      return "12 rows";
    } }))
    .build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await chat.initialize();
  const wrapper = mount(ChatPanel, { props: { chat }, attachTo: document.body });
  wrappers.push(wrapper);
  const box = wrapper.get("textarea");
  const box$ = box.element as HTMLTextAreaElement;
  const type = (text: string) => box.setValue(text);
  const enter = () => box.trigger("keydown", { key: "Enter" });
  const start = async () => {
    await type("Sum up every sheet.");
    await enter();
    await waitUntil(() => step);
    await flushPromises();
  };
  return { chat, gateway, wrapper, box: box$, type, enter, start, release };
}

type Panel = Awaited<ReturnType<typeof panel>>;

const find = (p: Panel, name: string) => p.wrapper.find<HTMLButtonElement>(`button[aria-label="${name}"]`);
const button = (p: Panel, name: string) => p.wrapper.get<HTMLButtonElement>(`button[aria-label="${name}"]`);
const waiting = (p: Panel) => p.wrapper.findAll(`ul[aria-label="${englishStrings.pendingMessages}"] > li`);
const menuItems = (p: Panel) => p.wrapper.findAll<HTMLButtonElement>(`[role="menu"][aria-label="${englishStrings.sendChoices}"] [role="menuitem"]`);
const done = async (p: Panel) => {
  await waitUntil(() => !p.chat.isBusy);
  await flushPromises();
};

describe("steering in the composer (Vue)", () => {
  it("shows Send after this step beside Stop, off until there is text, and Enter keeps the message above the text", async () => {
    const p = await panel();
    expect(find(p, englishStrings.sendAfterStep).exists()).toBe(false);
    await p.start();

    const after = button(p, englishStrings.sendAfterStep);
    expect([after.element.disabled, after.element.title]).toEqual([true, englishStrings.sendAfterStepTip]);
    expect(button(p, englishStrings.sendChoices).element.disabled).toBe(true);
    expect(after.element.compareDocumentPosition(button(p, englishStrings.stop).element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(waiting(p)).toEqual([]);

    await p.type("Only sheet 3, please.");
    expect(after.element.disabled).toBe(false);
    await p.enter();

    expect(p.box.value).toBe("");
    const [item] = waiting(p);
    expect(item!.text()).toContain("Only sheet 3, please.");
    expect(item!.text()).toContain(englishStrings.pendingAfterStep);
    const remove = item!.get(`button[aria-label="${englishStrings.removePending}"]`);
    expect(document.getElementById(remove.attributes("aria-describedby")!)!.textContent).toBe("Only sheet 3, please.");

    p.release();
    await waitUntil(() => p.chat.turns.length === 2);
    await done(p);
    expect(lastUserText(p.gateway.modelCalls[1]!)).toBe("Only sheet 3, please.");
    expect(p.wrapper.find(`ul[aria-label="${englishStrings.pendingMessages}"]`).exists()).toBe(false);
  });

  it("opens the menu with the keyboard's focus in it, moves with the arrows, closes on Escape, and queues or removes", async () => {
    const p = await panel();
    await p.start();
    await p.type("Then save the workbook.");

    const more = button(p, englishStrings.sendChoices);
    expect(more.attributes("aria-haspopup")).toBe("menu");
    await more.trigger("click");
    await flushPromises();
    const items = menuItems(p);
    expect(items.map((i) => i.text())).toEqual([englishStrings.sendWhenFinished, englishStrings.stopAndSend]);
    expect(document.activeElement).toBe(items[0]!.element);
    await items[0]!.trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]!.element);
    await items[1]!.trigger("keydown", { key: "Escape" });
    expect(menuItems(p)).toEqual([]);
    expect(document.activeElement).toBe(more.element);
    expect(p.chat.isBusy).toBe(true); // Escape closed the menu only

    await more.trigger("click");
    await menuItems(p)[0]!.trigger("click");
    expect(waiting(p).map((i) => i.get(".fdn-pending-hint").text())).toEqual([englishStrings.pendingWhenFinished]);
    expect(document.activeElement).toBe(p.box);

    await button(p, englishStrings.removePending).trigger("click");
    expect(waiting(p)).toEqual([]);
    expect(document.activeElement).toBe(p.box);
    p.release();
    await done(p);
    expect(p.chat.turns).toHaveLength(1);
  });

  it("stops and sends from the menu, and gives the message back on a plain Stop", async () => {
    const p = await panel();
    await p.start();
    await p.type("Only sheet 3.");
    await button(p, englishStrings.sendChoices).trigger("click");
    await menuItems(p)[1]!.trigger("click");
    p.release();
    await waitUntil(() => p.chat.turns.length === 2);
    await done(p);
    expect(p.chat.turns.map((t) => t.state)).toEqual(["stopped", "completed"]);

    p.wrapper.unmount();
    wrappers = [];
    const q = await panel();
    await q.start();
    await q.type("Only sheet 3.");
    await q.enter();
    await button(q, englishStrings.stop).trigger("click");
    expect(q.box.value).toBe("Only sheet 3.");
    q.release();
    await done(q);
    expect(q.gateway.modelCalls).toHaveLength(1);
  });
});
