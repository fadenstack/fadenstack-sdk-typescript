import { describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool, type TranscriptEntry } from "@fadenstack/agents";
import {
  AgentChatViewModel,
  ApprovalBroker,
  ApprovalPart,
  AttachmentViewModel,
  MarkdownPart,
  MemoryClipboard,
  NoticePart,
  RenderBatcher,
  ToolCallPart,
  builtInStrings,
  englishStrings,
  germanStrings,
  immediateScheduler,
  type AgentChatOptions,
  type OutgoingMessage,
  type UiScheduler,
} from "@fadenstack/ui";
import { FakeGateway, lastToolResults, type FakeGatewayOptions } from "@fadenstack/testing";
import { testServices } from "./services.js";

/** The value once `find` returns one (polled; the agent runs on its own). */
async function waitFor<T>(find: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() > until) throw new Error("Timed out waiting.");
    await new Promise((r) => setTimeout(r, 2));
  }
}

/** A store whose reads wait, while `holding`, until `release(sessionId)`: a chat that opens slowly. */
class SlowStore extends MemorySessionStore {
  readonly #held = new Map<string, () => void>();
  holding = false;

  /** The sessions whose read is waiting now. */
  get waiting(): string[] {
    return [...this.#held.keys()];
  }

  release(sessionId: string): void {
    const go = this.#held.get(sessionId);
    this.#held.delete(sessionId);
    go?.();
  }

  override async read(agent: string, sessionId: string): Promise<TranscriptEntry[]> {
    if (this.holding) await new Promise<void>((go) => this.#held.set(sessionId, go));
    return super.read(agent, sessionId);
  }
}

async function chat(options: FakeGatewayOptions = {}, chatOptions: Partial<AgentChatOptions> = {}, store = new MemorySessionStore()) {
  const gateway = new FakeGateway({
    agents: [{
      slug: "page", name: "Page assistant", ui: { greeting: "I read pages.", suggestions: ["Summarise", 7, "Explain"] },
      contract: [{ name: "read_page", risk: "read" }, { name: "fill_field", risk: "write" }],
    }],
    ...options,
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const written: string[] = [];
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder()
    .useClient(client)
    .useSessionStore(store)
    .useApprovals(approvals)
    .addTools(
      defineTool({ name: "read_page", toolClass: "read", run: () => "The page text." }),
      defineTool<{ text: string }>({
        name: "fill_field", toolClass: "write",
        parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        run: ({ text }) => {
          written.push(text);
          return "filled";
        },
      }),
    )
    .build();
  const clipboard = new MemoryClipboard();
  const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, clipboard, ...chatOptions });
  await vm.initialize();
  return { gateway, vm, written, clipboard, agent };
}

describe("AgentChatViewModel", () => {
  it("starts with the agent's name, greeting and suggestions, in ask", async () => {
    const { vm } = await chat();
    expect(vm).toMatchObject({ title: "Page assistant", greeting: "I read pages.", isReady: true, isEmpty: true, toolMode: "ask" });
    expect(vm.suggestions).toEqual(["Summarise", "Explain"]);
    expect(vm.toolModes.map((o) => [o.mode, o.available])).toEqual([["off", true], ["read_only", true], ["ask", true], ["auto", true]]);
  });

  it("shows a turn as text, a tool line, and more text, in order", async () => {
    const { vm } = await chat({
      model: (r) => (lastToolResults(r).size ? { text: "It says: **The page text.**" } : { text: "Reading.", toolCalls: [{ name: "read_page" }] }),
    });
    vm.setInput("What does the page say?");
    await vm.send();
    expect(vm.input).toBe("");
    const turn = vm.turns[0]!;
    expect(turn.state).toBe("completed");
    expect(turn.parts.map((p) => p.kind)).toEqual(["markdown", "tool", "markdown"]);
    expect((turn.parts[1] as ToolCallPart).title).toBe("Ran read_page");
    expect((turn.parts[0] as MarkdownPart).isStreaming).toBe(false);
    expect(turn.answerText).toBe("Reading.\n\nIt says: **The page text.**");
    expect(turn.usageText).toMatch(/tokens$/);
    expect(vm.sessions[0]).toMatchObject({ title: "What does the page say?", isCurrent: true });
  });

  it("puts an approval card above its tool, and runs the tool when the card is answered", async () => {
    const { vm, written } = await chat({
      model: (r) => (lastToolResults(r).size ? { text: "Done." } : { toolCalls: [{ name: "fill_field", arguments: { text: "Jane" } }] }),
    });
    const sending = vm.send("Fill in my name");
    const turn = vm.turns[0]!;
    const card = await waitFor(() => turn.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    expect(turn.state).toBe("waiting_for_approval");
    expect((turn.parts[1] as ToolCallPart).state).toBe("waiting_for_approval");
    card.allow();
    await sending;
    expect(written).toEqual(["Jane"]);
    expect(turn.parts.map((p) => p.kind)).toEqual(["approval", "tool", "markdown"]);
    expect(card).toMatchObject({ state: "approved", title: "Run fill_field?", argumentsText: "text: Jane", classLabel: "Changes data" });
  });

  it("marks a refused prompt as blocked, with the admin's message", async () => {
    const { vm } = await chat({ model: () => ({ refuse: { stage: "input", message: "Customer data stays here." } }) });
    await vm.send("Our customer list");
    const turn = vm.turns[0]!;
    expect(turn.isPromptBlocked).toBe(true);
    expect(turn.parts[0]).toBeInstanceOf(NoticePart);
    expect(turn.parts[0]).toMatchObject({ severity: "blocked", title: "Your message was not sent", message: "Customer data stays here." });
    turn.edit();
    expect(vm.input).toBe("Our customer list");
  });

  it("says when no answer came back, and offers Retry as for a failed turn", async () => {
    let calls = 0;
    const { vm, gateway } = await chat({ model: () => (++calls === 1 ? { reasoning: "Thinking it over." } : { text: "Here it is." }) });
    await vm.send("Summarise");
    const turn = vm.turns[0]!;
    expect(turn.state).toBe("completed");
    expect(turn.parts.map((p) => p.kind)).toEqual(["reasoning", "notice"]);
    expect(turn.parts[1]).toMatchObject({
      severity: "warning", title: "No answer came back", message: "The model ended without writing an answer. You can try again.",
    });
    expect(turn.canRetry).toBe(true);
    await turn.retry();
    expect(vm.turns.map((t) => t.userText)).toEqual(["Summarise", "Summarise"]);
    expect(vm.turns[1]!).toMatchObject({ answerText: "Here it is.", canRetry: false });
    expect(gateway.modelCalls).toHaveLength(2);
  });

  it("says when the model used up its length, in the panel's language, also in a chat opened again", async () => {
    const { vm, agent } = await chat({ model: () => ({ reasoning: "Thinking it over.", finish: "length" }) });
    await vm.send("Summarise");
    expect(vm.turns[0]!.parts[1]).toMatchObject({
      title: "No answer came back",
      message: "The model reached its length limit before it wrote an answer, for example while thinking. You can try again.",
    });
    const reopened = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler, strings: germanStrings });
    await reopened.initialize();
    await reopened.openSession(vm.currentSessionId!);
    const turn = reopened.turns[0]!;
    expect(turn.parts.find((p) => p instanceof NoticePart)).toMatchObject({
      title: "Keine Antwort erhalten", message: germanStrings.emptyAnswerLength,
    });
    expect(turn.canRetry).toBe(true);
  });

  it("gives a limit's code with its notice, keeps the English line, and has the code in a chat opened again", async () => {
    const { vm, agent } = await chat({ model: () => ({ rateLimit: { code: "shared_ai_busy", message: "The shared AI is busy." } }) });
    await vm.send("Hi");
    const live = vm.turns[0]!.parts.find((p) => p instanceof NoticePart) as NoticePart;
    expect(live).toMatchObject({ outcome: "rate_limited", code: "shared_ai_busy", message: "The shared AI is busy." });
    const reopened = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await reopened.initialize();
    await reopened.openSession(vm.currentSessionId!);
    expect(reopened.turns[0]!.parts.find((p) => p instanceof NoticePart)).toMatchObject({
      outcome: "rate_limited", code: "shared_ai_busy", message: "The shared AI is busy.",
    });
  });

  it("leaves out a limit's code that is not a plain token", async () => {
    const { vm } = await chat({ model: () => ({ rateLimit: { code: "busy <b>now</b>", message: "Busy." } }) });
    await vm.send("Hi");
    const notice = vm.turns[0]!.parts.find((p) => p instanceof NoticePart) as NoticePart;
    expect(notice.outcome).toBe("rate_limited");
    expect(notice.code).toBeUndefined();
  });

  it("keeps an answer's receipt out of the answer: no notice for it", async () => {
    const { vm } = await chat({ model: () => ({ text: "The reply." }), provenance: { receipts: true } });
    await vm.send("Write the reply.");
    const turn = vm.turns[0]!;
    expect(turn.state).toBe("completed");
    expect(turn.parts.map((p) => p.kind)).toEqual(["markdown"]);
  });

  it("ends a turn that Stop everything stopped as stopped, not as an error", async () => {
    const { vm, agent } = await chat({ model: () => ({ text: "a slow answer, word by word", delayMs: 15 }) });
    const sending = vm.send("Go");
    await new Promise((r) => setTimeout(r, 40));
    await FadenstackAgent.stopAll([agent]); // stops the session; this chat's own signal is not touched
    await sending;
    const turn = vm.turns[0]!;
    expect(turn.state).toBe("stopped");
    expect(turn.statusText).toBe("Stopped");
    expect(turn.errorMessage).toBeFalsy();
    expect(turn.statusText).not.toBe("Something went wrong");
    expect(vm.error).toBeFalsy();
  });

  it("still shows an error for a turn that fails for another reason", async () => {
    const { vm } = await chat({ model: () => { throw new Error("model exploded"); } });
    await vm.send("Go");
    expect(vm.turns[0]!.state).toBe("failed");
    expect(vm.turns[0]!.statusText).toBe("Something went wrong");
  });

  it("stops a running turn", async () => {
    const { vm } = await chat({ model: () => ({ text: "a slow answer, word by word", delayMs: 15 }) });
    const sending = vm.send("Go");
    await new Promise((r) => setTimeout(r, 40));
    vm.stop();
    await sending;
    expect(vm.turns[0]!.state).toBe("stopped");
    expect(vm.turns[0]!.statusText).toBe("Stopped");
    expect(vm.isBusy).toBe(false);
  });

  it("sends attachments, keeps implicit ones for the next message", async () => {
    const { vm, gateway } = await chat({ model: () => ({ text: "ok" }) });
    const page = new AttachmentViewModel({ title: "example.com", subtitle: "page", implicit: true,
      resolve: () => Promise.resolve({ title: "example.com", content: "Page text", kind: "page", source: "page", reference: "page:document" }) });
    vm.addAttachment(page);
    vm.attach({ title: "Selection", content: "Hello", kind: "selection" });
    await vm.send("Explain");
    expect(vm.turns[0]!.attachments.map((a) => a.title)).toEqual(["example.com", "Selection"]);
    expect(vm.attachments).toEqual([page]);
    expect(String(gateway.modelCalls[0]!.messages[0]!.content)).toContain('<attachment title="example.com" kind="page"');
    page.toggle();
    await vm.send("Again");
    expect(vm.turns[1]!.attachments).toEqual([]);
  });

  it("sends nothing while a chat opens: the message stays in the composer and then goes to the chat opened", async () => {
    const store = new SlowStore();
    const { vm, gateway } = await chat({ model: () => ({ text: "ok" }) }, {}, store);
    await vm.send("First chat");
    const first = vm.currentSessionId!;
    vm.newChat();
    await vm.send("Second chat");
    const second = vm.currentSessionId!;
    store.holding = true;
    const opening = vm.openSession(first);
    await waitFor(() => (store.waiting.includes(first) ? true : undefined));
    vm.setInput("Where does this go?");
    expect(vm.canSend).toBe(false);
    await vm.send();
    expect(await vm.invokeTool("read_page", {})).toBeUndefined();
    expect(vm.input).toBe("Where does this go?");
    expect(vm.isBusy).toBe(false);
    store.holding = false;
    store.release(first);
    await opening;
    expect(vm.currentSessionId).toBe(first);
    expect(vm.canSend).toBe(true);
    await vm.send();
    expect(vm.turns.map((t) => t.userText)).toEqual(["First chat", "Where does this go?"]);
    expect(gateway.modelCalls).toHaveLength(3);
    await vm.openSession(second);
    expect(vm.turns.map((t) => t.userText)).toEqual(["Second chat"]);
  });

  it("opens the chat picked last when two opens overlap, even when the other one ends later", async () => {
    const store = new SlowStore();
    const { vm } = await chat({ model: () => ({ text: "ok" }) }, {}, store);
    await vm.send("First chat");
    const first = vm.currentSessionId!;
    vm.newChat();
    await vm.send("Second chat");
    const second = vm.currentSessionId!;
    vm.newChat();
    await vm.refreshSessions();
    store.holding = true;
    const earlier = vm.openSession(first);
    const later = vm.openSession(second);
    await waitFor(() => (store.waiting.length === 2 ? true : undefined));
    store.holding = false;
    store.release(second);
    await later;
    expect(vm.currentSessionId).toBe(second);
    expect(vm.canSend).toBe(false); // no input yet
    store.release(first);
    await earlier;
    expect(vm.currentSessionId).toBe(second);
    expect(vm.turns.map((t) => t.userText)).toEqual(["Second chat"]);
    expect(vm.sessions.filter((s) => s.isCurrent).map((s) => s.id)).toEqual([second]);
    vm.setInput("Next");
    expect(vm.canSend).toBe(true);
  });

  it("drops a chat still opening when the person starts a new chat or deletes that chat", async () => {
    const store = new SlowStore();
    const { vm } = await chat({ model: () => ({ text: "ok" }) }, {}, store);
    await vm.send("First chat");
    const first = vm.currentSessionId!;
    vm.newChat();
    await vm.send("Second chat");
    const second = vm.currentSessionId!;
    vm.newChat();
    store.holding = true;
    const opening = vm.openSession(first);
    await waitFor(() => (store.waiting.includes(first) ? true : undefined));
    vm.newChat();
    vm.setInput("A new question");
    expect(vm.canSend).toBe(true);
    store.release(first);
    await opening;
    expect(vm.currentSessionId).toBeUndefined();
    expect(vm.turns).toEqual([]);
    const deleted = vm.openSession(second);
    await waitFor(() => (store.waiting.includes(second) ? true : undefined));
    await vm.deleteSession(second);
    store.holding = false;
    store.release(second);
    await deleted;
    expect(vm.currentSessionId).toBeUndefined();
    expect(vm.turns).toEqual([]);
    expect(vm.error).toBeUndefined();
    expect(vm.input).toBe("A new question");
  });

  it("opens a long session at its latest turns and pages in older ones", async () => {
    const { vm } = await chat({ model: () => ({ text: "ok" }) });
    for (let i = 1; i <= 5; i++) await vm.send(`Question ${i}`);
    const id = vm.currentSessionId!;
    const small = new AgentChatViewModel(vm.agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler, initialTurns: 2, pageSize: 2 });
    await small.initialize();
    await small.openSession(id);
    expect(small.turns.map((t) => t.userText)).toEqual(["Question 4", "Question 5"]);
    expect(small.hasEarlierTurns).toBe(true);
    small.loadEarlier();
    small.loadEarlier();
    expect(small.turns.map((t) => t.userText)).toEqual(["Question 1", "Question 2", "Question 3", "Question 4", "Question 5"]);
    expect(small.hasEarlierTurns).toBe(false);
    expect(small.turns[0]!.parts[0]).toBeInstanceOf(MarkdownPart);
  });

  it("lets a card allow a tool always, shows no card for calls a standing approval let through, and resets", async () => {
    const { vm, written, agent } = await chat({
      model: (r) => (lastToolResults(r).size ? { text: "Done." } : { toolCalls: [{ name: "fill_field", arguments: { text: "Jane" } }] }),
    });
    const sending = vm.send("Fill in my name");
    const card = await waitFor(() => vm.turns[0]!.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    expect(card).toMatchObject({ canAllowForSession: true, canAllowAlways: true });
    card.allowAlways();
    await sending;
    expect(card.state).toBe("approved_always");
    expect(card.stateText).toBe("Allowed always");
    await vm.send("Again");
    expect(written).toEqual(["Jane", "Jane"]);
    expect(vm.turns[1]!.parts.some((p) => p instanceof ApprovalPart)).toBe(false);
    // Opened again: the asked card shows how it was answered; the call allowed always shows none.
    const reopened = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await reopened.initialize();
    await reopened.openSession(vm.currentSessionId!);
    const cards = reopened.turns.flatMap((t) => t.parts.filter((p): p is ApprovalPart => p instanceof ApprovalPart));
    expect(cards.map((c) => c.state)).toEqual(["approved_always"]);
    await vm.resetApprovals();
    const asking = vm.send("Once more");
    const next = await waitFor(() => vm.turns[2]!.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    next.deny();
    await asking;
  });

  it("a card for a tool that cannot be undone offers Allow and Deny only", async () => {
    const { vm } = await chat({
      agents: [{ slug: "page", contract: [{ name: "read_page", risk: "read" }, { name: "fill_field", risk: "destructive" }] }],
      model: (r) => (lastToolResults(r).size ? { text: "Done." } : { toolCalls: [{ name: "fill_field", arguments: { text: "Jane" } }] }),
    });
    const sending = vm.send("Fill in my name");
    const card = await waitFor(() => vm.turns[0]!.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    expect(card).toMatchObject({ canAllowForSession: false, canAllowAlways: false, isDangerous: true });
    card.allowForSession(); // not offered: nothing happens
    card.allowAlways();
    expect(card.isPending).toBe(true);
    card.allow();
    await sending;
    expect(card.state).toBe("approved");
  });

  it("refuses a mode above the agent's ceiling and explains the limit", async () => {
    const { vm } = await chat({ agents: [{ slug: "page", ceiling: "read_only" }] });
    expect(vm.toolMode).toBe("read_only");
    vm.selectToolMode("auto");
    expect(vm.toolMode).toBe("read_only");
    expect(vm.toolModes.find((o) => o.mode === "auto")!.available).toBe(false);
  });

  it("copies an answer", async () => {
    const { vm, clipboard } = await chat({ model: () => ({ text: "Copy me" }) });
    await vm.send("x");
    await vm.turns[0]!.copy();
    expect(clipboard.lastText).toBe("Copy me");
    // And as HTML, so it pastes formatted into mail and documents.
    expect(clipboard.lastHtml).toBe("<p>Copy me</p>");
  });

  it("says when the agent needs a sign-in", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page" }] });
    const { client } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).build();
    const vm = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await vm.initialize();
    expect(vm.signInRequired).toBe(true);
    expect(vm.isReady).toBe(false);
  });
});

describe("the starting note", () => {
  async function unstarted(options: FakeGatewayOptions = {}, off = false) {
    const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], ...options });
    if (off) gateway.turnOff();
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
    const approvals = new ApprovalBroker();
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
    return new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler });
  }

  it("is on while the chat starts and off once it is ready", async () => {
    const vm = await unstarted();
    expect(vm.isStarting).toBe(true);
    expect(vm.canSend).toBe(false);
    await vm.initialize();
    expect(vm.isReady).toBe(true);
    expect(vm.isStarting).toBe(false);
  });

  it("is off in the notify that ends the start", async () => {
    const vm = await unstarted();
    const seen: boolean[] = [];
    vm.subscribe(() => { seen.push(vm.isStarting); });
    await vm.initialize();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(false);
  });

  it("is off after a failed start, which shows its error instead", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page" }] });
    const { client } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).build();
    const vm = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    expect(vm.isStarting).toBe(true);
    await vm.initialize();
    expect(vm.isReady).toBe(false);
    expect(vm.error).toBeDefined();
    expect(vm.isStarting).toBe(false);
  });

  it("stays off after a failed start while a host opens a chat, which clears the error line", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page" }] });
    const { client } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).build();
    const vm = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await vm.initialize();
    expect(vm.isStarting).toBe(false);
    const seen: boolean[] = [];
    vm.subscribe(() => { seen.push(vm.isStarting); });

    await vm.openSession("s-1");

    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((starting) => !starting)).toBe(true);
    expect(vm.isStarting).toBe(false);
    await vm.initialize(); // a start that fails again leaves it off
    expect(vm.isStarting).toBe(false);
  });

  it("is off when the agent is turned off", async () => {
    const vm = await unstarted({}, true);
    await vm.initialize();
    expect(vm.isAgentOff).toBe(true);
    expect(vm.isStarting).toBe(false);
  });
});

describe("RenderBatcher", () => {
  it("merges text per target and keeps order, one flush per interval", () => {
    const pending: (() => void)[] = [];
    const manual: UiScheduler = { schedule: (cb) => pending.push(cb) };
    const batcher = new RenderBatcher(manual, 33);
    const log: string[] = [];
    const a = {};
    for (const t of ["He", "llo", " wor", "ld"]) batcher.enqueueText(a, t, (s) => log.push(`a:${s}`));
    batcher.enqueue(() => log.push("tool"));
    batcher.enqueueText(a, "!", (s) => log.push(`a:${s}`));
    expect(pending).toHaveLength(1);
    pending.shift()!();
    expect(log).toEqual(["a:Hello world", "tool", "a:!"]);
  });

  it("is also usable without a scheduler delay", () => {
    const batcher = new RenderBatcher(immediateScheduler, 0);
    const log: string[] = [];
    batcher.enqueue(() => log.push("x"));
    expect(log).toEqual(["x"]);
  });
});

describe("AgentChatViewModel's beforeSend and afterSend", () => {
  it("run around every send: the composer, a suggestion and Retry; attachments added first go with the message", async () => {
    const log: string[] = [];
    let vm!: AgentChatViewModel;
    const setup = await chat({ model: () => ({ text: "ok" }) }, {
      beforeSend: async (message: OutgoingMessage, signal: AbortSignal) => {
        log.push(`before ${message.text} busy=${vm.isBusy} aborted=${signal.aborted}`);
        await Promise.resolve();
        if (message.text === "Explain") vm.attach({ title: "Selection", content: "Hello", kind: "selection" });
      },
      afterSend: (message) => log.push(`after ${message.text}`),
    });
    vm = setup.vm;
    vm.setInput("Explain");
    await vm.send();
    await vm.send("Summarise");
    await vm.retry(vm.turns[1]!);
    expect(log).toEqual([
      "before Explain busy=true aborted=false", "after Explain",
      "before Summarise busy=true aborted=false", "after Summarise",
      "before Summarise busy=true aborted=false", "after Summarise",
    ]);
    expect(vm.turns.map((t) => t.userText)).toEqual(["Explain", "Summarise", "Summarise"]);
    expect(vm.turns[0]!.attachments.map((a) => a.title)).toEqual(["Selection"]);
    expect(String(setup.gateway.modelCalls[0]!.messages[0]!.content)).toContain('<attachment title="Selection"');
    expect(vm.input).toBe("");
  });

  it("send nothing when beforeSend throws: the text stays, the error says why, and the next message clears it", async () => {
    let refuse = true;
    const after: string[] = [];
    const { vm, gateway } = await chat({ model: () => ({ text: "ok" }) }, {
      beforeSend: () => {
        if (refuse) throw new Error("Select a file first.");
      },
      afterSend: (message) => after.push(message.text),
    });
    vm.setInput("Summarise the file");
    await vm.send();
    expect(vm).toMatchObject({ isBusy: false, error: "Select a file first.", input: "Summarise the file", isEmpty: true });
    expect(gateway.modelCalls).toHaveLength(0);
    refuse = false;
    await vm.send();
    expect(vm.error).toBeUndefined();
    expect(vm.turns).toHaveLength(1);
    expect(after).toEqual(["Summarise the file", "Summarise the file"]);
  });

  it("are stopped by Stop while the host prepares: no turn, no error", async () => {
    let started!: () => void;
    const preparing = new Promise<void>((r) => (started = r));
    const after: string[] = [];
    const { vm, gateway } = await chat({ model: () => ({ text: "ok" }) }, {
      beforeSend: (_message, signal) => new Promise<void>((_resolve, reject) => {
        started();
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
      afterSend: (message) => after.push(message.text),
    });
    const sending = vm.send("Go");
    await preparing;
    expect(vm.isBusy).toBe(true);
    expect(vm.canSend).toBe(false);
    vm.stop();
    await sending;
    expect(vm).toMatchObject({ isBusy: false, error: undefined, isEmpty: true });
    expect(gateway.modelCalls).toHaveLength(0);
    expect(after).toEqual(["Go"]);
  });

  it("are not needed: a chat without them sends as before", async () => {
    const after: string[] = [];
    const { vm } = await chat({ model: () => ({ text: "ok" }) }, { afterSend: (m) => after.push(m.text) });
    await vm.send("Hi");
    expect(vm.turns).toHaveLength(1);
    expect(after).toEqual(["Hi"]);
  });

  it("sends a declined card's reason with Deny, as the model's refusal, and shows it live and on the reopened chat", async () => {
    const results: string[] = [];
    const { vm, agent } = await chat({
      model: (r) => {
        const last = [...lastToolResults(r).values()];
        if (last.length) {
          results.push(...last);
          return { text: "Left it." };
        }
        return { toolCalls: [{ name: "fill_field", arguments: { text: "Jane" } }] };
      },
    });
    const sending = vm.send("Fill in my name");
    const card = await waitFor(() => vm.turns[0]!.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    expect([card.isReasonOpen, card.denyReason, card.declinedReasonText]).toEqual([false, "", ""]);
    card.toggleReason();
    expect(card.isReasonOpen).toBe(true);
    card.toggleReason(); // Esc in the box
    expect([card.isReasonOpen, card.state]).toEqual([false, "pending"]);
    card.toggleReason();
    const seen: string[] = [];
    card.subscribe(() => seen.push(card.denyReason));
    card.setDenyReason("  Wrong field.  ");
    expect(seen).toEqual(["  Wrong field.  "]);
    card.deny();
    await sending;
    expect(card.state).toBe("denied");
    expect(card.isReasonOpen).toBe(false); // closed once decided
    card.setDenyReason("Too late.");
    card.toggleReason();
    expect([card.denyReason, card.isReasonOpen]).toEqual(["  Wrong field.  ", false]);
    expect(card.declinedReasonText).toBe("Your reason: Wrong field.");
    expect(results.join("\n")).toContain("Their reason: Wrong field.");
    card.allow(); // a second answer changes nothing
    expect([card.state, card.declinedReasonText]).toEqual(["denied", "Your reason: Wrong field."]);

    const reopened = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await reopened.initialize();
    await reopened.openSession(vm.currentSessionId!);
    const [again] = reopened.turns.flatMap((t) => t.parts.filter((p): p is ApprovalPart => p instanceof ApprovalPart));
    expect([again!.state, again!.declinedReasonText]).toEqual(["denied", "Your reason: Wrong field."]);
  });

  it("denies with no reason when the box is empty or only spaces, and a declined card then shows none", async () => {
    const { vm, agent } = await chat({
      model: (r) => (lastToolResults(r).size ? { text: "Left it." } : { toolCalls: [{ name: "fill_field", arguments: { text: "Jane" } }] }),
    });
    const sending = vm.send("Fill in my name");
    const card = await waitFor(() => vm.turns[0]!.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));
    card.toggleReason();
    card.setDenyReason("   ");
    card.deny();
    await sending;
    expect([card.state, card.declinedReasonText]).toEqual(["denied", ""]);
    const reopened = new AgentChatViewModel(agent, new ApprovalBroker(), { ...testServices(), scheduler: immediateScheduler });
    await reopened.initialize();
    await reopened.openSession(vm.currentSessionId!);
    const [again] = reopened.turns.flatMap((t) => t.parts.filter((p): p is ApprovalPart => p instanceof ApprovalPart));
    expect([again!.state, again!.declinedReasonText]).toEqual(["denied", ""]);
  });

  it("has the reason texts in all five languages, the line carrying the person's words", () => {
    for (const [tag, s] of Object.entries(builtInStrings)) {
      for (const text of [s.sayWhy, s.denyReasonPlaceholder, s.denyReasonName]) expect(text.length, tag).toBeGreaterThan(2);
      expect(s.yourReason("§x§"), tag).toContain("§x§");
    }
    expect(builtInStrings["de"]!.sayWhy).not.toBe(englishStrings.sayWhy);
  });
});
