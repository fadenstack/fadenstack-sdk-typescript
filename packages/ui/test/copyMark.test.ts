import { describe, expect, it, vi } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool, type AnswerCopy, type AnswerCopyMarker, type MarkedCopy } from "@fadenstack/agents";
import {
  AgentChatViewModel, ApprovalBroker, MemoryClipboard, NoticePart, chineseSimplifiedStrings, englishStrings, frenchStrings, germanStrings, immediateScheduler,
  spanishStrings, type AgentChatOptions, type FileToSave, type MarkdownPart, type PartContext,
} from "@fadenstack/ui";
import { FakeGateway, type FakeModel } from "@fadenstack/testing";
import { testServices } from "./services.js";

/**
 * Copying in the chat goes through the agent's marking (`agent.markCopy`): a marker stands in for the provenance module here, as it is
 * in the .NET tests of the UI (the UI has no reference to the provenance package).
 */
class FakeMarker implements AnswerCopyMarker {
  readonly seen: AnswerCopy[] = [];
  refuse = false;
  /** The marking fails on its own (not a refusal): the provenance service threw. */
  fail = false;
  /** The organisation's server adds no AI marks (`provenance_off`): copied as it is. */
  off = false;
  /** The own AI's device could not sign it: copied as it is. */
  unsigned = false;
  /** Holds the next marking until it is let go, then refuses it. */
  hold: Promise<void> | undefined;

  async mark(copy: AnswerCopy): Promise<MarkedCopy> {
    this.seen.push(copy);
    const hold = this.hold;
    if (hold) {
      this.hold = undefined;
      await hold;
      return { text: copy.text, marked: false, refused: true };
    }
    if (this.fail) throw new Error("the marking failed");
    if (this.refuse) return { text: copy.text, marked: false, refused: true };
    if (this.off) return { text: copy.text, ...(copy.html && !copy.file ? { html: copy.html } : {}), marked: false, markingOff: true };
    if (this.unsigned) return { text: copy.text, ...(copy.html && !copy.file ? { html: copy.html } : {}), marked: false, unsigned: true };
    if (copy.file && copy.mediaType === "text/csv") return { text: copy.text, marked: false, recordId: "r-1" };
    if (copy.file) return { text: `---\nai-generated: true\n---\n${copy.text}`, marked: true, recordId: "r-1" };
    if (copy.code) return { text: copy.text, ...(copy.html ? { html: copy.html } : {}), marked: false, exemptBecause: "code" };
    return { text: copy.text, ...(copy.html ? { html: `<span data-ai-generated="r-1">${copy.html}</span>` } : {}), marked: true, recordId: "r-1" };
  }
}

async function chat(model: FakeModel, marker: FakeMarker | undefined, options: Partial<AgentChatOptions> = {}) {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], model });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  let builder = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals)
    .addTools(defineTool({ name: "noop", toolClass: "read", run: () => "" }));
  if (marker) builder = builder.useAnswerCopyMarker(() => marker);
  const clipboard = new MemoryClipboard();
  const saved: FileToSave[] = [];
  const vm = new AgentChatViewModel(builder.build(), approvals, {
    ...testServices(), scheduler: immediateScheduler, clipboard, saveFile: (f) => void saved.push(f), ...options,
  });
  await vm.initialize();
  return { vm, clipboard, saved };
}

describe("copying an answer", () => {
  it("puts the text as it was and the marked HTML on the clipboard, and says Copied", async () => {
    const marker = new FakeMarker();
    const { vm, clipboard } = await chat(() => ({ text: "Hello **Jane**" }), marker);
    await vm.send("Greet Jane.");
    const turn = vm.turns[0]!;

    await turn.copy();

    expect(clipboard.lastText).toBe("Hello **Jane**");
    expect(clipboard.lastHtml).toBe('<span data-ai-generated="r-1"><p>Hello <strong>Jane</strong></p></span>');
    expect(marker.seen[0]).toMatchObject({ text: "Hello **Jane**", chat: vm.currentSessionId, turn: turn.id });
    expect(turn.copyStatus).toBe("Copied");
    expect(turn.copyRefused).toBe(false);
  });

  it("copies the text and its HTML as before without a marker", async () => {
    const { vm, clipboard } = await chat(() => ({ text: "Copy me" }), undefined);
    await vm.send("x");
    await vm.turns[0]!.copy();
    expect([clipboard.lastText, clipboard.lastHtml]).toEqual(["Copy me", "<p>Copy me</p>"]);
  });

  it("copies nothing when the policy refuses, and says why", async () => {
    const marker = new FakeMarker();
    marker.refuse = true;
    const { vm, clipboard } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("x");
    const turn = vm.turns[0]!;

    await turn.copy();

    expect(clipboard.lastText).toBeUndefined();
    expect(turn.copyStatus).toBe("Not copied: it could not be marked as AI-generated. Try again later.");
    expect(turn.copyRefused).toBe(true);
  });

  it("keeps a refused copy's message until the person closes it (0.3.4)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const marker = new FakeMarker();
      marker.refuse = true;
      const { vm } = await chat(() => ({ text: "Hello" }), marker);
      await vm.send("x");
      const turn = vm.turns[0]!;

      await turn.copy();

      vi.advanceTimersByTime(5000);
      expect(turn.copyStatus).toBe("Not copied: it could not be marked as AI-generated. Try again later."); // a sentence to read
      expect(turn.copyRefused).toBe(true);
      vi.advanceTimersByTime(10 * 60_000); // no time limit (WCAG 2.2.1)
      expect(turn.copyStatus).toBe("Not copied: it could not be marked as AI-generated. Try again later.");
      expect(turn.canCloseCopyStatus).toBe(true);

      turn.closeCopyStatus();

      expect(turn.copyStatus).toBe("");
      expect(turn.copyRefused).toBe(false);
      expect(turn.canCloseCopyStatus).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies without the mark when the server adds none, and keeps the note until the next copy (0.3.4)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const marker = new FakeMarker();
      marker.off = true;
      const { vm, clipboard } = await chat(() => ({ text: "Hello" }), marker);
      await vm.send("x");
      const turn = vm.turns[0]!;

      await turn.copy();

      expect(clipboard.lastText).toBe("Hello");
      expect(turn.copyStatus).toBe("No AI mark: your organisation's server adds no AI marks. Where you use the text, say that it is AI-generated.");
      expect(turn.copyRefused).toBe(false);
      vi.advanceTimersByTime(10 * 60_000);
      expect(turn.copyStatus).not.toBe(""); // a sentence to read: no time limit
      expect(turn.canCloseCopyStatus).toBe(true);

      marker.off = false;
      await turn.copy();

      expect(turn.copyStatus).toBe("Copied");
      expect(turn.canCloseCopyStatus).toBe(false); // a tick, not a sentence: it goes by itself
      vi.advanceTimersByTime(3000);
      expect(turn.copyStatus).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies without the mark when the own AI's device cannot sign it, and says so for longer (0.3.4)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const marker = new FakeMarker();
      marker.unsigned = true;
      const { vm, clipboard } = await chat(() => ({ text: "Hello" }), marker);
      await vm.send("x");
      const turn = vm.turns[0]!;

      await turn.copy();

      expect(clipboard.lastText).toBe("Hello");
      expect(turn.copyStatus).toBe("No AI mark: it could not be signed. Where you use the text, say that it is AI-generated.");
      expect(turn.copyRefused).toBe(false);
      vi.advanceTimersByTime(5000);
      expect(turn.copyStatus).not.toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the later copy's result when an earlier, slower copy ends after it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const marker = new FakeMarker();
      const { vm } = await chat(() => ({ text: "Hello" }), marker);
      await vm.send("x");
      const turn = vm.turns[0]!;
      let letGo!: () => void;
      marker.hold = new Promise<void>((resolve) => (letGo = resolve));

      const slow = turn.copy(); // held, then refused
      await turn.copy(); // copied

      expect(turn.copyStatus).toBe("Copied");
      letGo();
      await slow;
      expect(turn.copyStatus).toBe("Copied");
      expect(turn.copyRefused).toBe(false);
      vi.advanceTimersByTime(3000);
      expect(turn.copyStatus).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies nothing when the marking fails on its own, and says why (0.3.4)", async () => {
    const marker = new FakeMarker();
    marker.fail = true;
    const { vm, clipboard } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("x");
    const turn = vm.turns[0]!;

    await turn.copy();

    expect(clipboard.lastText).toBeUndefined();
    expect(turn.copyRefused).toBe(true);
  });

  it("marks a copied table, and copies a code block as it is, recorded as code", async () => {
    const marker = new FakeMarker();
    const { vm, clipboard } = await chat(() => ({ text: "| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x = 1;\n```" }), marker);
    await vm.send("x");
    const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;
    const table = part.blocks.find((b) => b.kind === "table")!;

    expect(await part.copyTable(table as Parameters<MarkdownPart["copyTable"]>[0])).toBe("copied");
    expect(clipboard.lastText).toBe("A\tB\n1\t2");
    expect(clipboard.lastHtml).toBe('<span data-ai-generated="r-1"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></span>');
    expect(marker.seen.at(-1)).toMatchObject({ turn: vm.turns[0]!.id });

    expect(await part.copyCode("let x = 1;")).toBe("copied");
    expect(marker.seen.at(-1)).toMatchObject({ text: "let x = 1;", code: true });
    expect([clipboard.lastText, clipboard.lastHtml]).toEqual(["let x = 1;", undefined]);
  });

  it("refuses the copy of a table too", async () => {
    const marker = new FakeMarker();
    marker.refuse = true;
    const { vm, clipboard } = await chat(() => ({ text: "| A |\n|---|\n| 1 |" }), marker);
    await vm.send("x");
    const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;
    expect(await part.copyTable(part.blocks.find((b) => b.kind === "table") as Parameters<MarkdownPart["copyTable"]>[0])).toBe("refused");
    expect(clipboard.lastText).toBeUndefined();
  });
});

describe("saving a chat as Markdown", () => {
  it("is marked in its front matter through the agent's marking", async () => {
    const marker = new FakeMarker();
    const { vm, saved } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("Hi");

    await vm.saveChatMarkdown();

    expect(marker.seen.at(-1)).toMatchObject({ file: true, chat: vm.currentSessionId, turn: vm.turns[0]!.id });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.content).toMatch(/^---\nai-generated: true\n---\n# Hi/);
  });

  it("saves nothing when the policy refuses, and says so", async () => {
    const marker = new FakeMarker();
    marker.refuse = true;
    const { vm, saved } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("Hi");

    await vm.saveChatMarkdown();

    expect(saved).toEqual([]);
    expect(vm.error).toBe("Not saved: it could not be marked as AI-generated. Try again later.");
  });

  it("saves without the mark when the server adds none, and says so (0.3.4)", async () => {
    const marker = new FakeMarker();
    marker.off = true;
    const { vm, saved } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("Hi");

    await vm.saveChatMarkdown();

    expect(saved).toHaveLength(1);
    expect(saved[0]!.content).toMatch(/^# Hi/);
    expect(vm.error).toBe("No AI mark: your organisation's server adds no AI marks. Where you use the text, say that it is AI-generated.");
  });

  it("saves without the mark when the own AI's device cannot sign it, and says so (0.3.4)", async () => {
    const marker = new FakeMarker();
    marker.unsigned = true;
    const { vm, saved } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("Hi");

    await vm.saveChatMarkdown();

    expect(saved).toHaveLength(1);
    expect(vm.error).toBe("No AI mark: it could not be signed. Where you use the text, say that it is AI-generated.");
  });

  it("saves nothing when the marking fails on its own, and says so (0.3.4)", async () => {
    const marker = new FakeMarker();
    marker.fail = true;
    const { vm, saved } = await chat(() => ({ text: "Hello" }), marker);
    await vm.send("Hi");

    await vm.saveChatMarkdown();

    expect(saved).toEqual([]);
    expect(vm.error).toBe("Not saved: it could not be marked as AI-generated. Try again later.");
  });
});

describe("downloading a table as CSV (0.3.4)", () => {
  const table = "| A | B |\n|---|---|\n| 1 | 2 |";

  it("saves the CSV as it is, once its record is signed through the agent's marking", async () => {
    const marker = new FakeMarker();
    const { vm, saved } = await chat(() => ({ text: table }), marker);
    await vm.send("x");
    const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;

    expect(await part.downloadTableCsv(part.blocks.find((b) => b.kind === "table") as Parameters<MarkdownPart["downloadTableCsv"]>[0])).toBe("saved");

    expect(saved).toEqual([{ name: "table.csv", type: "text/csv", content: "\uFEFFA,B\r\n1,2\r\n" }]);
    expect(marker.seen.at(-1)).toEqual({ text: "\uFEFFA,B\r\n1,2\r\n", file: true, mediaType: "text/csv", chat: vm.currentSessionId, turn: vm.turns[0]!.id });
  });

  it("saves the CSV without its record when the server adds no marks, and says unmarked", async () => {
    const marker = new FakeMarker();
    marker.off = true;
    const { vm, saved } = await chat(() => ({ text: table }), marker);
    await vm.send("x");
    const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;
    expect(await part.downloadTableCsv(part.blocks.find((b) => b.kind === "table") as Parameters<MarkdownPart["downloadTableCsv"]>[0])).toBe("unmarked");
    expect(saved.map((f) => f.content)).toEqual(["\uFEFFA,B\r\n1,2\r\n"]);
  });

  it("saves the CSV without its record when the own AI's device cannot sign it, and says unsigned", async () => {
    const marker = new FakeMarker();
    marker.unsigned = true;
    const { vm, saved } = await chat(() => ({ text: table }), marker);
    await vm.send("x");
    const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;
    expect(await part.downloadTableCsv(part.blocks.find((b) => b.kind === "table") as Parameters<MarkdownPart["downloadTableCsv"]>[0])).toBe("unsigned");
    expect(saved.map((f) => f.content)).toEqual(["\uFEFFA,B\r\n1,2\r\n"]);
  });

  for (const how of ["refuse", "fail"] as const) {
    it(`saves nothing when the record cannot be made (${how})`, async () => {
      const marker = new FakeMarker();
      marker[how] = true;
      const { vm, saved } = await chat(() => ({ text: table }), marker);
      await vm.send("x");
      const part = vm.turns[0]!.parts.find((p): p is MarkdownPart => p.kind === "markdown")!;
      expect(await part.downloadTableCsv(part.blocks.find((b) => b.kind === "table") as Parameters<MarkdownPart["downloadTableCsv"]>[0])).toBe("refused");
      expect(saved).toEqual([]);
    });
  }
});

describe("the notice for marking switched off on the server (0.3.4)", () => {
  it("shows the panel's words in its language, not the server's message", () => {
    const context = { strings: englishStrings, clipboard: { setText: async () => undefined }, locale: "en", previewLength: 100, now: () => new Date() } as PartContext;
    const notice = NoticePart.from({ outcome: "provenance_off", stage: "tool", category: "provenance", message: "the server's words" }, context);
    expect(notice).toMatchObject({
      severity: "info", title: "Placed without an AI mark",
      message: "Your organisation's server adds no AI marks. Where you use the text, say that it is AI-generated.",
    });
  });

  it("shows the own AI's unsigned notice in the panel's words (0.3.4)", () => {
    const context = { strings: englishStrings, clipboard: { setText: async () => undefined }, locale: "en", previewLength: 100, now: () => new Date() } as PartContext;
    const notice = NoticePart.from({ outcome: "provenance_unsigned", stage: "tool", category: "provenance", message: "the pipeline's words" }, context);
    expect(notice).toMatchObject({
      severity: "info", title: "Placed without an AI mark",
      message: "It could not be signed. Where you use the text, say that it is AI-generated.",
    });
  });

  it("does not show provenance_policy_unread: the app gets it, the panel does not (0.3.4)", async () => {
    const { vm } = await chat(() => ({ text: "Hello" }), new FakeMarker());
    await vm.send("x");
    const turn = vm.turns[0]!;
    const before = turn.parts.length;
    turn.addNotice({ outcome: "provenance_policy_unread", stage: "tool", category: "provenance", message: "the rule could not be read" });
    expect(turn.parts.length).toBe(before);
    turn.addNotice({ outcome: "provenance_off", stage: "tool", category: "provenance", message: "x" });
    expect(turn.parts.length).toBe(before + 1);
  });

  it("is in every language, with the refusal texts", () => {
    for (const strings of [englishStrings, germanStrings, frenchStrings, spanishStrings, chineseSimplifiedStrings]) {
      expect(strings.noticeTitles["provenance_off"]).toBeTruthy();
      expect(strings.markingSwitchedOff).toBeTruthy();
      expect(strings.unmarkedNote).toBeTruthy();
      expect(strings.unsignedNote).toBeTruthy();
      expect(strings.csvUnsignedNote).toBeTruthy();
      expect(strings.markingUnsigned).toBeTruthy();
      expect(strings.noticeTitles["provenance_unsigned"]).toBe(strings.noticeTitles["provenance_off"]);
      expect(strings.noticeTitles["provenance_policy_unread"]).toBeUndefined();
      expect(strings.downloadRefused).toBeTruthy();
      expect(new Set([strings.copyRefused, strings.exportRefused, strings.downloadRefused]).size).toBe(3);
    }
    expect(germanStrings.noticeTitles["provenance_off"]).toBe("Ohne KI-Kennzeichen eingefügt");
  });
});
