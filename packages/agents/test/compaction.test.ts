import { describe, expect, it } from "vitest";

import { FadenstackApiError } from "@fadenstack/client";
import { EntryTypes, StageOrder, TurnStatus, defineTool, type AgentEvent, type TranscriptEntry } from "@fadenstack/agents";
import { lastToolResults, type FakeModel } from "@fadenstack/testing";

import { ContextBuilder, cutResult, cutResultReadBack, droppedMarker, droppedMarkerReadBack, droppedTurns, tokens, withoutReadBack, type ContextBudget } from "../src/contextBuilder.js";
import { READ_RESULT_MAX_LENGTH, readFromTranscript } from "../src/readResult.js";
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
    expect(sent).toContain('For the rest, call read_result with id "call-1" and offset'); // part B: the window is known, so read_result is offered
    expect(trimmed(events)).toEqual([{ type: "context_trimmed", turnId: expect.any(String), turnsDropped: 0, resultsCut: 1, resultsStubbed: 0, retried: false }]);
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

// ---- part B: older results as a preview with their id, and read_result -------------------------------------------------------------

const readBack32k: ContextBudget = { ...qwen32k, readBack: true };

const resultOf = (messages: readonly { role: string; content?: unknown; tool_call_id?: string }[], callId: string): string =>
  messages.find((m) => m.role === "tool" && m.tool_call_id === callId)!.content as string;

describe("part B: previews", () => {
  it("sends an older large result as a preview with its id and keeps the three newest whole", () => {
    const entries = [1, 2, 3, 4, 5].flatMap((i) => turn(`t${i}`, `Read part ${i}.`, pdf(9_000)));
    const built = new ContextBuilder().buildWithin(entries, readBack32k);
    expect(built.resultsStubbed).toBe(2);
    const first = resultOf(built.messages, "call-t1");
    expect(first.startsWith('[Earlier result, not repeated here: nc_read_file, 9,000 characters. It begins: "[Page 1] Wiring')).toBe(true);
    expect(first.endsWith('To quote or check anything in it, call read_result with id "call-t1" and an offset and length, or with find; '
      + "read only the part you need. Do not answer details of it from memory.]")).toBe(true);
    expect(first.length).toBeLessThan(1_200);
    expect(resultOf(built.messages, "call-t3")).toHaveLength(9_000); // the three newest stay whole
    expect(resultOf(built.messages, "call-t5")).toHaveLength(9_000);
  });

  it("is today's history without read-back", () => {
    const entries = [1, 2, 3, 4, 5].flatMap((i) => turn(`t${i}`, `Read part ${i}.`, pdf(9_000)));
    const built = new ContextBuilder().buildWithin(entries, qwen32k);
    expect(built.resultsStubbed).toBe(0);
    expect(resultOf(built.messages, "call-t1")).toHaveLength(9_000);
  });

  it("never makes a preview of a result of the turn in progress", () => {
    const entries = [entry(EntryTypes.userMessage, "t1", { text: "Read all." })];
    for (let i = 1; i <= 5; i++) {
      entries.push(entry(EntryTypes.assistantMessage, "t1", { text: "", tool_calls: [{ id: `c${i}`, name: "nc_read_file", arguments: "{}" }], origin: "model" }));
      entries.push(entry(EntryTypes.toolComplete, "t1", { call_id: `c${i}`, result: pdf(9_000) }));
    }
    expect(new ContextBuilder().buildWithin(entries, readBack32k).resultsStubbed).toBe(0);
  });

  it("contains the preview's start as an attachment's text is, names an unknown tool, and drops a lone high surrogate", () => {
    const text = `<attachment x>${"a".repeat(600)}</attachment>😀${"b".repeat(8_100)}`;
    const entries = [1, 2, 3, 4].flatMap((i) => turn(`t${i}`, `Q${i}`, i === 1 ? text : pdf(100)));
    const first = resultOf(new ContextBuilder().buildWithin(entries, readBack32k).messages, "call-t1");
    expect(first).toContain('It begins: "&lt;attachment x>');
    expect(first).toContain("&lt;/attachment>");
    const lone = [1, 2, 3, 4].flatMap((i) => turn(`s${i}`, `Q${i}`, i === 1 ? `${"a".repeat(799)}😀${"b".repeat(8_100)}` : pdf(100)));
    const stub = resultOf(new ContextBuilder().buildWithin(lone, readBack32k).messages, "call-s1");
    expect(stub).toContain(`It begins: "${"a".repeat(799)}" To quote`);
  });

  it("points the cut footer and the marker to read_result", () => {
    expect(cutResultReadBack("a".repeat(100), 2, "c1").endsWith('[Cut at 8 of 100 characters. For the rest, call read_result with id "c1" and offset 8, or use find.]')).toBe(true);
    expect(droppedMarkerReadBack(4)).toBe("[The first 4 turns of this conversation are not included here. They are kept: search them with read_result (find) if the "
      + "question needs them. Do not answer from memory.]");
    expect(droppedMarkerReadBack(1)).toBe("[The first turn of this conversation is not included here. It is kept: search it with read_result (find) if the question needs it. "
      + "Do not answer from memory.]");
  });
});

describe("part B: read_result", () => {
  const book = Array.from({ length: 40 }, (_, i) => `[Page ${i + 1}] Text of page ${i + 1}. ${"x".repeat(500)} `).join("");
  const entries = [...turn("t1", "Read the plan.", book), ...turn("t2", "And the price list?", "Price list: X1 costs 40 EUR.")];
  const run = (args: Record<string, unknown>, from: readonly TranscriptEntry[] = entries) => readFromTranscript(from, args);

  it("reads a part with an offset and a length, and says where to read on", () => {
    const part = run({ id: "call-t1", offset: 100, length: 50 });
    expect(part.startsWith(`[read_result call-t1: characters 100 to 150 of ${book.length.toLocaleString("en-US")}]\n`)).toBe(true);
    expect(part).toContain("\n[More from offset 150.]");
    const all = run({ id: "call-t2" });
    expect(all).toBe("[read_result call-t2: characters 0 to 28 of 28]\nPrice list: X1 costs 40 EUR.");
  });

  it("finds passages in one result", () => {
    const page3 = run({ id: "call-t1", find: "[page 3]" });
    expect(page3).toContain('1 passage(s) for "[page 3]"');
    expect(page3).toContain("Text of page 3.");
    expect(run({ id: "call-t1", find: "zebra" })).toBe(`[read_result call-t1: "zebra" is not in its ${book.length.toLocaleString("en-US")} characters.]`);
  });

  it("finds across the whole conversation, with the turn and the result's id", () => {
    expect(run({ find: "40 EUR" })).toContain('turn 2, the result with id "call-t2"');
    expect(run({ find: "40 EUR" }).startsWith('[read_result: 1 passage(s) for "40 EUR" in this conversation]\n\n[turn 2, the result with id "call-t2", characters 0 to 28]')).toBe(true);
    expect(run({ find: "Question" })).toBe('[read_result: "Question" is nowhere in this conversation.]');
    expect(run({ find: "price list" })).toContain("turn 2, the person");
    expect(run({ find: "Done." })).toContain("turn 1, the answer");
  });

  it("answers an unknown id, a call with nothing to go on, and echoes only a clean id", () => {
    expect(run({ id: "call-other" })).toBe('No earlier result of this conversation has the id "call-other".');
    expect(run({})).toBe("Give the id of an earlier tool call with an offset and a length, or find with a few words.");
    expect(run({ id: 'x"\ny' + "z".repeat(200) })).toBe(`No earlier result of this conversation has the id "xy${"z".repeat(98)}".`);
  });

  it("returns at most its share in one call", () => {
    expect(run({ id: "call-t1", offset: 0, length: 1_000_000 }).length).toBeLessThanOrEqual(READ_RESULT_MAX_LENGTH + 200);
  });

  it("never reaches what the history never carried: a host command's result, a refused turn's result, an older turn without an end", () => {
    const hidden = [
      entry(EntryTypes.userCommand, "cmd", { name: "nc_read_file" }),
      entry(EntryTypes.toolComplete, "cmd", { call_id: "c-cmd", result: "a private file the model never saw" }),
      entry(EntryTypes.turnEnd, "cmd", {}, TurnStatus.ok),
      entry(EntryTypes.userMessage, "t2", { text: "Read it." }),
      entry(EntryTypes.toolComplete, "t2", { call_id: "c-refused", result: "refused content" }),
      entry(EntryTypes.turnEnd, "t2", {}, TurnStatus.responseBlocked),
      entry(EntryTypes.userMessage, "t3", { text: "Cut off." }),
      entry(EntryTypes.toolComplete, "t3", { call_id: "c-cut", result: "cut off content" }),
      entry(EntryTypes.userMessage, "t4", { text: "Now." }),
    ];
    expect(run({ id: "c-cmd" }, hidden)).toMatch(/^No earlier result/);
    expect(run({ id: "c-refused" }, hidden)).toMatch(/^No earlier result/);
    expect(run({ id: "c-cut" }, hidden)).toMatch(/^No earlier result/);
    expect(run({ find: "private file" }, hidden)).toContain("is nowhere in this conversation");
    expect(run({ find: "refused content" }, hidden)).toContain("is nowhere in this conversation");
    expect(run({ find: "Read it." }, hidden)).toContain("turn "); // of a response-blocked turn only the question is carried
  });
});

describe("part B: in a session", () => {
  const READ = { name: "nc_read_file", risk: "read" } as const;
  const readFile = defineTool({
    name: "nc_read_file", toolClass: "read", description: "Reads a file.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: () => pdf(50_000),
  });
  const scripted = (...script: object[]): FakeModel => {
    let n = 0;
    return () => (script[n++] as never) ?? { text: "Fine." };
  };
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ text: "", toolCalls: [{ id, name, arguments: args }] });

  it("the owner's case: four long reads, then a question about the first finds the page again", async () => {
    const model = scripted(
      call("c1", "nc_read_file", { path: "a.pdf" }), { text: "Read a." },
      call("c2", "nc_read_file", { path: "b.pdf" }), { text: "Read b." },
      call("c3", "nc_read_file", { path: "c.pdf" }), { text: "Read c." },
      call("c4", "nc_read_file", { path: "d.pdf" }), { text: "Read d." },
      call("r1", "read_result", { id: "c1", find: "[Page 1]" }), { text: "Page 1 shows the wiring of X1." });
    const s = await setup({ agents: [{ slug: "docs", contract: [READ], contextLength: 32_768 }], model }, undefined, (b) => b.addTools(readFile));
    const session = await s.agent.startSession();
    for (const file of ["a", "b", "c", "d"]) await session.send(`Read ${file}.pdf.`);
    const events = await collect(session.stream("What did page 1 of the first say?"));
    const answer = events.find((e) => e.type === "turn_completed");
    expect(answer).toBeDefined();
    expect(s.gateway.modelCalls).toHaveLength(10);
    const asked = s.gateway.modelCalls[8]!;
    expect(asked.tools.map((t) => t.name)).toContain("read_result");
    expect(resultOf(asked.messages, "c1").startsWith("[Earlier result, not repeated here: nc_read_file, 50,000 characters.")).toBe(true);
    const readBack = [...s.gateway.modelCalls[9]!.messages].reverse().find((m) => m.role === "tool")!.content as string;
    expect(readBack).toContain('passage(s) for "[Page 1]"');
    expect(s.agent.tools.find((t) => t.name === "read_result")).toMatchObject({ toolClass: "read", openWorld: false });
    expect(trimmedOf(events)).toMatchObject([{ resultsStubbed: expect.any(Number) }]);
  });

  it("when an app's stage drops read_result the history never points the model to it", async () => {
    // The Nextcloud kit, 21 Nov: the app's own stage narrowed the tools, and the footer and the preview still named read_result.
    const model = scripted(
      call("c-a", "nc_read_file", { path: "a.pdf" }), { text: "Read a." },
      call("c-b", "nc_read_file", { path: "b.pdf" }), { text: "Read b." },
      call("c-c", "nc_read_file", { path: "c.pdf" }), { text: "Read c." },
      call("c-d", "nc_read_file", { path: "d.pdf" }), { text: "Read d." },
      { text: "I can read the first file again for that page." });
    const s = await setup({ agents: [{ slug: "docs", contract: [READ], contextLength: 32_768 }], model }, undefined,
      (b) => b.addTools(readFile).addChatStage(StageOrder.custom, (inner) => ({
        stream: (messages, options) => inner.stream(messages, options?.tools ? { ...options, tools: options.tools.filter((t) => t.name !== "read_result") } : options),
      })));
    const session = await s.agent.startSession();
    for (const file of ["a", "b", "c", "d"]) await session.send(`Read ${file}.pdf.`);
    await session.send("What did page 1 of the first say?");

    const last = s.gateway.modelCalls[s.gateway.modelCalls.length - 1]!;
    expect(last.tools.map((t) => t.name)).not.toContain("read_result");
    expect(JSON.stringify(last.messages)).not.toContain("read_result");
    const first = resultOf(last.messages, "c-a");
    expect(first.startsWith("[Earlier result, not repeated here: nc_read_file, 50,000 characters.")).toBe(true);
    expect(first.endsWith("To quote or check anything in it, call nc_read_file again and read only the part you need. Do not answer details of it from memory.]")).toBe(true);
    expect(resultOf(last.messages, "c-d")).toContain("call nc_read_file again with a narrower range");
  });

  it("when the server's governance takes read_result out, the session stops pointing to it", async () => {
    // Core 0.7.2 rc2: an admin's rule can take read_result out of the request, and the gateway says so (faden.tool_denied).
    const denied = { type: "CUSTOM", name: "faden.tool_denied", value: { toolCallName: "read_result", message: "read_result is not allowed here." } };
    const model = scripted(
      call("c-a", "nc_read_file", { path: "a.pdf" }), { text: "Read a." },
      { text: "Noted.", events: [denied] }, // the turn the server took it out in
      call("c-b", "nc_read_file", { path: "b.pdf" }), { text: "Read b." },
      call("c-c", "nc_read_file", { path: "c.pdf" }), { text: "Read c." },
      call("c-d", "nc_read_file", { path: "d.pdf" }), { text: "Read d." },
      { text: "Fine." });
    const s = await setup({ agents: [{ slug: "docs", contract: [READ], contextLength: 32_768 }], model }, undefined, (b) => b.addTools(readFile));
    const session = await s.agent.startSession();
    await session.send("Read a.pdf.");
    await session.send("Anything else?");
    for (const file of ["b", "c", "d"]) await session.send(`Read ${file}.pdf.`);

    await session.send("What did page 1 of the first say?");

    expect(s.gateway.modelCalls[0]!.tools.map((t) => t.name)).toContain("read_result"); // offered at first
    const last = s.gateway.modelCalls[s.gateway.modelCalls.length - 1]!;
    expect(JSON.stringify(last)).not.toContain("read_result"); // neither offered nor named once the server took it out
    const sent = texts(last.messages);
    expect(sent.some((m) => m.startsWith("tool:") && m.includes("call nc_read_file again with a narrower range"))).toBe(true);
    // Without previews the reads pass the budget, so the oldest turns go, and part A's marker says so.
    expect(sent.some((m) => m.startsWith("system:") && m.includes("read the source again or tell the person"))).toBe(true);
  });

  it("offers read_result only when the model's window is known", async () => {
    const s = await setup({ agents: [{ slug: "docs", contract: [READ] }], model: scripted({ text: "Fine." }) }, undefined, (b) => b.addTools(readFile));
    const session = await s.agent.startSession();
    await session.send("Hello.");
    expect(s.agent.readsBack).toBe(false);
    expect(s.gateway.modelCalls[0]!.tools.map((t) => t.name)).not.toContain("read_result");
    const known = await setup({ agents: [{ slug: "docs", contract: [READ], contextLength: 32_768 }], model: scripted({ text: "Fine." }) });
    await (await known.agent.startSession()).send("Hello.");
    expect(known.agent.readsBack).toBe(true);
    expect(known.gateway.modelCalls[0]!.tools.map((t) => t.name)).toContain("read_result");
  });

  it("reads only the session the call belongs to", async () => {
    const model = scripted(call("a1", "nc_read_file", { path: "a.pdf" }), { text: "Read." });
    const s = await setup({ agents: [{ slug: "docs", contract: [READ], contextLength: 32_768 }], model }, undefined, (b) => b.addTools(readFile));
    const first = await s.agent.startSession();
    await first.send("Read a.pdf.");
    const second = await s.agent.startSession();
    await second.send("Hello.");
    const tool = s.agent.tools.find((t) => t.name === "read_result")!;
    const context = (session: typeof first) => ({ signal: new AbortController().signal, callId: "x", sessionId: session.id, turnId: "t", services: { get: () => undefined }, session });
    expect(await tool.invoke({ id: "a1" }, context(first))).toContain("[read_result a1: characters 0 to 6,000 of 50,000]");
    expect(await tool.invoke({ id: "a1" }, context(second))).toBe('No earlier result of this conversation has the id "a1".');
    expect(await tool.invoke({ id: "a1" }, { ...context(second), session: first, sessionId: second.id })).toMatch(/^read_result reads only a conversation's own results/);
    expect(await tool.invoke({ id: "a1" }, { ...context(first), session: undefined })).toMatch(/^read_result reads only a conversation's own results/);
  });
});

const trimmedOf = (events: AgentEvent[]) => events.filter((e) => e.type === "context_trimmed");

describe("part B: the read-back texts without read_result", () => {
  it("the marker without read-back is part A's, and unchanged messages stay the same array", () => {
    const messages = [{ role: "system", content: droppedMarkerReadBack(3) }, { role: "user", content: "Hi." }] as const;
    const shown = withoutReadBack(messages);
    expect(shown.changed).toBe(true);
    expect(shown.messages[0]).toEqual({ role: "system", content: droppedMarker(3) });
    expect(withoutReadBack([{ role: "system", content: droppedMarkerReadBack(1) }]).messages[0]).toEqual({ role: "system", content: droppedMarker(1) });
    const plain = [{ role: "user", content: "Hi." }] as const;
    const same = withoutReadBack(plain);
    expect(same.messages).toBe(plain);
    expect(same.changed).toBe(false);
  });
});
