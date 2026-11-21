import { describe, expect, it } from "vitest";

import { FadenstackApiError } from "@fadenstack/client";
import { EntryTypes, TurnStatus, defineTool, type AgentEvent, type TranscriptEntry } from "@fadenstack/agents";
import { lastToolResults, type FakeModel } from "@fadenstack/testing";

import { ContextBuilder, cutResult, droppedMarker, droppedTurns, tokens, type ContextBudget } from "../src/contextBuilder.js";
import { collect, setup } from "./helpers.js";

// Compaction part A (sdk 0.3.1-rc.4; mirrors the .NET CompactionTests): the history budget from the model's window, a tool result cut to
// a quarter of it with a footer that names its tool, the oldest whole turns dropped in a batch with a marker line, found by replaying the
// history so every build lands on the same cut, and one retry at 75% when the model refuses a request as too long.

let counter = 0;
const entry = (type: string, turnId: string, data: Record<string, unknown>, status: string | null = null): TranscriptEntry => ({
  id: `e${++counter}`, parentId: null, timestamp: "2026-11-21T10:00:00.000Z", type, turnId, status, data,
});

/** A finished turn: the question, a call of nc_read_file whose result is `result`, and the answer. */
function turn(turnId: string, question: string, result?: string, answer = "Done."): TranscriptEntry[] {
  const out = [entry(EntryTypes.userMessage, turnId, { text: question })];
  if (result !== undefined) {
    out.push(entry(EntryTypes.assistantMessage, turnId, { text: "", tool_calls: [{ id: `call-${turnId}`, name: "nc_read_file", arguments: "{\"path\":\"a.pdf\"}" }], origin: "model" }));
    out.push(entry(EntryTypes.toolComplete, turnId, { call_id: `call-${turnId}`, result }));
  }
  out.push(entry(EntryTypes.assistantMessage, turnId, { text: answer, tool_calls: [], origin: "model" }));
  out.push(entry(EntryTypes.turnEnd, turnId, {}, TurnStatus.ok));
  return out;
}

const pdf = (characters: number): string => "[Page 1] Wiring of terminal block X1, lines L1 to L3. ".repeat(Math.floor(characters / 54) + 1).slice(0, characters);

const qwen32k: ContextBudget = { window: 32_768, toolTokens: 1_500 };

const texts = (messages: readonly { role: string; content?: unknown; tool_call_id?: string }[]): string[] =>
  messages.map((m) => `${m.role}:${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`);

describe("the budget", () => {
  const builder = new ContextBuilder();

  it("follows the window and can only be smaller than before", () => {
    // P = (32768 - 4096) * 0.9 = 25804; H = min(24000, 25804 - 1500) - 300 = 23700.
    expect(builder.historyTokens({ ...qwen32k, instructionsTokens: 300 }, 32_768)).toBe(23_700);
    // A small window: H follows it; the floor holds.
    expect(builder.historyTokens({ window: 4_096 }, 4_096)).toBe(512);
    expect(builder.historyTokens({ window: 8_192, replyReserve: 4_096 }, 8_192)).toBe(3_686);
    // A large window never raises today's budget.
    expect(builder.historyTokens({ window: 1_000_000 }, 1_000_000)).toBe(24_000);
    // After a refusal: 75%.
    expect(builder.historyTokens({ ...qwen32k, instructionsTokens: 300, factor: 0.75 }, 32_768)).toBe(17_775);
  });

  it("counts tokens on the safe side for every script", () => {
    expect(tokens("a".repeat(100))).toBe(25);
    expect(tokens("字".repeat(100))).toBe(100);
    expect(tokens("")).toBe(0);
    expect(tokens("😀")).toBe(1); // a surrogate pair is one
    expect(tokens("abcde")).toBe(2);
  });

  it("is today's rule without a known window", () => {
    const entries = [...turn("t1", "Read the plan.", pdf(50_000)), ...turn("t2", "And page 3?")];
    const built = new ContextBuilder().buildWithin(entries, { instructionsTokens: 100 });
    expect([built.turnsDropped, built.resultsCut, built.historyTokens]).toEqual([0, 0, undefined]);
    expect(built.messages).toEqual(new ContextBuilder().build(entries, 100));
  });
});

describe("the cut on first delivery", () => {
  it("cuts a large result to a quarter of the budget, with a footer that names its tool", () => {
    const built = new ContextBuilder().buildWithin(turn("t1", "Read the plan.", pdf(50_000)), qwen32k);
    expect(built.resultsCut).toBe(1);
    const result = built.messages.find((m) => m.role === "tool")!.content as string;
    const quarter = Math.floor(built.historyTokens! / 4);
    expect(tokens(result)).toBeLessThanOrEqual(quarter + 80);
    expect(result.endsWith(`[Cut at ${(quarter * 4).toLocaleString("en-US")} of 50,000 characters. For the part you need, call nc_read_file again with a narrower range, or search in the source; do not answer details of the rest from memory.]`)).toBe(true);
    expect(result.startsWith("[Page 1] Wiring")).toBe(true);
    expect(result).toContain("\n\n[Cut at ");
  });

  it("names an unknown tool as the tool that gave it, and never splits a surrogate pair", () => {
    expect(cutResult("a".repeat(5_000), 256, undefined)).toContain("call the tool that gave it again");
    const cut = cutResult("😀".repeat(1_000), 255, "t"); // one token per pair: 255 pairs, the limit lands between two halves
    const kept = cut.slice(0, cut.indexOf("\n\n[Cut"));
    expect([...kept].every((c) => c === "😀")).toBe(true);
  });

  it("fits three 48,000-character reads of one turn under the window less the answer's reserve", () => {
    const entries = [entry(EntryTypes.userMessage, "t1", { text: "Compare the three plans." })];
    for (let i = 1; i <= 3; i++) {
      entries.push(entry(EntryTypes.assistantMessage, "t1", { text: "", tool_calls: [{ id: `c${i}`, name: "nc_read_file", arguments: `{"path":"${i}.pdf"}` }], origin: "model" }));
      entries.push(entry(EntryTypes.toolComplete, "t1", { call_id: `c${i}`, result: pdf(48_000) }));
    }
    const built = new ContextBuilder().buildWithin(entries, qwen32k);
    expect(built.resultsCut).toBe(3);
    const total = built.messages.reduce((n, m) => n + (typeof m.content === "string" ? tokens(m.content) : 20), 0);
    expect(total + 1_500).toBeLessThanOrEqual(32_768 - 4_096);
  });
});

describe("the batch drop", () => {
  const twelve = (): TranscriptEntry[] => Array.from({ length: 12 }, (_, i) => turn(`t${i + 1}`, `Question ${i + 1}.`, pdf(20_000))).flat();

  it("drops the oldest turns in one batch and a marker says so", () => {
    const built = new ContextBuilder().buildWithin(twelve(), qwen32k);
    expect(built.turnsDropped).toBeGreaterThan(0);
    expect(built.messages[0]).toEqual({
      role: "system",
      content: `[The first ${built.turnsDropped} turns of this conversation are not included here. If the question needs them, read the source again or tell the person that you no longer have that part. Do not guess.]`,
    });
    expect(built.messages.some((m) => m.content === "Question 12.")).toBe(true); // the newest turn always stays
    expect(built.messages.some((m) => m.content === "Question 1.")).toBe(false);
  });

  it("stays where it is until the history passes the budget again", () => {
    const builder = new ContextBuilder();
    const before = builder.buildWithin(twelve(), qwen32k);
    const after = builder.buildWithin([...twelve(), ...turn("t13", "A short one?")], qwen32k);
    expect(after.turnsDropped).toBe(before.turnsDropped);
    expect(texts(after.messages).slice(0, before.messages.length)).toEqual(texts(before.messages));
  });

  it.each([
    [[10, 10, 10], 100, 0],
    [[40, 40, 40], 100, 2], // 120 > 100: drop to <= 60, which takes two
    [[40, 40, 40, 10], 100, 2], // 50 after the cut: fits
    [[40, 40, 40, 30], 100, 2], // 70: still fits, the cut stays
    [[40, 40, 40, 30, 40], 100, 4], // 110: the cut moves again
    [[500], 100, 0], // the newest turn always stays
    [[10, 500], 100, 1],
  ])("replays the cut from the first turn: %j in %i drops %i", (sizes, budget, dropped) => {
    expect(droppedTurns(sizes, budget)).toBe(dropped);
  });

  it("names one dropped turn in the singular", () => {
    expect(droppedMarker(1).startsWith("[The first turn of this conversation is not included here.")).toBe(true);
  });
});

describe("in a session", () => {
  const READ = { name: "nc_read_file", risk: "read" } as const;
  const readFile = defineTool({
    name: "nc_read_file", toolClass: "read", description: "Reads a file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: () => pdf(50_000),
  });
  const overflow = { text: "", badRequest: { code: "context_length_exceeded", message: "This model's maximum context length is 32768 tokens." } };
  const agent = (contextLength?: number) => ({ agents: [{ slug: "docs", contract: [READ], ...(contextLength === undefined ? {} : { contextLength }) }] });
  const trimmed = (events: AgentEvent[]) => events.filter((e) => e.type === "context_trimmed");

  /** The model answers the n-th request with `script[n]`, then with "Fine.". */
  const scripted = (...script: object[]): FakeModel => {
    let n = 0;
    return () => (script[n++] as never) ?? { text: "Fine." };
  };

  it("sends a long read cut, keeps the transcript whole, and tells the app", async () => {
    const model: FakeModel = (request) => lastToolResults(request).size
      ? { text: "Page 1 shows the wiring." } : { text: "", toolCalls: [{ id: "call-1", name: "nc_read_file", arguments: { path: "plan.pdf" } }] };
    const s = await setup({ ...agent(32_768), model }, undefined, (b) => b.addTools(readFile));
    const session = await s.agent.startSession();
    const events = await collect(session.stream("Read the plan."));
    expect(s.agent.profile.contextLength).toBe(32_768);
    const sent = lastToolResults(s.gateway.modelCalls[1]!).values().next().value as string;
    expect(sent.length).toBeLessThan(30_000);
    expect(sent).toContain("call nc_read_file again with a narrower range");
    expect(trimmed(events)).toEqual([{ type: "context_trimmed", turnId: expect.any(String), turnsDropped: 0, resultsCut: 1, retried: false }]);
    const kept = session.transcript.find((e) => e.type === EntryTypes.toolComplete)!;
    expect((kept.data["result"] as string).length).toBe(50_000);
  });

  it("builds a request the model refuses as too long again at 75%, once", async () => {
    const s = await setup({ ...agent(32_768), model: scripted(overflow, { text: "Fine." }) });
    const session = await s.agent.startSession();
    const events = await collect(session.stream("Hello."));
    expect(s.gateway.modelCalls).toHaveLength(2);
    expect(events.some((e) => e.type === "turn_completed")).toBe(true);
    expect(trimmed(events)).toMatchObject([{ retried: true }]);
  });

  it("ends the turn on a second refusal, as before", async () => {
    const s = await setup({ ...agent(32_768), model: scripted(overflow, overflow) });
    const session = await s.agent.startSession();
    await expect(session.send("Hello.")).rejects.toBeInstanceOf(FadenstackApiError);
    expect(s.gateway.modelCalls).toHaveLength(2);
  });

  it("retries the gateway's refusal inside a stream the same way (core 0.7.2 rc2's shape)", async () => {
    const inStream = { text: "", streamError: { code: "context_length_exceeded", message: "The conversation is longer than the model's context window. Try again with less of it, or start a new chat." } };
    const s = await setup({ ...agent(32_768), model: scripted(inStream, { text: "Fine." }) });
    const session = await s.agent.startSession();
    const result = await session.send("Hello.");
    expect(result.text).toBe("Fine.");
    expect(s.gateway.modelCalls).toHaveLength(2);
  });

  it("retries without a window too: the retry keys on the code alone", async () => {
    const s = await setup({ ...agent(), model: scripted(overflow, { text: "Fine." }) });
    const session = await s.agent.startSession();
    const result = await session.send("Hello.");
    expect(result.text).toBe("Fine.");
    expect(s.gateway.modelCalls).toHaveLength(2);
  });
});
