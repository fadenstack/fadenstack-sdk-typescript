// @vitest-environment jsdom
// A table's buttons when the AI mark could not be made or the server adds none (0.3.4): both skins say so, the same way.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MarkdownPart, englishStrings, type PartContext } from "@fadenstack/ui";
import { Markdown as ReactMarkdown } from "@fadenstack/ui-react";
import { Markdown as VueMarkdown } from "@fadenstack/ui-vue";

import { normalize } from "./helpers.js";

afterEach(() => cleanup());

const context = { strings: englishStrings, clipboard: { setText: async () => undefined }, locale: "en", previewLength: 100, now: () => new Date() } as PartContext;
const blocks = new MarkdownPart(context, "| A | B |\n|---|---|\n| 1 | 2 |").blocks;
const NOTE = "No AI mark: your organisation's server adds no AI marks. Where you use the text, say that it is AI-generated.";

async function click(result: string, button: string) {
  const act1 = () => Promise.resolve(result);
  const react = render(createElement(ReactMarkdown, { blocks, strings: englishStrings, onDownloadTable: act1, onCopyTable: act1 }));
  const vue = mount(VueMarkdown, { props: { blocks, strings: englishStrings, downloadTable: act1, copyTable: act1 }, attachTo: document.body });
  await act(async () => {
    fireEvent.click(react.container.querySelector(`button[aria-label="${button}"]`)!);
  });
  await vue.find(`button[aria-label="${button}"]`).trigger("click");
  await flushPromises();
  await act(async () => {});
  return { react: react.container, vue: vue.element as Element, unmount: () => vue.unmount() };
}

const said = (root: Element) => [...root.querySelectorAll(".fdn-md-table-bar .fdn-copy-status")].map((e) => [e.getAttribute("role"), e.textContent]);

describe("a table's download and copy, when the mark cannot be made or the server adds none", () => {
  const cases: [string, string, string[][]][] = [
    ["refused", englishStrings.downloadCsv, [["alert", "Not downloaded: the AI record for this table could not be made. Try again later."]]],
    ["unmarked", englishStrings.downloadCsv, [["status", NOTE]]],
    ["saved", englishStrings.downloadCsv, []],
    ["unmarked", englishStrings.copyTable, [["status", NOTE]]],
    ["unsigned", englishStrings.downloadCsv, [["status", "No AI record: it could not be signed. Where you use the table, say that it is AI-generated."]]],
    ["unsigned", englishStrings.copyTable, [["status", "No AI mark: it could not be signed. Where you use the text, say that it is AI-generated."]]],
    ["refused", englishStrings.copyTable, [["alert", "Not copied: it could not be marked as AI-generated. Try again later."]]],
  ];
  for (const [result, button, expected] of cases) {
    it(`${button}: ${result}`, async () => {
      const shown = await click(result, button);
      expect(said(shown.react)).toEqual(expected);
      expect(said(shown.vue)).toEqual(expected);
      expect(normalize(shown.vue)).toBe(normalize(shown.react.firstElementChild!));
      shown.unmount();
    });
  }
});

describe("a table's refusal stays as long as a note", () => {
  const cases: [string, string][] = [
    [englishStrings.downloadCsv, "Not downloaded: the AI record for this table could not be made. Try again later."],
    [englishStrings.copyTable, "Not copied: it could not be marked as AI-generated. Try again later."],
  ];
  for (const [button, refusal] of cases) {
    it(`${button}: still said after 3.5 s, gone after 12 s`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const shown = await click("refused", button);
        const after = async (ms: number) => {
          await act(async () => {
            vi.advanceTimersByTime(ms);
          });
          await flushPromises();
        };
        await after(3500); // longer than "Copied": a sentence to read
        expect(said(shown.react)).toEqual([["alert", refusal]]);
        expect(said(shown.vue)).toEqual([["alert", refusal]]);
        await after(9000);
        expect(said(shown.react)).toEqual([]);
        expect(said(shown.vue)).toEqual([]);
        shown.unmount();
      } finally {
        vi.useRealTimers();
      }
    });
  }
});
