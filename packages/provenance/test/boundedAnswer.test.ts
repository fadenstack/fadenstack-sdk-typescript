import { describe, expect, it } from "vitest";

import { LocalProvenanceBackend } from "../src/localBackend.js";
import { MAX_TIMESTAMP_ANSWER_BYTES, readBoundedBytes } from "../src/boundedAnswer.js";
import { IDBFactory } from "fake-indexeddb";

// The time-stamp authority's answer has a size limit (1 MiB; a token is a few kilobytes). Python: `_MAX_TIMESTAMP_ANSWER`.

function chunked(chunks: number, size: number, init: ResponseInit = {}, seen?: { pulled: number }): Response {
  let sent = 0;
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ >= chunks) return controller.close();
      if (seen) seen.pulled++;
      controller.enqueue(new Uint8Array(size).fill(1));
    },
  }), init);
}

describe("readBoundedBytes", () => {
  it("is 1 MiB", () => expect(MAX_TIMESTAMP_ANSWER_BYTES).toBe(1024 * 1024));

  it("refuses a declared length over the limit before reading", async () => {
    const seen = { pulled: 0 };
    expect(await readBoundedBytes(chunked(100, 10, { headers: { "content-length": "1000" } }, seen), 999)).toBeNull();
    expect(seen.pulled).toBe(0);
  });

  it("stops an undeclared body once it passes the limit", async () => {
    const seen = { pulled: 0 };
    expect(await readBoundedBytes(chunked(1000, 10, {}, seen), 95)).toBeNull();
    expect(seen.pulled).toBeLessThan(15);
  });

  it("reads a body just under the limit, and one exactly at it", async () => {
    expect((await readBoundedBytes(chunked(9, 10), 100))!.length).toBe(90);
    expect((await readBoundedBytes(chunked(10, 10), 100))!.length).toBe(100);
  });
});

describe("the time-stamp", () => {
  it("is none when the authority answers more than 1 MiB", async () => {
    const local = new LocalProvenanceBackend({
      indexedDB: new IDBFactory(),
      timestampAuthority: "https://tsa.example.test/",
      fetch: (async () => chunked(2, 1024 * 1024)) as typeof fetch,
    });
    const signed = await local.signRecord({ content_sha256: "a".repeat(64), media_type: "text/plain", edit_kind: "generated", model: "m" }, new AbortController().signal);
    expect(signed.timestamp).toBeNull();
  });
});
