// @vitest-environment jsdom
// The Vue skin draws the same markup as the React skin, so one stylesheet (@fadenstack/ui-web) fits both: each
// state of a chat is rendered by both panels, from the same view model, and compared element by element.
import { act, cleanup, render } from "@testing-library/react";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { ApprovalPart, AttachmentViewModel, CitationsPart, MemoryPromptStore, ToolCallPart, germanStrings, withStrings, type AgentChatViewModel, type TurnLease } from "@fadenstack/ui";
import { AgentAvatar as ReactAvatar, ChatPanel as ReactPanel } from "@fadenstack/ui-react";
import { AgentAvatar as VueAvatar, ChatPanel as VuePanel } from "@fadenstack/ui-vue";

import { chatWith, normalize, readFillAnswer, waitUntil } from "./helpers.js";

let wrappers: VueWrapper[] = [];
afterEach(() => {
  cleanup();
  for (const w of wrappers) w.unmount();
  wrappers = [];
});

/** Both panels on the same chat, kept up to date; `same()` compares them now. */
function both(chat: AgentChatViewModel) {
  const react = render(createElement(ReactPanel, { chat }));
  const vue = mount(VuePanel, { props: { chat }, attachTo: document.body });
  wrappers.push(vue);
  return {
    async same(): Promise<void> {
      await act(async () => {});
      await flushPromises();
      expect(normalize(vue.element)).toBe(normalize(react.container.firstElementChild!));
    },
  };
}

describe("the Vue panel draws what the React panel draws", () => {
  it("for an empty chat: the agent, its greeting and suggestions", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }));
    await both(chat).same();
  });

  it("through a turn: tool lines, an approval card, reasoning, references and every kind of Markdown", async () => {
    const { chat } = await chatWith(readFillAnswer);
    const panels = both(chat);
    const sending = chat.send("Fill my name");
    await waitUntil(() => chat.turns[0]?.parts.some((p) => p instanceof ApprovalPart) ?? false);
    await panels.same();
    (chat.turns[0]!.parts.find((p) => p instanceof ApprovalPart) as ApprovalPart).allow();
    await sending;
    await panels.same();
    for (const part of chat.turns[0]!.parts) if ("toggle" in part && typeof part.toggle === "function") (part.toggle as () => void)();
    await panels.same();
  });

  it("for an opened server tool line: the danger badge and the arguments its card showed", async () => {
    const argumentsEvent = { arguments: '{"page":7', argumentsTruncated: true as const };
    const { chat } = await chatWith(() => ({
      gatewayTool: { name: "wiki_delete", approval: { message: "Deleting needs your OK.", toolClass: "destructive", argumentsEvent } },
      text: "Done.",
    }));
    const panels = both(chat);
    const sending = chat.send("Delete page 7.");
    await waitUntil(() => chat.turns[0]?.parts.some((p) => p instanceof ApprovalPart) ?? false);
    (chat.turns[0]!.parts.find((p) => p instanceof ApprovalPart) as ApprovalPart).allow();
    await sending;
    (chat.turns[0]!.parts.find((p) => p instanceof ToolCallPart) as ToolCallPart).toggle();
    await panels.same();
    const details = document.querySelector(".fdn-tool-details")!;
    expect(details.querySelector(".fdn-tool-source .fdn-badge.fdn-class-destructive")!.textContent).toBe("Server tool");
    expect(details.querySelector("pre")!.textContent).toBe('{"page":7');
    expect(details.querySelector(".fdn-tool-args-note")!.textContent).toBe("The arguments are shortened.");
  });

  it("for the sources card: links and plain rows, open and folded", async () => {
    const sources = [{ title: "Search results", url: "https://github.com/s" }, { source: "notes.docx", chunk: 2 }];
    const { chat } = await chatWith(() => ({ text: "Done.", events: [{ type: "CUSTOM", name: "faden.citations", value: { sources } }] }));
    const panels = both(chat);
    await chat.send("Search.");
    await panels.same();
    expect(document.querySelector(".fdn-sources a.fdn-source")).toBeTruthy();
    (chat.turns[0]!.parts.find((p) => p instanceof CitationsPart) as CitationsPart).toggle();
    await panels.same();
  });

  it("for chips in the composer, implicit and removable", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }));
    const panels = both(chat);
    const page = new AttachmentViewModel({ title: "example.com", subtitle: "page", implicit: true, resolve: () => Promise.resolve(undefined) });
    chat.addAttachment(page);
    chat.attach({ title: "Selection", content: "Hello", kind: "selection" });
    chat.setInput("Explain");
    await panels.same();
    page.toggle();
    await panels.same();
    // An email the host offers to keep: its + and x, then the kept chip beside it, and the chip moved on to the next email.
    const mail = new AttachmentViewModel({ title: "Email A", subtitle: "Thunderbird", implicit: true, pinnable: true, id: "a",
      resolve: () => Promise.resolve({ title: "Email A", content: "Body of email A", kind: "email" }) });
    chat.addAttachment(mail);
    await panels.same();
    await chat.pinAttachment(mail);
    await panels.same();
    mail.update("Email B", "Thunderbird", "b");
    await panels.same();
  });

  it("for the skill picker, a picked skill and a picture, in the composer and in the sent message", async () => {
    const skills = [
      { slug: "reply", name: "Reply in our style", description: "Answers a mail the way we write" },
      { slug: "check", name: "Contract check" },
    ];
    const { chat } = await chatWith(() => ({ text: "ok" }), {}, "write", true, { skills, vision: true });
    const panels = both(chat);
    chat.setInput("Answer $");
    await waitUntil(() => chat.skillPicker.options.length === 2);
    await panels.same();
    chat.skillPicker.move(1);
    chat.setInput("Answer $nothing-like-it");
    await panels.same();
    chat.setInput("Answer $rep");
    chat.skillPicker.pick();
    chat.attachPicture({ dataUrl: "data:image/jpeg;base64,/9j/", title: "Screenshot" });
    await panels.same();
    await chat.send();
    await panels.same();
  });

  it("for the prompt picker (prompts and skills, only prompts, none saved, no match), and Save as prompt on a sent message", async () => {
    const prompts = new MemoryPromptStore();
    const empty = await chatWith(() => ({ text: "ok" }), { prompts: new MemoryPromptStore() });
    const emptyPanels = both(empty.chat);
    empty.chat.setInput("$");
    await waitUntil(() => empty.chat.skillPicker.hasPromptStore);
    await emptyPanels.same();

    await prompts.save("Summarise this page in five points");
    await prompts.save("Antworte freundlich auf diese Mail\nund kurz");
    const skills = [{ slug: "reply", name: "Reply in our style", description: "Answers a mail the way we write" }];
    const { chat } = await chatWith(() => ({ text: "ok" }), { prompts }, "write", true, { skills });
    const panels = both(chat);
    chat.setInput("Answer $");
    await waitUntil(() => chat.skillPicker.entries.length === 3);
    await panels.same();
    chat.skillPicker.move(-1);
    await panels.same();
    chat.setInput("Answer $nothing-like-it");
    await panels.same();
    chat.setInput("Answer $mail");
    await panels.same();
    chat.skillPicker.close();
    await chat.send("Save me");
    await panels.same();

    const promptsOnly = await chatWith(() => ({ text: "ok" }), { prompts, strings: germanStrings, locale: "de-DE" });
    const onlyPanels = both(promptsOnly.chat);
    promptsOnly.chat.setInput("$");
    await waitUntil(() => promptsOnly.chat.skillPicker.promptOptions.length === 2);
    await onlyPanels.same();
  });

  it("for a refused message, a failed tool and history", async () => {
    let refuse = true;
    const { chat } = await chatWith(() => (refuse ? { refuse: { stage: "input", message: "Customer data stays here." } }
      : { toolCalls: [{ name: "missing_tool" }], text: "Tried." }));
    const panels = both(chat);
    await chat.send("Our customer list");
    await panels.same();
    refuse = false;
    await chat.send("Try a tool");
    await chat.toggleHistory();
    await panels.same();
    expect(chat.turns[1]!.parts.some((p) => p instanceof ToolCallPart)).toBe(true);
  });

  it("in German, and right to left", async () => {
    const { chat } = await chatWith(() => ({ text: "Hallo **Welt**" }), { strings: germanStrings, locale: "de-DE" });
    const panels = both(chat);
    await chat.send("Hallo");
    await panels.same();
    expect(document.querySelector(".fdn-chat")!.getAttribute("lang")).toBe("de");

    const rtl = await chatWith(() => ({ text: "שלום" }), { strings: withStrings({ language: "he", direction: "rtl", send: "שלח" }) });
    const rtlPanels = both(rtl.chat);
    await rtl.chat.send("שלום");
    await rtlPanels.same();
  });
});

describe("the Tools view and the settings' new items draw the same in both panels", () => {
  const serverTools = [
    { name: "mcp.github.search", server: "github", description: "Searches issues\nand <b>pull</b> requests", allowed: true, enabled: true },
    { name: "mcp.github.merge", server: "github", description: "Merges", allowed: false, enabled: true },
    { name: "mcp.wiki.read", server: "wiki", description: "Reads a page ".repeat(80), allowed: true, enabled: false },
  ];

  it("with the settings menu open, loading, loaded, empty, in German, and failed", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }), {}, "write", true, { serverTools });
    const panels = both(chat);
    chat.setSettingsOpen(true);
    await panels.same();
    chat.setToolsOpen(true);
    await panels.same(); // loading
    await waitUntil(() => chat.tools.state === "ready");
    await panels.same();

    const old = await chatWith(() => ({ text: "ok" }), { strings: germanStrings, locale: "de-DE" });
    const oldPanels = both(old.chat);
    old.chat.setToolsOpen(true);
    await waitUntil(() => old.chat.tools.state === "ready");
    await oldPanels.same(); // an older server, German: the empty state
  });
});

describe("the settings draw the same in both panels", () => {
  it("with a choice of languages, and with the language the organisation fixed", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }), { automaticLanguage: "de-DE" });
    const panels = both(chat);
    chat.setSettingsOpen(true);
    await panels.same();
    await chat.setLanguage("zh-Hans");
    chat.setSettingsOpen(true);
    await panels.same();

    const locked = await chatWith(() => ({ text: "ok" }), { lockedLanguage: "es" });
    const lockedPanels = both(locked.chat);
    locked.chat.setSettingsOpen(true);
    await lockedPanels.same();
  });
});

describe("the unmarked-answer setting and notice draw the same in both panels", () => {
  it("off, on, with the notice, and in German", async () => {
    const unmarked = { type: "CUSTOM", name: "faden.unmarked", value: { reason: "allowed-by-administrator" } };
    const { chat } = await chatWith(() => ({ text: "ok", events: [unmarked] }));
    const panels = both(chat);
    chat.setSettingsOpen(true);
    await panels.same();
    expect(document.querySelectorAll('[role="menuitemcheckbox"][aria-checked="false"]')).toHaveLength(2); // one per panel
    await chat.setShowUnmarkedNotice(true);
    await panels.same();
    expect(document.querySelectorAll('[role="menuitemcheckbox"][aria-checked="true"]')).toHaveLength(2);
    await chat.send("Hi");
    await panels.same();
    expect(document.body.textContent).toContain("Answer without an AI mark");

    const german = await chatWith(() => ({ text: "ok", events: [unmarked] }), { strings: germanStrings });
    const germanPanels = both(german.chat);
    await german.chat.setShowUnmarkedNotice(true);
    await german.chat.send("Hallo");
    german.chat.setSettingsOpen(true);
    await germanPanels.same();
  });
});

describe("About and the Fadenstack link draw the same in both panels", () => {
  it("with About open, the footer link, a host's refSource, and without branding", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }), { refSource: "office" });
    const panels = both(chat);
    await panels.same();
    chat.setAboutOpen(true);
    await panels.same();
    expect(document.querySelectorAll(".fdn-about a[href*='ref=office-about']")).toHaveLength(8);

    const plain = await chatWith(() => ({ text: "ok" }), { branding: false, strings: germanStrings });
    const plainPanels = both(plain.chat);
    plain.chat.setSettingsOpen(true);
    await plainPanels.same();
    plain.chat.setAboutOpen(true);
    await plainPanels.same();

    const alone = await chatWith(() => ({ text: "ok" }), { strings: { aiNotice: "" } });
    await both(alone.chat).same();
  });
});

describe("Report a problem draws the same in both panels", () => {
  it("opened from About, with a policy address, without one, with an error from a failed turn, and in German", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }), { supportEmail: "unused@app.example" });
    const panels = both(chat);
    chat.setAboutOpen(true);
    await panels.same(); // About with its second button
    chat.openReportProblem();
    await panels.same(); // governed without the key: IT to ask, the Help link, no mail
    expect(document.querySelectorAll('[role="dialog"][aria-label="Report a problem"]')).toHaveLength(2); // one per panel
    expect(document.querySelectorAll('textarea[readonly][aria-label="This report contains:"]')).toHaveLength(2);

    const failed = await chatWith(() => ({ badRequest: { code: "picture_type_not_allowed", message: "x" } }));
    const failedPanels = both(failed.chat);
    await failed.chat.send("Hi");
    await failedPanels.same(); // the link on the error
    expect(document.querySelectorAll(".fdn-status .fdn-link")).toHaveLength(2);
    failed.chat.turns[0]!.reportProblem();
    await failedPanels.same();

    const german = await chatWith(() => ({ text: "ok" }), { strings: germanStrings });
    const germanPanels = both(german.chat);
    german.chat.openReportProblem({ code: "agent_disabled", requestId: "req-1" });
    await germanPanels.same();
  });
});

describe("the thinking pill and the slot line draw the same in both panels", () => {
  it("closed, with its menu open, after a pick, under a maximum, and in German", async () => {
    const { chat } = await chatWith(() => ({ text: "ok" }));
    const panels = both(chat);
    await panels.same();
    chat.setReasoningMenuOpen(true);
    await panels.same();
    await chat.selectReasoning("medium");
    await panels.same();
    chat.setReasoningMenuOpen(true);
    await panels.same();
    expect(document.querySelectorAll('.fdn-reasoning [role="menuitemradio"][aria-checked="true"]')).toHaveLength(2); // one per panel

    const capped = await chatWith(() => ({ text: "ok" }), {}, "write", true, { ui: { reasoning: { max: "low" } } });
    const cappedPanels = both(capped.chat);
    capped.chat.setReasoningMenuOpen(true);
    await cappedPanels.same();

    const german = await chatWith(() => ({ text: "ok" }), { strings: germanStrings });
    const germanPanels = both(german.chat);
    german.chat.setReasoningMenuOpen(true);
    await germanPanels.same();
  });

  it("while the turn gate holds a turn", async () => {
    let release!: (lease: TurnLease) => void;
    let entered = false;
    const { chat } = await chatWith(() => ({ text: "ok" }), { turnGate: () => { entered = true; return new Promise<TurnLease>((r) => { release = r; }); } });
    const panels = both(chat);
    const sending = chat.send("Go");
    await waitUntil(() => entered);
    await panels.same();
    expect(document.body.textContent).toContain("Waiting for a free slot");
    release(() => undefined);
    await sending;
    await panels.same();
  });
});

describe("the Vue avatar draws what the React avatar draws", () => {
  it.each([
    [{}], [{ size: 24 }], [{ variant: "mono" as const }], [{ variant: "mono" as const, size: 24 }], [{ color: "#0E9F9A" }],
    [{ label: "Page assistant" }],
  ])("%o", (props) => {
    const react = render(createElement(ReactAvatar, props));
    const vue = mount(VueAvatar, { props });
    wrappers.push(vue);
    expect(normalize(vue.element)).toBe(normalize(react.container.firstElementChild!));
  });
});
