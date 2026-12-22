import { describe, expect, it } from "vitest";

import { trimChars, trimEndChars } from "../src/trimChars.js";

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

const ALPHABET = ["<", ">", "a", " ", "\t", "\n", '"', "'", "=", "/", "\\", "|", "-", "+", ":", "#", "`", "p"];

function strings(seed: number, count: number): string[] {
  const next = random(seed);
  const out = [""];
  for (let i = 0; i < count; i++) {
    const length = Math.floor(next() * 61);
    let text = "";
    for (let k = 0; k < length; k++) text += ALPHABET[Math.floor(next() * ALPHABET.length)];
    out.push(text);
  }
  return out;
}

const SAMPLES = strings(20261222, 4000);

describe("trimming at the ends gives what the patterns gave", () => {
  const ends: Array<[string, RegExp]> = [
    ["/", /\/+$/],
    ["/\\", /[/\\]+$/],
    ["-", /-+$/],
    ["\n", /\n+$/],
  ];
  const both: Array<[string, RegExp]> = [
    ["-", /^-+|-+$/g],
    ["\n", /^\n+|\n+$/g],
    ["\n \t", /^[\n \t]+|[\n \t]+$/g],
    ["-+ ", /^[-+ ]+|[-+ ]+$/g],
    ["\"'", /^["']+|["']+$/g],
  ];

  it("trims the end as the patterns do", () => {
    for (const [chars, pattern] of ends) for (const text of SAMPLES) expect(trimEndChars(text, chars), JSON.stringify(text)).toBe(text.replace(pattern, ""));
  });

  it("trims both ends as the patterns do", () => {
    for (const [chars, pattern] of both) for (const text of SAMPLES) expect(trimChars(text, chars), JSON.stringify(text)).toBe(text.replace(pattern, ""));
  });

  it("handles 1 MB of repeated marks in one pass", () => {
    const started = performance.now();
    expect(trimEndChars("/".repeat(1_000_000) + "x" + "/".repeat(1_000_000), "/")).toBe("/".repeat(1_000_000) + "x");
    expect(trimChars(" ".repeat(1_000_000) + "x" + " ".repeat(1_000_000), "\n \t")).toBe("x");
    expect(trimEndChars("-/".repeat(500_000) + "x", "/")).toHaveLength(1_000_001);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
