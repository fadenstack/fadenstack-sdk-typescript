// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, immediateScheduler } from "@fadenstack/ui";
import { ChatPanel } from "@fadenstack/ui-react";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

afterEach(cleanup);

/** The panel after one answer that used `sources`. */
async function panel(sources: readonly unknown[]) {
  const gateway = new FakeGateway({
    agents: [{ slug: "page", name: "Page assistant" }],
    model: () => ({ text: "Done.", events: [{ type: "CUSTOM", name: "faden.citations", value: { sources } }] }),
  });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const chat = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await act(() => chat.initialize());
  render(<ChatPanel chat={chat} />);
  await act(() => chat.send("Search."));
  return chat;
}

const card = () => document.querySelector(".fdn-sources")!;
const rows = () => Array.from(card().querySelectorAll(".fdn-source-rows > li > .fdn-source"));

describe("the sources card (React)", () => {
  it("numbers each source with its title and site, and links the ones that have an address, as a link in an answer", async () => {
    await panel([
      { title: "Search results", url: "https://www.github.com/search?q=a2a" },
      { source: "notes.docx", chunk: 2 },
      { title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)" },
    ]);

    expect(screen.getByRole("button", { name: "Sources · 1 site" }).getAttribute("aria-expanded")).toBe("true");
    expect(rows().map((r) => r.tagName)).toEqual(["A", "DIV", "DIV"]);
    expect(rows().map((r) => r.querySelector(".fdn-source-number")!.textContent)).toEqual(["1", "2", "3"]);
    expect(rows().map((r) => r.querySelector(".fdn-source-where")?.textContent)).toEqual(["github.com", "Part 2", undefined]);

    const link = screen.getByRole("link", { name: "Open Search results on github.com" }) as HTMLAnchorElement;
    expect(link).toBe(rows()[0]);
    expect([link.getAttribute("href"), link.getAttribute("title"), link.target, link.rel])
      .toEqual(["https://www.github.com/search?q=a2a", "https://www.github.com/search?q=a2a", "_blank", "noopener noreferrer"]);
    link.focus(); // a link is in the Tab order, and Enter opens it
    expect(document.activeElement).toBe(link);
    expect(card().querySelectorAll("a")).toHaveLength(1);
    expect(card().querySelector("img")).toBeNull(); // a title is text
    expect(rows()[2]!.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("starts a long list folded, opens it on its header, and follows the panel's language", async () => {
    const chat = await panel(Array.from({ length: 6 }, (_, i) => ({ title: `Page ${i + 1}`, url: `https://site${i + 1}.example.org/` })));
    const head = screen.getByRole("button", { name: "Sources · 6 sites" });

    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(rows()).toHaveLength(0);
    fireEvent.click(head);
    expect(rows()).toHaveLength(6);

    await act(() => chat.setLanguage("de"));
    expect(screen.getByRole("button", { name: "Quellen · 6 Websites" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Page 1 auf site1.example.org öffnen" })).toBeTruthy();
  });

  it("keeps the plain used-references fold for sources without an address", async () => {
    await panel([{ source: "Manual.pdf", chunk: 3 }, { document_id: "doc-7" }]);
    const head = screen.getByRole("button", { name: "Used 2 references" });

    expect(document.querySelector(".fdn-sources")).toBeNull();
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head);
    expect(Array.from(document.querySelectorAll(".fdn-citations li"), (li) => li.textContent)).toEqual(["Manual.pdf · Part 3", "doc-7"]);
  });
});
