import { describe, expect, it } from "vitest";

import { MAX_LABEL_LENGTH, MAX_LINK_DEPTH, MAX_READER_TEXT_LENGTH, htmlText, markdownText, readerText, readerTextSha256 } from "../src/readerText.js";

// Compliance's blind review (22 Dec): unclosed tags, quote markers, brackets and links took time growing with the square of their
// number in the .NET and Python SDKs. The same patterns as the .NET SDK's ReaderTextLinearTests; this reader read them in one pass
// already, and the tests keep it so.
const repeat = (piece: string) => piece.repeat(Math.floor(400_000 / piece.length));
const SLOW: [string, string][] = [
  ["text/html", repeat("<a ")],
  ["text/markdown", repeat("<a ")],
  ["text/markdown", repeat(">")],
  ["text/markdown", repeat("[")],
  ["text/markdown", repeat("<http://a")],
  ["text/markdown", repeat("[a](b")],
  ["text/markdown", repeat("*a ") + repeat("a_ ")],
  ["text/markdown", "[".repeat(200_000) + "]".repeat(200_000)],
  ["text/markdown", repeat("`a``b")],
  ["text/html", repeat('<a x="')],
  ["text/html", repeat("<a")],
  ["text/html", repeat("<!")],
  ["text/markdown", repeat("<a")],
  ["text/markdown", "[x]: /u\n" + "[".repeat(200_000) + "x" + "]".repeat(200_000)],
  ["text/markdown", "[" + "x".repeat(1_000) + "]: /u\n" + "[".repeat(200_000) + "x".repeat(1_000) + "]".repeat(200_000)],
  ["text/markdown", "[" + "x".repeat(200_000) + "]: /u\n" + "[".repeat(100_000) + "]".repeat(100_000)],
];

describe("the reader text of long markup", () => {
  it.each(SLOW)("reads 400,000 characters of a slow pattern (%s) in a moment", (mediaType, text) => {
    // About 0.1 s; 10 s is room for a busy machine, never for a square.
    const started = performance.now();
    readerText(text, mediaType);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 60_000);

  it("does not read markup longer than the limit, and gives it no text hash", async () => {
    const at = `<p>${"x".repeat(MAX_READER_TEXT_LENGTH - 7)}</p>`;
    expect(at.length).toBe(MAX_READER_TEXT_LENGTH);
    expect(readerText(at, "text/html")).toBe(htmlText(at));
    expect(await readerTextSha256(at, "text/html")).toMatch(/^[0-9a-f]{64}$/);

    const over = `${at} `;
    expect(readerText(over, "text/html")).toBe(over);
    expect(readerText(over, "text/markdown")).toBe(over);
    expect(await readerTextSha256(over, "text/html")).toBeUndefined();
    expect(await readerTextSha256(over, "text/markdown")).toBeUndefined();
  });

  it("reads link text nested deeper than the limit as text, as the .NET and Python SDKs do", () => {
    const nested = (depth: number) => `${"[".repeat(depth)}Wort${"](u)".repeat(depth)}`;
    expect(markdownText(nested(MAX_LINK_DEPTH + 1))).toBe("Wort\n"); // the outer link and 32 inside it
    expect(markdownText(nested(MAX_LINK_DEPTH + 2))).toBe("[Wort](u)\n");
    expect(markdownText(nested(100_000)).startsWith(`${"[".repeat(100_000 - MAX_LINK_DEPTH - 1)}Wort](u)`)).toBe(true);
  });

  it("names a definition by a label of 999 characters at most, and none by a text with more characters than any label", () => {
    const label = "x".repeat(MAX_LABEL_LENGTH);
    expect(markdownText(`[${label}]: /u\nWort [${label}] [ ${label.slice(2)} ] [${label}x]`)).toBe(`Wort ${label} [ ${label.slice(2)} ] [${label}x]\n`);
    const short = "x".repeat(MAX_LABEL_LENGTH - 2);
    expect(markdownText(`[${short}]: /u\nWort [${short}] [ ${short} ]`)).toBe(`Wort ${short}  ${short} \n`);
    const longer = `${label}x`;
    expect(markdownText(`[${longer}]: /u\nWort [${longer}]`)).toBe(`Wort [${longer}]\n`);
  });
});
