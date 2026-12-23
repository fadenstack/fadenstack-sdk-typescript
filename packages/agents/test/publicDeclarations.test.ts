// What a host can reach through the published types: the build strips `@internal` members from the declarations it ships.
import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

function declarations(file: string): string {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  return ts.transpileDeclaration(source, { compilerOptions: { stripInternal: true }, fileName: file, reportDiagnostics: false }).outputText;
}

describe("the published declarations", () => {
  it("name the agent's serverPrincipal, which a host reads to name the person as the server does (0.3.4)", () => {
    expect(declarations("agent.ts")).toContain("get serverPrincipal(): AgentPrincipal | undefined;");
  });
});
