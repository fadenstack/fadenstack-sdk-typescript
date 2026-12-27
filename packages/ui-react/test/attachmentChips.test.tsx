// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, AttachmentViewModel, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { iconPaths } from "@fadenstack/ui-web";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

// The chips in the composer: an explicit chip has x; an implicit chip has x (leave out) or + (include again) and, when the host offers it, +
// (keep it). The text of a chip is plain content, never a button. The Vue skin's test is the same list.

afterEach(cleanup);

async function panel() {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "ok" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await act(() => chat.initialize());
  const view = render(<ChatPanel chat={chat} />);
  return { chat, container: view.container };
}

/** An email the host shows: a live chip that reads what is selected when it is asked. */
function mail(id: string, title: string, options: { pinnable?: boolean; read?: () => Promise<undefined> } = {}) {
  return new AttachmentViewModel({
    title, subtitle: "Thunderbird", implicit: true, pinnable: options.pinnable ?? true, id,
    resolve: options.read ?? (() => Promise.resolve({ title, content: `Body of ${title}`, kind: "email" })),
  });
}

const chips = (container: HTMLElement) => [...container.querySelectorAll(".fdn-chips .fdn-chip")] as HTMLElement[];
const pathOf = (button: Element) => button.querySelector("svg path")!.getAttribute("d");

describe("an explicit chip (React)", () => {
  it("shows its title and subtitle, and an x that removes it", async () => {
    const { chat, container } = await panel();
    await act(async () => { chat.attach({ title: "Selection", content: "Hello", kind: "selection" }); });
    const [chip] = chips(container);
    expect(chip!.querySelector(".fdn-chip-title")!.textContent).toBe("Selection");
    expect(chip!.querySelector(".fdn-chip-sub")!.textContent).toBe("selection");
    const remove = chip!.querySelector<HTMLButtonElement>("button.fdn-chip-remove")!;
    expect(remove.type).toBe("button");
    expect(remove.getAttribute("aria-label")).toBe("Remove Selection");
    expect(pathOf(remove)).toBe(iconPaths.close);
    expect(chip!.querySelectorAll("button")).toHaveLength(1);
    await act(async () => { fireEvent.click(remove); });
    expect(chat.attachments).toEqual([]);
    expect(container.querySelector(".fdn-chips")).toBeNull();
  });
});

describe("an implicit chip (React)", () => {
  it("is plain text with an x to leave it out and a + to keep it, in that order after the text", async () => {
    const { chat, container } = await panel();
    await act(async () => { chat.addAttachment(mail("a", "Email A")); });
    const [chip] = chips(container);
    expect(chip!.classList.contains("fdn-chip-off")).toBe(false);
    expect(chip!.querySelector(".fdn-chip-toggle")).toBeNull();
    const buttons = [...chip!.querySelectorAll("button")];
    expect(buttons.map((b) => b.className)).toEqual(["fdn-chip-action fdn-chip-pin", "fdn-chip-action fdn-chip-include"]);
    const [pin, include] = buttons as HTMLButtonElement[];
    // The text is content, not inside a button; the buttons follow the title and the subtitle.
    expect(chip!.querySelector(".fdn-chip-title")!.closest("button")).toBeNull();
    expect(chip!.querySelector(".fdn-chip-sub")!.compareDocumentPosition(pin!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pin!.getAttribute("aria-label")).toBe("Keep attached Email A");
    expect(pin!.getAttribute("title")).toBe("Keep attached");
    expect(pathOf(pin!)).toBe(iconPaths.plus);
    expect(include!.hasAttribute("aria-pressed")).toBe(false); // the label says the action
    expect(include!.getAttribute("aria-label")).toBe("Leave out of the next message Email A");
    expect(include!.getAttribute("title")).toBe("Leave out of the next message");
    expect(pathOf(include!)).toBe(iconPaths.close);
    for (const b of [pin!, include!]) {
      expect(b.type).toBe("button");
      b.focus();
      expect(document.activeElement).toBe(b); // Tab reaches it
    }
  });

  it("switches off with the x: a + to include it again, no keep button, the chip stays in the list", async () => {
    const { chat, container } = await panel();
    const live = mail("a", "Email A");
    await act(async () => { chat.addAttachment(live); });
    await act(async () => { fireEvent.click(chips(container)[0]!.querySelector(".fdn-chip-include")!); });
    expect(live.included).toBe(false);
    expect(chat.attachments).toEqual([live]);
    const chip = chips(container)[0]!;
    expect(chip.classList.contains("fdn-chip-off")).toBe(true);
    expect(chip.querySelector(".fdn-chip-pin")).toBeNull();
    const include = chip.querySelector(".fdn-chip-include")!;
    expect(include.hasAttribute("aria-pressed")).toBe(false);
    expect(include.getAttribute("aria-label")).toBe("Include in the next message Email A");
    expect(include.getAttribute("title")).toBe("Include in the next message");
    expect(pathOf(include)).toBe(iconPaths.plus);
    await act(async () => { fireEvent.click(include); });
    expect(live.included).toBe(true);
    expect(chips(container)[0]!.classList.contains("fdn-chip-off")).toBe(false);
    expect(chips(container)[0]!.querySelector(".fdn-chip-pin")).not.toBeNull();
  });

  it("has no keep button when the host does not offer it", async () => {
    const { chat, container } = await panel();
    await act(async () => { chat.addAttachment(mail("a", "Email A", { pinnable: false })); });
    const chip = chips(container)[0]!;
    expect(chip.querySelector(".fdn-chip-pin")).toBeNull();
    expect(chip.querySelectorAll("button")).toHaveLength(1);
  });

  it("is kept with the + : a chip of its own before it, and no keep button while the item is kept", async () => {
    const { chat, container } = await panel();
    const live = mail("a", "Email A");
    await act(async () => { chat.addAttachment(live); });
    await act(async () => { fireEvent.click(chips(container)[0]!.querySelector(".fdn-chip-pin")!); });
    expect(chat.attachments).toHaveLength(2);
    const [kept, liveChip] = chips(container);
    expect(kept!.querySelector(".fdn-chip-title")!.textContent).toBe("Email A");
    expect(kept!.classList.contains("fdn-chip-off")).toBe(false);
    expect(kept!.querySelector("button.fdn-chip-remove")!.getAttribute("aria-label")).toBe("Remove Email A");
    expect(kept!.querySelector(".fdn-chip-action")).toBeNull();
    expect(liveChip!.querySelector(".fdn-chip-pin")).toBeNull(); // the item is kept
    expect(liveChip!.querySelector(".fdn-chip-include")).not.toBeNull();
    // The host moves on to another email: the kept chip stays, the live chip offers to keep the new one.
    await act(async () => { live.update("Email B", "Thunderbird", "b"); });
    expect(chips(container).map((c) => c.querySelector(".fdn-chip-title")!.textContent)).toEqual(["Email A", "Email B"]);
    expect(chips(container)[1]!.querySelector(".fdn-chip-pin")).not.toBeNull();
    // Removing the kept chip with its x brings the keep button back for its item.
    await act(async () => { live.update("Email A", "Thunderbird", "a"); });
    expect(chips(container)[1]!.querySelector(".fdn-chip-pin")).toBeNull();
    await act(async () => { fireEvent.click(chips(container)[0]!.querySelector(".fdn-chip-remove")!); });
    expect(chips(container)).toHaveLength(1);
    expect(chips(container)[0]!.querySelector(".fdn-chip-pin")).not.toBeNull();
  });

  it("disables the + while it reads", async () => {
    const { chat, container } = await panel();
    let finish: () => void = () => undefined;
    const done = new Promise<void>((r) => { finish = r; });
    const live = mail("a", "Email A", { read: () => done.then(() => undefined) });
    await act(async () => { chat.addAttachment(live); });
    await act(async () => { fireEvent.click(chips(container)[0]!.querySelector(".fdn-chip-pin")!); });
    expect(chips(container)[0]!.querySelector<HTMLButtonElement>(".fdn-chip-pin")!.disabled).toBe(true);
    await act(async () => { finish(); await done; });
    expect(chips(container)[0]!.querySelector<HTMLButtonElement>(".fdn-chip-pin")!.disabled).toBe(false);
    expect(chat.attachments).toEqual([live]); // the read returned nothing: nothing was kept
  });
});

describe("several chips (React)", () => {
  it("sit together in one .fdn-chips, with no button inside a button", async () => {
    const { chat, container } = await panel();
    await act(async () => {
      chat.attach({ title: "Selection", content: "Hello", kind: "selection" });
      chat.addAttachment(mail("a", "Email A"));
      chat.addAttachment(mail("b", "Email B", { pinnable: false }));
    });
    expect(container.querySelectorAll(".fdn-chips")).toHaveLength(1);
    const list = container.querySelector(".fdn-chips")!;
    expect([...list.children].map((c) => c.className)).toEqual(["fdn-chip", "fdn-chip", "fdn-chip"]);
    expect(container.querySelectorAll("button button")).toHaveLength(0);
    expect([...list.querySelectorAll("button")].filter((b) => b.querySelector("button"))).toHaveLength(0);
    for (const button of list.querySelectorAll("button")) {
      expect(button.getAttribute("type")).toBe("button");
      expect(button.getAttribute("aria-label")).toBeTruthy();
    }
  });
});
