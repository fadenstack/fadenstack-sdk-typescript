// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, englishStrings, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { FakeGateway, lastUserText, type FakeReply } from "@fadenstack/testing";
import { testServices } from "./services.js";

// The composer while a turn runs (steering, sdk 0.3.7): "Send after this step" and its menu beside Stop, and the messages waiting
// above the text. The Vue skin's test is the same list.

afterEach(cleanup);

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
  await act(() => chat.initialize());
  render(<ChatPanel chat={chat} />);
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: englishStrings.composerPlaceholder });
  const type = (text: string) => fireEvent.change(box, { target: { value: text } });
  const enter = () => fireEvent.keyDown(box, { key: "Enter" });
  const start = async () => {
    type("Sum up every sheet.");
    await act(async () => void enter());
    await waitFor(() => expect(step).toBe(true));
  };
  return { chat, gateway, box, type, enter, start, release };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const waiting = () => within(screen.getByRole("list", { name: englishStrings.pendingMessages })).queryAllByRole("listitem");

describe("steering in the composer (React)", () => {
  it("shows Send after this step beside Stop, off until there is text, and Enter keeps the message above the text", async () => {
    const p = await panel();
    expect(screen.queryByRole("button", { name: englishStrings.sendAfterStep })).toBeNull();
    await p.start();

    const after = button(englishStrings.sendAfterStep);
    expect([after.disabled, after.title]).toEqual([true, englishStrings.sendAfterStepTip]);
    expect(button(englishStrings.sendChoices).disabled).toBe(true);
    expect(after.compareDocumentPosition(button(englishStrings.stop)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(waiting()).toEqual([]);

    p.type("Only sheet 3, please.");
    expect(after.disabled).toBe(false);
    await act(async () => void p.enter());

    expect(p.box.value).toBe("");
    const [item] = waiting();
    expect(item!.textContent).toContain("Only sheet 3, please.");
    expect(item!.textContent).toContain(englishStrings.pendingAfterStep);
    const remove = within(item!).getByRole("button", { name: englishStrings.removePending });
    expect(document.getElementById(remove.getAttribute("aria-describedby")!)!.textContent).toBe("Only sheet 3, please.");

    await act(async () => p.release());
    await waitFor(() => expect(p.chat.turns).toHaveLength(2));
    await waitFor(() => expect(p.chat.isBusy).toBe(false));
    expect(lastUserText(p.gateway.modelCalls[1]!)).toBe("Only sheet 3, please.");
    expect(screen.queryByRole("list", { name: englishStrings.pendingMessages })).toBeNull();
  });

  it("opens the menu with the keyboard's focus in it, moves with the arrows, closes on Escape, and queues or removes", async () => {
    const p = await panel();
    await p.start();
    p.type("Then save the workbook.");

    const more = button(englishStrings.sendChoices);
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => void fireEvent.click(more));
    const menu = screen.getByRole("menu", { name: englishStrings.sendChoices });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([englishStrings.sendWhenFinished, englishStrings.stopAndSend]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    await act(async () => void fireEvent.keyDown(menu, { key: "Escape" }));
    expect(screen.queryByRole("menu", { name: englishStrings.sendChoices })).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(p.chat.isBusy).toBe(true); // Escape closed the menu only

    await act(async () => void fireEvent.click(more));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: englishStrings.sendWhenFinished })));
    expect(waiting().map((i) => i.querySelector(".fdn-pending-hint")!.textContent)).toEqual([englishStrings.pendingWhenFinished]);
    expect(document.activeElement).toBe(p.box);

    await act(async () => void fireEvent.click(button(englishStrings.removePending)));
    expect(waiting()).toEqual([]);
    expect(document.activeElement).toBe(p.box);
    await act(async () => p.release());
    await waitFor(() => expect(p.chat.isBusy).toBe(false));
    expect(p.chat.turns).toHaveLength(1);
  });

  it("stops and sends from the menu, and gives the message back on a plain Stop", async () => {
    const p = await panel();
    await p.start();
    p.type("Only sheet 3.");
    await act(async () => void fireEvent.click(button(englishStrings.sendChoices)));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: englishStrings.stopAndSend })));
    await act(async () => p.release());
    await waitFor(() => expect(p.chat.turns).toHaveLength(2));
    await waitFor(() => expect(p.chat.isBusy).toBe(false));
    expect(p.chat.turns.map((t) => t.state)).toEqual(["stopped", "completed"]);

    cleanup();
    const q = await panel();
    await q.start();
    q.type("Only sheet 3.");
    await act(async () => void q.enter());
    await act(async () => void fireEvent.click(button(englishStrings.stop)));
    expect(q.box.value).toBe("Only sheet 3.");
    await act(async () => q.release());
    await waitFor(() => expect(q.chat.isBusy).toBe(false));
    expect(q.gateway.modelCalls).toHaveLength(1);
  });
});
