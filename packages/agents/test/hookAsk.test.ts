import { describe, expect, it } from "vitest";

import {
  ApprovalDecision,
  MemoryApprovalStore,
  defineTool,
  denyAllApprovals,
  toolHook,
  type AgentHooks,
  type ApprovalRequest,
  type GrantPlaceResolver,
  type ToolCallHookContext,
} from "@fadenstack/agents";
import { lastToolResults } from "@fadenstack/testing";

import { Card, Script, decisions, fixture, grantUsed } from "./grantHelpers.js";
import { PAGE_CONTRACT, setup } from "./helpers.js";

/**
 * A hook's ask is a rule of its own (0.3.1; the owner, 21 Nov 2026): in every tool mode the person is asked about this very call, the
 * card carries the hook's reason and offers allow once and deny only, and nothing standing answers it: not "for this chat", not
 * "always", not a grant for a time, a stretch of work or Bypass. Without an approval handler the call is declined. Also what a tool's
 * `describe` is promised. Port of the .NET `HookAskTests`; the .NET SDK also pins a delegation's forwarded approvals, which this SDK
 * does not have.
 */
const REASON = "The app wants to see this one.";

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
    expect(String(lastToolResults(s.gateway.modelCalls[1]!).values().next().value)).toBe("The user declined to run 'write_page'. Their reason: Not this one.");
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
