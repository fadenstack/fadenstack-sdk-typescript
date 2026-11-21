import type { ToolDefinition } from "@fadenstack/client";

/**
 * A tool call a model wrote as text instead of making it (sdk 0.3.1-rc.4; the desktop lanes demo, 21 Nov: gpt-oss in Ollama wrote
 * find_files' arguments as its answer): how to tell, and the note the round is asked again with. .NET: `Sessions.TextCalls`.
 */

/** The note a round is asked again with when its reply was a tool's arguments written as text. .NET: `TextCalls.Note`. */
export function textCallNote(tool: string): string {
  return `[Note from the app, not from the person: your last reply was the arguments for ${tool === "" ? "a tool" : tool} written as text, not a call. `
    + "To use the tool, call it; to answer, write your answer for the person.]";
}

/**
 * Whether a reply is a tool call written as text: its whole text is one JSON object whose keys fit one offered tool's parameters (all its
 * required ones, no others), or a call's envelope (`{"name": "<an offered tool>", "arguments": {...}}`). The tool's name, "" when two tools
 * fit; undefined when it is no such call. .NET: `TextCalls.Find`.
 */
export function textCall(text: string, tools: readonly ToolDefinition[] | undefined): string | undefined {
  const trimmed = text.trim();
  if (!tools?.length || trimmed.length < 2 || !trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  let root: unknown;
  try {
    root = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (root === null || typeof root !== "object" || Array.isArray(root)) return undefined;
  const object = root as Record<string, unknown>;
  const args = object["arguments"] ?? object["parameters"];
  if (typeof object["name"] === "string" && args !== undefined && (typeof args === "string" || (typeof args === "object" && args !== null && !Array.isArray(args)))) {
    const named = tools.find((t) => t.name === object["name"]);
    if (named) return named.name;
  }
  const keys = Object.keys(object);
  if (keys.length === 0) return undefined;
  let match: string | undefined;
  for (const tool of tools) {
    const schema = tool.parameters as { properties?: unknown; required?: unknown } | undefined;
    if (!schema || typeof schema.properties !== "object" || schema.properties === null) continue;
    const parameters = new Set(Object.keys(schema.properties));
    const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
    if (keys.every((k) => parameters.has(k)) && required.every((r) => keys.includes(r))) {
      if (match !== undefined) return ""; // two tools fit: a call written as text, whose is unsure
      match = tool.name;
    }
  }
  return match;
}
