import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_PROVENANCE_POLICY, toProvenancePolicy } from "@fadenstack/client";
import { IndexedDbKeptPolicies } from "@fadenstack/provenance";

import { defineTool } from "@fadenstack/agents";
import { provenanceOf } from "@fadenstack/provenance";

import { Editor, LONG, run } from "./helpers.js";

// The last marking rule each server gave, kept on the device for when it cannot be read (056).
describe("the kept marking rules", () => {
  it("are kept per server in the person's own database, and read back as the server's answer is", async () => {
    const factory = new IDBFactory();
    const kept = new IndexedDbKeptPolicies(factory, { tenantId: "t1", userId: "u1" });
    expect(kept.databaseName).toBe("fadenstack-provenance-policy:t1:u1");
    const refuse = toProvenancePolicy({ ...DEFAULT_PROVENANCE_POLICY, on_missing: "refuse" });
    await kept.keep("https://a.example|writer", refuse);
    expect(await kept.read("https://a.example|writer")).toEqual(refuse);
    expect(await kept.read("https://b.example|writer")).toBeUndefined();
    kept.close();
    // another person's database does not hold it
    expect(await new IndexedDbKeptPolicies(factory, { tenantId: "t1", userId: "u2" }).read("https://a.example|writer")).toBeUndefined();
  });

  it("go with the person's other data on Remove my data", async () => {
    const factory = new IDBFactory();
    vi.stubGlobal("indexedDB", factory);
    try {
      const editor = new Editor();
      const tool = defineTool<{ text: string }>({
        name: "fill_field", toolClass: "write",
        parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        output: { argument: "text", mediaType: "text/html", edit: "generated" },
        run: async ({ text }, context) => {
          await provenanceOf(context).place({ content: text, mediaType: "text/html", sink: editor.sink }, (m) => editor.insert(String(m.content)));
          return "Inserted.";
        },
      });
      const r = await run([tool], { tool: "fill_field", args: { text: LONG } });
      await r.session.send("Write it.");
      const names = async () => (await factory.databases()).map((d) => d.name ?? "").filter((n) => n.startsWith("fadenstack-provenance-policy"));
      expect(await names()).toHaveLength(1);

      await r.agent.deleteMyData({ scope: "allApps" });

      expect(await names()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
