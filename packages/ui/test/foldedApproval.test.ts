import { describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool } from "@fadenstack/agents";
import {
  AgentChatViewModel,
  ApprovalBroker,
  ApprovalPart,
  MemoryClipboard,
  ToolCallPart,
  TurnViewModel,
  englishStrings,
  germanStrings,
  immediateScheduler,
  type ApprovalState,
  type PartContext,
} from "@fadenstack/ui";
import { FakeGateway, lastToolResults, type FakeModel } from "@fadenstack/testing";
import { testServices } from "./services.js";

// One item per tool call (0.3.7, as the .NET SDK): an answered approval card folds into its call's line. The card stays in the
// turn's parts for hosts that read it; the line says the answer and, opened, what the card said.

/** The value once `find` returns one (polled; the agent runs on its own). */
async function waitFor<T>(find: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    if (Date.now() > until) throw new Error("Timed out waiting.");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function chat(model: FakeModel) {
  const gateway = new FakeGateway({
    agents: [{
      slug: "page", name: "Page assistant",
      contract: [{ name: "add_comment", risk: "write" }, { name: "delete_page", risk: "destructive" }, { name: "read_page", risk: "read" }],
    }],
    model,
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder()
    .useClient(client)
    .useSessionStore(new MemorySessionStore())
    .useApprovals(approvals)
    .addTools(
      defineTool({ name: "add_comment", toolClass: "write", describe: () => "page 2 of Manual.pdf", run: () => "added" }),
      defineTool({ name: "delete_page", toolClass: "destructive", run: () => "deleted" }),
      defineTool({ name: "read_page", toolClass: "read", run: () => "page 1" }),
    )
    .build();
  const open = async () => {
    const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, clipboard: new MemoryClipboard() });
    await vm.initialize();
    return vm;
  };
  return { vm: await open(), open };
}

/** A model that asks for `name` once, then answers. */
const calls = (name: string, args: Record<string, unknown> = {}): FakeModel => (r) =>
  lastToolResults(r).size ? { text: "Done." } : { toolCalls: [{ name, arguments: args }] };

const pendingCard = (turn: () => TurnViewModel | undefined) =>
  waitFor(() => turn()?.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending));

const lineOf = (turn: TurnViewModel) => turn.parts.find((p): p is ToolCallPart => p instanceof ToolCallPart)!;
const cardOf = (turn: TurnViewModel) => turn.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart)!;

const context = (): PartContext => ({ strings: englishStrings, clipboard: new MemoryClipboard(), locale: "en-GB", previewLength: 200, now: () => new Date() });

const request = (callId: string) => ({
  callId, toolName: "add_comment", toolClass: "write" as const, source: "host", reason: "", arguments: {},
});

const started = (callId: string) => ({
  type: "tool_started" as const, turnId: "turn-1", callId, name: "add_comment", source: "host", toolClass: "write" as const, arguments: {},
});

/** A turn with one line of `add_comment` and its card in `state`. */
function answered(state: ApprovalState, texts = context()) {
  const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
  turn.toolStarted(started("call-1"));
  const card = new ApprovalPart(texts, request("call-1"), state);
  turn.addApprovalPart(card);
  return { turn, card, line: lineOf(turn) };
}

describe("an answered approval card folds into its tool's line", () => {
  it("stays a card while it waits, then folds, and the line says Allowed", async () => {
    const { vm } = await chat(calls("add_comment", { page: 2 }));
    const sending = vm.send("Comment page 2.");
    const card = await pendingCard(() => vm.turns[0]);
    const turn = vm.turns[0]!;
    const line = lineOf(turn);

    // Still a question: the card shows, the line says nothing of an answer.
    expect(line.approval).toBe(card);
    expect(card.isFolded).toBe(false);
    expect([line.decision, line.hasDecision, line.whyAsked, line.target]).toEqual(["", false, "", ""]);
    expect(line.accessibleName).toBe(line.title);
    const drawn = line.version;
    card.toggleReason();
    card.setDenyReason("Not this one.");
    expect(line.version).toBe(drawn); // typing a reason redraws the card only

    let folds = 0;
    const stop = card.subscribe(() => folds++);
    card.allow();
    await sending;
    stop();

    expect(turn.parts.map((p) => p.kind)).toEqual(["approval", "tool", "markdown"]); // the card stays in the parts
    expect(card.isFolded).toBe(true);
    expect(folds).toBeGreaterThan(0);
    expect(line.version).toBeGreaterThan(drawn);
    expect([line.decision, line.hasDecision, line.isDecisionRefused]).toEqual(["Allowed", true, false]);
    expect(line.accessibleName).toBe("Ran add_comment, Allowed");
    expect(line.whyAsked).toBe(card.reason);
    expect(line.whyAsked).not.toBe("");
    expect(line.target).toBe("page 2 of Manual.pdf");
    expect(line.declinedReasonText).toBe("");
    expect(line.hasDetails).toBe(true);
  });

  it("says Denied, with the reason the person gave", async () => {
    const { vm } = await chat(calls("delete_page", { page: 2 }));
    const sending = vm.send("Delete page 2.");
    const card = await pendingCard(() => vm.turns[0]);
    card.setDenyReason("It is the cover page.");
    card.deny();
    await sending;

    const line = lineOf(vm.turns[0]!);
    expect(card.isFolded).toBe(true);
    expect([line.decision, line.isDecisionRefused]).toEqual(["Denied", true]);
    expect(line.declinedReasonText).toBe("Your reason: It is the cover page.");
    expect(line.accessibleName).toBe("delete_page was not run, Denied");
  });

  it("says Stopped for a card stopped with its turn", async () => {
    const { vm } = await chat(calls("add_comment"));
    const sending = vm.send("Comment it.");
    const card = await pendingCard(() => vm.turns[0]);
    vm.stop();
    await sending;

    const line = lineOf(vm.turns[0]!);
    expect([card.state, card.isFolded]).toEqual(["expired", true]);
    expect([line.decision, line.isDecisionRefused, line.declinedReasonText]).toEqual(["Stopped", true, ""]);
  });

  it("folds the answered cards of a reopened chat", async () => {
    const { vm, open } = await chat((r) => {
      const asked = JSON.stringify(r).includes("Comment page 1.") ? "add_comment" : "delete_page";
      return lastToolResults(r).size ? { text: "Done." } : { toolCalls: [{ name: asked, arguments: { page: 1 } }] };
    });
    const first = vm.send("Delete page 1.");
    const denied = await pendingCard(() => vm.turns[0]);
    denied.setDenyReason("It is the cover page.");
    denied.deny();
    await first;
    const second = vm.send("Comment page 1.");
    (await pendingCard(() => vm.turns[1])).allowForSession();
    await second;

    const again = await open();
    await again.openSession(vm.currentSessionId!);
    const [one, two] = again.turns;
    expect(lineOf(one!).approval).toBe(cardOf(one!));
    expect(cardOf(one!).isFolded).toBe(true);
    expect([lineOf(one!).decision, lineOf(one!).isDecisionRefused, lineOf(one!).declinedReasonText])
      .toEqual(["Denied", true, "Your reason: It is the cover page."]);
    expect(cardOf(two!).isFolded).toBe(true);
    expect([lineOf(two!).decision, lineOf(two!).isDecisionRefused]).toEqual(["Allowed for this chat", false]);
  });

  it.each<[ApprovalState, string, boolean]>([
    ["approved", englishStrings.allowed, false],
    ["approved_by_grant", englishStrings.allowedByGrant, false],
    ["approved_for_session", englishStrings.allowedForChat, false],
    ["approved_always", englishStrings.allowedAlways, false],
    ["denied", englishStrings.denied, true],
    ["expired", englishStrings.noAnswer, true],
  ])("says the card's own words for %s", (state, words, refused) => {
    const { turn, card, line } = answered(state);
    expect(card.isFolded).toBe(true);
    expect(words).not.toBe("");
    expect([line.decision, line.decision === card.stateText, line.isDecisionRefused]).toEqual([words, true, refused]);
    expect(turn.parts).toContain(card);
  });

  it("says the minutes the server confirmed, and waits while it confirms", () => {
    const { card, line } = answered("confirming");
    expect([card.isFolded, line.decision, line.hasDetails]).toEqual([false, "", false]);
    card.confirmTime(15);
    expect([card.isFolded, line.decision, line.isDecisionRefused]).toEqual([true, englishStrings.allowedForTime(15), false]);
  });

  it("keeps a card with no line as a card", () => {
    const texts = context();
    const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
    const card = new ApprovalPart(texts, request("call-1"), "approved");
    turn.addApprovalPart(card);
    expect(card.isFolded).toBe(false);
    turn.toolStarted(started("call-2")); // another call's line does not take it
    expect([card.isFolded, lineOf(turn).approval]).toEqual([false, undefined]);
  });

  it("lets a line that comes after its card take it", () => {
    const texts = context();
    const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
    const card = new ApprovalPart(texts, request("call-1"), "approved");
    turn.addApprovalPart(card);
    turn.toolCompleted({ type: "tool_completed", turnId: "turn-1", callId: "call-1", name: "add_comment", source: "host", outcome: "ok", result: "added", durationMs: 1000 });

    expect(lineOf(turn).approval).toBe(card);
    expect([card.isFolded, lineOf(turn).decision]).toEqual([true, "Allowed"]);
  });

  it.each(["denied", "expired"] as const)("lets no line take a card that was not allowed (%s), so a later call under its id shows no answer", (state) => {
    const texts = context();
    const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
    const declined = new ApprovalPart(texts, request("call-1"), state); // a declined server call has no line of its own
    turn.addApprovalPart(declined);
    turn.toolStarted(started("call-1")); // a later round's call under the same id, run with no card ("Allow for this chat")

    expect([lineOf(turn).approval, lineOf(turn).hasDecision, declined.isFolded]).toEqual([undefined, false, false]);
  });

  // A server tool the gateway holds, asked for under one call id in two rounds of a turn.
  const searchesTwice: FakeModel = (r) => {
    const gatewayTool = { callId: "call_0", name: "web_search", approval: { message: "Searching needs your OK.", toolClass: "read" } };
    return lastToolResults(r).size ? { gatewayTool, text: "Done." } : { gatewayTool, toolCalls: [{ name: "read_page", arguments: {} }] };
  };

  it.each([
    ["allowed", "declined", true, false],
    ["declined", "allowed", false, true],
    ["allowed", "allowed", true, true],
  ])("keeps each answer with its own call under a repeated id: %s, then %s, live and reopened", async (_a, _b, first, second) => {
    const { vm, open } = await chat(searchesTwice);
    const searchLines = (turn: TurnViewModel) => turn.parts.filter((p): p is ToolCallPart => p instanceof ToolCallPart && p.name === "web_search");
    const answers = (turn: TurnViewModel) => turn.parts.filter((p): p is ApprovalPart => p instanceof ApprovalPart)
      .map((c) => [c.stateText, c.isFolded]);
    const answer = (card: ApprovalPart, allow: boolean) => (allow ? card.allow() : card.deny());
    const expected = [first, second].map((allowed) => [allowed ? "Allowed" : "Denied", allowed]);

    const sending = vm.send("Search twice.");
    const one = await pendingCard(() => vm.turns[0]);
    answer(one, first);
    const two = await pendingCard(() => vm.turns[0]);
    const turn = vm.turns[0]!;
    // While the second call waits it has a card of its own, and the first call's line stays as it was.
    expect([two.isFolded, searchLines(turn).map((l) => [l.state, l.decision])]).toEqual([false, first ? [["succeeded", "Allowed"]] : []]);
    answer(two, second);
    await sending;

    const again = await open();
    await again.openSession(vm.currentSessionId!);
    const allowedLines = [first, second].filter(Boolean).map(() => ["succeeded", "Allowed"]);
    for (const shown of [turn, again.turns[0]!]) {
      expect(answers(shown)).toEqual(expected); // a declined call keeps its card, for it has no line
      expect(searchLines(shown).map((l) => [l.state, l.decision])).toEqual(allowedLines);
    }
  });

  it("gives each call its own card where the line comes before the card", () => {
    const { turn, card, line } = answered("approved");
    turn.toolCompleted({ type: "tool_completed", turnId: "turn-1", callId: "call-1", name: "add_comment", source: "host", outcome: "ok", result: "added", durationMs: 1 });
    turn.toolStarted(started("call-1"));
    const later = new ApprovalPart(context(), request("call-1"), "denied");
    turn.addApprovalPart(later);

    const [, second] = turn.parts.filter((p): p is ToolCallPart => p instanceof ToolCallPart);
    expect([line.approval, line.decision, card.isFolded]).toEqual([card, "Allowed", true]);
    expect([second!.approval, second!.decision, later.isFolded]).toEqual([later, "Denied", true]);
  });

  it("takes the allowed card when a line finds more than one without a line, and shows a card its line gave up", () => {
    const texts = context();
    const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
    const allowed = new ApprovalPart(texts, request("call-1"), "approved");
    const declined = new ApprovalPart(texts, request("call-1"), "denied");
    turn.addApprovalPart(allowed);
    turn.addApprovalPart(declined);
    turn.toolStarted(started("call-1"));
    const line = lineOf(turn);
    expect([line.approval, allowed.isFolded, declined.isFolded]).toEqual([allowed, true, false]);

    let redrawn = 0;
    const stop = allowed.subscribe(() => redrawn++);
    line.setApproval(declined);
    declined.setTool(line);
    stop();
    expect([allowed.isFolded, declined.isFolded, redrawn]).toEqual([false, true, 1]);
  });

  // A server tool's line has no arguments of its own, and its class is not on it: what the card showed comes with it.
  const deletesOnServer = (argumentsEvent: Record<string, unknown>): FakeModel => () => ({
    gatewayTool: { name: "wiki_delete", approval: { message: "Deleting needs your OK.", toolClass: "destructive", argumentsEvent } },
    text: "Done.",
  });

  it.each([
    ["whole", { arguments: '{"page":7}' }, "page: 7", ""],
    ["shortened", { arguments: '{"page":7', argumentsTruncated: true }, '{"page":7', englishStrings.approvalArgumentsShortened],
  ])("keeps a server tool's approved arguments (%s) and its danger badge on the opened line", async (_kind, sent, shown, note) => {
    const { vm, open } = await chat(deletesOnServer(sent));
    const sending = vm.send("Delete page 7.");
    const card = await pendingCard(() => vm.turns[0]);
    const line = () => lineOf(vm.turns[0]!);
    card.allow();
    await sending;

    expect([line().hasDetails, line().argumentsText, line().argumentsNote]).toEqual([true, "", ""]); // formatted once opened
    line().toggle();
    expect(card.argumentsText).toBe(shown);
    expect([line().argumentsText, line().argumentsNote, line().dangerLabel, line().sourceLine]).toEqual([shown, note, englishStrings.serverTool, ""]);

    const again = await open(); // the transcript keeps the class, not the arguments, as for the card
    await again.openSession(vm.currentSessionId!);
    expect([lineOf(again.turns[0]!).dangerLabel, lineOf(again.turns[0]!).decision]).toEqual([englishStrings.serverTool, "Allowed"]);
  });

  it("keeps the badge and the origin of an MCP tool's card on the opened line, once answered", () => {
    const texts = context();
    const turn = new TurnViewModel(texts, undefined, "Go.", new Date());
    turn.toolStarted({ ...started("call-1"), source: "mcp", toolClass: "unknown" });
    const card = new ApprovalPart(texts, { ...request("call-1"), source: "mcp", server: "Files", toolClass: "unknown" }, "pending");
    turn.addApprovalPart(card);
    const line = lineOf(turn);
    expect([line.dangerLabel, line.sourceLine, line.hasDetails]).toEqual(["", "", false]); // the card still shows them itself
    card.setState("approved");
    expect([line.dangerLabel, line.sourceLine, line.hasDetails])
      .toEqual([englishStrings.approvalClass.unknown, "From Files, an MCP server on this computer", true]);
  });

  it("puts no danger badge on the line for a card that showed none", () => {
    const { line } = answered("approved");
    expect([line.dangerLabel, line.sourceLine]).toEqual(["", ""]);
  });

  it("says the answer in the next language too", () => {
    const texts = context();
    const { turn, line } = answered("approved", texts);
    const drawn = line.version;
    texts.strings = germanStrings;
    turn.retext();
    expect(line.decision).toBe(germanStrings.allowed);
    expect(line.accessibleName.endsWith(`, ${germanStrings.allowed}`)).toBe(true);
    expect(line.version).toBeGreaterThan(drawn);
  });
});
