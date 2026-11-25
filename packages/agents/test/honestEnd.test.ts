import { describe, expect, it } from "vitest";

import type { FakeModel } from "@fadenstack/testing";

import { repeatedFailureNote, roundLimitNote } from "../src/session.js";
import { collect, setup } from "./helpers.js";

/**
 * An honest end (sdk 0.3.1, doc 55 S-A and S-B): a turn the round limit stops asks the model once more, without tools, for a short
 * account; a call that fails again with the same arguments says so in its result. Port of the .NET `HonestEndTests`.
 */
const script = (...replies: object[]): FakeModel => {
  let n = 0;
  return () => (replies[n++] as never) ?? { text: "Not reached." };
};
const readPage = (page: number) => ({ toolCalls: [{ name: "read_page", arguments: { page } }] });
const missing = (after: string) => ({ toolCalls: [{ name: "no_such_tool", arguments: { after } }] });

describe("at the round limit", () => {
  it("the model is asked once more, without tools, for an account", async () => {
    const s = await setup({ model: script(readPage(1), readPage(2), { text: "I read pages 1 and 2; page 3 is left." }) }, undefined,
      (b) => b.useMaxRounds(2));
    const session = await s.agent.startSession();

    const result = await session.send("Read every page.");

    expect(result.text).toBe("I read pages 1 and 2; page 3 is left.");
    expect(result.notices.map((n) => n.outcome)).toEqual(["round_limit"]);
    expect(s.gateway.modelCalls).toHaveLength(3);
    const closing = s.gateway.modelCalls[2]!;
    expect(closing.tools).toEqual([]); // no tools offered
    expect(closing.toolMode).toBe("off"); // nor by the gateway
    expect(closing.messages.at(-1)).toEqual({ role: "user", content: roundLimitNote(2) });
    expect(roundLimitNote(2)).toContain("limit of 2 rounds");
    // The note is for that one request: the transcript keeps the account, not the note.
    expect(JSON.stringify(session.transcript)).not.toContain("[Note from the app");
    expect(JSON.stringify(session.transcript)).toContain("page 3 is left");
  });

  it("a call in the closing answer is never run", async () => {
    const s = await setup({ model: script(readPage(1), { text: "One more page.", ...readPage(2) }) }, undefined, (b) => b.useMaxRounds(1));

    const events = await collect((await s.agent.startSession()).stream("Read every page."));

    expect(events.filter((e) => e.type === "tool_completed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", result: { text: "One more page." } });
    expect(s.gateway.modelCalls).toHaveLength(2);
  });
});

describe("a call that fails again with the same arguments", () => {
  it("says to change the arguments or the approach, from the second failure on", async () => {
    const s = await setup({ model: script(missing("Dear team"), missing("Dear team"), missing("Hello"), missing("Dear team"), { text: "I could not do it." }) });
    const session = await s.agent.startSession();

    const events = await collect(session.stream("Insert a greeting."));

    const results = events.filter((e) => e.type === "tool_completed").map((e) => e as { outcome: string; result: string });
    expect(results.map((r) => r.outcome)).toEqual(["error", "error", "error", "error"]);
    expect(results[0]!.result).not.toContain("[Note from the app");
    expect(results[1]!.result.endsWith(repeatedFailureNote(2))).toBe(true);
    expect(results[2]!.result).not.toContain("[Note from the app"); // other arguments: a call of its own
    expect(results[3]!.result.endsWith(repeatedFailureNote(3))).toBe(true);
    // The model reads it in the tool result of the next request.
    expect(JSON.stringify(s.gateway.modelCalls[2]!.messages)).toContain("failed 2 times with the same arguments");
  });

  it("counts the same call twice in one round once: the model had not seen the first failure", async () => {
    const twice = { toolCalls: [{ name: "no_such_tool", arguments: { after: "Dear team" } }, { name: "no_such_tool", arguments: { after: "Dear team" } }] };
    const s = await setup({ model: script(twice, missing("Dear team"), { text: "No." }) });

    const events = await collect((await s.agent.startSession()).stream("Insert a greeting."));

    const results = events.filter((e) => e.type === "tool_completed").map((e) => (e as { result: string }).result);
    expect(results[1]).not.toContain("[Note from the app");
    expect(results[2]!.endsWith(repeatedFailureNote(2))).toBe(true);
  });

  it("is counted again in each turn", async () => {
    const s = await setup({ model: script(missing("Dear team"), { text: "No." }, missing("Dear team"), { text: "Still no." }) });
    const session = await s.agent.startSession();

    await session.send("Insert a greeting.");
    await session.send("Try again.");

    expect(JSON.stringify(s.gateway.modelCalls[3]!.messages)).not.toContain("failed 2 times");
  });
});
