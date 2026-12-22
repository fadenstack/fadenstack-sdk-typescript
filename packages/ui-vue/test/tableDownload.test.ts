// @vitest-environment jsdom
// "Download CSV" refused for want of its signed record (0.3.4): both skins say why, the same way.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { flushPromises, mount } from "@vue/test-utils";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { MarkdownPart, englishStrings, type PartContext } from "@fadenstack/ui";
import { Markdown as ReactMarkdown } from "@fadenstack/ui-react";
import { Markdown as VueMarkdown } from "@fadenstack/ui-vue";

import { normalize } from "./helpers.js";

afterEach(() => cleanup());

const context = { strings: englishStrings, clipboard: { setText: async () => undefined }, locale: "en", previewLength: 100, now: () => new Date() } as PartContext;
const blocks = new MarkdownPart(context, "| A | B |\n|---|---|\n| 1 | 2 |").blocks;

describe("a table's download refused for want of its signed record", () => {
  for (const result of ["refused", "saved"] as const) {
    it(`${result === "refused" ? "says why" : "says nothing"} in both skins when the download is ${result}`, async () => {
      const download = () => Promise.resolve(result);
      const react = render(createElement(ReactMarkdown, { blocks, strings: englishStrings, onDownloadTable: download }));
      const vue = mount(VueMarkdown, { props: { blocks, strings: englishStrings, downloadTable: download }, attachTo: document.body });
      await act(async () => {
        fireEvent.click(react.container.querySelector(`button[aria-label="${englishStrings.downloadCsv}"]`)!);
      });
      await vue.find(`button[aria-label="${englishStrings.downloadCsv}"]`).trigger("click");
      await flushPromises();
      await act(async () => {});

      const alert = (root: Element) => root.querySelector(".fdn-md-table-bar [role=alert]")?.textContent ?? null;
      const expected = result === "refused" ? "Not saved: this table could not be marked as AI-generated." : null;
      expect(alert(react.container)).toBe(expected);
      expect(alert(vue.element as Element)).toBe(expected);
      expect(normalize(vue.element as Element)).toBe(normalize(react.container.firstElementChild!));
      vue.unmount();
    });
  }
});
