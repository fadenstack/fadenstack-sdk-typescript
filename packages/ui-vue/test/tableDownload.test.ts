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

describe("a table's refusal or note stays until the person closes it (WCAG 2.2.1)", () => {
  const cases: [string, string, string][] = [
    ["refused", englishStrings.downloadCsv, "Not downloaded: the AI record for this table could not be made. Try again later."],
    ["refused", englishStrings.copyTable, "Not copied: it could not be marked as AI-generated. Try again later."],
    ["unmarked", englishStrings.downloadCsv, NOTE],
    ["unsigned", englishStrings.copyTable, "No AI mark: it could not be signed. Where you use the text, say that it is AI-generated."],
  ];
  for (const [result, button, sentence] of cases) {
    it(`${button}: ${result} still said after 10 minutes; Close removes it and puts the focus back on the button`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const shown = await click(result, button);
        await act(async () => {
          vi.advanceTimersByTime(10 * 60_000);
        });
        await flushPromises();
        for (const root of [shown.react, shown.vue]) {
          expect(said(root).map(([, text]) => text)).toEqual([sentence]);
          const close = root.querySelector<HTMLButtonElement>('.fdn-md-table-bar button[aria-label="Close"]')!;
          expect(close.title).toBe("Close");
          await act(async () => {
            fireEvent.click(close);
          });
          await flushPromises();
          expect(said(root)).toEqual([]);
          expect(root.querySelector('.fdn-md-table-bar button[aria-label="Close"]')).toBeNull();
          expect(document.activeElement).toBe(root.querySelector(`button[aria-label="${button}"]`));
        }
        shown.unmount();
      } finally {
        vi.useRealTimers();
      }
    });
  }

  it("a tick has no Close button and goes by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const shown = await click("copied", englishStrings.copyTable);
      for (const root of [shown.react, shown.vue]) {
        expect(root.querySelector(`button[aria-label="${englishStrings.copyTable}"]`)!.getAttribute("title")).toBe("Copied");
        expect(root.querySelector('button[aria-label="Close"]')).toBeNull();
      }
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      await flushPromises();
      for (const root of [shown.react, shown.vue]) {
        expect(root.querySelector(`button[aria-label="${englishStrings.copyTable}"]`)!.getAttribute("title")).toBe(englishStrings.copyTable);
      }
      shown.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a table's earlier, slower copy or download that ends after a later one changes nothing", () => {
  const cases: [string, string][] = [[englishStrings.copyTable, "copied"], [englishStrings.downloadCsv, "saved"]];
  for (const [button, later] of cases) {
    it(`${button}: the later ${later} result stays`, async () => {
      const lets: (() => void)[] = [];
      const results = ["refused", later];
      let call = 0;
      const act1 = () => {
        const result = results[call++ % 2]!;
        return new Promise<string>((resolve) => lets.push(() => resolve(result)));
      };
      const react = render(createElement(ReactMarkdown, { blocks, strings: englishStrings, onDownloadTable: act1, onCopyTable: act1 }));
      const vue = mount(VueMarkdown, { props: { blocks, strings: englishStrings, downloadTable: act1, copyTable: act1 }, attachTo: document.body });
      for (const root of [react.container, vue.element as Element]) {
        const target = root.querySelector<HTMLButtonElement>(`button[aria-label="${button}"]`)!;
        await act(async () => {
          fireEvent.click(target); // the slow one: refused
          fireEvent.click(target); // the later one
        });
        await act(async () => {
          lets[lets.length - 1]!(); // the later one ends first
        });
        await flushPromises();
        await act(async () => {
          lets[lets.length - 2]!(); // then the earlier, refused one
        });
        await flushPromises();
        expect(said(root)).toEqual([]);
      }
      vue.unmount();
    });
  }
});
