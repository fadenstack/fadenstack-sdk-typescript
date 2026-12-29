import { describe, expect, it } from "vitest";

import { EntryTypes, TurnStatus, defineTool, type AgentResult, type ChatSession } from "@fadenstack/agents";
import type { FakeModel, FakeReply } from "@fadenstack/testing";

import { setup } from "./helpers.js";

// Steering (sdk 0.3.7, after VS Code Copilot's "Steer with message"): the person's new message during a turn ends it after its current
// step, and the message follows as the next turn with the step's calls and results in the history. .NET: SteeringTests.

const reads = (sheet: number): FakeReply => ({ toolCalls: [{ name: "read_sheet", arguments: { sheet }, id: `call-${sheet}` }] });
const says = (text: string): FakeReply => ({ text });

/** The model answers with these, one per request; the last one again after that. */
function script(...replies: FakeReply[]): FakeModel {
  let at = 0;
  return () => replies[Math.min(at++, replies.length - 1)]!;
}

/** A read tool that lets a test act while it runs, as the person typing during the call. */
function sheets() {
  const state = { ran: [] as number[], whileRunning: undefined as (() => void) | undefined };
  const tool = defineTool<{ sheet: number }>({
    name: "read_sheet",
    description: "Reads a sheet of the workbook.",
    toolClass: "read",
    parameters: { type: "object", properties: { sheet: { type: "integer" } }, required: ["sheet"] },
    run: ({ sheet }) => {
      state.ran.push(sheet);
      state.whileRunning?.();
      return `Sheet ${sheet} has 12 rows.`;
    },
  });
  return { state, tool };
}

async function chat(model: FakeModel, options: { maxRounds?: number; onModelCall?: () => void } = {}) {
  const sheet = sheets();
  const s = await setup({ model, agents: [{ slug: "docs", contract: [{ name: "read_sheet", risk: "read" }] }] }, undefined, (b) => {
    b.addTools(sheet.tool);
    if (options.maxRounds !== undefined) b.useMaxRounds(options.maxRounds);
    if (options.onModelCall) b.addHooks({ beforeModelCall: options.onModelCall });
    return b;
  });
  const session = await s.agent.startSession();
  return { ...s, session, sheet: sheet.state };
}

const lastEnd = (session: ChatSession) => session.transcript.filter((e) => e.type === EntryTypes.turnEnd).at(-1)!;
const roles = (messages: readonly { role: string }[]) => messages.filter((m) => m.role !== "system").map((m) => m.role);

describe("steering", () => {
  it("ends the turn after its calls; the new message follows with them in the history", async () => {
    const s = await chat(script(reads(1), says("Sheet 3 then.")));
    s.sheet.whileRunning = () => expect(s.session.requestYield()).toBe(true);

    const first = await s.session.send("Sum up every sheet.");

    expect(first).toMatchObject({ yielded: true, outcome: "completed" });
    expect(s.sheet.ran).toEqual([1]); // the call the model made ran to its end
    expect(s.gateway.modelCalls).toHaveLength(1); // and the model was not asked again
    expect(lastEnd(s.session).status).toBe(TurnStatus.ok);

    const second = await s.session.send("Only sheet 3, please.");

    expect(second.yielded).toBeUndefined();
    expect(second.text).toBe("Sheet 3 then.");
    const sent = s.gateway.modelCalls[1]!.messages;
    expect(roles(sent)).toEqual(["user", "assistant", "tool", "user"]);
    expect(sent.at(-2)).toMatchObject({ tool_call_id: "call-1", content: "Sheet 1 has 12 rows." });
    expect(sent.at(-1)!.content).toBe("Only sheet 3, please.");
  });

  it("lets the turn end as it would when the answer is already final", async () => {
    const s = await chat(script(says("All sheets have 12 rows.")));
    let result: AgentResult | undefined;

    for await (const event of s.session.stream("Sum up every sheet.")) {
      if (event.type === "turn_started") expect(s.session.requestYield()).toBe(true);
      if (event.type === "turn_completed") result = event.result;
    }

    expect(result!.yielded).toBeUndefined();
    expect(result!.text).toBe("All sheets have 12 rows.");
  });

  it("is refused without a running turn, and an earlier one does not cut the next turn short", async () => {
    const s = await chat(script(reads(1), reads(2), says("Both sheets have 12 rows.")));
    s.sheet.whileRunning = () => void s.session.requestYield();
    expect((await s.session.send("Read sheet 1.")).yielded).toBe(true);
    s.sheet.whileRunning = undefined;

    expect(s.session.requestYield()).toBe(false); // nothing runs: the app sends the message now
    expect(s.session.yieldRequested).toBe(false);
    const next = await s.session.send("Now sheet 2.");

    expect(next.yielded).toBeUndefined();
    expect(next.text).toBe("Both sheets have 12 rows.");
    expect(s.sheet.ran).toEqual([1, 2]);
  });

  it("skips the closing account at the round limit", async () => {
    const s = await chat(script(reads(1), says("I read sheet 1.")), { maxRounds: 1 });
    s.sheet.whileRunning = () => void s.session.requestYield();

    const result = await s.session.send("Sum up every sheet.");

    expect(s.sheet.ran).toEqual([1]);
    expect(result.yielded).toBe(true);
    expect(s.gateway.modelCalls).toHaveLength(1); // no closing request
    expect(result.notices).toEqual([]); // and no round_limit notice: the person's message goes next
  });

  it("waits for an approval that is open: the call runs once allowed, then the turn ends", async () => {
    let session: ChatSession | undefined;
    const s = await setup({ model: script({ toolCalls: [{ name: "write_page", arguments: { page: 8, text: "F3" } }] }, says("Never asked.")) },
      () => {
        expect(session!.requestYield()).toBe(true); // typed while the card waits
        return { approved: true };
      });
    session = await s.agent.startSession();

    const result = await session.send("Rename page 8.");

    expect(s.asked).toHaveLength(1);
    expect(s.pages.pages.get(8)).toBe("F3");
    expect(result.yielded).toBe(true);
    expect(s.gateway.modelCalls).toHaveLength(1);
  });

  it("yields to a stop during the step: the turn ends as stopped", async () => {
    const s = await chat(script(reads(1), says("Never asked.")));
    s.sheet.whileRunning = () => {
      expect(s.session.requestYield()).toBe(true);
      s.session.stop(); // "Stop" after the steer, while the step still runs
    };

    await expect(s.session.send("Sum up every sheet.")).rejects.toMatchObject({ name: "AbortError" });

    expect(lastEnd(s.session).status).toBe(TurnStatus.cancelled);
    expect(s.gateway.modelCalls).toHaveLength(1);
    expect(s.session.yieldRequested).toBe(false);
  });

  it("asks the model nothing more after a stop during a tool step", async () => {
    const s = await chat(script(reads(1), says("Never asked.")));
    const stop = new AbortController();
    s.sheet.whileRunning = () => stop.abort(); // "Stop" while the step runs; the tool itself does not watch the signal

    await expect(s.session.send("Sum up every sheet.", { signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });

    expect(lastEnd(s.session).status).toBe(TurnStatus.cancelled);
    expect(s.sheet.ran).toEqual([1]);
    expect(s.gateway.modelCalls).toHaveLength(1);
  });

  it("starts no closing model call after a stop during the last step at the round limit", async () => {
    let started = 0;
    const s = await chat(script(reads(1), says("Never asked.")), { maxRounds: 1, onModelCall: () => started++ });
    s.sheet.whileRunning = () => void s.session.stop();

    await expect(s.session.send("Sum up every sheet.")).rejects.toMatchObject({ name: "AbortError" });

    expect(started).toBe(1); // before 0.3.7 the closing call was started, and only the transport's aborted signal kept it in
    expect(s.gateway.modelCalls).toHaveLength(1);
    expect(lastEnd(s.session).status).toBe(TurnStatus.cancelled);
  });
});
