// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";

import { ChatPanel } from "@fadenstack/ui-vue";

import { chatWith } from "./helpers.js";

let wrapper: VueWrapper | undefined;
afterEach(() => wrapper?.unmount());

/** The panel after one answer that used `sources`. */
async function panel(sources: readonly unknown[]) {
  const { chat } = await chatWith(() => ({ text: "Done.", events: [{ type: "CUSTOM", name: "faden.citations", value: { sources } }] }));
  wrapper = mount(ChatPanel, { props: { chat }, attachTo: document.body });
  await chat.send("Search.");
  await flushPromises();
  return chat;
}

const head = () => wrapper!.find(".fdn-turn .fdn-collapsible-head");
const rows = () => wrapper!.findAll(".fdn-source-rows > li > .fdn-source");

describe("the sources card (Vue)", () => {
  it("numbers each source with its title and site, and links the ones that have an address, as a link in an answer", async () => {
    await panel([
      { title: "Search results", url: "https://www.github.com/search?q=a2a" },
      { source: "notes.docx", chunk: 2 },
      { title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)" },
    ]);

    expect([head().text(), head().attributes("aria-expanded")]).toEqual(["Sources · 1 site", "true"]);
    expect(rows().map((r) => r.element.tagName)).toEqual(["A", "DIV", "DIV"]);
    expect(rows().map((r) => r.find(".fdn-source-number").text())).toEqual(["1", "2", "3"]);
    expect(rows().map((r) => r.find(".fdn-source-where").exists() && r.find(".fdn-source-where").text())).toEqual(["github.com", "Part 2", false]);

    const link = rows()[0]!;
    expect(link.attributes()).toMatchObject({
      href: "https://www.github.com/search?q=a2a", title: "https://www.github.com/search?q=a2a", target: "_blank", rel: "noopener noreferrer",
      "aria-label": "Open Search results on github.com",
    });
    (link.element as HTMLAnchorElement).focus(); // a link is in the Tab order, and Enter opens it
    expect(document.activeElement).toBe(link.element);
    for (const attribute of ["href", "title", "target", "rel", "aria-label"]) expect(rows()[1]!.attributes(attribute)).toBeUndefined();
    expect(wrapper!.find(".fdn-sources img").exists()).toBe(false); // a title is text
  });

  it("starts a long list folded, opens it on its header, and follows the panel's language", async () => {
    const chat = await panel(Array.from({ length: 6 }, (_, i) => ({ title: `Page ${i + 1}`, url: `https://site${i + 1}.example.org/` })));

    expect([head().text(), head().attributes("aria-expanded")]).toEqual(["Sources · 6 sites", "false"]);
    expect(rows()).toHaveLength(0);
    await head().trigger("click");
    expect(rows()).toHaveLength(6);

    await chat.setLanguage("de");
    await flushPromises();
    expect(head().text()).toBe("Quellen · 6 Websites");
    expect(rows()[0]!.attributes("aria-label")).toBe("Page 1 auf site1.example.org öffnen");
  });

  it("keeps the plain used-references fold for sources without an address", async () => {
    await panel([{ source: "Manual.pdf", chunk: 3 }, { document_id: "doc-7" }]);

    expect(wrapper!.find(".fdn-sources").exists()).toBe(false);
    expect([head().text(), head().attributes("aria-expanded")]).toEqual(["Used 2 references", "false"]);
    await head().trigger("click");
    expect(wrapper!.findAll(".fdn-citations li").map((li) => li.text())).toEqual(["Manual.pdf · Part 3", "doc-7"]);
  });
});
