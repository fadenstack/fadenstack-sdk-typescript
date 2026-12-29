// The sources card (0.3.7): "Sources · 3 sites", a numbered row per source, its address only where it may open. .NET: SourcesCardTests.
import { describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import {
  AgentChatViewModel, ApprovalBroker, CitationsPart, MemoryClipboard, englishStrings, immediateScheduler,
  type Citation, type PartContext,
} from "@fadenstack/ui";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

/** A chat that got one `faden.citations` event per list of sources, and the card they made. */
async function run(...events: readonly unknown[][]): Promise<{ chat: AgentChatViewModel; card: CitationsPart }> {
  const gateway = new FakeGateway({
    agents: [{ slug: "page", name: "Page" }],
    model: () => ({ text: "Done.", events: events.map((sources) => ({ type: "CUSTOM", name: "faden.citations", value: { tool: "web_search", sources } })) }),
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await chat.initialize();
  await chat.send("Search.");
  const cards = chat.turns.at(-1)!.parts.filter((p): p is CitationsPart => p instanceof CitationsPart);
  expect(cards).toHaveLength(1);
  return { chat, card: cards[0]! };
}

/** A card a host builds itself. */
function own(citations: readonly Citation[]): CitationsPart {
  const context: PartContext = { strings: englishStrings, clipboard: new MemoryClipboard(), locale: undefined, previewLength: 100, now: () => new Date(0) };
  return new CitationsPart(context, citations);
}

const page = (i: number) => ({ title: `Page ${i}`, url: `https://site${i}.example.org/` });
const pages = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => page(from + i));
const cited = (from: number, to: number): Citation[] => pages(from, to).map((p) => ({ title: p.title, address: p.url }));

describe("the sources card", () => {
  it("is a card of sites, numbered from one, for sources with addresses", async () => {
    const { card } = await run([
      { title: "Search results", url: "https://www.github.com/search?q=a2a" },
      { title: "Security documentation", url: "https://kafka.apache.org/documentation/#security" },
      { title: "More results", url: "https://GitHub.com/topics/a2a" },
    ]);

    expect(card.title).toBe("Sources · 2 sites");
    expect(card.hasSites).toBe(true);
    expect(card.siteCount).toBe(2);
    expect(card.isExpanded).toBe(true);
    expect(card.rows.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(card.rows.map((r) => r.title)).toEqual(["Search results", "Security documentation", "More results"]);
    expect(card.rows.map((r) => r.site)).toEqual(["github.com", "kafka.apache.org", "github.com"]);
    expect(card.rows[1]!.address).toBe("https://kafka.apache.org/documentation/#security");
    expect(card.rows.map((r) => r.secondary)).toEqual(["github.com", "kafka.apache.org", "github.com"]);
  });

  it("says one site in the singular", async () => {
    const { card } = await run([{ title: "A", url: "https://example.org/a" }, { title: "B", url: "https://example.org/b" }]);

    expect(card.title).toBe("Sources · 1 site");
  });

  it("stays the used-references line for sources without an address", async () => {
    const { card } = await run([{ source: "manual.pdf", chunk: 3, score: 0.8 }, { source: "wiring.docx" }, { document_id: 7 }]);

    expect(card.title).toBe("Used 3 references");
    expect(card.hasSites).toBe(false);
    expect(card.siteCount).toBe(0);
    expect(card.isExpanded).toBe(false);
    card.toggle();
    expect(card.isExpanded).toBe(true);
    expect(card.rows.every((r) => r.address === undefined && r.site === undefined)).toBe(true);
    expect(card.citations[0]).toEqual({ title: "manual.pdf", chunk: 3, detail: "Part 3", score: 0.8 });
    expect([card.rows[0]!.title, card.rows[0]!.detail, card.rows[0]!.secondary]).toEqual(["manual.pdf", "Part 3", "Part 3"]);
    expect(card.rows[2]!.title).toBe("7");
  });

  it("shows a row without an address beside the ones that open", async () => {
    const { card } = await run([{ title: "Page", url: "https://example.org/p" }, { source: "notes.docx" }]);

    expect(card.title).toBe("Sources · 1 site");
    expect(card.rows.map((r) => r.address)).toEqual(["https://example.org/p", undefined]);
    expect(card.rows[1]!.title).toBe("notes.docx");
  });

  it.each([
    "javascript:alert(1)", "file:///C:/Windows/System32/cmd.exe", "ftp://example.org/a", "mailto:someone@example.org",
    "data:text/html,<b>x</b>", "https://user:secret@example.org/a", "https://user@example.org/a", "/relative/path", "//example.org/a",
    "not a url at all", "http://", "", `https://example.org/${"x".repeat(2000)}`,
  ])("makes no link of %j", async (url) => {
    const { card } = await run([{ title: "Page", url }]);

    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]!.address).toBeUndefined();
    expect(card.citations[0]!.address).toBeUndefined();
    expect(card.hasSites).toBe(false);
    expect(card.title).toBe("Used 1 reference");
  });

  it("reads the uri field when there is no url", async () => {
    const { card } = await run([{ title: "Page", uri: "https://docs.example.org/guide" }]);

    expect(card.rows[0]!.site).toBe("docs.example.org");
  });

  it("names an international site as it is sent", async () => {
    const { card } = await run([{ title: "Books", url: "https://www.bücher.example/x" }]);

    expect(card.rows[0]!.site).toBe("xn--bcher-kva.example");
    expect(card.rows[0]!.address).toBe("https://www.xn--bcher-kva.example/x");
  });

  it("makes a title from the outside one clean, capped line of plain text", async () => {
    const { card } = await run([
      { title: "Line one\n\nline two\t[click](https://evil.example)\u202E\u200B", url: "https://example.org/a" },
      { title: "x".repeat(400), url: "https://example.org/b" },
      { title: "   ", url: "https://example.org/c" },
      { title: `${"x".repeat(198)}\u{1F600}\u{1F600}`, url: "https://example.org/d" },
    ]);

    expect(card.rows[0]!.title).toBe("Line one line two [click](https://evil.example)");
    expect(card.rows[1]!.title).toBe(`${"x".repeat(199)}\u2026`);
    expect(card.rows[2]!.title).toBe("example.org"); // nothing to show: the site stands in
    expect(card.rows[3]!.title).toBe(`${"x".repeat(198)}\u2026`); // never half a surrogate pair
  });

  it("shows at most one hundred rows", async () => {
    const { card } = await run(pages(1, 130), pages(131, 140));

    expect(CitationsPart.maxRows).toBe(100);
    expect(card.rows).toHaveLength(100);
    expect(card.citations).toHaveLength(100);
    expect(own(cited(1, 130)).rows).toHaveLength(100);
  });

  it("takes a second event into the same card and opens a closed one that gets its first address", async () => {
    const { card } = await run([{ source: "manual.pdf" }], [{ title: "Page", url: "https://example.org/p" }]);

    expect([card.title, card.rows.length, card.isExpanded]).toEqual(["Sources · 1 site", 2, true]);
    expect(card.rows.map((r) => r.number)).toEqual([1, 2]);
  });

  it("tells a screen reader the title and site of a link, and the title and place of the rest", async () => {
    const { card } = await run([{ title: "Search results", url: "https://github.com/s" }, { source: "notes.docx", chunk: 2 }, { source: "bare.txt" }]);

    expect(card.rows.map((r) => r.accessibleName)).toEqual(["Open Search results on github.com", "notes.docx, Part 2", "bare.txt"]);
  });

  it("follows the panel's language", async () => {
    const { chat, card } = await run([
      { title: "Search results", url: "https://github.com/s" },
      { title: "Docs", url: "https://kafka.apache.org/d" },
      { source: "manual.pdf", chunk: 3 },
    ]);
    const said = () => [card.title, card.rows[0]!.accessibleName, card.rows[2]!.detail];
    expect(said()).toEqual(["Sources · 2 sites", "Open Search results on github.com", "Part 3"]);
    const version = card.version;

    await chat.setLanguage("de");
    expect(card.version).toBeGreaterThan(version);
    expect(said()).toEqual(["Quellen · 2 Websites", "Search results auf github.com öffnen", "Teil 3"]);
    await chat.setLanguage("fr");
    expect(said()).toEqual(["Sources · 2 sites", "Ouvrir Search results sur github.com", "Partie 3"]);
    await chat.setLanguage("es");
    expect(said()).toEqual(["Fuentes · 2 sitios", "Abrir Search results en github.com", "Parte 3"]);
    await chat.setLanguage("zh-Hans");
    expect(said()).toEqual(["来源 · 2 个网站", "在 github.com 打开 Search results", "第 3 部分"]);
  });

  it("applies the link rule to a card a host builds", () => {
    const card = own([
      { title: "Mine", address: "https://example.net/m" },
      { title: "Script", address: "javascript:alert(1)" },
      { title: "Named", address: "https://me@example.net/m" },
    ]);

    expect(card.rows.map((r) => r.address)).toEqual(["https://example.net/m", undefined, undefined]);
    expect(card.title).toBe("Sources · 1 site");
  });

  it("gives a citation made the old way no address and no site", () => {
    const card = own([{ title: "manual.pdf", detail: "Part 3", score: 0.8 }]);

    expect([card.rows[0]!.address, card.rows[0]!.site, card.rows[0]!.detail, card.hasSites]).toEqual([undefined, undefined, "Part 3", false]);
    expect(card.title).toBe("Used 1 reference");
  });

  it("opens five by itself and starts six folded, so the answer stays in view", async () => {
    const five = (await run(pages(1, 5))).card;
    const six = (await run(pages(1, 6))).card;

    expect(CitationsPart.openRows).toBe(5);
    expect(five.isExpanded).toBe(true);
    expect(six.isExpanded).toBe(false);
    expect(six.title).toBe("Sources · 6 sites");
    six.toggle();
    expect(six.isExpanded).toBe(true);
  });

  it("folds a list that grows past five, unless the person opened it", () => {
    const card = own(cited(1, 3));
    expect(card.isExpanded).toBe(true);
    card.add(cited(4, 6));
    expect(card.isExpanded).toBe(false);

    const opened = own(cited(1, 3));
    opened.toggle();
    opened.toggle();
    opened.add(cited(4, 6));
    expect(opened.isExpanded).toBe(true);
    expect(opened.rows).toHaveLength(6);
  });
});
