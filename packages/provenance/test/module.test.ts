import { describe, expect, it, vi } from "vitest";

import { FadenstackApiError, FadenstackClient, DEFAULT_PROVENANCE_POLICY, loginWithPassword, textSha256, toProvenancePolicy } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore, defineTool, type AgentTool } from "@fadenstack/agents";
import { FakeGateway, lastToolResults } from "@fadenstack/testing";
import {
  HtmlAttributeMarker,
  MemoryBackend,
  MemoryKeptPolicies,
  provenanceModule,
  type KeptPolicies,
  markStringsFor,
  ProvenanceEntryTypes,
  ProvenanceReader,
  provenanceOf,
  similarityClassifier,
  type ContentMarker,
  type MarkableContent,
  type ObservedPlacement,
  type PlaceRequest,
  type Placement,
  type SinkInfo,
} from "@fadenstack/provenance";

import { MAX_READER_TEXT_LENGTH } from "../src/readerText.js";
import { contractSchema, validate } from "../../client/test/jsonSchema.js";
import { Editor, LONG, run } from "./helpers.js";

/** A tool that fills a web editor through `place()`, as the Chrome agent's fill_field does. */
function fillField(editor: Editor, request: Partial<PlaceRequest> = {}, seen: Placement<string>[] = []): AgentTool {
  return defineTool<{ text: string }>({
    name: "fill_field",
    toolClass: "write",
    parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    output: { argument: "text", mediaType: "text/html", edit: "generated" },
    run: async ({ text }, context) => {
      const placement = await provenanceOf(context).place(
        { content: text, mediaType: "text/html", sink: editor.sink, ...request },
        (marked) => editor.insert(String(marked.content)),
      );
      seen.push(placement);
      return `Inserted (${placement.recordId}).`;
    },
  });
}

const placementSchema = contractSchema("placement-report");
const recordRequestSchema = (() => {
  const schema = contractSchema("record-request");
  delete schema.properties!["agent"];
  return schema;
})();

const watermarked = { receipts: true, watermark: { applied: "model" as const, algorithm: "gumbel" } };

describe("placing content", () => {
  it("signs a record by the hash, marks the editor's HTML, reads it back, records and reports the placement", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: `<p>${LONG}</p>` } });
    await r.session.send("Write the reply.");
    const placement = seen[0]!;
    const signed = r.gateway.provenanceRecords[0]!;
    expect(placement).toMatchObject({ recordId: signed.signed.record.id, signed: true, exempt: false, editKind: "generated" });
    // The server got the content's hash, never the content.
    expect(signed.request).toEqual({
      content_sha256: await textSha256(`<p>${LONG}</p>`), text_sha256: await textSha256(LONG), media_type: "text/html",
      edit_kind: "generated", receipt_id: r.gateway.receipts[0]!.id, model: "fake-model",
    });
    expect(validate(recordRequestSchema, signed.request)).toEqual([]);
    expect(JSON.stringify(r.gateway.requests.filter((q) => q.path.includes("/provenance/")).map((q) => q.body))).not.toContain("delivery");
    // The editor holds the content in a marked element; the mark held.
    const id = placement.recordId!;
    expect(new ProvenanceReader().fromHtml(editor.html)).toEqual([
      { carrier: "html-attribute", recordId: id }, { carrier: "html-title", recordId: id },
    ]);
    // One paragraph is marked inside it.
    expect(editor.html.startsWith(`<p><span data-ai-generated="${id}" title="AI-generated ${id}">The delivery`)).toBe(true);
    expect(editor.html.endsWith("</span></p>")).toBe(true);
    expect(placement.layers).toEqual([
      { layer: "metadata", method: "signed-record", applied: true },
      { layer: "metadata", method: "html-attribute", applied: true, verified: true },
      { layer: "watermark", method: "model", applied: false, reason: "runtime-without-watermark" },
    ]);
    expect(placement.missing).toEqual([{ layer: "watermark", method: "model", reason: "runtime-without-watermark" }]);
    // Reported, in the contract's shape, and in the transcript under the turn.
    const report = r.gateway.placements[0]!.report;
    expect(validate(placementSchema, report)).toEqual([]);
    expect(report).toEqual({
      record_id: id, tool: "fill_field", sink_kind: "html.editor", media_type: "text/html", edit_kind: "generated",
      length_class: "medium", layers: placement.layers,
    });
    const entry = r.entries(ProvenanceEntryTypes.placed)[0]!;
    expect(entry.data).toMatchObject({
      tool: "fill_field", argument: "text", record_id: id, signed: true, exempt: false, exempt_because: null, reported: true,
      receipt_id: r.gateway.receipts[0]!.id, length_class: "medium",
    });
    expect((entry.data["layers"] as Record<string, unknown>[])[1]).toEqual({
      layer: "metadata", method: "html-attribute", applied: true, reason: null, verified: true, detail: "data-ai-generated, title",
    });
    expect(JSON.stringify(entry.data)).not.toContain("delivery");
    expect(r.toolResult()).toBe(`Inserted (${id}).`);
  });

  it("records what a host keeps: Gmail drops data- attributes and keeps the title", async () => {
    const editor = new Editor(true);
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } });
    await r.session.send("Write the reply.");
    expect(editor.html).not.toContain("data-ai-generated");
    expect(seen[0]!.layers).toContainEqual({ layer: "metadata", method: "html-title", applied: true, verified: true });
    expect(seen[0]!.missing).toEqual([{ layer: "watermark", method: "model", reason: "runtime-without-watermark" }]);
  });

  it("writes the title in the user's language, from the module's own texts", async () => {
    const editor = new Editor();
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } }, { module: { strings: markStringsFor("de") } });
    await r.session.send("Antwort schreiben.");
    const id = r.gateway.provenanceRecords[0]!.signed.record.id;
    expect(editor.html).toContain(`title="KI-generiert ${id}"`);
    expect(new ProvenanceReader().fromHtml(editor.html).map((m) => m.carrier)).toEqual(["html-attribute", "html-title"]);
  });

  it("records the watermark the receipt names", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } }, { gateway: { provenance: watermarked } });
    await r.session.send("Write the reply.");
    expect(seen[0]!.layers).toContainEqual({ layer: "watermark", method: "vllm-gumbel", applied: true });
    expect(seen[0]!.missing).toEqual([]);
  });

  it("gives a tool call the receipt of the answer it came from, never an earlier one", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    let calls = 0;
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } }, {
      gateway: {
        provenance: watermarked,
        model: () => (++calls === 1 ? { text: "First.", toolCalls: [{ name: "fill_field", arguments: { text: LONG } }] }
          : calls === 2 ? { text: "", toolCalls: [{ name: "fill_field", arguments: { text: `${LONG} Again.` } }], receipt: false }
          : { text: "Done." }),
      },
    });
    await r.session.send("Write it twice.");
    const receipts = r.gateway.provenanceRecords.map((s) => s.request["receipt_id"]);
    expect(receipts).toEqual([r.gateway.receipts[0]!.id, undefined]);
    expect(seen[1]!.layers).toContainEqual({ layer: "watermark", method: "model", applied: false });
  });

  // Compliance's blind review (22 Dec): markup longer than the reader reads has no text hash; it is still recorded by its content,
  // signed, and placed with its record.
  it("records HTML longer than the reader reads by its content and places it with its record", async () => {
    const html = `<p>${LONG}</p><!--${"x".repeat(MAX_READER_TEXT_LENGTH)}-->`;
    const editor = new Editor();
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: html } });
    await r.session.send("Write it.");
    const { request } = r.gateway.provenanceRecords[0]!;
    expect([request["content_sha256"], request["media_type"], request["edit_kind"]]).toEqual([await textSha256(html), "text/html", "generated"]);
    expect(request).not.toHaveProperty("text_sha256");
    const id = r.gateway.provenanceRecords[0]!.signed.record.id;
    const report = r.gateway.placements[0]!.report;
    expect(report.record_id).toBe(id);
    expect(report.layers).toContainEqual({ layer: "metadata", method: "signed-record", applied: true });
    expect(editor.html).toContain(`data-ai-generated="${id}"`);
  });

  it("finds a record of HTML or Markdown by the words a reader copies; plain text sends no text hash", async () => {
    const html = `<p>Dear Ms <b>Huber</b>,</p><p>${LONG}</p>`;
    const markdown = `# Reply\n\nDear Ms **Huber**,\n\n${LONG}`;
    const copied = `Dear Ms Huber, ${LONG}`;
    const write = (mediaType: string) => defineTool<{ text: string }>({
      name: "write_text", toolClass: "write", output: { argument: "text", mediaType, edit: "generated" },
      run: async ({ text }, context) => {
        await provenanceOf(context).place({ content: text, mediaType, sink: { kind: "test.field", carries: [] } }, () => "ok");
        return "ok";
      },
    });
    const editor = new Editor();
    const inEditor = await run([fillField(editor)], { tool: "fill_field", args: { text: html } });
    await inEditor.session.send("Write it.");
    expect(inEditor.gateway.provenanceRecords[0]!.request["text_sha256"]).toBe(await textSha256(copied));
    const found = await inEditor.agent.client.agent!.provenance.verify({ text: copied });
    expect([found.verdict, found.findings[0]!.record_id]).toEqual(["ai-generated", inEditor.gateway.provenanceRecords[0]!.signed.record.id]);

    const md = await run([write("text/markdown")], { tool: "write_text", args: { text: markdown } });
    await md.session.send("Write it.");
    expect(md.gateway.provenanceRecords[0]!.request["text_sha256"]).toBe(await textSha256(`Reply ${copied}`));

    const plain = await run([write("text/plain")], { tool: "write_text", args: { text: copied } });
    await plain.session.send("Write it.");
    expect(plain.gateway.provenanceRecords[0]!.request).not.toHaveProperty("text_sha256");
  });

  it("reports a placement whose insert failed after the record was signed, with no layer applied, and fails the call", async () => {
    const tool = defineTool<{ text: string }>({
      name: "fill_field", toolClass: "write", output: { argument: "text", mediaType: "text/html", edit: "generated" },
      run: async ({ text }, context) => {
        await provenanceOf(context).place({ content: text, mediaType: "text/html", sink: new Editor().sink }, () => {
          throw new RangeError("The field is gone.");
        });
        return "inserted";
      },
    });
    const r = await run([tool], { tool: "fill_field", args: { text: `<p>${LONG}</p>` } });
    await r.session.send("Write it.");
    expect(r.toolResult()).toMatch(/The field is gone/);
    const id = r.gateway.provenanceRecords[0]!.signed.record.id;
    const report = r.gateway.placements[0]!.report;
    expect(validate(placementSchema, report)).toEqual([]);
    expect(report.record_id).toBe(id);
    // Not written: the engine marks the record so. The error's name only, never its message.
    expect([report.written, report.failure]).toEqual([false, "RangeError"]);
    expect(JSON.stringify(report)).not.toContain("gone");
    expect(report.layers).toEqual([
      { layer: "metadata", method: "signed-record", applied: false },
      { layer: "metadata", method: "html-attribute", applied: false },
      { layer: "watermark", method: "model", applied: false },
    ]);
    const entry = r.entries(ProvenanceEntryTypes.placed)[0]!.data;
    expect(entry).toMatchObject({ record_id: id, reported: true });
    expect((entry["layers"] as { detail: string }[]).map((l) => l.detail)).toEqual(Array(3).fill("insert failed: RangeError"));
    expect(r.entries(ProvenanceEntryTypes.unmarked)).toEqual([]);
  });

  it("names a failed insert's error by a short code: `_` for other characters, Error for a throw that is no error", async () => {
    const failing = (thrown: () => unknown) => defineTool<{ text: string }>({
      name: "fill_field", toolClass: "write", output: { argument: "text", mediaType: "text/html", edit: "generated" },
      run: async ({ text }, context) => {
        await provenanceOf(context).place({ content: text, mediaType: "text/html", sink: new Editor().sink }, () => {
          throw thrown();
        });
        return "inserted";
      },
    });
    const named = Object.assign(new Error("Field 'Huber' is gone."), { name: "Host error: field gone!" });
    const failures: unknown[] = [];
    for (const thrown of [() => named, () => "the field is gone"]) {
      const r = await run([failing(thrown)], { tool: "fill_field", args: { text: `<p>${LONG}</p>` } });
      await r.session.send("Write it.");
      const report = r.gateway.placements[0]!.report;
      expect(validate(placementSchema, report)).toEqual([]);
      expect(JSON.stringify(report)).not.toContain("Huber");
      failures.push([report.written, report.failure]);
    }
    expect(failures).toEqual([[false, "Host_error:_field_gone_"], [false, "Error"]]);
  });
});

describe("arguments that are not content", () => {
  /** A form tool: a text field's value is content, a drop-down option or a check box is not. */
  const fillForm = (editor: Editor, seen: Placement<string>[] = []) => defineTool<{ value: string; kind: string }>({
    name: "fill_form", toolClass: "write",
    output: { argument: "value", mediaType: "text/html", edit: ({ kind }) => (kind === "text" ? "generated" : null) },
    run: async ({ value }, context) => {
      seen.push(await provenanceOf(context).place({ content: value, mediaType: "text/html", sink: editor.sink }, (m) => editor.insert(String(m.content))));
      return "set";
    },
  });

  it("puts a value the declaration says is no content in as it is: no record, no mark, no report", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillForm(editor, seen)], { tool: "fill_form", args: { value: LONG, kind: "option" } }, { module: { development: true } });
    await r.session.send("Pick it.");
    expect(r.toolResult()).toBe("set");
    expect(editor.html).toBe(LONG);
    expect(seen[0]).toMatchObject({ exempt: true, exemptBecause: "not-content", signed: false, recordId: undefined, layers: [], missing: [] });
    expect(r.gateway.provenanceRecords).toEqual([]);
    expect(r.gateway.placements).toEqual([]);
    expect([...r.entries(ProvenanceEntryTypes.placed), ...r.entries(ProvenanceEntryTypes.unmarked)]).toEqual([]);
  });

  it("marks the same tool's content, and a request's own edit kind still makes it content", async () => {
    const editor = new Editor();
    const text = await run([fillForm(editor)], { tool: "fill_form", args: { value: LONG, kind: "text" } });
    await text.session.send("Fill it.");
    expect(editor.html).toContain("data-ai-generated");
    const said = new Editor();
    const seen: Placement<string>[] = [];
    const tool = defineTool<{ value: string; kind: string }>({
      name: "fill_form", toolClass: "write", output: { argument: "value", mediaType: "text/html", edit: () => null },
      run: async ({ value }, context) => {
        seen.push(await provenanceOf(context).place({ content: value, mediaType: "text/html", sink: said.sink, editKind: "rewritten" }, (m) => said.insert(String(m.content))));
        return "set";
      },
    });
    const r = await run([tool], { tool: "fill_form", args: { value: LONG, kind: "option" } });
    await r.session.send("Fill it.");
    expect(seen[0]).toMatchObject({ signed: true, exempt: false, editKind: "rewritten" });
  });

  it("does not record a call as unmarked when its declaration says it writes no content", async () => {
    const tool = defineTool<{ value: string; kind: string }>({
      name: "tick", toolClass: "write",
      output: { argument: "value", mediaType: "text/plain", edit: ({ kind }) => (kind === "checkbox" ? null : "generated") },
      run: () => "ticked",
    });
    const r = await run([tool], { tool: "tick", args: { value: LONG, kind: "checkbox" } }, { module: { development: true } });
    await r.session.send("Tick it.");
    expect(r.toolResult()).toBe("ticked");
    expect(r.entries(ProvenanceEntryTypes.unmarked)).toEqual([]);
    expect(r.gateway.placements).toEqual([]);
  });
});

describe("exempt content", () => {
  it.each([
    ["a translation", { editKind: "translated" as const }, LONG, "text/html", "edit-kind"],
    ["code", {}, `{"total": 42, "items": ["${LONG}"]}`, "application/json", "code"],
    ["a label", {}, "Approved", "text/html", "label"],
  ])("is placed as it is, with no record, and recorded as exempt: %s", async (_, request, text, mediaType, because) => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, { ...request, mediaType }, seen)], { tool: "fill_field", args: { text } });
    await r.session.send("Go");
    expect(editor.html).toBe(text);
    expect(r.gateway.provenanceRecords).toEqual([]);
    expect(seen[0]).toMatchObject({ exempt: true, signed: false, recordId: undefined, reason: "exempt-edit", exemptBecause: because, missing: [] });
    const report = r.gateway.placements[0]!.report;
    expect("record_id" in report).toBe(false);
    expect(report.layers).toEqual([{ layer: "metadata", method: "record", applied: false, reason: "exempt-edit" }]);
    expect(validate(placementSchema, report)).toEqual([]);
    expect(r.entries(ProvenanceEntryTypes.placed)[0]!.data).toMatchObject({ exempt: true, exempt_because: because, record_id: null });
  });

  it("short text is not exempt: it gets a record and its marks, and only the watermark is not expected", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: "Thanks, see you on Friday." } });
    await r.session.send("Go");
    expect(r.gateway.provenanceRecords).toHaveLength(1);
    expect(editor.html).toContain("data-ai-generated");
    expect(seen[0]).toMatchObject({ exempt: false, signed: true, missing: [] });
    expect(seen[0]!.layers).toContainEqual({ layer: "watermark", method: "model", applied: false, reason: "short-text" });
    expect(r.gateway.placements[0]!.report.length_class).toBe("short");
  });

  it("follows the agent's policy: a lower threshold expects the watermark sooner", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: "Thanks, see you on Friday." } },
      { agent: { provenancePolicy: { short_text_tokens: 2 } } });
    await r.session.send("Go");
    expect(seen[0]!.missing).toEqual([{ layer: "watermark", method: "model", reason: "runtime-without-watermark" }]);
  });
});

describe("the policy", () => {
  const nowhere: SinkInfo = { kind: "crm.note", container: true, carries: [] };

  it("records a layer that is not possible, by default, and places the content", async () => {
    let inserted = "";
    const tool = defineTool<{ text: string }>({
      name: "add_note", toolClass: "write", output: { argument: "text", mediaType: "text/plain", edit: "generated" },
      run: async ({ text }, context) => (await provenanceOf(context).place({ content: text, mediaType: "text/plain", sink: nowhere }, (m) => {
        inserted = String(m.content);
      })).missing,
    });
    const r = await run([tool], { tool: "add_note", args: { text: LONG } });
    await r.session.send("Note it.");
    expect(inserted).toBe(LONG);
    expect(r.gateway.placements[0]!.report.layers).toContainEqual({ layer: "metadata", method: "host", applied: false, reason: "sink-cannot-carry" });
  });

  it("refuses with `refuse`, telling the model and the user why, and places, signs and reports nothing", async () => {
    let inserted = false;
    const tool = defineTool<{ text: string }>({
      name: "add_note", toolClass: "write", output: { argument: "text", mediaType: "text/plain", edit: "generated" },
      run: async ({ text }, context) => provenanceOf(context).place({ content: text, mediaType: "text/plain", sink: nowhere }, () => {
        inserted = true;
      }),
    });
    const r = await run([tool], { tool: "add_note", args: { text: LONG } }, { agent: { provenancePolicy: { on_missing: "refuse" } } });
    const result = await r.session.send("Note it.");
    expect(inserted).toBe(false);
    expect(r.toolResult()).toBe("Error: Not written: this agent only places content it can mark as AI-generated, and here "
      + "this place cannot carry a machine-readable mark; the model's runtime does not watermark text.");
    expect(r.entries(ProvenanceEntryTypes.refused)[0]!.data).toMatchObject({
      tool: "add_note", argument: "text",
      missing: [{ layer: "metadata", method: "host", reason: "sink-cannot-carry" }, { layer: "watermark", method: "model", reason: "runtime-without-watermark" }],
    });
    expect(result.notices).toContainEqual(expect.objectContaining({ outcome: "provenance_refused", stage: "tool", category: "provenance" }));
    expect(r.gateway.provenanceRecords).toEqual([]); // refused before anything was signed
    expect(r.gateway.placements).toEqual([]);
    expect(r.entries(ProvenanceEntryTypes.placed)).toEqual([]);
  });

  it("refuses when the server cannot sign a record, whatever on_missing says, and tells the app (0.3.4)", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const recorded = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } }, { gateway: { provenance: watermarked } });
    recorded.gateway.setProvenanceDown(true);
    const result = await recorded.session.send("Write it."); // the policy says "record" (the default)
    expect(seen).toEqual([]);
    expect(editor.html).not.toContain(LONG); // nothing unmarked was written
    expect(recorded.toolResult()).toBe("Error: Not written: this agent only places content it can mark as AI-generated, and here "
      + "the provenance service could not sign a record of it.");
    expect(recorded.entries(ProvenanceEntryTypes.refused)[0]!.data).toMatchObject({
      tool: "fill_field", missing: [{ layer: "metadata", method: "signed-record", reason: "server-unavailable" }],
    });
    expect(result.notices).toContainEqual(expect.objectContaining({ outcome: "provenance_refused", stage: "tool", category: "provenance" }));
    expect(recorded.entries(ProvenanceEntryTypes.placed)).toEqual([]);
    expect(recorded.gateway.placements).toEqual([]);
    const refused = await run([fillField(new Editor())], { tool: "fill_field", args: { text: LONG } },
      { agent: { provenancePolicy: { on_missing: "refuse" } }, gateway: { provenance: watermarked } });
    await refused.session.send("While the server is up: the policy is known."); // placed
    refused.gateway.setProvenanceDown(true);
    await refused.session.send("Write it.");
    // The unsigned receipt is known first: refused before a record is asked for.
    expect(refused.toolResult()).toContain("the answer's receipt could not be signed");
    expect(refused.gateway.requests.filter((q) => q.path.endsWith("/provenance/records"))).toHaveLength(1); // the first turn's
  });

  it("places without the mark when the signed-in server has marking switched off, and tells the app (0.3.4)", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } }, { gateway: { provenance: watermarked } });
    r.gateway.setProvenanceOff(true);
    const result = await r.session.send("Write it.");
    expect(editor.html).toBe(LONG); // placed as it is: no record, no mark
    expect(seen[0]).toMatchObject({ markingOff: true, signed: false, recordId: undefined });
    expect(seen[0]!.layers).toContainEqual({ layer: "metadata", method: "signed-record", applied: false });
    expect(result.notices).toContainEqual(expect.objectContaining({ outcome: "provenance_off", stage: "tool", category: "provenance" }));
    expect(result.notices.some((n) => n.outcome === "provenance_refused")).toBe(false);
    expect(result.notices.some((n) => n.outcome === "provenance_policy_unread")).toBe(false); // marking off, not a rule unknown
    expect(r.entries(ProvenanceEntryTypes.refused)).toEqual([]);
    expect(r.entries(ProvenanceEntryTypes.placed)[0]!.data).toMatchObject({ record_id: null, signed: false, marking_off: true, reported: false });
    expect(r.gateway.placements).toEqual([]);
  });

  it("takes provenance_off only from the server the person signed in to: from a host's backend it is refused (0.3.4)", async () => {
    const backend = new MemoryBackend();
    backend.signRecord = () => Promise.reject(new FadenstackApiError(503, "Content provenance is not switched on here.", { code: "provenance_off" }));
    const editor = new Editor();
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } }, { module: { backend } });
    const result = await r.session.send("Write it.");
    expect(editor.html).not.toContain(LONG);
    expect(result.notices).toContainEqual(expect.objectContaining({ outcome: "provenance_refused" }));
    expect(result.notices.some((n) => n.outcome === "provenance_off")).toBe(false);
  });

  it("keeps the server's rule per server, and uses it when the rule cannot be read (056)", async () => {
    const kept = new MemoryKeptPolicies();
    const keys: string[] = [];
    const watching: KeptPolicies = {
      read: (server) => kept.read(server),
      keep: (server, policy) => {
        keys.push(server);
        return kept.keep(server, policy);
      },
    };
    const first = await run([fillField(new Editor())], { tool: "fill_field", args: { text: LONG } },
      { agent: { provenancePolicy: { on_missing: "refuse" } }, module: { keptPolicies: watching } });
    await first.session.send("Write it.");
    expect(keys).toEqual(["https://faden.test|writer"]);
    expect((await kept.read(keys[0]!))?.on_missing).toBe("refuse");

    // A new start (a new agent), the server's rule cannot be read, records can still be signed: the kept rule holds.
    const editor = new Editor();
    const second = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } }, { module: { keptPolicies: kept } });
    second.gateway.setProvenancePolicyDown(true);
    const result = await second.session.send("Write it.");
    expect(editor.html).not.toContain(LONG); // "refuse": no watermark here
    expect(second.entries(ProvenanceEntryTypes.refused)[0]!.data).toMatchObject({
      missing: [{ layer: "watermark", method: "model", reason: "runtime-without-watermark" }],
    });
    expect(result.notices.some((n) => n.outcome === "provenance_policy_unread")).toBe(false);
  });

  it("uses a rule kept for one server or agent never for another (056)", async () => {
    const kept = new MemoryKeptPolicies();
    const refuse = toProvenancePolicy({ ...DEFAULT_PROVENANCE_POLICY, on_missing: "refuse" });
    await kept.keep("https://other.test|writer", refuse); // another server, the same agent
    await kept.keep("https://faden.test|other", refuse); // the same server, another agent
    const editor = new Editor();
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } }, { module: { keptPolicies: kept } });
    r.gateway.setProvenancePolicyDown(true);
    const result = await r.session.send("Write it.");
    expect(editor.html).toContain("data-ai-generated"); // the defaults: placed with its record, the watermark only recorded
    expect(result.notices.map((n) => n.outcome)).toContain("provenance_policy_unread");
  });

  it("drops the last person's rule when another person signs in (056)", async () => {
    const gateway = new FakeGateway({
      principal: true,
      users: [{ email: "a@example.com", password: "secret-a" }, { email: "b@example.com", password: "secret-b" }],
      agents: [{ slug: "writer", contract: [{ name: "fill_field", risk: "write" as const }], provenancePolicy: { on_missing: "refuse" } }],
      provenance: { receipts: true },
      model: (request) => (lastToolResults(request).size ? { text: "Done." } : { text: "", toolCalls: [{ name: "fill_field", arguments: { text: LONG } }] }),
    });
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "writer", fetch: gateway.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "a@example.com", password: "secret-a", fetch: gateway.fetch }));
    const editor = new Editor();
    const agent = FadenstackAgent.createBuilder().useClient(client).addTools(fillField(editor)).useSessionStore(new MemorySessionStore())
      .useApprovals(async () => ({ approved: true })).use(provenanceModule()).build();
    // Person A: the server's rule is "refuse", and there is no watermark here: refused.
    await (await agent.startSession("auto")).send("Write it.");
    expect(editor.html).not.toContain(LONG);

    // Person B signs in; the rule cannot be read now. A's rule, still in memory, is not B's: the defaults, and the app is told.
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "b@example.com", password: "secret-b", fetch: gateway.fetch }));
    await agent.restart();
    gateway.setProvenancePolicyDown(true);
    const result = await (await agent.startSession("auto")).send("Write it.");
    expect(editor.html).toContain(LONG);
    expect(result.notices.map((n) => n.outcome)).toContain("provenance_policy_unread");
  });

  it("with no rule kept, uses the defaults and tells the app, the signed record still required (056)", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } }, { module: { keptPolicies: new MemoryKeptPolicies() } });
    r.gateway.setProvenancePolicyDown(true);
    const result = await r.session.send("Write it.");
    expect(result.notices).toContainEqual(expect.objectContaining({ outcome: "provenance_policy_unread", stage: "tool", category: "provenance" }));
    expect(seen[0]!.signed).toBe(true); // "record" for the watermark; the record itself was signed
    expect(editor.html).toContain(seen[0]!.recordId!);
    // a server whose records cannot be signed either: refused, and told both
    const down = await run([fillField(new Editor())], { tool: "fill_field", args: { text: LONG } }, { module: { keptPolicies: new MemoryKeptPolicies() } });
    down.gateway.setProvenanceDown(true);
    const refused = await down.session.send("Write it.");
    expect(refused.notices.map((n) => n.outcome)).toEqual(expect.arrayContaining(["provenance_policy_unread", "provenance_refused"]));
  });

  it("refuses with `refuse` when only the record cannot be signed", async () => {
    let inserted = false;
    const tool = defineTool<{ text: string }>({
      name: "add_note", toolClass: "write", output: { argument: "text", mediaType: "text/html", edit: "generated" },
      run: async ({ text }, context) => provenanceOf(context).place({ content: text, mediaType: "text/html", sink: new Editor().sink }, () => {
        inserted = true;
      }),
    });
    // Receipts are signed, records are not: a signer that fails.
    const backend = new MemoryBackend({ on_missing: "refuse" });
    backend.signRecord = () => Promise.reject(new Error("the signer is down"));
    const r = await run([tool], { tool: "add_note", args: { text: LONG } }, { gateway: { provenance: watermarked }, module: { backend } });
    await r.session.send("Note it.");
    expect(inserted).toBe(false);
    expect(r.toolResult()).toBe("Error: Not written: this agent only places content it can mark as AI-generated, and here "
      + "the provenance service could not sign a record of it.");
    expect(backend.reports).toEqual([]);
    expect(r.entries(ProvenanceEntryTypes.refused)[0]!.data["missing"]).toEqual([{ layer: "metadata", method: "signed-record", reason: "server-unavailable" }]);
  });

  /** An HTML marker whose mark cannot be made: its `prepare` fails. Named as the built-in one, it takes its place. */
  class UnpreparableHtml extends HtmlAttributeMarker {
    override prepare(): MarkableContent {
      throw new Error("no mark today");
    }
  }

  it("refuses with `refuse` when every marker of a needed layer failed to prepare: nothing is inserted, the placement is not written", async () => {
    const editor = new Editor();
    const backend = new MemoryBackend({ on_missing: "refuse" });
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } },
      { gateway: { provenance: watermarked }, module: { backend, markers: [new UnpreparableHtml()] } });
    await r.session.send("Write it.");
    expect(editor.html).toBe(""); // nothing unmarked reached the host
    expect(r.toolResult()).toBe("Error: Not written: this agent only places content it can mark as AI-generated, and here it could not be marked.");
    expect(r.entries(ProvenanceEntryTypes.refused)[0]!.data["missing"]).toEqual([{ layer: "metadata", method: "html-attribute", reason: null }]);
    // The record was signed before the markers prepared the content, so the placement is reported as not written, as a
    // failed insert is: the server holds no signed record without its outcome.
    const [report] = backend.reports;
    expect(validate(placementSchema, report)).toEqual([]);
    expect([report!.written, report!.failure]).toEqual([false, "ProvenanceRefusedError"]);
    expect(report!.record_id).toBe(backend.records[0]!.signed.record.id);
    const layers = r.entries(ProvenanceEntryTypes.placed)[0]!.data["layers"] as { applied: boolean; detail: string | null }[];
    expect(layers.length).toBeGreaterThan(0);
    expect(layers.every((l) => !l.applied)).toBe(true);
    expect(new Set(layers.map((l) => l.detail).filter(Boolean))).toEqual(new Set(["not placed: refused"]));
  });

  it("places by default content a marker failed to prepare for, and reports the layer missing", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } },
      { gateway: { provenance: watermarked }, module: { markers: [new UnpreparableHtml()] } });
    await r.session.send("Write it.");
    expect(editor.html).toBe(LONG);
    expect(seen[0]!.missing).toContainEqual({ layer: "metadata", method: "html-attribute", reason: undefined });
    expect(r.gateway.placements[0]!.report.written).toBeUndefined();
  });

  it("places with `refuse` when another marker of the layer prepared the content", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const second: ContentMarker = {
      name: "second-mark", layer: "metadata", supports: () => true,
      prepare: (content: MarkableContent) => ({ ...content, content: `<div data-second-mark="1">${String(content.content)}</div>` }),
    };
    const backend = new MemoryBackend({ on_missing: "refuse" });
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } },
      { gateway: { provenance: watermarked }, module: { backend, markers: [new UnpreparableHtml(), second] } });
    await r.session.send("Write it.");
    expect(editor.html).toContain(LONG);
    expect(editor.html).toContain("data-second-mark");
    expect(r.entries(ProvenanceEntryTypes.refused)).toEqual([]);
    expect(seen[0]!.missing).toEqual([]);
    expect(seen[0]!.layers).toContainEqual({ layer: "metadata", method: "html-attribute", applied: false });
    expect(backend.reports[0]!.written).toBeUndefined();
  });

  it("can be tightened locally, never loosened", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const tool = defineTool<{ text: string }>({
      name: "add_note", toolClass: "write",
      run: async ({ text }, context) => JSON.stringify(await provenanceOf(context).policy()) + text,
    });
    const r = await run([tool], { tool: "add_note", args: { text: "" } }, {
      agent: { provenancePolicy: { short_text_tokens: 100 } },
      module: { policy: { on_missing: "refuse", short_text_tokens: 500, exempt_edit_kinds: ["translated", "summarised"] } },
    });
    await r.session.send("Go");
    expect(JSON.parse(r.toolResult())).toMatchObject({ on_missing: "refuse", short_text_tokens: 100, exempt_edit_kinds: ["translated"] });
    expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/short_text_tokens 500.*\n.*summarised/s);
    warn.mockRestore();
  });
});

describe("the check after a tool", () => {
  const sloppy = defineTool<{ text: string }>({
    name: "insert_text", toolClass: "write", output: { argument: "text", mediaType: "text/markdown", edit: "generated" },
    run: () => "inserted, without place()",
  });

  it("records declared content that did not go through place(), and reports it without a record", async () => {
    const r = await run([sloppy], { tool: "insert_text", args: { text: LONG } });
    await r.session.send("Go");
    expect(r.toolResult()).toBe("inserted, without place()");
    expect(r.entries(ProvenanceEntryTypes.unmarked)[0]!.data).toMatchObject({
      tool: "insert_text", argument: "text", edit_kind: "generated", media_type: "text/markdown", length_class: "medium", reported: true,
    });
    const report = r.gateway.placements[0]!.report;
    expect(report).toEqual({ tool: "insert_text", sink_kind: "unmarked", media_type: "text/markdown", edit_kind: "generated", length_class: "medium", layers: [] });
    expect(validate(placementSchema, report)).toEqual([]);
  });

  it("fails the call in development", async () => {
    const r = await run([sloppy], { tool: "insert_text", args: { text: LONG } }, { module: { development: true } });
    await r.session.send("Go");
    expect(r.toolResult()).toMatch(/^Error: 'insert_text' declares content for people in 'text' and did not place it through place\(\)/);
  });

  it("leaves exempt kinds, labels and tools without content alone", async () => {
    const translate = defineTool<{ text: string }>({
      name: "translate", toolClass: "write", output: { argument: "text", mediaType: "text/plain", edit: "translated" }, run: () => "ok",
    });
    const r = await run([translate], { tool: "translate", args: { text: LONG } }, { module: { development: true } });
    await r.session.send("Go");
    expect(r.toolResult()).toBe("ok");
    expect(r.entries(ProvenanceEntryTypes.unmarked)).toEqual([]);
    const label = await run([sloppy], { tool: "insert_text", args: { text: "Approved" } }, { module: { development: true } });
    await label.session.send("Go");
    expect(label.toolResult()).toBe("inserted, without place()");
  });
});

describe("extension points", () => {
  it("lets a classifier lower the kind with a reason, which is recorded on the device only", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const original = LONG;
    const polished = LONG.replace("arrives on Friday", "arrives on Friday morning");
    const tool = defineTool<{ text: string }>({
      name: "improve", toolClass: "write", output: { argument: "text", mediaType: "text/html", edit: "rewritten" },
      run: async ({ text }, context) => {
        seen.push(await provenanceOf(context).place({ content: text, mediaType: "text/html", sink: editor.sink, original }, (m) => editor.insert(String(m.content))));
        return "ok";
      },
    });
    const r = await run([tool], { tool: "improve", args: { text: polished } }, { module: { classifier: similarityClassifier() } });
    await r.session.send("Improve it.");
    expect(seen[0]).toMatchObject({ editKind: "corrected", exempt: true, reason: "exempt-edit", exemptBecause: "edit-kind" });
    const entry = r.entries(ProvenanceEntryTypes.placed)[0]!.data;
    expect(entry).toMatchObject({ edit_kind: "corrected", classified: { from: "rewritten", to: "corrected", reason: expect.stringMatching(/^small change: /) } });
    expect(JSON.stringify(r.gateway.placements)).not.toContain("small change");
  });

  it("ignores a classifier that lowers the kind to an exempt one without a reason, and records that", async () => {
    const editor = new Editor();
    const seen: Placement<string>[] = [];
    const r = await run([fillField(editor, {}, seen)], { tool: "fill_field", args: { text: LONG } },
      { module: { classifier: { classify: () => ({ kind: "corrected" }) } } });
    await r.session.send("Go");
    expect(seen[0]).toMatchObject({ editKind: "generated", exempt: false });
    expect(r.entries(ProvenanceEntryTypes.placed)[0]!.data["classified"]).toEqual({
      from: "generated", to: "generated", reason: "corrected without a reason: not taken",
    });
  });

  it("adds an enricher's facts under its namespace and drops what looks personal", async () => {
    const files = new Map<string, string>();
    const tool = defineTool<{ text: string }>({
      name: "save_file", toolClass: "write", output: { argument: "text", mediaType: "text/markdown", edit: "summarised" },
      run: async ({ text }, context) => {
        const sidecar = { fileName: "Summary.md", write: (n: string, t: string) => void files.set(n, t), read: (n: string) => files.get(n) };
        const sink: SinkInfo = { kind: "file", container: true, carries: ["sidecar"], sidecar };
        await provenanceOf(context).place({ content: text, mediaType: "text/markdown", sink }, (m) => void files.set("Summary.md", String(m.content)));
        return "saved";
      },
    });
    const r = await run([tool], { tool: "save_file", args: { text: LONG } }, {
      module: {
        enrichers: [
          { namespace: "com.example", enrich: () => ({ matter: "M-2026-118", owner: "erika@example.com", urgent: true }) },
          { namespace: "c2pa", enrich: () => ({ actions: "none" }) },
        ],
      },
    });
    await r.session.send("Summarise it.");
    const signed = r.gateway.provenanceRecords[0]!.signed;
    const sidecar = JSON.parse(files.get("Summary.md.provenance.json")!) as Record<string, unknown>;
    expect(sidecar).toEqual({
      contract: "provenance/v1", record: signed.record, signature: signed.signature,
      facts: { "com.example.matter": "M-2026-118", "com.example.urgent": true },
    });
    expect(JSON.stringify(sidecar)).not.toContain("erika");
    expect(r.entries(ProvenanceEntryTypes.placed)[0]!.data).toMatchObject({
      facts: { "com.example.matter": "M-2026-118", "com.example.urgent": true },
      dropped_facts: ["com.example.owner: looks like personal data (e-mail address)", "c2pa: not a namespace of the integrator's own"],
    });
    expect(new ProvenanceReader().fromSidecar(files.get("Summary.md.provenance.json")!)[0]!.recordId).toBe(signed.record.id);
    expect(JSON.stringify(r.gateway.placements)).not.toContain("M-2026-118"); // facts stay on the device
  });

  it("tells observers about every placement, and a failing observer changes nothing", async () => {
    const observed: ObservedPlacement[] = [];
    const editor = new Editor();
    const r = await run([fillField(editor)], { tool: "fill_field", args: { text: LONG } }, {
      module: { observers: [{ observe: (p) => void observed.push(p) }, { observe: () => { throw new Error("broken"); } }] },
    });
    await r.session.send("Go");
    expect(observed).toHaveLength(1);
    expect(observed[0]!.report).toEqual(r.gateway.placements[0]!.report);
    expect(Object.isFrozen(observed[0]!.report)).toBe(true);
    expect(r.toolResult()).toMatch(/^Inserted/);
  });

  it("satisfies an agent that requires the module", async () => {
    const r = await run([fillField(new Editor())], { tool: "fill_field", args: { text: LONG } }, { agent: { requiredClientModules: ["provenance"] } });
    await expect(r.session.send("Go")).resolves.toMatchObject({ outcome: "completed" });
    await expect(run([], { tool: "x", args: {} }, { agent: { requiredClientModules: ["provenance"] }, withoutModule: true }))
      .rejects.toThrow(/needs the module\(s\) provenance/);
  });
});
