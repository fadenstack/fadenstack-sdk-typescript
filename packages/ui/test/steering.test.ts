import { describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword, type AgentPrincipal, type HostToolDecision, type SkillOption } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool, type MessageAttachment } from "@fadenstack/agents";
import {
  AgentChatViewModel, ApprovalBroker, ApprovalPart, AttachmentViewModel, englishStrings, immediateScheduler,
  type AgentChatOptions, type TurnViewModel,
} from "@fadenstack/ui";
import { FakeGateway, lastUserText, type FakeModel, type FakeReply } from "@fadenstack/testing";
import { testServices } from "./services.js";

// Steering in the chat (sdk 0.3.7, after VS Code Copilot): a message written during a turn waits. Enter sends it after the current
// step, the menu when the answer is finished or at once after a stop; a plain Stop gives it back. .NET: SteeringChatTests.

const reads = (sheet: number): FakeReply => ({ toolCalls: [{ name: "read_sheet", arguments: { sheet }, id: `call-${sheet}` }] });
const says = (text: string): FakeReply => ({ text });

/** The model answers with these, one per request; the last one again after that. */
function script(...replies: FakeReply[]): FakeModel {
  let at = 0;
  return () => replies[Math.min(at++, replies.length - 1)]!;
}

const readsFirst = (...then: FakeReply[]) => script(reads(1), ...then);

/** The server's answer to a host command (the fake gateway has none of its own, as in commands.test.ts). */
function allowCommands(client: FadenstackClient): void {
  const principal: AgentPrincipal = { tenantId: "tenant", userId: "user", agentId: "agent", deviceId: "device" };
  const decision: HostToolDecision = {
    decision: "run", toolClass: "read", effectiveToolMode: "ask", requiredByRule: false, message: "",
    profileStamp: "a".repeat(64), argumentsStamp: "b".repeat(64), decisionStamp: "c".repeat(64), principal,
  };
  const resource = client.agent!;
  const getProfile = resource.getProfile.bind(resource);
  vi.spyOn(resource, "getProfile").mockImplementation(async (...args) => ({ ...await getProfile(...args), principal }));
  vi.spyOn(resource, "checkHostTool").mockResolvedValue(decision);
}

async function chatWith(model: FakeModel, options: Partial<AgentChatOptions> = {}, hostCommands = false) {
  // The read tool holds its step until the test lets it go, so the person can type while the turn runs.
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const ran: number[] = [];
  const commented: string[] = [];
  const gateway = new FakeGateway({
    agents: [{ slug: "page", skills: [{ slug: "summary", name: "Short summary" }], contract: [{ name: "read_sheet", risk: "read" }, { name: "add_comment", risk: "write" }] }],
    model,
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  if (hostCommands) allowCommands(client);
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals)
    .addTools(
      defineTool<{ sheet: number }>({
        name: "read_sheet", toolClass: "read", parameters: { type: "object", properties: { sheet: { type: "integer" } }, required: ["sheet"] },
        run: async ({ sheet }) => {
          ran.push(sheet);
          reach();
          await held;
          return `Sheet ${sheet} has 12 rows.`;
        },
      }),
      defineTool<{ text: string }>({
        name: "add_comment", toolClass: "write", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        run: ({ text }) => {
          commented.push(text);
          return "added";
        },
      }),
    )
    .build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, ...options });
  await chat.initialize();
  return { chat, gateway, agent, ran, commented, release, reached };
}

type Rig = Awaited<ReturnType<typeof chatWith>>;

/** Enter starts the turn and waits in the tool: the chat is busy. The send comes wrapped, as an async function would await it. */
async function startAndHold(rig: Rig, text: string): Promise<{ done: Promise<void> }> {
  rig.chat.setInput(text);
  const done = rig.chat.submit();
  await rig.reached;
  expect(rig.chat.isBusy).toBe(true);
  return { done };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!condition()) throw new Error("Timed out.");
}

/** The first send has ended; what it started from `pending` runs on until the chat is idle with this many turns. */
async function settled(chat: AgentChatViewModel, turns: number): Promise<void> {
  await until(() => !chat.isBusy && chat.turns.length >= turns);
  expect(chat.turns).toHaveLength(turns);
}

const type = (chat: AgentChatViewModel, text: string, send: () => unknown) => {
  chat.setInput(text);
  send();
};
const sent = (rig: Rig, call: number) => lastUserText(rig.gateway.modelCalls[call]!);
const roles = (rig: Rig, call: number) => rig.gateway.modelCalls[call]!.messages.filter((m) => m.role !== "system").map((m) => m.role);
const sheet = (title = "Sheet2", content = "whole sheet two") => AttachmentViewModel.fromContent({ title, content, kind: "sheet" });
const summary: SkillOption = { id: "s1", slug: "summary", name: "Short summary", description: "", activation: "manual" };

/** A live chip of the current selection, read when asked. */
function selection(state: { range: string }, id?: string) {
  return new AttachmentViewModel({
    title: "Selection", subtitle: "range", implicit: true, ...(id ? { id, pinnable: true } : {}),
    resolve: () => Promise.resolve<MessageAttachment>({ title: state.range, content: `cells ${state.range}`, kind: "selection" }),
  });
}

describe("steering in the chat", () => {
  it("sends Enter's message after the current step, with the step's calls in the history", async () => {
    const rig = await chatWith(readsFirst(says("Sheet 3 then.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    rig.chat.setInput("Only sheet 3, please.");
    expect(rig.chat.canSteer).toBe(true);
    void rig.chat.submit(); // the Enter that started the turn is still running
    expect(rig.chat.pending.map((p) => [p.text, p.kind, p.hint])).toEqual([["Only sheet 3, please.", "steer", englishStrings.pendingAfterStep]]);
    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["", true]);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.ran).toEqual([1]); // the step ran to its end
    expect(rig.gateway.modelCalls).toHaveLength(2); // and the model was not asked again before the steer
    expect(roles(rig, 1)).toEqual(["user", "assistant", "tool", "user"]);
    expect(sent(rig, 1)).toBe("Only sheet 3, please.");
    expect(rig.chat.turns.map((t) => [t.userText, t.state])).toEqual([["Sum up every sheet.", "completed"], ["Only sheet 3, please.", "completed"]]);
    expect(rig.chat.hasPending).toBe(false);
  });

  it("keeps a queued message until the answer is finished", async () => {
    const rig = await chatWith(readsFirst(says("Every sheet has 12 rows."), says("Saved.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    expect(rig.chat.pending.map((p) => [p.kind, p.hint])).toEqual([["queue", englishStrings.pendingWhenFinished]]);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.gateway.modelCalls).toHaveLength(3); // the first turn asked the model again and answered
    expect(rig.chat.turns[0]!.answerText).toBe("Every sheet has 12 rows.");
    expect(sent(rig, 2)).toBe("Then save the workbook.");
    expect([rig.chat.turns[1]!.userText, rig.chat.turns[1]!.answerText]).toEqual(["Then save the workbook.", "Saved."]);
  });

  it("sends steers ahead of queued messages, joined into one", async () => {
    const rig = await chatWith(readsFirst(says("Sheets 2 and 3."), says("Saved.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    type(rig.chat, "Only sheet 2", () => rig.chat.steer());
    type(rig.chat, "and sheet 3.", () => void rig.chat.submit());
    expect(rig.chat.pending.map((p) => p.text)).toEqual(["Only sheet 2", "and sheet 3.", "Then save the workbook."]);
    rig.release();
    await running.done;
    await settled(rig.chat, 3);

    expect(rig.gateway.modelCalls).toHaveLength(3);
    expect([sent(rig, 1), sent(rig, 2)]).toEqual(["Only sheet 2\n\nand sheet 3.", "Then save the workbook."]);
    expect(rig.chat.pending).toEqual([]);
  });

  it("gives the waiting messages and the draft back after a plain Stop, and sends nothing", async () => {
    const rig = await chatWith(readsFirst(says("Never asked.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());
    rig.chat.setInput("And close it");
    rig.chat.stop();
    rig.release();
    await running.done;
    await settled(rig.chat, 1);

    expect(rig.chat.turns[0]!.state).toBe("stopped");
    expect(rig.chat.input).toBe("Only sheet 3.\n\nThen save the workbook.\n\nAnd close it");
    expect(rig.chat.pending).toEqual([]);
    expect(rig.gateway.modelCalls).toHaveLength(1);
  });

  it("stops and sends at once, and a queued message follows", async () => {
    const rig = await chatWith(readsFirst(says("Sheet 3 has 12 rows."), says("Saved.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    type(rig.chat, "Only sheet 3.", () => rig.chat.stopAndSend());
    rig.release();
    await running.done;
    await settled(rig.chat, 3);

    expect(rig.chat.turns[0]!.state).toBe("stopped");
    expect(rig.chat.turns.map((t) => t.userText)).toEqual(["Sum up every sheet.", "Only sheet 3.", "Then save the workbook."]);
    expect(rig.gateway.modelCalls).toHaveLength(3);
    expect(sent(rig, 2)).toBe("Then save the workbook.");
    expect(rig.gateway.modelCalls[1]!.messages.some((m) => m.role === "tool")).toBe(false); // as after any stop
    expect(rig.chat.input).toBe("");
  });

  it("does not send a removed message", async () => {
    const rig = await chatWith(readsFirst(says("Sheet 3 then.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());
    rig.chat.removePending(rig.chat.pending.find((p) => p.kind === "queue")!);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.gateway.modelCalls).toHaveLength(2);
    expect(sent(rig, 1)).toBe("Only sheet 3.");
    expect(rig.chat.pending).toEqual([]);
  });

  it("answers no approval card on Enter: the message goes after the approved step", async () => {
    const rig = await chatWith(script({ toolCalls: [{ name: "add_comment", arguments: { text: "ok" } }] }, says("Page 3 then.")));
    const card = (turn: TurnViewModel | undefined) => turn?.parts.find((p): p is ApprovalPart => p instanceof ApprovalPart && p.isPending);
    const running = { done: rig.chat.send("Comment page 2.") };
    await until(() => card(rig.chat.turns[0]) !== undefined);
    const waiting = card(rig.chat.turns[0])!;

    type(rig.chat, "Only page 3.", () => void rig.chat.submit());

    expect(rig.chat.pending).toHaveLength(1);
    expect(waiting.isPending).toBe(true); // Enter answered nothing
    expect(rig.commented).toEqual([]);
    waiting.allow();
    await running.done;
    await settled(rig.chat, 2);
    expect(rig.commented).toEqual(["ok"]);
    expect(sent(rig, 1)).toBe("Only page 3.");
  });

  it("sends at once when idle; nothing waits without text or without a running turn", async () => {
    const rig = await chatWith(script(says("Hello.")));

    expect([rig.chat.canSteer, rig.chat.canSend]).toEqual([false, false]);
    rig.chat.setInput("Hi");
    expect(rig.chat.canSteer).toBe(false); // idle: Enter sends, nothing waits
    expect([rig.chat.steer(), rig.chat.queue(), rig.chat.stopAndSend()]).toEqual([false, false, false]);
    await rig.chat.submit();

    expect(rig.chat.pending).toEqual([]);
    expect([rig.chat.turns[0]!.userText, rig.chat.turns[0]!.answerText]).toEqual(["Hi", "Hello."]);
    expect(rig.gateway.modelCalls).toHaveLength(1);
  });

  it("sends nothing from an empty composer while a turn runs", async () => {
    const rig = await chatWith(readsFirst(says("Done.")));
    const running = await startAndHold(rig, "Sum up every sheet.");

    rig.chat.setInput("   ");
    expect(rig.chat.canSteer).toBe(false);
    expect(rig.chat.steer()).toBe(false);
    rig.release();
    await running.done;
    await settled(rig.chat, 1);

    expect(rig.gateway.modelCalls).toHaveLength(2); // no steer: the turn asked the model again and answered
    expect(rig.chat.turns[0]!.answerText).toBe("Done.");
  });

  it("keeps no copy of the message a second Enter repeats while the host prepares the send", async () => {
    let prepared = false;
    let go!: () => void;
    const rig = await chatWith(script(says("Ok.")), { beforeSend: () => new Promise<void>((r) => { prepared = true; go = r; }) });

    rig.chat.setInput("Summarise the file.");
    const running = { done: rig.chat.submit() };
    await until(() => prepared);
    expect([rig.chat.isBusy, rig.chat.canSteer]).toEqual([true, false]); // the text in the composer is the message being sent
    await rig.chat.submit();
    expect(rig.chat.queue()).toBe(false);
    go();
    await running.done;
    await settled(rig.chat, 1);

    expect(rig.gateway.modelCalls).toHaveLength(1);
    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["", false]);
  });

  it("takes the composer's chips, skills and context at Enter; a later chip stays", async () => {
    const rig = await chatWith(readsFirst(says("Sheet 3 then.")));
    const running = await startAndHold(rig, "Sum up every sheet.");
    const state = { range: "A1:B2" };
    const live = selection(state);
    rig.chat.addAttachment(live);
    rig.chat.addAttachment(sheet());
    rig.chat.skillPicker.pick(summary);

    type(rig.chat, "Only sheet 3, please.", () => void rig.chat.submit());
    expect(rig.chat.pending).toHaveLength(1);
    expect(rig.chat.attachments).toEqual([live]); // the live chip stays, read now for the message
    expect(rig.chat.pickedSkills).toEqual([]);
    state.range = "C3:D4";
    const later = sheet("Notes", "the notes");
    rig.chat.addAttachment(later);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    const text = sent(rig, 1);
    expect(text).toContain("whole sheet two");
    expect(text).toContain("cells A1:B2"); // what was selected when the person sent it
    expect(text).not.toContain("C3:D4");
    expect(text).not.toContain("the notes");
    expect(rig.gateway.modelCalls[1]!.body["skills"]).toEqual(["summary"]);
    expect(rig.chat.turns[1]!.attachments.map((a) => a.title)).toEqual(["Short summary", "Sheet2", "Selection"]);
    expect(rig.chat.attachments).toEqual([live, later]);
  });

  it("leaves a chip attached while the host prepares a waiting message for the next message", async () => {
    let prepare!: () => void;
    let preparing = false;
    const rig = await chatWith(readsFirst(says("Done."), says("Saved.")), {
      beforeSend: async (message) => {
        if (message.text !== "Then save the workbook.") return;
        await new Promise<void>((r) => { prepare = r; preparing = true; });
        message.attach({ title: "Host", content: "read after an await", kind: "document" });
      },
    });
    const running = await startAndHold(rig, "Sum up every sheet.");
    rig.chat.addAttachment(sheet());
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    rig.release();
    await until(() => preparing);
    const later = sheet("ForLater", "attached meanwhile");
    rig.chat.addAttachment(later);
    const pasted = rig.chat.attach({ title: "Pasted", content: "pasted meanwhile", kind: "document" });
    prepare();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.chat.turns[1]!.attachments.map((a) => a.title)).toEqual(["Sheet2", "Host"]);
    expect(sent(rig, 2)).toContain("read after an await");
    expect(sent(rig, 2)).not.toContain("meanwhile");
    expect(rig.chat.attachments).toEqual([later, pasted]);
  });

  it("sends what the host adds before its first await with the waiting message it prepares", async () => {
    const rig = await chatWith(readsFirst(says("Done."), says("Saved.")), {
      beforeSend: async (message) => {
        if (message.text === "Then save the workbook.") rig.chat.attach({ title: "Host", content: "added at once", kind: "document" });
        await Promise.resolve();
      },
    });
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.chat.turns[1]!.attachments.map((a) => a.title)).toEqual(["Host"]);
    expect(sent(rig, 2)).toContain("added at once");
    expect(rig.chat.attachments).toEqual([]);
  });

  it("sends what beforeSend adds to a message that did not wait, and adds it once", async () => {
    const chip = sheet("Both", "once only");
    const rig = await chatWith(script(says("Ok.")), {
      beforeSend: async (message) => {
        await Promise.resolve();
        rig.chat.addAttachment(chip);
        message.attach(chip);
        message.attach({ title: "Host", content: "for this message", kind: "document" });
      },
    });
    await rig.chat.send("Summarise.");

    expect(rig.chat.turns[0]!.attachments.map((a) => a.title)).toEqual(["Both", "Host"]);
    expect(sent(rig, 0).split("once only")).toHaveLength(2);
    expect(sent(rig, 0)).toContain("for this message");
    expect(rig.chat.attachments).toEqual([]);
  });

  it("takes a kept item once", async () => {
    const rig = await chatWith(readsFirst(says("Sheet 3 then.")));
    const running = await startAndHold(rig, "Sum up every sheet.");
    const live = selection({ range: "A1:B2" }, "A1:B2");
    rig.chat.addAttachment(live);
    expect(await rig.chat.pinAttachment(live)).toBeDefined();

    type(rig.chat, "Only sheet 3, please.", () => void rig.chat.submit());
    expect(rig.chat.attachments).toEqual([live]); // the kept chip went with the waiting message
    expect(rig.chat.isPinned(live)).toBe(false);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(sent(rig, 1).split("cells A1:B2")).toHaveLength(2); // the kept item, not the live chip as well
    expect(rig.chat.turns[1]!.attachments.map((a) => a.title)).toEqual(["Selection"]);
  });

  it("puts a kept chip back after a stop unless the item was kept again meanwhile", async () => {
    const rig = await chatWith(readsFirst());
    const running = await startAndHold(rig, "Sum up every sheet.");
    const live = selection({ range: "A1:B2" }, "A1:B2");
    rig.chat.addAttachment(live);
    const kept = await rig.chat.pinAttachment(live);
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    const again = await rig.chat.pinAttachment(live); // the same item, kept again while the message waits
    expect(again).not.toBe(kept);

    rig.chat.stop();
    expect(rig.chat.attachments).toEqual([again, live]); // not the item twice
    rig.release();
    await running.done;
    await settled(rig.chat, 1);
  });

  it("gives chips and skills back at once on a plain Stop", async () => {
    const rig = await chatWith(readsFirst());
    const running = await startAndHold(rig, "Sum up every sheet.");
    const chip = sheet();
    rig.chat.addAttachment(chip);
    rig.chat.skillPicker.pick(summary);
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    expect(rig.chat.attachments).toEqual([]);

    rig.chat.stop();
    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["Then save the workbook.", false]); // before the step has ended
    expect(rig.chat.attachments).toEqual([chip]);
    expect(rig.chat.pickedSkills).toEqual([summary]);
    rig.release();
    await running.done;
    await settled(rig.chat, 1);
    expect(rig.gateway.modelCalls).toHaveLength(1);
    expect([rig.chat.input, rig.chat.attachments.length]).toEqual(["Then save the workbook.", 1]);
  });

  it("never sends a waiting message into another chat", async () => {
    let open: () => void = () => undefined;
    const rig = await chatWith(readsFirst(says("Done."), says("Saved.")), { afterSend: () => open() });
    open = () => rig.chat.newChat();
    const running = await startAndHold(rig, "Sum up every sheet.");
    const chip = sheet();
    rig.chat.addAttachment(chip);
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    rig.release();
    await running.done;
    await settled(rig.chat, 0); // the host opened a new chat after the answer

    expect(rig.gateway.modelCalls).toHaveLength(2);
    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["Then save the workbook.", false]);
    expect(rig.chat.attachments).toEqual([chip]);
  });

  it("keeps what waits when the host's afterSend sends at once", async () => {
    let follow: (() => unknown) | undefined;
    const rig = await chatWith(readsFirst(says("Followed up."), says("Sheet 3."), says("Saved.")), { afterSend: () => once() });
    const once = () => { const now = follow; follow = undefined; void now?.(); };
    follow = () => rig.chat.send("Host follow-up.");
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());
    rig.chat.addAttachment(sheet());
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    rig.release();
    await running.done;
    await settled(rig.chat, 4);

    expect(rig.chat.turns.map((t) => t.userText)).toEqual(["Sum up every sheet.", "Host follow-up.", "Only sheet 3.", "Then save the workbook."]);
    expect(rig.chat.turns.map((t) => t.attachments.length)).toEqual([0, 0, 0, 1]);
    expect(sent(rig, 3)).toContain("whole sheet two");
    expect([rig.chat.input, rig.chat.hasPending, rig.chat.attachments.length]).toEqual(["", false, 0]);
  });

  it("gives back what waits after a stop from outside, when the host's afterSend sends at once", async () => {
    let follow: (() => unknown) | undefined;
    const rig = await chatWith(readsFirst(says("Followed up.")), {
      beforeSend: async () => { await Promise.resolve(); },
      afterSend: () => { const now = follow; follow = undefined; void now?.(); },
    });
    follow = () => rig.chat.send("Host follow-up.");
    const running = await startAndHold(rig, "Sum up every sheet.");
    const chip = sheet();
    rig.chat.addAttachment(chip);
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());

    expect(rig.chat.session!.stop()).toBe(true);
    rig.release();
    await running.done;
    await settled(rig.chat, 2);

    expect(rig.chat.turns.map((t) => [t.userText, t.attachments.length])).toEqual([["Sum up every sheet.", 0], ["Host follow-up.", 0]]);
    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["Only sheet 3.", false]);
    expect(rig.chat.attachments).toEqual([chip]);
    expect(rig.gateway.modelCalls).toHaveLength(2);
  });

  it("sends what waits after the host's afterCommand sends at once", async () => {
    let follow: (() => unknown) | undefined;
    const rig = await chatWith(script(says("Followed up."), says("The summary.")), {
      afterCommand: () => { const now = follow; follow = undefined; void now?.(); },
    }, true);
    follow = () => rig.chat.send("Host follow-up.");
    const command = rig.chat.invokeTool("read_sheet", { sheet: 2 });
    await rig.reached;
    type(rig.chat, "Now the summary.", () => void rig.chat.submit());
    rig.release();
    await command;
    await settled(rig.chat, 3);

    expect(rig.chat.turns.map((t) => t.userText)).toEqual(["read_sheet", "Host follow-up.", "Now the summary."]);
    expect(rig.chat.hasPending).toBe(false);
  });

  it("puts a message the host refuses back, with its chips and what else waits", async () => {
    const rig = await chatWith(readsFirst(says("Done."), says("Saved.")), {
      beforeSend: (message) => {
        if (message.text === "Then save the workbook.") throw new Error("Select a file first.");
      },
    });
    const running = await startAndHold(rig, "Sum up every sheet.");
    const chip = sheet();
    rig.chat.addAttachment(chip);
    type(rig.chat, "Then save the workbook.", () => rig.chat.queue());
    type(rig.chat, "And send it.", () => rig.chat.queue());
    rig.chat.setInput("And close it");
    rig.release();
    await running.done;
    await until(() => !rig.chat.isBusy && !rig.chat.hasPending);

    expect(rig.chat.turns).toHaveLength(1);
    expect(rig.chat.error).toContain("Select a file first.");
    expect(rig.chat.input).toBe("Then save the workbook.\n\nAnd send it.\n\nAnd close it"); // in the order written
    expect(rig.chat.attachments).toEqual([chip]);
  });

  it("gives the waiting messages back when the session is stopped from outside", async () => {
    const rig = await chatWith(readsFirst(says("Never asked.")));
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());

    expect(rig.chat.session!.stop()).toBe(true);
    rig.release();
    await running.done;
    await settled(rig.chat, 1);

    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["Only sheet 3.", false]);
    expect(rig.gateway.modelCalls).toHaveLength(1);
  });

  it("gives them back on Stop everything", async () => {
    const rig = await chatWith(readsFirst(says("Never asked.")));
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());

    const stopping = rig.agent.stopAll();
    rig.release();
    await stopping;
    await running.done;
    await settled(rig.chat, 1);

    expect([rig.chat.input, rig.chat.hasPending]).toEqual(["Only sheet 3.", false]);
    expect(rig.gateway.modelCalls).toHaveLength(1);
  });

  it("sends nothing that waits after the chat is disposed", async () => {
    const rig = await chatWith(readsFirst(says("Never asked.")));
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Only sheet 3.", () => void rig.chat.submit());

    rig.chat.dispose();
    rig.release();
    await running.done;
    await new Promise((r) => setTimeout(r, 20));

    expect(rig.gateway.modelCalls).toHaveLength(1);
  });

  it("sends a message written during a host command after it", async () => {
    const rig = await chatWith(script(says("Ok.")), {}, true);
    const command = rig.chat.invokeTool("read_sheet", { sheet: 2 });
    await rig.reached;

    type(rig.chat, "Now the summary.", () => void rig.chat.submit());
    rig.release();
    await command;
    await settled(rig.chat, 2);

    expect(rig.ran).toEqual([2]);
    expect(sent(rig, 0)).toContain("Now the summary.");
  });

  it("says when a waiting message goes in the chat's language", async () => {
    const rig = await chatWith(readsFirst(), { automaticLanguage: "de" });
    const running = await startAndHold(rig, "Sum up every sheet.");
    type(rig.chat, "Nur Blatt 3.", () => void rig.chat.submit());

    expect(rig.chat.pending[0]!.hint).toBe("Geht nach diesem Schritt");
    rig.chat.stop();
    rig.release();
    await running.done;
  });
});
