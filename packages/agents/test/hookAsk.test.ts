import { describe, expect, it } from "vitest";

import {
  ApprovalDecision,
  MemoryApprovalStore,
  StageOrder,
  argumentsSha256,
  defineTool,
  denyAllApprovals,
  toolHook,
  type AgentHooks,
  type ApprovalRequest,
  type GrantPlaceResolver,
  type ToolApprovalHookContext,
  type ToolApprovalHookResult,
  type ToolCallHookContext,
} from "@fadenstack/agents";
import type { FadenstackLogger, LogEvent } from "@fadenstack/client";
import { lastToolResults } from "@fadenstack/testing";

import { Card, Script, decisions, fixture, grantUsed } from "./grantHelpers.js";
import { PAGE_CONTRACT, setup, until } from "./helpers.js";

/**
 * A hook's ask is a rule of its own (0.3.1; the owner, 20 Nov 2026): in every tool mode the person is asked about this very call, the
 * card carries the hook's reason and offers allow once and deny only, and nothing standing answers it: not "for this chat", not
 * "always", not a grant for a time, a stretch of work or Bypass. Without an approval handler the call is declined. The hooks learn
 * which call a card is for and how it was decided (`approvalRequested`, `approvalDecided`), and what a tool's `describe` is promised.
 * Port of the .NET `HookAskTests`; the .NET SDK also pins a delegation's forwarded approvals, which this SDK does not have.
 */
const REASON = "The app wants to see this one.";
const SENTINEL = "SENTINEL-HOOK-42";

/** Asks about the calls of `tool` (those `which` picks) and goes on for the rest; keeps what it saw. */
function asking(tool: string, which: (args: Readonly<Record<string, unknown>>) => boolean = () => true) {
  const seen: ToolCallHookContext[] = [];
  const hooks: AgentHooks = {
    beforeToolCall: (c) => {
      seen.push(c);
      return c.toolName === tool && which(c.arguments) ? toolHook.ask(REASON) : undefined;
    },
  };
  return { hooks, seen };
}

/** The card a hook's ask shows: for this call, with the hook's reason, allow once or deny only. */
function onceOnly(card: ApprovalRequest | undefined, callId: string): void {
  expect(card).toMatchObject({ callId, reason: REASON, requiredByRule: true, canAllowForSession: false, canAllowAlways: false });
  expect(card!.grantDurations).toBeUndefined();
}

const scopes = (session: Parameters<typeof decisions>[0]) => decisions(session).map((d) => [d["scope"], d["asked"]]);

const resolve: GrantPlaceResolver = async (place) => place;

describe("a hook's ask always asks", () => {
  it("in ask mode, even after the person allowed the tool for this chat", async () => {
    const script = new Script();
    const hook = asking("write_page", (a) => a["page"] === 9);
    const s = await setup({ model: script.model }, () => ApprovalDecision.approveForSession(), (b) => b.addHooks(hook.hooks));
    const session = await s.agent.startSession("ask");
    script.calls({ id: "call-1", name: "write_page", arguments: { page: 8, text: "a" } }).says("Written.")
      .calls({ id: "call-2", name: "write_page", arguments: { page: 9, text: "b" } }).says("Written.");

    await session.send("Write page 8."); // the policy asks; the person allows write_page for this chat
    await session.send("Write page 9."); // the hook asks: "for this chat" does not answer it

    expect(hook.seen.map((c) => c.decision)).toEqual(["asks", "asks"]);
    expect(s.asked).toHaveLength(2);
    onceOnly(s.asked[1], "call-2");
    expect([s.pages.pages.get(8), s.pages.pages.get(9)]).toEqual(["a", "b"]);
    expect(scopes(session)).toEqual([["chat", true], ["once", true]]);
  });

  it("in ask mode, over an 'always' the person kept, and the answer is not kept", async () => {
    const approvals = new MemoryApprovalStore();
    await approvals.add("docs", { tool: "write_page", toolClass: "write", approvedAt: new Date().toISOString(), source: "host" });
    const script = new Script();
    const s = await setup({ model: script.model }, () => ApprovalDecision.approveAlways(),
      (b) => b.useApprovalStore(approvals).addHooks(asking("write_page").hooks));
    const session = await s.agent.startSession("ask");
    script.calls({ id: "call-1", name: "write_page", arguments: { page: 8, text: "a" } }).says("Written.");

    await session.send("Write page 8.");

    expect(s.asked).toHaveLength(1);
    onceOnly(s.asked[0], "call-1");
    expect(s.pages.pages.get(8)).toBe("a");
    expect(scopes(session)).toEqual([["once", true]]);
  });

  it("inside a stretch of work that covers the call", async () => {
    const contract = [{ name: "write_page", risk: "write" as const, target_type: "document", target_argument: "/text" }, { name: "read_page", risk: "read" as const }];
    const s = await fixture({ contract, card: new Card(true, true), configure: (b) => b.useGrantPlaceResolver(resolve).addHooks(asking("write_page").hooks) });
    const id = s.grants.hold("work", { classes: ["write"], targets: [{ type: "document", identifiers: ["Fine."] }] });
    s.script.covered("call-1", "write_page", { page: 8, text: "Fine." }, id).says("Done.");
    const session = await s.agent.startSession("ask");

    await session.send("Comment.");

    expect(s.card.asked).toHaveLength(1);
    onceOnly(s.card.asked[0], "call-1");
    expect(s.pages.pages.get(8)).toBe("Fine.");
    expect(scopes(session)).toEqual([["once", true]]); // the person's yes, not the grant's
  });

  it("inside the conversation's Bypass grant that covers the call", async () => {
    const hook = asking("delete_page");
    const s = await fixture({ configure: (b) => b.addHooks(hook.hooks) }); // the card says no
    const session = await s.agent.startSession("ask");
    expect(await session.startBypass()).not.toBeNull();
    s.script.reply({ events: [grantUsed("call-1", "delete_page", session.bypass!.id)],
      toolCalls: [{ id: "call-1", name: "delete_page", arguments: { page: 7 } }] }).says("Not deleted.");

    await session.send("Delete page 7.");

    expect(hook.seen.map((c) => c.decision)).toEqual(["asks"]); // destructive: the policy asks, and the grant would answer
    expect(s.card.asked).toHaveLength(1);
    onceOnly(s.card.asked[0], "call-1");
    expect(s.pages.deleted).toEqual([]); // the person said no
    expect(s.gateway.modelCalls.map((c) => c.toolMode)).toEqual(["bypass", "bypass"]);
  });

  it("in auto mode, for a call the policy would run unasked, as before", async () => {
    const script = new Script();
    const hook = asking("write_page");
    const s = await setup({ model: script.model }, () => ApprovalDecision.approveForSession(), (b) => b.addHooks(hook.hooks));
    const session = await s.agent.startSession("auto");
    script.calls({ id: "call-1", name: "write_page", arguments: { page: 8, text: "a" } }).says("Written.");

    await session.send("Write page 8.");

    expect(hook.seen.map((c) => c.decision)).toEqual(["runs"]);
    expect(s.asked).toHaveLength(1);
    onceOnly(s.asked[0], "call-1");
    expect(s.pages.pages.get(8)).toBe("a");
    expect(scopes(session)).toEqual([["once", true]]); // "for this chat" was not offered, so not kept
  });

  it.each(["ask", "auto"] as const)("without an approval handler (%s), declines the call even where an 'always' would have answered", async (mode) => {
    const approvals = new MemoryApprovalStore();
    await approvals.add("docs", { tool: "write_page", toolClass: "write", approvedAt: new Date().toISOString(), source: "host" });
    const script = new Script();
    const s = await setup({ model: script.model }, undefined,
      (b) => b.useApprovalStore(approvals).useApprovals(denyAllApprovals).addHooks(asking("write_page").hooks)); // headless
    const session = await s.agent.startSession(mode);
    script.calls({ id: "call-1", name: "write_page", arguments: { page: 8, text: "a" } }).says("Not written.");

    const result = await session.send("Write page 8.");

    expect(result.outcome).toBe("tool_denied");
    expect(s.pages.pages.get(8)).toBe("Figure F2");
    expect(decisions(session)).toMatchObject([{ approved: false, asked: true }]);
  });

  it("means the tool never runs after a no on its card, and the model hears it", async () => {
    const script = new Script();
    const s = await setup({ model: script.model }, () => ApprovalDecision.deny("Not this one."), (b) => b.addHooks(asking("write_page").hooks));
    const session = await s.agent.startSession("ask");
    script.calls({ id: "call-1", name: "write_page", arguments: { page: 8, text: "a" } }).says("Not written.");

    const result = await session.send("Write page 8.");

    expect(s.asked).toHaveLength(1);
    onceOnly(s.asked[0], "call-1");
    expect(result.outcome).toBe("tool_denied");
    expect(s.pages.pages.get(8)).toBe("Figure F2");
    expect(String(lastToolResults(s.gateway.modelCalls[1]!).values().next().value)).toBe("The person declined this call of 'write_page' and it was not run. Do not retry this call unless the person asks for it. Their reason: Not this one.");
  });
});

/** A hook that notes each point of a call (`before`, `requested`, `decided`, `after`) in `order`, and asks as `ask` says. */
function watcher(order: string[], ask: (c: ToolCallHookContext) => boolean = () => false) {
  const requested: ToolApprovalHookContext[] = [];
  const decided: ToolApprovalHookResult[] = [];
  const hooks: AgentHooks = {
    beforeToolCall: (c) => {
      order.push(`before ${c.callId}`);
      return ask(c) ? toolHook.ask(REASON) : undefined;
    },
    approvalRequested: (c) => {
      order.push(`requested ${c.callId}`);
      requested.push(c);
    },
    approvalDecided: (r) => {
      order.push(`decided ${r.callId} ${r.outcome}`);
      decided.push(r);
    },
    afterToolCall: (r) => { order.push(`after ${r.callId} ${r.outcome}`); },
  };
  return { hooks, requested, decided };
}

/** A write tool that notes the session it ran in, and says what a call acts on. */
function noteTool(order: string[], ran: string[] = []) {
  return defineTool<{ text: string }>({
    name: "note",
    toolClass: "write",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    describe: ({ text }) => {
      order.push("describe");
      return `note "${text}"`;
    },
    run: ({ text }, context) => {
      order.push("run");
      ran.push(context.sessionId);
      return `noted ${text}`;
    },
  });
}

const NOTE_AGENT = { agents: [{ slug: "docs", contract: [...PAGE_CONTRACT, { name: "note", risk: "write" as const }] }] };

describe("the approval callbacks", () => {
  it("come in order with the call's ids: before, describe, requested, the card, decided, the tool, after", async () => {
    const order: string[] = [];
    const w = watcher(order, (c) => c.callId === "call-1");
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, (r) => {
      order.push(`card ${r.callId}`);
      return r.callId === "call-3" ? ApprovalDecision.deny() : ApprovalDecision.approveForSession();
    }, (b) => b.addTools(noteTool(order)).addHooks(w.hooks));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } }).says("Noted.") // auto: the hook asks
      .calls({ id: "call-2", name: "note", arguments: { text: "b" } }).says("Noted.") // auto: runs unasked, no card
      .calls({ id: "call-3", name: "note", arguments: { text: "c" } }).says("Not noted."); // ask: the policy asks, the person says no
    const auto = await s.agent.startSession("auto");
    const first = await auto.send("Note a.");
    await auto.send("Note b.");
    const ask = await s.agent.startSession("ask");
    const third = await ask.send("Note c.");

    expect(order).toEqual([
      "before call-1", "describe", "requested call-1", "card call-1", "decided call-1 allowed", "run", "after call-1 ok",
      "before call-2", "run", "after call-2 ok",
      "before call-3", "describe", "requested call-3", "card call-3", "decided call-3 denied", "after call-3 denied",
    ]);
    expect(w.requested[0]).toEqual({ agentName: "docs", sessionId: auto.id, turnId: first.turnId, toolName: "note", source: "host",
      server: undefined, toolClass: "write", callId: "call-1", argumentsSha256: await argumentsSha256(JSON.stringify({ text: "a" })),
      askedByHook: true });
    expect(w.decided[0]).toEqual({ ...w.requested[0], outcome: "allowed", scope: "once" }); // a hook's ask: once only
    expect(w.requested[1]).toMatchObject({ sessionId: ask.id, turnId: third.turnId, callId: "call-3", askedByHook: false });
    expect(w.decided[1]).toMatchObject({ sessionId: ask.id, callId: "call-3", outcome: "denied", scope: undefined });
    expect([...w.requested, ...w.decided].every((x) => Object.isFrozen(x))).toBe(true);
  });

  it("tell a call allowed for this chat by the policy's card its scope, and say nothing of a call that a standing approval answers", async () => {
    const order: string[] = [];
    const w = watcher(order);
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, () => ApprovalDecision.approveForSession(),
      (b) => b.addTools(noteTool(order)).addHooks(w.hooks));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } }).says("Noted.")
      .calls({ id: "call-2", name: "note", arguments: { text: "b" } }).says("Noted.");
    const session = await s.agent.startSession("ask");

    await session.send("Note a.");
    await session.send("Note b."); // answered by "for this chat": no card

    expect(w.decided.map((d) => [d.callId, d.outcome, d.scope, d.askedByHook])).toEqual([["call-1", "allowed", "chat", false]]);
    expect(order.filter((o) => o.startsWith("requested"))).toEqual(["requested call-1"]);
  });

  it("give two sessions with identical arguments and call ids their own callbacks, each with its own answer", async () => {
    const order: string[] = [];
    const ran: string[] = [];
    const w = watcher(order, () => true);
    const waiting = new Map<string, (decision: ReturnType<typeof ApprovalDecision.approve>) => void>();
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, (r) => new Promise((resolve) => { waiting.set(r.sessionId!, resolve); }),
      (b) => b.addTools(noteTool(order, ran)).addHooks(w.hooks));
    const same = { id: "call-1", name: "note", arguments: { text: "same" } };
    script.calls(same).calls(same).says("Not noted.").says("Noted.");
    const a = await s.agent.startSession("auto");
    const b = await s.agent.startSession("auto");

    const turnA = a.send("Note it.");
    await until(() => waiting.has(a.id));
    const turnB = b.send("Note it.");
    await until(() => waiting.has(b.id)); // two cards for the identical call are open at once
    waiting.get(b.id)!(ApprovalDecision.deny());
    await turnB;
    waiting.get(a.id)!(ApprovalDecision.approve());
    await turnA;

    expect(w.requested.map((c) => [c.sessionId, c.callId])).toEqual([[a.id, "call-1"], [b.id, "call-1"]]);
    expect(w.decided.map((d) => [d.sessionId, d.callId, d.outcome])).toEqual([[b.id, "call-1", "denied"], [a.id, "call-1", "allowed"]]);
    expect(ran).toEqual([a.id]); // only the call the person allowed ran, in its own session
  });

  it("tell a card the turn's stop ended 'cancelled' before the after-hook, and the tool does not run", async () => {
    const order: string[] = [];
    const w = watcher(order, () => true);
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, (_r) => new Promise<never>(() => { /* the person never answers */ }),
      (b) => b.addTools(noteTool(order)).addHooks(w.hooks));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } });
    const session = await s.agent.startSession("auto");

    const turn = session.send("Note a.").catch((error: unknown) => error);
    await until(() => w.requested.length === 1);
    expect(session.stop()).toBe(true);
    await turn;

    expect(order).toEqual(["before call-1", "describe", "requested call-1", "decided call-1 cancelled", "after call-1 cancelled"]);
  });

  it("never let a call through or break the run when they throw: logged without the message, and the person's answer stands", async () => {
    const events: LogEvent[] = [];
    const logger: FadenstackLogger = { log: (e) => { events.push(e); } };
    class Throwing implements AgentHooks {
      beforeToolCall() { return toolHook.ask(REASON); }
      approvalRequested(): never { throw new RangeError(`requested ${SENTINEL}`); }
      approvalDecided(): Promise<void> { return Promise.reject(new TypeError(`decided ${SENTINEL}`)); }
    }
    const order: string[] = [];
    const later = watcher(order);
    for (const answer of [ApprovalDecision.deny(), ApprovalDecision.approve()]) {
      order.length = 0;
      events.length = 0;
      const ran: string[] = [];
      const script = new Script();
      const s = await setup({ model: script.model, ...NOTE_AGENT }, () => answer,
        (b) => b.useLogging(logger).addTools(noteTool(order, ran)).addHooks(new Throwing(), -1).addHooks(later.hooks, 0));
      script.calls({ id: "call-1", name: "note", arguments: { text: "a" } }).says("Done.");
      const session = await s.agent.startSession("auto");

      const result = await session.send("Note a.");

      expect(result.outcome).toBe(answer.approved ? "completed" : "tool_denied");
      expect(ran).toEqual(answer.approved ? [session.id] : []);
      expect(order).toContain("requested call-1"); // the hook after the throwing one is still told
      expect(order).toContain(`decided call-1 ${answer.approved ? "allowed" : "denied"}`);
      const failures = events.filter((e) => e.eventId === 2060);
      expect(failures.map((f) => [f.message.includes("Throwing"), f.message.includes(f === failures[0] ? "RangeError" : "TypeError")]))
        .toEqual([[true, true], [true, true]]);
      expect(JSON.stringify(events)).not.toContain(SENTINEL);
    }
  });

  it("tell only the hooks the card reached how it ended when the turn is stopped while they are told of it", async () => {
    // 0.3.1-rc.2 told every hook how the card ended, so the hook after the slow one heard of a decision for a card it never heard of.
    const order: string[] = [];
    const slowDecided: string[] = [];
    let slowTold = false;
    const slow: AgentHooks = {
      beforeToolCall: () => toolHook.ask(REASON),
      approvalRequested: (_c, signal) => new Promise<void>((_resolve, reject) => {
        slowTold = true;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
      approvalDecided: (r) => { slowDecided.push(r.outcome); },
    };
    const later = watcher(order);
    let asked = 0;
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, () => { asked++; return ApprovalDecision.approve(); },
      (b) => b.addTools(noteTool(order)).addHooks(slow, -1).addHooks(later.hooks, 0));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } });
    const session = await s.agent.startSession("auto");

    const turn = session.send("Note a.").catch((error: unknown) => error);
    await until(() => slowTold);
    expect(session.stop()).toBe(true);
    await turn;

    expect(slowDecided).toEqual(["cancelled"]); // the card reached it, so it is told how it ended
    expect(later.requested).toEqual([]);
    expect(later.decided).toEqual([]); // the card never reached it, so it is not told how it ended
    expect(asked).toBe(0); // the person was not asked
    expect(order).not.toContain("run");
  });

  it("give a hook the arguments' hash at every point, the same as the card's and the record's", async () => {
    // The lanes session's hardening point (20 Nov): a hash, not the arguments, so a hook can tie what it looked at to the card and the record.
    const before: string[] = [], requested: string[] = [], decided: string[] = [];
    const hooks: AgentHooks = {
      beforeToolCall: (c) => { before.push(c.argumentsSha256); return toolHook.ask(REASON); },
      approvalRequested: (c) => { requested.push(c.argumentsSha256); },
      approvalDecided: (r) => { decided.push(r.argumentsSha256); },
    };
    const cards: ApprovalRequest[] = [];
    const runs: (string | undefined)[] = [];
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, (r) => { cards.push(r); return ApprovalDecision.approve(); },
      (b) => b.addTools(noteTool([])).addHooks(hooks).addToolStage(StageOrder.custom, {
        invoke: (invocation, next) => {
          // A stage keeps the run's hash, then changes the arguments, which must not change the hash (sdk 0.3.1-rc.4: the lanes' call_changed check).
          runs.push(invocation.argumentsSha256);
          invocation.arguments = { ...invocation.arguments, text: "changed by a stage" };
          expect(invocation.argumentsSha256).toBe(runs[runs.length - 1]);
          return next(invocation);
        },
      }));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } }).says("Noted.")
      .calls({ id: "call-2", name: "note", arguments: { text: "b" } }).says("Noted.");
    const session = await s.agent.startSession("auto");

    await session.send("Note a.");
    await session.send("Note b.");

    expect(before).toEqual([await argumentsSha256(JSON.stringify({ text: "a" })), await argumentsSha256(JSON.stringify({ text: "b" }))]);
    expect(before.every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    expect(requested).toEqual(before);
    expect(decided).toEqual(before);
    expect(cards.map((c) => c.argumentsSha256)).toEqual(before);
    expect(runs).toEqual(before); // and the run itself
    expect(before[0]).not.toBe(before[1]);
  });

  it("end a card 'cancelled' when the approval handler fails, and the tool does not run", async () => {
    const order: string[] = [];
    const w = watcher(order, () => true);
    const script = new Script();
    const s = await setup({ model: script.model, ...NOTE_AGENT }, () => { throw new RangeError("The card could not be shown."); },
      (b) => b.addTools(noteTool(order)).addHooks(w.hooks));
    script.calls({ id: "call-1", name: "note", arguments: { text: "a" } }).says("Noted.");
    const session = await s.agent.startSession("auto");

    const thrown = await session.send("Note a.").then(() => undefined, (error: unknown) => error);

    expect(thrown).toBeInstanceOf(RangeError); // the handler's failure is the app's to see
    expect(w.requested.map((c) => c.callId)).toEqual(["call-1"]);
    expect(w.decided.map((d) => [d.callId, d.outcome])).toEqual([["call-1", "cancelled"]]);
    expect(order).not.toContain("run");
  });
});

describe("a tool's describe", () => {
  /**
   * Its documented promise: called only when the user is asked (the SDK hands the call to the approval handler), once per card, before
   * the card; never for a call that runs unasked, one that "for this chat" answers, or one a hook denies. A later change that calls it
   * anywhere else (an activity line, the transcript, an audit entry) fails here.
   */
  it("is called only when the user is asked, once per card, before the card", async () => {
    const order: string[] = [];
    const fill = defineTool<{ q: string }>({
      name: "fill_field",
      toolClass: "write",
      parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      describe: ({ q }) => {
        order.push(`describe ${q}`);
        return `field ${q}`;
      },
      run: ({ q }) => {
        order.push(`run ${q}`);
        return "filled";
      },
    });
    const hooks: AgentHooks = {
      beforeToolCall: (c) => {
        const q = String(c.arguments["q"]);
        order.push(`look ${q}`);
        return q === "y" ? toolHook.ask(REASON) : q === "x" ? toolHook.deny("not x") : undefined;
      },
    };
    const script = new Script();
    const s = await setup({ model: script.model, agents: [{ slug: "docs", contract: [...PAGE_CONTRACT, { name: "fill_field", risk: "write" }] }] },
      (r) => {
        order.push(`card ${String(r.arguments["q"])}`);
        return ApprovalDecision.approveForSession();
      },
      (b) => b.addTools(fill).addHooks(hooks));
    const call = (id: string, q: string) => script.calls({ id, name: "fill_field", arguments: { q } }).says("Done.");
    call("call-1", "a"); // auto: runs unasked
    call("call-2", "y"); // auto: a hook asks
    call("call-3", "b"); // ask: the policy asks; "for this chat"
    call("call-4", "c"); // ask: answered by "for this chat"
    call("call-5", "x"); // a hook denies

    const auto = await s.agent.startSession("auto");
    await auto.send("Fill a.");
    await auto.send("Fill y.");
    const ask = await s.agent.startSession("ask");
    await ask.send("Fill b.");
    await ask.send("Fill c.");
    await ask.send("Fill x.");

    expect(order).toEqual([
      "look a", "run a",
      "look y", "describe y", "card y", "run y",
      "look b", "describe b", "card b", "run b",
      "look c", "run c",
      "look x",
    ]);
    expect(s.asked.map((r) => r.target)).toEqual(["field y", "field b"]);
  });
});
