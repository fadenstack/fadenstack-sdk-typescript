import { describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, type MessageAttachment } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, AttachmentViewModel, builtInStrings, englishStrings, immediateScheduler } from "@fadenstack/ui";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

// A chip the host offers (an email, a document range) can be switched off, and kept: "Keep attached" reads its content now and adds a chip
// of its own, so the person can click through several items and collect them. The .NET SDK's PinAttachmentTests are the same list.

async function chat() {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "ok" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, locale: "en-GB" });
  await vm.initialize();
  return { vm, gateway };
}

/** What the host shows now, and a live chip that reads it when it is asked (as a host's chip does: at send time). */
function host(first: { id: string; title: string; body: string }, options: { pinnable?: boolean; included?: boolean } = {}) {
  const state = { selected: first, reads: 0 };
  const chip = new AttachmentViewModel({
    title: first.title,
    subtitle: "Thunderbird",
    implicit: true,
    pinnable: options.pinnable ?? true,
    id: first.id,
    ...(options.included === undefined ? {} : { included: options.included }),
    resolve: () => {
      state.reads += 1;
      return Promise.resolve<MessageAttachment>({ title: state.selected.title, content: state.selected.body, kind: "email" });
    },
  });
  return {
    chip,
    state,
    /** The host moves its selection to another item: the chip says it, and now reads it. */
    select(next: { id: string; title: string; body: string }) {
      state.selected = next;
      chip.update(next.title, "Thunderbird", next.id);
    },
  };
}

const A = { id: "mail-a", title: "Email A", body: "Body of email A" };
const B = { id: "mail-b", title: "Email B", body: "Body of email B" };
const C = { id: "mail-c", title: "Email C", body: "Body of email C" };

/** What the first model call was given: every message's text. */
const sentText = (gateway: FakeGateway, call = 0) => gateway.modelCalls[call]!.messages.map((m) => String(m.content)).join("\n");
const blocks = (text: string) => text.match(/<attachment /g)?.length ?? 0;

/** A read the test finishes by hand. */
function slowRead(content: MessageAttachment | undefined) {
  let finish: () => void = () => undefined;
  const done = new Promise<void>((r) => { finish = r; });
  return { read: () => done.then(() => content), finish };
}

describe("an implicit chip", () => {
  it("is switched off and on: `included` and `sends` follow, and a switched-off chip is not sent", async () => {
    const { vm, gateway } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    expect(live.chip.included).toBe(true);
    expect(live.chip.sends).toBe(true);
    live.chip.toggle();
    expect(live.chip.included).toBe(false);
    expect(live.chip.sends).toBe(false);
    await vm.send("First");
    expect(vm.turns[0]!.attachments).toEqual([]);
    expect(blocks(sentText(gateway))).toBe(0);
    live.chip.toggle();
    expect(live.chip.sends).toBe(true);
    await vm.send("Second");
    expect(vm.turns[1]!.attachments.map((a) => a.title)).toEqual(["Email A"]);
    expect(blocks(sentText(gateway, 1))).toBe(1);
    expect(vm.attachments).toEqual([live.chip]); // an implicit chip stays between messages
  });

  it("starts switched off when the host says so, and an explicit chip cannot be switched off", () => {
    const off = host(A, { included: false });
    expect(off.chip.sends).toBe(false);
    const explicit = AttachmentViewModel.fromContent({ title: "Selection", content: "Hello", kind: "selection" });
    explicit.toggle();
    expect(explicit.included).toBe(true);
    expect(explicit.sends).toBe(true);
  });

  it("has no key and cannot be kept unless the host says so", () => {
    const plain = new AttachmentViewModel({ title: "example.com", implicit: true, resolve: () => Promise.resolve(undefined) });
    expect(plain.id).toBeUndefined();
    expect(plain.pinnable).toBe(false);
    expect(plain.pinning).toBe(false);
  });

  it("says its key anew with each update: a key left out is cleared, so the chip never keeps the last item's", () => {
    const live = host(A);
    expect(live.chip.id).toBe("mail-a");
    live.chip.update("Email B");
    expect(live.chip.id).toBeUndefined();
    live.chip.update("Email C", "Thunderbird", "mail-c");
    expect(live.chip.id).toBe("mail-c");
    expect(live.chip.subtitle).toBe("Thunderbird");
  });
});

describe("pinAttachment", () => {
  it("reads the content now: the kept chip still has email A after the live chip moved to email B", async () => {
    const { vm, gateway } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    const kept = await vm.pinAttachment(live.chip);
    expect(kept).toBeDefined();
    expect(live.state.reads).toBe(1);
    live.select(B);
    expect(await kept!.resolve(new AbortController().signal)).toMatchObject({ content: "Body of email A" });
    expect(await live.chip.resolve(new AbortController().signal)).toMatchObject({ content: "Body of email B" });
    await vm.send("Compare them");
    const text = sentText(gateway);
    expect(blocks(text)).toBe(2);
    expect(text.indexOf("Body of email A")).toBeGreaterThan(-1);
    expect(text.indexOf("Body of email A")).toBeLessThan(text.indexOf("Body of email B"));
    expect(vm.turns[0]!.attachments.map((a) => a.title)).toEqual(["Email A", "Email B"]);
  });

  it("adds an explicit chip with the live chip's title, subtitle, picture and key, and leaves the live chip as it was", async () => {
    const { vm } = await chat();
    const live = new AttachmentViewModel({ title: "Slide 4", subtitle: "Deck", implicit: true, pinnable: true, id: "deck#4", image: "data:image/png;base64,AAAA",
      resolve: () => Promise.resolve({ title: "Slide 4 of the deck", content: "Slide text", kind: "slide" }) });
    vm.addAttachment(live);
    const kept = (await vm.pinAttachment(live))!;
    expect(kept.implicit).toBe(false);
    expect(kept.sends).toBe(true);
    expect(kept.pinnable).toBe(false);
    expect([kept.title, kept.subtitle, kept.image, kept.id]).toEqual(["Slide 4", "Deck", "data:image/png;base64,AAAA", "deck#4"]);
    expect(live.included).toBe(true);
    expect(live.pinning).toBe(false);
    expect(vm.attachments).toEqual([kept, live]);
  });

  it("orders the chips: the chips already there, the kept ones in the order kept, then the live chip", async () => {
    const { vm } = await chat();
    const selection = vm.attach({ title: "Selection", content: "Hello", kind: "selection" });
    const live = host(A);
    vm.addAttachment(live.chip);
    const keptA = (await vm.pinAttachment(live.chip))!;
    live.select(B);
    const keptB = (await vm.pinAttachment(live.chip))!;
    live.select(C);
    expect(vm.attachments).toEqual([selection, keptA, keptB, live.chip]);
    expect(vm.attachments.map((a) => a.title)).toEqual(["Selection", "Email A", "Email B", "Email C"]);
  });

  it("keeps the kept chips when the host replaces the live chip, and removes one with removeAttachment", async () => {
    const { vm } = await chat();
    const first = host(A);
    vm.addAttachment(first.chip);
    const keptA = (await vm.pinAttachment(first.chip))!;
    vm.removeAttachment(first.chip);
    const second = host(B);
    vm.addAttachment(second.chip);
    const keptB = (await vm.pinAttachment(second.chip))!;
    expect(vm.attachments).toEqual([keptA, keptB, second.chip]);
    vm.removeAttachment(keptA);
    expect(vm.attachments).toEqual([keptB, second.chip]);
    expect(vm.isPinned(second.chip)).toBe(true);
    vm.removeAttachment(keptB);
    expect(vm.isPinned(second.chip)).toBe(false);
  });

  it("adds one chip for one item: keeping it twice, or twice at once, returns the chip that is there", async () => {
    const { vm } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    const kept = (await vm.pinAttachment(live.chip))!;
    expect(await vm.pinAttachment(live.chip)).toBe(kept);
    expect(live.state.reads).toBe(1); // the second ask did not read again
    expect(vm.attachments).toHaveLength(2);

    const other = await chat();
    const again = host(B);
    other.vm.addAttachment(again.chip);
    const [first, second] = await Promise.all([other.vm.pinAttachment(again.chip), other.vm.pinAttachment(again.chip)]);
    expect(first).toBeDefined();
    expect(second).toBeUndefined(); // already being kept
    expect(other.vm.attachments).toHaveLength(2);
  });

  it("adds one chip for one item, also when two live chips stand for it", async () => {
    const { vm } = await chat();
    const one = host(A);
    const two = host(A);
    vm.addAttachment(one.chip);
    vm.addAttachment(two.chip);
    const [first, second] = await Promise.all([vm.pinAttachment(one.chip), vm.pinAttachment(two.chip)]);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(vm.attachments.filter((a) => !a.implicit)).toHaveLength(1);
  });

  it("keeps two items that have no key, or an empty one, as two chips", async () => {
    const { vm } = await chat();
    const live = host({ id: "", title: "Email A", body: "Body of email A" });
    vm.addAttachment(live.chip);
    const first = (await vm.pinAttachment(live.chip))!;
    expect(vm.isPinned(live.chip)).toBe(false);
    const second = (await vm.pinAttachment(live.chip))!;
    expect(second).not.toBe(first);
    expect(vm.attachments.filter((a) => !a.implicit)).toHaveLength(2);
  });

  it("does nothing for a chip that is not pinnable, or not implicit", async () => {
    const { vm } = await chat();
    const plain = host(A, { pinnable: false });
    vm.addAttachment(plain.chip);
    expect(await vm.pinAttachment(plain.chip)).toBeUndefined();
    expect(plain.state.reads).toBe(0);
    const explicit = new AttachmentViewModel({ title: "Selection", pinnable: true, id: "sel", resolve: () => Promise.resolve({ title: "Selection", content: "x" }) });
    vm.addAttachment(explicit);
    expect(await vm.pinAttachment(explicit)).toBeUndefined();
    expect(vm.attachments).toEqual([plain.chip, explicit]);
  });

  it("adds nothing, and leaves the chip as it was, when the read fails or returns nothing", async () => {
    const { vm } = await chat();
    const failing = new AttachmentViewModel({ title: "Email A", implicit: true, pinnable: true, id: "a", resolve: () => Promise.reject(new Error("secret body")) });
    const empty = new AttachmentViewModel({ title: "Email B", implicit: true, pinnable: true, id: "b", resolve: () => Promise.resolve(undefined) });
    vm.addAttachment(failing);
    vm.addAttachment(empty);
    expect(await vm.pinAttachment(failing)).toBeUndefined();
    expect(await vm.pinAttachment(empty)).toBeUndefined();
    expect(vm.attachments).toEqual([failing, empty]);
    for (const chip of [failing, empty]) {
      expect(chip.pinning).toBe(false);
      expect(chip.included).toBe(true);
    }
    expect(vm.error).toBeUndefined();
  });

  it("says `pinning` while it reads, and tells the views", async () => {
    const { vm } = await chat();
    const read = slowRead({ title: "Email A", content: "Body of email A" });
    const live = new AttachmentViewModel({ title: "Email A", implicit: true, pinnable: true, id: "a", resolve: read.read });
    vm.addAttachment(live);
    let seen = 0;
    live.subscribe(() => { seen += 1; });
    const keeping = vm.pinAttachment(live);
    expect(live.pinning).toBe(true);
    expect(seen).toBe(1);
    expect(await vm.pinAttachment(live)).toBeUndefined(); // not twice at once
    expect(vm.attachments).toEqual([live]);
    read.finish();
    const kept = await keeping;
    expect(live.pinning).toBe(false);
    expect(seen).toBe(2);
    expect(vm.attachments).toEqual([kept, live]);
  });

  it("stops a read still running when the chat is disposed or a new chat starts, and adds nothing", async () => {
    const { vm } = await chat();
    let signal: AbortSignal | undefined;
    const waiting = new AttachmentViewModel({ title: "Email A", implicit: true, pinnable: true, id: "a",
      resolve: (s) => new Promise((_, reject) => { signal = s; s.addEventListener("abort", () => reject(s.reason)); }) });
    vm.addAttachment(waiting);
    const disposed = vm.pinAttachment(waiting);
    expect(signal?.aborted).toBe(false);
    vm.dispose();
    expect(signal?.aborted).toBe(true);
    expect(await disposed).toBeUndefined();
    expect(waiting.pinning).toBe(false);

    const second = await chat();
    const read = slowRead({ title: "Email B", content: "Body" }); // a read that ignores the signal
    const stubborn = new AttachmentViewModel({ title: "Email B", implicit: true, pinnable: true, id: "b", resolve: read.read });
    second.vm.addAttachment(stubborn);
    const reset = second.vm.pinAttachment(stubborn);
    second.vm.newChat();
    read.finish();
    expect(await reset).toBeUndefined();
    expect(second.vm.attachments).toEqual([stubborn]);
  });
});

describe("sending with kept chips", () => {
  it("sends an item once when its live chip and its kept chip are both there, and clears only the explicit chips", async () => {
    const { vm, gateway } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    const kept = (await vm.pinAttachment(live.chip))!;
    live.state.selected = { ...A, body: "Body of email A, edited since" }; // the live chip would now read something else
    expect(vm.isPinned(live.chip)).toBe(true);
    await vm.send("Summarise");
    const text = sentText(gateway);
    expect(blocks(text)).toBe(1);
    expect(text).toContain("Body of email A");
    expect(text).not.toContain("edited since");
    expect(vm.turns[0]!.attachments.map((a) => a.title)).toEqual(["Email A"]);
    expect(vm.attachments).toEqual([live.chip]);
    expect(vm.attachments).not.toContain(kept);
    expect(vm.isPinned(live.chip)).toBe(false);
    await vm.send("And now");
    expect(blocks(sentText(gateway, 1))).toBe(blocks(text) + 1); // the history has the first message's chip; the second adds the live one
    expect(sentText(gateway, 1)).toContain("edited since");
  });

  it("sends the live chip beside a kept chip of another item, and not the live chip that was switched off", async () => {
    const { vm, gateway } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    await vm.pinAttachment(live.chip);
    live.select(B);
    live.chip.toggle();
    await vm.send("Only the kept one");
    expect(blocks(sentText(gateway))).toBe(1);
    expect(sentText(gateway)).toContain("Body of email A");
    expect(sentText(gateway)).not.toContain("Body of email B");
  });

  it("clears a kept chip when a new chat starts, and keeps the live chip", async () => {
    const { vm } = await chat();
    const live = host(A);
    vm.addAttachment(live.chip);
    await vm.pinAttachment(live.chip);
    vm.newChat();
    expect(vm.attachments).toEqual([live.chip]);
  });
});

describe("the texts of the chip's buttons", () => {
  it("are in every language, and in its own words", () => {
    for (const [tag, strings] of Object.entries(builtInStrings)) {
      for (const key of ["pinAttachment", "excludeAttachment"] as const) {
        expect(strings[key], `${tag}.${key}`).toBeTruthy();
        if (tag !== "en") expect(strings[key], `${tag}.${key}`).not.toBe(englishStrings[key]);
      }
      expect(strings.pinAttachment).not.toBe(strings.excludeAttachment);
      expect(strings.excludeAttachment).not.toBe(strings.includeAttachment);
    }
    expect(englishStrings.pinAttachment).toBe("Keep attached");
    expect(englishStrings.excludeAttachment).toBe("Leave out of the next message");
  });
});
