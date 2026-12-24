// @vitest-environment jsdom
// The line under an answer after a copy (0.3.4): a refusal or a note stays until the person closes it (WCAG 2.2.1). Both skins draw the
// same Close button, and closing puts the focus back on that answer's Copy button.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool, type AnswerCopy, type AnswerCopyMarker, type MarkedCopy } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, MemoryClipboard, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel as ReactPanel } from "@fadenstack/ui-react";
import { ChatPanel as VuePanel } from "@fadenstack/ui-vue";
import { FakeGateway } from "@fadenstack/testing";

import { normalize, testServices } from "./helpers.js";

let wrappers: VueWrapper[] = [];
afterEach(() => {
  cleanup();
  for (const w of wrappers) w.unmount();
  wrappers = [];
});

class RefusingMarker implements AnswerCopyMarker {
  refuse = true;
  async mark(copy: AnswerCopy): Promise<MarkedCopy> {
    return this.refuse ? { text: copy.text, marked: false, refused: true } : { text: copy.text, marked: true, recordId: "r-1" };
  }
}

async function refusingChat(marker: RefusingMarker) {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page assistant" }], model: () => ({ text: "Hello" }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals)
    .addTools(defineTool({ name: "noop", toolClass: "read", run: () => "" })).useAnswerCopyMarker(() => marker).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, clipboard: new MemoryClipboard() });
  await chat.initialize();
  await chat.send("x");
  return chat;
}

const REFUSAL = "Not copied: it could not be marked as AI-generated. Try again later.";
const line = (root: Element) => root.querySelector(".fdn-turn .fdn-copy-line");

describe("a refused copy's line under the answer", () => {
  it("has a Close button in both skins; Close removes the line and puts the focus on that answer's Copy button", async () => {
    const marker = new RefusingMarker();
    const chat = await refusingChat(marker);
    const react = render(createElement(ReactPanel, { chat }));
    const vue = mount(VuePanel, { props: { chat }, attachTo: document.body });
    wrappers.push(vue);
    const roots = [react.container.firstElementChild!, vue.element as Element];
    const settle = async () => {
      await act(async () => {});
      await flushPromises();
    };
    await settle();
    for (const root of roots) expect(line(root)!.querySelector('button[aria-label="Close"]')).toBeNull();

    await act(async () => {
      fireEvent.click(roots[0]!.querySelector('.fdn-turn-actions button[aria-label="Copy"]')!);
    });
    await settle();

    for (const root of roots) {
      expect(line(root)!.querySelector(".fdn-copy-status")!.textContent).toBe(REFUSAL);
      expect(line(root)!.querySelector('button[aria-label="Close"]')!.getAttribute("title")).toBe("Close");
    }
    expect(normalize(roots[1]!)).toBe(normalize(roots[0]!));

    for (const root of roots.slice().reverse()) {
      marker.refuse = true;
      await act(async () => {
        fireEvent.click(root.querySelector('.fdn-turn-actions button[aria-label="Copy"]')!);
      });
      await settle();
      await act(async () => {
        fireEvent.click(line(root)!.querySelector('button[aria-label="Close"]')!);
      });
      await settle();
      expect(chat.turns[0]!.copyStatus).toBe("");
      for (const r of roots) {
        expect(line(r)!.querySelector(".fdn-copy-status")!.textContent).toBe("");
        expect(line(r)!.querySelector('button[aria-label="Close"]')).toBeNull();
      }
      expect(document.activeElement).toBe(root.querySelector('.fdn-turn-actions button[aria-label="Copy"]'));
    }
    expect(normalize(roots[1]!)).toBe(normalize(roots[0]!));
  });
});
