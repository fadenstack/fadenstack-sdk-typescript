import { describe, expect, it } from "vitest";

import { isDelimiterRow, quotedValuesAndComments, replaceTags, startTags, stripHeadingClose, trimBlank } from "../src/linearScan.js";
import { htmlText, markdownText } from "../src/readerText.js";

// The patterns the scanners replaced, kept here to compare the two on generated strings.
const OLD_TAG = /<[^>]*>/g;
const OLD_START_TAG = /<[a-zA-Z][^\s/>]*((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const OLD_DELIMITER_ROW = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const OLD_HEADING_CLOSE = /(?:^|[ \t]+)#+[ \t]*$/;
const OLD_TRIM = /^[ \t]+|[ \t]+$/g;
const OLD_VALUES = /=\s*("[^"]*"|'[^']*')|<!--([\s\S]*?)-->/g;

/** A small fixed-seed generator, so a failing string can be found again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHARS = ["<", ">", "a", " ", "\t", "\n", '"', "'", "=", "/", "|", "-", ":", "#", "`", "p", "!", "\u00a0", "\ufeff"];
const PIECES = ["<a", "<p", "<b ", " ", "  ", "x", "y=", "=", "=v", '"q"', "'q'", '"', "'", ">", "/>", "/", "<", "<!--", "-->", "|", "---", ":-:", "#", " #", "`"];

function strings(seed: number, count: number): string[] {
  const next = random(seed);
  const out: string[] = [""];
  for (let i = 0; i < count; i++) {
    const length = Math.floor(next() * 61);
    let text = "";
    if (i % 2 === 0) {
      for (let k = 0; k < length; k++) text += CHARS[Math.floor(next() * CHARS.length)];
    } else {
      while (text.length < length) text += PIECES[Math.floor(next() * PIECES.length)];
      text = text.slice(0, length);
    }
    out.push(text);
  }
  return out;
}

const SAMPLES = strings(20261222, 15000);

function timed(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

describe("linear scanners give the results of the patterns they replaced", () => {
  it("replaces tags as the pattern does", () => {
    for (const text of SAMPLES) expect(replaceTags(text, " "), JSON.stringify(text)).toBe(text.replace(OLD_TAG, " "));
  });

  it("finds start tags as the pattern does", () => {
    let found = 0;
    for (const text of SAMPLES) {
      const expected = [...text.matchAll(OLD_START_TAG)].map((m) => ({ index: m.index!, end: m.index! + m[0].length, attributes: m[1] ?? "" }));
      found += expected.length;
      expect(startTags(text), JSON.stringify(text)).toEqual(expected);
    }
    expect(found).toBeGreaterThan(500);
  });

  it("finds delimiter rows as the pattern does", () => {
    let rows = 0;
    for (const text of SAMPLES) {
      const expected = OLD_DELIMITER_ROW.test(text);
      if (expected) rows++;
      expect(isDelimiterRow(text), JSON.stringify(text)).toBe(expected);
    }
    expect(rows).toBeGreaterThan(20);
  });

  it("strips closing heading marks as the pattern does", () => {
    for (const text of SAMPLES) expect(stripHeadingClose(text), JSON.stringify(text)).toBe(text.replace(OLD_HEADING_CLOSE, ""));
  });

  it("trims blanks as the pattern does", () => {
    for (const text of SAMPLES) expect(trimBlank(text), JSON.stringify(text)).toBe(text.replace(OLD_TRIM, ""));
  });

  it("finds quoted values and comments as the pattern does", () => {
    for (const text of SAMPLES) {
      const expected = [...text.matchAll(OLD_VALUES)].map((m) => m[1] ?? m[2] ?? "");
      expect(quotedValuesAndComments(text), JSON.stringify(text)).toEqual(expected);
    }
  });
});

describe("linear scanners read long texts in one pass", () => {
  const MEGABYTE = 1_000_000;
  const BOUND = 3000;

  it("handles 1 MB of unclosed tags in one pass", () => {
    expect(timed(() => replaceTags("<".repeat(MEGABYTE), " "))).toBeLessThan(BOUND);
    expect(timed(() => replaceTags("<a ".repeat(MEGABYTE / 3), " "))).toBeLessThan(BOUND);
  });

  it("handles half a megabyte of unfinished start tags in one pass", () => {
    // Half a megabyte keeps each shape well under the bound on a slow runner; the old pattern took seconds for 50 KB.
    for (const unit of ["<a ", "<a<a", "<a b=", '<a b="', "<a b='", "<a b=c ", "<a b=c/", "<a b c", "< a "]) {
      expect(timed(() => startTags(unit.repeat(Math.ceil(MEGABYTE / 2 / unit.length)))), unit).toBeLessThan(BOUND);
    }
  });

  it("handles 1 MB of blanks and marks in one pass", () => {
    const blanks = " ".repeat(MEGABYTE);
    expect(timed(() => expect(isDelimiterRow(`${blanks}x`)).toBe(false))).toBeLessThan(BOUND);
    expect(timed(() => expect(isDelimiterRow(`-${blanks}|${blanks}x`)).toBe(false))).toBeLessThan(BOUND);
    expect(timed(() => expect(isDelimiterRow("|-".repeat(MEGABYTE / 2) + "x")).toBe(false))).toBeLessThan(BOUND);
    expect(timed(() => expect(stripHeadingClose(`${blanks}x`)).toBe(`${blanks}x`))).toBeLessThan(BOUND);
    expect(timed(() => expect(trimBlank(`${blanks}x${blanks}`)).toBe("x"))).toBeLessThan(BOUND);
  });

  it("handles 1 MB of comment openers and equal signs in one pass", () => {
    expect(timed(() => expect(quotedValuesAndComments("<!--".repeat(MEGABYTE / 4))).toEqual([]))).toBeLessThan(BOUND);
    expect(timed(() => quotedValuesAndComments("= ".repeat(MEGABYTE / 2) + '"'))).toBeLessThan(BOUND);
    expect(timed(() => quotedValuesAndComments('="'.repeat(MEGABYTE / 2)))).toBeLessThan(BOUND);
  });
});

describe("the reader's text of HTML and Markdown takes linear time", () => {
  const HALF = 500_000;
  const BOUND = 3000;
  const fill = (unit: string) => unit.repeat(Math.ceil(HALF / unit.length));

  it("reads half a megabyte of tags that never close in one pass", () => {
    // Each "<" scanned on to the end before: seconds for 50 KB.
    for (const unit of ["<a ", "<a", "<!", '<a x="', "<a x='", "<a x=", "</a "]) {
      expect(timed(() => htmlText(fill(unit))), unit).toBeLessThan(BOUND);
    }
  });

  it("reads half a megabyte of brackets that never close, and deep nesting, in one pass", () => {
    const deep = HALF / 4;
    for (const [name, text] of [
      ["[", fill("[")], ["![", fill("![")], ["[x](", fill("[x](")], ["*a and a~", fill("*a ") + fill("a~ ")],
      ["nested", `${"[".repeat(deep)}x${"]".repeat(deep)}`],
      ["nested links", `${"[".repeat(deep)}x${"](u)".repeat(deep)}`],
      ["nested, with a definition", `[x]: /u\n\n${"[".repeat(deep)}x${"]".repeat(deep)}`],
    ] as const) {
      expect(timed(() => markdownText(text)), name).toBeLessThan(BOUND);
    }
  });

  it("reads nested links as before: each link's text, in order", () => {
    // the reader's text before this change, for the same inputs
    expect(markdownText("[a [b](u) c](v) and ![d [e][x]](w)\n\n[x]: /x")).toBe("a b c and d e\n\n");
    expect(markdownText("[a](u)]( [b](")).toBe("a]( [b](\n");
    expect(markdownText("*[a*](u) [`x](y`)")).toBe("a `x\n");
  });
});
