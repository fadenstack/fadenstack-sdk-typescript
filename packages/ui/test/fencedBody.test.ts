import { describe, expect, it } from "vitest";

import { fencedBody } from "../src/skills/fencedBody.js";

// The pattern the scanner replaced, kept here to compare the two on generated strings.
const OLD_FENCE = /^```[\w-]*\s*\n([\s\S]*?)\n```\s*$/;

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

const CHARS = ["`", "`", "`", "\n", "\n", " ", "\t", "a", "p", "-", "_", "x", "=", "\u00a0", "\ufeff", "<", ">", '"', "'", "/", "|", ":", "#"];
const PIECES = ["```", "\n```", "```yaml", "\n", "\n\n", " ", "text", "\n```\n", "\r\n", "---"];

function strings(seed: number, count: number): string[] {
  const next = random(seed);
  const out = [""];
  for (let i = 0; i < count; i++) {
    const length = Math.floor(next() * 61);
    let text = i % 3 === 0 ? "```" : "";
    if (i % 2 === 0) {
      for (let k = 0; k < length; k++) text += CHARS[Math.floor(next() * CHARS.length)];
    } else {
      while (text.length < length) text += PIECES[Math.floor(next() * PIECES.length)];
    }
    out.push(text.slice(0, Math.max(length, 3)));
  }
  return out;
}

describe("the code fence is read in one pass", () => {
  it("finds the inside of a fence as the pattern does", () => {
    let fenced = 0;
    for (const text of strings(20261222, 20000)) {
      const expected = OLD_FENCE.exec(text)?.[1];
      if (expected !== undefined) fenced++;
      expect(fencedBody(text), JSON.stringify(text)).toBe(expected);
    }
    expect(fenced).toBeGreaterThan(100);
  });

  it("handles 1 MB of line ends and closing fences in one pass", () => {
    const started = performance.now();
    expect(fencedBody("```\n" + "\n```\n".repeat(200_000) + "x")).toBeUndefined();
    expect(fencedBody("```" + "\n".repeat(1_000_000) + "x")).toBeUndefined();
    expect(fencedBody("```" + " \n".repeat(500_000) + "```")).toBe(" ");
    expect(fencedBody("```yaml\n" + "a\n".repeat(500_000) + "\n```\n\n")).toHaveLength(1_000_000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
