import { describe, expect, it } from "vitest";

import { FadenstackError, FadenstackTransport, SERVER_MAX_BODY_BYTES, loginWithPassword, readBodyText } from "@fadenstack/client";

// Server answers read whole have a size limit, as endpoint answers do. .NET and Python: the same names, the same limit.

const TOO_LARGE = "The server's answer was larger than the SDK accepts.";

/** A body of `chunks` pieces of `size` bytes each; `pulled` counts the pieces read. */
function chunked(chunks: number, size: number, init: ResponseInit = {}, counter?: { pulled: number; cancelled: boolean }): Response {
  let sent = 0;
  const piece = new Uint8Array(size).fill(0x61);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= chunks) return controller.close();
      sent++;
      if (counter) counter.pulled++;
      controller.enqueue(piece);
    },
    cancel() {
      if (counter) counter.cancelled = true;
    },
  });
  return new Response(body, init);
}

describe("readBodyText", () => {
  it("is 32 MiB by default", () => {
    expect(SERVER_MAX_BODY_BYTES).toBe(32 * 1024 * 1024);
  });

  it("refuses a declared length over the limit before reading", async () => {
    const counter = { pulled: 0, cancelled: false };
    const response = chunked(100, 10, { headers: { "content-length": "1000" } }, counter);
    await expect(readBodyText(response, 999)).rejects.toThrow(TOO_LARGE);
    expect(counter.pulled).toBe(0);
  });

  it("stops and cancels an undeclared body once it passes the limit", async () => {
    const counter = { pulled: 0, cancelled: false };
    const response = chunked(1000, 10, {}, counter);
    const error = await readBodyText(response, 95).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FadenstackError);
    expect((error as Error).message).toBe(TOO_LARGE);
    expect(counter.pulled).toBeLessThan(15);
    expect(counter.cancelled).toBe(true);
  });

  it("reads a body just under the limit, and one exactly at it", async () => {
    expect((await readBodyText(chunked(9, 10), 100)).length).toBe(90);
    expect((await readBodyText(chunked(10, 10, { headers: { "content-length": "100" } }), 100)).length).toBe(100);
    await expect(readBodyText(chunked(10, 10).clone(), 99)).rejects.toThrow(TOO_LARGE);
  });

  it("counts bytes, not characters", async () => {
    const text = "\u00e4".repeat(10); // 20 bytes
    await expect(readBodyText(new Response(text), 19)).rejects.toThrow(TOO_LARGE);
    expect(await readBodyText(new Response(text), 20)).toBe(text);
  });

  it("answers an empty text for no body", async () => {
    expect(await readBodyText(new Response(null, { status: 204 }))).toBe("");
  });
});

describe("the transport and the sign-in", () => {
  it("fails a whole-body request whose answer is over 32 MiB, declared or not", async () => {
    const big = (init: ResponseInit) => async () => chunked(33, 1024 * 1024, init);
    for (const init of [{}, { headers: { "content-length": String(33 * 1024 * 1024) } }]) {
      const transport = new FadenstackTransport({ serverUrl: "https://fadenstack.example/", fetch: big(init) });
      await expect(transport.get(transport.gateway("v1/models"))).rejects.toThrow(TOO_LARGE);
    }
  });

  it("reads an answer just under 32 MiB", async () => {
    const transport = new FadenstackTransport({
      serverUrl: "https://fadenstack.example/",
      fetch: async () => chunked(31, 1024 * 1024, { status: 200, headers: { "content-type": "text/plain" } }),
    });
    const { text } = await transport.request(() => ({ method: "GET", url: transport.gateway("v1/x") }));
    expect(text.length).toBe(31 * 1024 * 1024);
  });

  it("fails a sign-in answer over the limit with the same error", async () => {
    const fetch = async () => chunked(33, 1024 * 1024);
    await expect(loginWithPassword({ apiUrl: "https://fadenstack.example/", email: "a@example.com", password: "x", fetch })).rejects.toThrow(TOO_LARGE);
  });
});
