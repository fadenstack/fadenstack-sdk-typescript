import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import postcss, { type Declaration, type Rule } from "postcss";

import { ApprovalPart, MemoryClipboard, ToolCallPart, TurnViewModel, englishStrings, type ApprovalState, type PartContext } from "@fadenstack/ui";
import { toolClassName, toolDangerBadge, toolDecisionClassName, toolLineName } from "@fadenstack/ui-web";

// The web skin of the folded approval card (0.3.7): what the tool line is called and classed, and the colours of the answer on it.

const context: PartContext = { strings: englishStrings, clipboard: new MemoryClipboard(), locale: "en-GB", previewLength: 200, now: () => new Date() };

/** A write tool's line, with its approval card in `state`, or with no card. */
function line(state?: ApprovalState): ToolCallPart {
  const turn = new TurnViewModel(context, undefined, "Go.", new Date());
  turn.toolStarted({ type: "tool_started", turnId: "t", callId: "c", name: "fill_field", source: "host", toolClass: "write", arguments: {} });
  if (state) {
    const request = { callId: "c", toolName: "fill_field", toolClass: "write" as const, source: "host", reason: "", arguments: {} };
    turn.addApprovalPart(new ApprovalPart(context, request, state));
  }
  turn.toolCompleted({ type: "tool_completed", turnId: "t", callId: "c", name: "fill_field", source: "host",
    outcome: state === "denied" ? "denied" : "ok", result: "filled", durationMs: 1200 });
  return turn.parts.find((p): p is ToolCallPart => p instanceof ToolCallPart)!;
}

describe("the tool line with a folded approval card", () => {
  it("is classed for the answer it says, and named with it, keeping the badge and the time", () => {
    const allowed = line("approved");
    expect(toolClassName(allowed)).toBe("fdn-tool fdn-tool-decided");
    expect(toolDecisionClassName(allowed)).toBe("fdn-tool-decision");
    expect(toolLineName(allowed, englishStrings)).toBe(`Ran fill_field, Allowed, ${allowed.classLabel}, ${allowed.durationText}`);

    const denied = line("denied");
    expect(toolClassName(denied)).toBe("fdn-tool fdn-tool-denied fdn-tool-decided");
    expect(toolDecisionClassName(denied)).toBe("fdn-tool-decision fdn-tool-decision-refused");
    expect(toolLineName(denied, englishStrings)).toContain("fill_field was not run, Denied");
  });

  it("gives the opened line the danger badge of a destructive call's card, and none else", () => {
    const badge = (toolClass: "write" | "destructive" | "unknown", state: ApprovalState) => {
      const turn = new TurnViewModel(context, undefined, "Go.", new Date());
      turn.toolStarted({ type: "tool_started", turnId: "t", callId: "c", name: "delete_page", source: "host", toolClass, arguments: {} });
      const request = { callId: "c", toolName: "delete_page", toolClass, source: "host", reason: "", arguments: {} };
      turn.addApprovalPart(new ApprovalPart(context, request, state));
      return toolDangerBadge(turn.parts.find((p): p is ToolCallPart => p instanceof ToolCallPart)!);
    };
    expect(badge("destructive", "approved")).toEqual({ text: englishStrings.approvalClass.destructive, className: "fdn-badge fdn-class-destructive" });
    expect(badge("unknown", "denied")).toEqual({ text: englishStrings.approvalClass.unknown, className: "fdn-badge fdn-class-unknown" });
    expect([badge("write", "approved"), badge("destructive", "pending")]).toEqual([undefined, undefined]);
  });

  it("is as before without a card, and while the card waits", () => {
    for (const part of [line(), line("pending"), line("confirming")]) {
      expect(toolClassName(part)).toBe("fdn-tool");
      expect(toolLineName(part, englishStrings)).toBeUndefined();
    }
  });
});

const css = postcss.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "styles.css"), "utf8"));

function declarations(selector: string): Map<string, string> {
  const found = new Map<string, string>();
  css.walkRules((rule: Rule) => {
    if (rule.selector === selector && rule.parent?.type === "root") rule.walkDecls((d: Declaration) => void found.set(d.prop, d.value));
  });
  return found;
}

type Rgba = [number, number, number, number];

function colour(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)).concat(1) as Rgba;
  const rgba = /^rgba\(([^)]+)\)$/.exec(value);
  if (rgba) return rgba[1]!.split(",").map(Number) as Rgba;
  throw new Error(`Not a colour: ${value}`);
}

/** `top` over the opaque `under`. */
const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba;

function luminance([r, g, b]: Rgba): number {
  const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
}

function contrast(a: Rgba, b: Rgba): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

describe("the folded card's styles", () => {
  it("colour the answer with the success and danger tokens", () => {
    expect(declarations(".fdn-tool-decision").get("color")).toBe("var(--fdn-success)");
    expect(declarations(".fdn-tool-decision-refused").get("color")).toBe("var(--fdn-danger)");
  });

  it.each([".fdn-chat", '.fdn-chat[data-theme="dark"]'])("keep 4.5:1 for the answer on the line, also on hover (%s)", (theme) => {
    const tokens = declarations(theme);
    const token = (name: string) => colour(tokens.get(name)!);
    for (const background of ["--fdn-bg", "--fdn-surface"]) {
      for (const text of ["--fdn-success", "--fdn-danger"]) {
        const plain = token(background);
        expect(contrast(token(text), plain), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(token(text), over(token("--fdn-surface-hover"), plain)), `${text} on ${background}, hovered`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
