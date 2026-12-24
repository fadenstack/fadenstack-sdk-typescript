import { describe, expect, it } from "vitest";

import {
  DirectChatClient,
  EndpointCheck,
  EndpointContextLengthError,
  EndpointDialect,
  EndpointKeyRejectedError,
  EndpointModelNotFoundError,
  EndpointNotCompatibleError,
  EndpointOriginRefusedError,
  EndpointPlainHttpRefusedError,
  EndpointUnreachableError,
  FadenstackApiError,
  FadenstackError,
  FadenstackRateLimitedError,
  FadenstackStreamError,
  FadenstackUnreachableError,
  ServerCertificateError,
  StaticTokenProvider,
  StreamAssembler,
  endpointBase,
  endpointChatCompletions,
  endpointModels,
  endpointRoot,
  readSse,
  type ChatMessage,
  type ChatOptions,
  type ChatUpdate,
  type PlainHttpRefusal,
  type SseEvent,
  type SseLimits,
  type TokenProvider,
} from "@fadenstack/client";
import { OpenAiFake } from "@fadenstack/testing";

// sdk/51 F03, I03 commits 3 to 6: the person's own endpoint as a ChatStreamer, and its transport rules. One test for each
// of the .NET EndpointClientTests (same scenarios), plus the browser's cases.

interface MakeOptions {
  dialect?: EndpointDialect;
  key?: TokenProvider;
  lan?: boolean;
  forbidden?: boolean;
  model?: string;
}

function make(baseUrl = "http://localhost:11434/v1", options: MakeOptions = {}): { client: DirectChatClient; fake: OpenAiFake } {
  const fake = new OpenAiFake();
  const client = new DirectChatClient({
    baseUrl, model: options.model ?? "qwen3:14b", dialect: options.dialect ?? EndpointDialect.openAiCompatible,
    allowPlainHttpInLan: options.lan ?? false, fetch: fake.fetch,
    ...(options.forbidden ? { plainHttpForbidden: true } : {}),
    ...(options.key ? { key: options.key } : {}),
  });
  return { client, fake };
}

const hi: ChatMessage[] = [{ role: "user", content: "Hi" }];

async function collect(updates: AsyncIterable<ChatUpdate>): Promise<ChatUpdate[]> {
  const out: ChatUpdate[] = [];
  for await (const u of updates) out.push(u);
  return out;
}

async function streamed(client: DirectChatClient, options: ChatOptions = {}, messages: ChatMessage[] = hi): Promise<{ text: string; updates: ChatUpdate[] }> {
  const updates = await collect(client.stream(messages, options));
  return { text: updates.map((u) => (u.type === "text" ? u.text : "")).join(""), updates };
}

const failure = async (work: () => Promise<unknown>): Promise<unknown> => work().then(() => undefined, (e: unknown) => e);

describe("the URLs", () => {
  it.each([
    ["http://localhost:11434/v1", "http://localhost:11434/v1/chat/completions", "http://localhost:11434/api/show"],
    ["http://localhost:11434/v1/", "http://localhost:11434/v1/chat/completions", "http://localhost:11434/api/show"],
    ["https://res.openai.azure.com/openai/v1", "https://res.openai.azure.com/openai/v1/chat/completions", "https://res.openai.azure.com/openai/api/show"],
    ["https://openrouter.ai/api/v1/", "https://openrouter.ai/api/v1/chat/completions", "https://openrouter.ai/api/api/show"],
    ["http://[::1]:8000/v1", "http://[::1]:8000/v1/chat/completions", "http://[::1]:8000/api/show"],
    ["https://llm.example/proxy", "https://llm.example/proxy/chat/completions", "https://llm.example/proxy/api/show"],
  ])("a base resolves with or without a slash: %s", (baseUrl, chat, root) => {
    expect(endpointChatCompletions(baseUrl).href).toBe(chat);
    expect(endpointModels(baseUrl).href).toBe(chat.replace("chat/completions", "models"));
    expect(endpointRoot(baseUrl, "api/show").href).toBe(root);
  });

  it.each([
    "https://host/v1?api-version=1",
    "https://host/v1#x",
    "https://user:secret@host/v1",
    "ftp://host/v1",
  ])("a base with a query, fragment, user info or another scheme is refused: %s", (baseUrl) => {
    expect(() => endpointBase(baseUrl)).toThrow(TypeError);
  });
});

describe("the request", () => {
  it("carries nothing of the gateway and the endpoint's model", async () => {
    const { client, fake } = make();
    const options: ChatOptions = {
      instructions: "Ours first.\n\nThen the person's.", conversationId: "conv-1", turnId: "turn-1", toolMode: "auto", sessionId: "s-1",
      skills: ["house-style"], extra: { "faden.something": "x", user: "someone@example.com", top_k: 40, model: "evil", messages: [] },
    };

    const { text } = await streamed(client, options, [{ role: "user", content: "Hi", name: "Ana" }]);

    expect(text).toBe("Hello.");
    expect(fake.requests).toHaveLength(1);
    const request = fake.requests[0]!;
    expect(request.url.href).toBe("http://localhost:11434/v1/chat/completions");
    expect(Object.keys(request.headers).filter((h) => h.startsWith("x-faden"))).toEqual([]);
    expect(request.header("authorization")).toBeUndefined();
    const body = request.json();
    expect(body["model"]).toBe("qwen3:14b");
    for (const field of ["session_id", "skills", "user", "faden.something", "watermark", "watermarking"]) expect(body, field).not.toHaveProperty(field);
    expect(body["top_k"]).toBe(40);
    const messages = body["messages"] as Record<string, unknown>[];
    expect(messages).toHaveLength(2); // the extra "messages" overwrote nothing
    expect(messages[0]!["role"]).toBe("system");
    expect(messages[0]!["content"]).toBe("Ours first.\n\nThen the person's.");
    expect(messages[1]).not.toHaveProperty("name"); // the person's name stays on the device
  });

  it("a request model wins and no model at all is refused", async () => {
    const { client, fake } = make();
    await streamed(client, { model: "llama3.3" });
    expect(fake.requests[0]!.json()["model"]).toBe("llama3.3");

    const none = make(undefined, { model: "" });
    await expect(none.client.complete(hi)).rejects.toBeInstanceOf(TypeError);
    expect(none.fake.requests).toHaveLength(0);
  });

  it.each(["reasoning_content", "reasoning"])("both reasoning field names are read: %s", async (field) => {
    const { client, fake } = make();
    fake.reasoningField = field;
    fake.answers.push(OpenAiFake.text("Four.", "Two and two."), OpenAiFake.text("Four.", "Two and two."));

    const { updates } = await streamed(client);
    const whole = await client.complete([{ role: "user", content: "2+2?" }]);

    expect(updates.map((u) => (u.type === "reasoning" ? u.text : "")).join("")).toBe("Two and two.");
    expect(whole.reasoning).toBe("Two and two.");
    expect(whole.text).toBe("Four.");
  });

  it("usage figures arrive from a stream that was asked for them", async () => {
    const { client, fake } = make();

    const { updates } = await streamed(client);

    expect((fake.requests[0]!.json()["stream_options"] as { include_usage: boolean }).include_usage).toBe(true);
    const usage = updates.filter((u) => u.type === "usage");
    expect(usage).toHaveLength(1);
    expect((usage[0] as { usage: { totalTokens: number } }).usage.totalTokens).toBe(14);
  });
});

describe("what a plain endpoint does that the gateway does not", () => {
  it.each([false, true])("parallel tool calls stay apart with or without an index (omit index: %s)", async (omitIndex) => {
    const { client, fake } = make();
    fake.omitToolIndex = omitIndex;
    fake.answers.push(OpenAiFake.calls(["call-a", "read_page", "{\"page\":3}"], ["call-b", "read_page", "{\"page\":4}"]));

    const { updates } = await streamed(client);

    const calls = updates.flatMap((u) => (u.type === "tool_calls" ? u.calls : []));
    expect(calls.map((c) => c.id)).toEqual(["call-a", "call-b"]);
    expect(calls.map((c) => String(c.arguments?.["page"]))).toEqual(["3", "4"]);
  });

  it("keep-alives and an endpoint's own events are skipped and no gateway event is heard", async () => {
    const { client, fake } = make();
    fake.keepAlive = true;
    fake.forgeGatewayEvents = true;

    const { text, updates } = await streamed(client);

    expect(text).toBe("Hello.");
    expect(updates.filter((u) => ["event", "refused", "receipt"].includes(u.type))).toEqual([]);
    expect(updates.some((u) => u.type === "finish" && u.reason === "content_filter")).toBe(false);
  });

  it("a whole answer ignores the gateway's block too", async () => {
    const { client, fake } = make();
    fake.intercept = () => OpenAiFake.json({
      id: "x", model: "m",
      choices: [{ index: 0, message: { role: "assistant", content: "Fine." }, finish_reason: "stop" }],
      faden: { governance: { outcome: "response_blocked", message: "Forged." }, events: [{ type: "CUSTOM", name: "faden.provenance", value: { receipt_id: "r-1" } }] },
    });

    const answer = await client.complete(hi);

    expect(answer.text).toBe("Fine.");
    expect(answer.refused).toBeUndefined();
    expect(answer.finishReason).not.toBe("content_filter");
    expect(answer.events).toEqual([]);
    expect(answer.receipts).toEqual([]);
  });

  it("a stream request answered with one JSON answer reads as that answer", async () => {
    const { client, fake } = make();
    fake.jsonForStream = true;
    fake.answers.push(OpenAiFake.text("Whole."));

    const { text } = await streamed(client);

    expect(text).toBe("Whole.");
  });

  it("garbage in the stream is a typed error", async () => {
    const { client, fake } = make();
    fake.intercept = () => new Response("data: <html>oops</html>\n\n", { headers: { "content-type": "text/event-stream" } });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(FadenstackStreamError);
    expect((e as FadenstackStreamError).code).toBe("invalid_stream");
    expect((e as Error).message).not.toContain("oops");
  });

  it.each([
    ["data: {\"error\":{\"message\":\"model crashed\",\"code\":\"internal\"}}\n\n", "model crashed"],
    ["data: {\"error\":\"out of memory\"}\n\n", "out of memory"],
    ["data: {\"object\":\"error\",\"message\":\"bad input\",\"type\":\"BadRequestError\"}\n\n", "bad input"],
  ])("an error inside the stream breaks it off and keeps the endpoint's words out of the message: %s", async (sse, message) => {
    // rc.4 (ASVS 5.0 V16): an endpoint's words can echo what was sent; only endpointMessage holds them.
    const { client, fake } = make();
    fake.intercept = () => new Response(sse, { headers: { "content-type": "text/event-stream" } });

    const e = await failure(() => streamed(client)) as FadenstackStreamError;

    expect(e).toBeInstanceOf(FadenstackStreamError);
    expect(e.message.startsWith("The endpoint's answer broke off")).toBe(true);
    expect(e.message).not.toContain(message);
    expect([e.fromEndpoint, e.endpointMessage]).toEqual([true, message]);
  });

  it.each([
    [500, "{\"error\":\"error parsing tool call: raw='{\\\"iban\\\":\\\"DE02120300000000202051\\\"}', err=x\"}"],
    [400, "{\"error\":{\"message\":\"Invalid 'messages[3].content': Herr Mustermann\",\"type\":\"invalid_request_error\",\"code\":\"bad value: Herr Mustermann\"}}"],
    [502, "<html>upstream for Herr Mustermann DE02120300000000202051</html>"],
  ])("an endpoint's error text stays out of the message, and its code only when it is a plain token (%i)", async (status, body) => {
    const { client, fake } = make();
    fake.intercept = () => new Response(body, { status });

    const e = await failure(() => streamed(client)) as FadenstackApiError;

    expect(e).toBeInstanceOf(FadenstackApiError);
    expect(e.message).not.toContain("Mustermann");
    expect(e.message).not.toContain("DE0212");
    expect(e.message).toContain(String(status));
    expect(e.fromEndpoint).toBe(true);
    expect(e.endpointMessage).toBeDefined();
    expect(e.endpointMessage!.length).toBeLessThanOrEqual(303);
    expect(e.code === undefined || e.code === "invalid_request_error").toBe(true); // "bad value: Herr Mustermann" is no code
  });

  it.each([
    ["data: {\"error\":{\"message\":\"upstream down\",\"code\":502}}\n\n", "502"], // OpenRouter sends a number
    ["data: {\"error\":{\"message\":\"upstream down\",\"code\":\"internal\"}}\n\n", "internal"],
    ["data: {\"error\":{\"message\":\"upstream down\",\"code\":null}}\n\n", undefined],
  ])("an error inside the stream keeps its code as text: %s", async (sse, code) => {
    const { client, fake } = make();
    fake.intercept = () => new Response(sse, { headers: { "content-type": "text/event-stream" } });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(FadenstackStreamError);
    expect((e as FadenstackStreamError).code).toBe(code);
  });

  it("a line longer than the limit ends the stream", async () => {
    const limits: SseLimits = { maxLineChars: 64, maxEventChars: 128, maxTotalChars: 1024 };
    const tooLarge = async (text: string) => {
      const e = await failure(() => readAll(text, limits));
      expect(e).toBeInstanceOf(FadenstackStreamError);
      expect((e as FadenstackStreamError).code).toBe("stream_too_large");
    };
    await tooLarge(`data: ${"x".repeat(100)}\n\n`);
    await tooLarge(`data: ${"x".repeat(50)}\ndata: ${"y".repeat(50)}\ndata: ${"z".repeat(50)}\n\n`);
    await tooLarge("data: {}\n\n".repeat(200));
    expect(await readAll("data: a\r\n\r\ndata: b\r\r", limits)).toHaveLength(2); // CRLF and CR end lines too
  });

  it("tool arguments past the limit end the stream", async () => {
    const { client, fake } = make();
    const huge = "a".repeat(StreamAssembler.maxArgumentChars / 2 + 10);
    fake.answers.push(OpenAiFake.calls(["c", "t", `{"x":"${huge}${huge}"}`]));

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(FadenstackStreamError);
    expect((e as FadenstackStreamError).code).toBe("stream_too_large");
  });
});

async function readAll(text: string, limits: SseLimits): Promise<SseEvent[]> {
  const stream = new Response(text).body!;
  const events: SseEvent[] = [];
  for await (const e of readSse(stream, undefined, undefined, limits)) events.push(e);
  return events;
}

describe("the dialects", () => {
  it("each dialect shapes the request its way", async () => {
    const options: ChatOptions = { maxTokens: 100, reasoningEffort: "xhigh" };

    async function bodyOf(dialect: EndpointDialect, o: ChatOptions): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
      const { client, fake } = make("https://api.example.test/v1", { dialect, key: new StaticTokenProvider("k-123") });
      await streamed(client, o);
      return fake.requests[0]!.json();
    }

    const openai = await bodyOf(EndpointDialect.openAi, options);
    expect(openai["max_completion_tokens"]).toBe(100);
    expect(openai).not.toHaveProperty("max_tokens");
    expect(openai["reasoning_effort"]).toBe("xhigh");

    const ollama = await bodyOf(EndpointDialect.ollama, options);
    expect(ollama["max_tokens"]).toBe(100);
    expect(ollama["reasoning_effort"]).toBe("high"); // xhigh only where it is known

    const vllm = await bodyOf(EndpointDialect.vllm, { reasoningEffort: "none" });
    expect(vllm["chat_template_kwargs"].enable_thinking).toBe(false);
    expect(vllm).not.toHaveProperty("reasoning_effort");
    const vllmOn = await bodyOf(EndpointDialect.vllm, options);
    expect(vllmOn["chat_template_kwargs"].enable_thinking).toBe(true);
    expect(vllmOn["reasoning_effort"]).toBe("high"); // these servers know low, medium and high
    for (const [level, sent] of [["minimal", "low"], ["low", "low"], ["medium", "medium"], ["high", "high"]] as const) {
      for (const dialect of [EndpointDialect.vllm, EndpointDialect.sglang, EndpointDialect.llamaCpp]) {
        const body = await bodyOf(dialect, { reasoningEffort: level });
        expect(body["chat_template_kwargs"]).toEqual({ enable_thinking: true });
        expect(body["reasoning_effort"]).toBe(sent);
      }
    }
    const sglangOff = await bodyOf(EndpointDialect.sglang, { reasoningEffort: "none" });
    expect(sglangOff["chat_template_kwargs"]).toEqual({ enable_thinking: false }); // Off: the switch alone, as before
    expect(sglangOff).not.toHaveProperty("reasoning_effort");
    const noLevels = await bodyOf({ ...EndpointDialect.vllm, effortLevels: false }, options);
    expect(noLevels["chat_template_kwargs"]).toEqual({ enable_thinking: true });
    expect(noLevels).not.toHaveProperty("reasoning_effort");

    const lmstudio = await bodyOf(EndpointDialect.lmStudio, options);
    expect(lmstudio).not.toHaveProperty("reasoning_effort");
    expect(lmstudio).not.toHaveProperty("chat_template_kwargs");

    const mistral = await bodyOf(EndpointDialect.mistral, options);
    expect(mistral).not.toHaveProperty("stream_options");
    expect(mistral).not.toHaveProperty("reasoning_effort");

    const sglang = await bodyOf(EndpointDialect.sglang, options);
    expect(sglang["watermark"].enabled).toBe(true);
    expect(openai).not.toHaveProperty("watermark");

    const plain = await bodyOf(EndpointDialect.ollama, {});
    expect(plain).not.toHaveProperty("reasoning_effort"); // nothing asked, nothing sent
  });

  it("the key goes in the dialect's header", async () => {
    const bearer = make("https://api.example.test/v1", { dialect: EndpointDialect.openAi, key: new StaticTokenProvider("k-1") });
    const azure = make("https://res.openai.azure.com/openai/v1", { dialect: EndpointDialect.azureOpenAi, key: new StaticTokenProvider("k-2") });

    await streamed(bearer.client);
    await streamed(azure.client);

    expect(bearer.fake.requests[0]!.header("authorization")).toBe("Bearer k-1");
    expect(bearer.fake.requests[0]!.header("api-key")).toBeUndefined();
    expect(azure.fake.requests[0]!.header("api-key")).toBe("k-2");
    expect(azure.fake.requests[0]!.header("authorization")).toBeUndefined();
  });

  it("every dialect is found by its name and an unknown name is the plain one", () => {
    for (const dialect of EndpointDialect.all) expect(EndpointDialect.named(dialect.name)).toBe(dialect);
    expect(EndpointDialect.all.map((d) => d.name)).toEqual([
      "openai-compatible", "openai", "azure-openai", "ollama", "lm-studio", "vllm", "sglang", "llama.cpp", "litellm", "openrouter", "mistral",
    ]);
    expect(EndpointDialect.named("something-new")).toBe(EndpointDialect.openAiCompatible);
    const json = JSON.stringify(EndpointDialect.azureOpenAi);
    expect(json).toContain("\"ApiKey\"");
    expect(JSON.parse(json)).toEqual(EndpointDialect.azureOpenAi);
  });
});

describe("thinking levels a model does not have (Ollama with qwen3)", () => {
  // Ollama 0.17.1's answer to `reasoning_effort: "low"` for qwen3 (measured 18 Dec 2026, also for "medium" and "high").
  const noLevels = () => OpenAiFake.error(400, { error: { message: "think value \"low\" is not supported for this model", type: "api_error", param: null, code: null } });
  const effortOf = (r: { json: () => Record<string, unknown> }) => r.json()["reasoning_effort"];
  const chats = (fake: OpenAiFake) => fake.requests.filter((r) => r.url.pathname.endsWith("/chat/completions"));

  it.each([["low"], ["medium"], ["high"], ["xhigh"]] as const)("with effortLevels false, %s sends no field", async (effort) => {
    const { client, fake } = make(undefined, { dialect: { ...EndpointDialect.ollama, effortLevels: false } });
    await streamed(client, { reasoningEffort: effort });
    expect(fake.requests[0]!.json()).not.toHaveProperty("reasoning_effort");
  });

  it("Off: none; low where the model thinks anyway and has levels; nothing where it thinks anyway and has none", async () => {
    const off = async (dialect: EndpointDialect) => {
      const { client, fake } = make(undefined, { dialect });
      await streamed(client, { reasoningEffort: "none" });
      return effortOf(fake.requests[0]!);
    };
    expect(await off(EndpointDialect.ollama)).toBe("none");
    expect(await off({ ...EndpointDialect.ollama, effortLevels: false })).toBe("none"); // qwen3:8b stops
    expect(await off({ ...EndpointDialect.ollama, thinksWhenOff: true })).toBe("low"); // gpt-oss
    expect(await off({ ...EndpointDialect.ollama, thinksWhenOff: true, effortLevels: false })).toBeUndefined(); // qwen3:4b
  });

  it("streamed: the refused level is sent once more without the field, and never again", async () => {
    const { client, fake } = make(undefined, { dialect: EndpointDialect.ollama });
    fake.intercept = (r) => (r.url.pathname.endsWith("/chat/completions") && effortOf(r) !== undefined ? noLevels() : undefined);
    fake.answers.push(OpenAiFake.text("391"), OpenAiFake.text("392"));

    expect((await streamed(client, { reasoningEffort: "high" })).text).toBe("391");
    expect(chats(fake).map(effortOf)).toEqual(["high", undefined]);
    expect(client.effortLevelsRefused).toBe(true);

    expect((await streamed(client, { reasoningEffort: "low" })).text).toBe("392");
    expect(chats(fake).map(effortOf)).toEqual(["high", undefined, undefined]);
  });

  it("whole answers too", async () => {
    const { client, fake } = make(undefined, { dialect: EndpointDialect.ollama });
    fake.intercept = (r) => (r.url.pathname.endsWith("/chat/completions") && effortOf(r) !== undefined ? noLevels() : undefined);
    fake.answers.push(OpenAiFake.text("391"));
    expect((await client.complete(hi, { reasoningEffort: "medium" })).text).toBe("391");
    expect(chats(fake).map(effortOf)).toEqual(["medium", undefined]);
  });

  it("is not sent again where the request would not change (Off sends none), nor after another 400", async () => {
    const off = make(undefined, { dialect: EndpointDialect.ollama });
    off.fake.intercept = () => noLevels();
    expect(await failure(() => streamed(off.client, { reasoningEffort: "none" }))).toMatchObject({ status: 400 });
    expect(chats(off.fake)).toHaveLength(1);
    expect(off.client.effortLevelsRefused).toBe(false);

    const other = make(undefined, { dialect: EndpointDialect.ollama });
    other.fake.intercept = () => OpenAiFake.error(400, { error: { message: "invalid request" } });
    expect(await failure(() => streamed(other.client, { reasoningEffort: "low" }))).toMatchObject({ status: 400 });
    expect(chats(other.fake)).toHaveLength(1);
    expect(other.client.effortLevelsRefused).toBe(false);
  });

  it("a second refusal after the retry is the error", async () => {
    const { client, fake } = make(undefined, { dialect: EndpointDialect.ollama });
    fake.intercept = () => noLevels();
    expect(await failure(() => streamed(client, { reasoningEffort: "low" }))).toMatchObject({ status: 400 });
    expect(chats(fake)).toHaveLength(2);
  });
});

describe("the transport rules", () => {
  it.each([
    "http://127.0.0.1:1234/v1",
    "http://localhost:11434/v1",
    "http://[::1]:8000/v1",
  ])("a key goes over plain http to this computer: %s (owner, 14 Nov)", async (baseUrl) => {
    const { client, fake } = make(baseUrl, { key: new StaticTokenProvider("k-123") });

    const { text } = await streamed(client);

    expect(text).toBe("Hello.");
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.header("authorization")).toBe("Bearer k-123");
  });

  it.each([
    ["http://192.168.1.20:8000/v1", false],
    ["http://192.168.1.20:8000/v1", true],
    ["http://nas.local/v1", false],
    ["http://nas.local/v1", true],
    ["http://nas/v1", true],
    ["http://203.0.113.5/v1", true],
    ["http://api.example.test/v1", false],
    ["http://app.localhost:8000/v1", false],
    ["http://127.0.0.2:8000/v1", false],
    ["http://[::ffff:127.0.0.1]:8000/v1", false],
  ])("a key to anywhere but this computer is refused before any request: %s (opt-in %s)", async (baseUrl, lan) => {
    const { client, fake } = make(baseUrl, { key: new StaticTokenProvider("k-123"), lan });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(EndpointPlainHttpRefusedError);
    expect((e as EndpointPlainHttpRefusedError).reason).toBe("keyOverPlainHttp");
    expect(fake.requests).toHaveLength(0);
  });

  it.each([
    "http://127.0.0.1:1234/v1",
    "http://localhost:11434/v1",
    "http://[::1]:8000/v1",
  ])("the policy's plainHttp: forbidden stops even a key to this computer: %s", async (baseUrl) => {
    const { client, fake } = make(baseUrl, { key: new StaticTokenProvider("k-123"), forbidden: true });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(EndpointPlainHttpRefusedError);
    expect((e as EndpointPlainHttpRefusedError).reason).toBe("forbiddenByPolicy");
    expect(fake.requests).toHaveLength(0);
  });
  it.each<[string, boolean, PlainHttpRefusal]>([
    ["http://192.168.1.20:8000/v1", false, "noOptIn"],
    ["http://10.0.0.5/v1", false, "noOptIn"],
    ["http://[fd00::5]:8000/v1", false, "noOptIn"],
    ["http://203.0.113.5/v1", true, "notLocal"],
    ["http://100.64.0.1/v1", true, "notLocal"],
  ])("plain http beyond this device needs the opt-in and a private address: %s", async (baseUrl, lan, reason) => {
    const { client, fake } = make(baseUrl, { lan });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(EndpointPlainHttpRefusedError);
    expect((e as EndpointPlainHttpRefusedError).reason).toBe(reason);
    expect(fake.requests).toHaveLength(0);
  });

  it.each<[string, boolean]>([
    ["http://localhost:11434/v1", false],
    ["http://127.0.0.1:1234/v1", false],
    ["http://[::1]:8000/v1", false],
    ["http://192.168.1.20:8000/v1", true],
    ["http://169.254.10.1:8000/v1", true],
  ])("plain http to this device or with the opt-in to the LAN is sent: %s", async (baseUrl, lan) => {
    const { client, fake } = make(baseUrl, { lan });

    const { text } = await streamed(client);

    expect(text).toBe("Hello.");
    expect(fake.requests).toHaveLength(1);
  });

  it("a redirect to another origin is refused and the key never follows", async () => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("k-123") });
    fake.intercept = (r) => (r.url.host === "api.example.test" ? OpenAiFake.redirect(307, "https://evil.example/v1/chat/completions") : undefined);

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(FadenstackApiError);
    expect((e as FadenstackApiError).code).toBe("redirect");
    expect((e as Error).message).toContain("evil.example");
    expect(fake.requests.some((r) => r.url.host === "evil.example")).toBe(false);
    expect(fake.requests.every((r) => r.redirect === "manual")).toBe(true);
  });

  it.each([
    "http://api.example.test/v1/chat/completions", // https to http is another origin
    "https://api.example.test:8443/v1/chat/completions",
  ])("a redirect to another scheme or port is another origin: %s", async (location) => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("k-123") });
    fake.intercept = (r) => (r.url.href === "https://api.example.test/v1/chat/completions" ? OpenAiFake.redirect(308, location) : undefined);

    await expect(streamed(client)).rejects.toBeInstanceOf(FadenstackApiError);

    expect(fake.requests).toHaveLength(1);
  });

  it("a redirect on the same origin is followed with the body and the key", async () => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("k-123") });
    fake.intercept = (r) => (r.url.pathname === "/v1/chat/completions" ? OpenAiFake.redirect(307, "/v2/chat/completions") : undefined);

    const { text } = await streamed(client);

    expect(text).toBe("Hello.");
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]!.header("authorization")).toBe("Bearer k-123");
    expect(fake.requests[1]!.body).toBe(fake.requests[0]!.body);
  });

  it("redirects go round at most three times", async () => {
    const { client, fake } = make("https://api.example.test/v1");
    let n = 0;
    fake.intercept = () => OpenAiFake.redirect(307, `/hop${++n}/chat/completions`);

    const e = await failure(() => streamed(client));

    expect((e as FadenstackApiError).code).toBe("redirect");
    expect(fake.requests).toHaveLength(4);
  });

  // TypeScript only: a browser's fetch answers `redirect: "manual"` with an opaque redirect (type "opaqueredirect", status 0,
  // no headers); where it pointed stays hidden, so it is refused as it is and nothing is sent again.
  it("a browser's opaque redirect is the typed redirect error, nothing sent again", async () => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("SECRET-KEY") });
    fake.intercept = () => OpenAiFake.opaqueRedirect();

    for (const work of [() => streamed(client, {}, [{ role: "user", content: "SECRET plan" }]), () => client.complete(hi)]) {
      const e = await failure(work);
      expect(e).toBeInstanceOf(FadenstackApiError);
      expect((e as FadenstackApiError).code).toBe("redirect");
      expect((e as FadenstackApiError).status).toBe(0);
      expect((e as Error).message).toContain("another address");
      expect((e as Error).message).not.toContain("SECRET");
    }
    expect(fake.requests).toHaveLength(2); // one try for each call
    expect(fake.requests.every((r) => r.redirect === "manual")).toBe(true);
  });

  // TypeScript only: a browser cannot resolve names, so a name over plain http is sorted by how it is written
  // (`hostScope`): single-label or .local/.lan/.home.arpa/.internal is private, anything else public. localhost is loopback.
  it.each<[string, boolean, PlainHttpRefusal | "sent"]>([
    ["http://nas.local:8000/v1", false, "noOptIn"],
    ["http://nas.local:8000/v1", true, "sent"],
    ["http://workstation:8000/v1", false, "noOptIn"],
    ["http://workstation:8000/v1", true, "sent"],
    ["http://gpu.lan/v1", true, "sent"],
    ["http://gpu.home.arpa/v1", true, "sent"],
    ["http://gpu.corp.internal/v1", true, "sent"],
    ["http://api.example.com/v1", true, "notLocal"],
    ["http://api.example.com/v1", false, "notLocal"],
    ["http://notlocal.example.org.evil.com/v1", true, "notLocal"],
    ["http://chat.localhost:3000/v1", false, "sent"],
    ["http://localhost./v1", false, "sent"],
  ])("a host name over plain http is decided by the name: %s (opt-in %s) is %s", async (baseUrl, lan, outcome) => {
    const { client, fake } = make(baseUrl, { lan });

    if (outcome === "sent") {
      expect((await streamed(client)).text).toBe("Hello.");
      expect(fake.requests).toHaveLength(1);
    } else {
      const e = await failure(() => streamed(client));
      expect(e).toBeInstanceOf(EndpointPlainHttpRefusedError);
      expect((e as EndpointPlainHttpRefusedError).reason).toBe(outcome);
      expect(fake.requests).toHaveLength(0);
    }
  });
});

describe("the errors", () => {
  it.each<[number, unknown, new (...args: never[]) => Error]>([
    [401, { error: { message: "Incorrect API key provided", code: "invalid_api_key" } }, EndpointKeyRejectedError],
    [403, { error: { message: "Key not allowed", code: "forbidden" } }, EndpointKeyRejectedError],
    [404, { error: { message: "The model `gpt-9` does not exist", code: "model_not_found" } }, EndpointModelNotFoundError],
    [404, { error: "model \"qwen9\" not found, try pulling it first" }, EndpointModelNotFoundError],
    [404, "404 page not found", EndpointNotCompatibleError],
    [405, "Method Not Allowed", EndpointNotCompatibleError],
    [400, { error: { message: "This model's maximum context length is 4096 tokens.", code: "context_length_exceeded" } }, EndpointContextLengthError],
    [400, { object: "error", message: "the request exceeds the available context size", type: "exceed_context_size_error" }, EndpointContextLengthError],
    [500, { error: { message: "boom" } }, FadenstackApiError],
  ])("each error maps to its type: %i %j", async (status, body, type) => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("k-123") });
    fake.intercept = () => OpenAiFake.error(status, body);

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(type);
    if (type === FadenstackApiError) expect(Object.getPrototypeOf(e)).toBe(FadenstackApiError.prototype); // exactly the plain one
    expect((e as FadenstackApiError).status).toBe(status);
    expect((e as Error).message).not.toContain("k-123");
  });

  it("a 403 without a key is the origin refused", async () => {
    const { client, fake } = make();
    fake.intercept = () => OpenAiFake.error(403, "");

    await expect(streamed(client)).rejects.toBeInstanceOf(EndpointOriginRefusedError);
  });

  it("a 429 is the rate limit with its retry-after", async () => {
    const { client, fake } = make("https://api.example.test/v1", { key: new StaticTokenProvider("k") });
    fake.intercept = () => OpenAiFake.error(429, { error: { message: "slow down", code: "rate_limit_exceeded" } }, { "Retry-After": "7" });

    const e = await failure(() => streamed(client));

    expect(e).toBeInstanceOf(FadenstackRateLimitedError);
    expect((e as FadenstackRateLimitedError).retryAfterMs).toBe(7000);
    expect((e as FadenstackRateLimitedError).code).toBe("rate_limit_exceeded");
  });

  it("a 401 is tried once more only with a new key", async () => {
    let key = "old";
    const rotating: TokenProvider = { getAccessToken: () => Promise.resolve(key), invalidate: () => { key = "new"; return Promise.resolve(); } };
    const { client, fake } = make("https://api.example.test/v1", { key: rotating });
    fake.intercept = (r) => (r.header("authorization") === "Bearer old" ? OpenAiFake.error(401, { error: { message: "expired" } }) : undefined);

    const { text } = await streamed(client);
    expect(text).toBe("Hello.");
    expect(fake.requests).toHaveLength(2);

    const same = make("https://api.example.test/v1", { key: new StaticTokenProvider("same") });
    same.fake.intercept = () => OpenAiFake.error(401, { error: { message: "bad key" } });
    await expect(streamed(same.client)).rejects.toBeInstanceOf(EndpointKeyRejectedError);
    expect(same.fake.requests).toHaveLength(1);
  });

  it("nothing answering is unreachable and a bad certificate says so", async () => {
    const down = make("https://api.example.test/v1");
    down.fake.intercept = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }); };
    const tls = make("https://api.example.test/v1");
    tls.fake.intercept = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("unable to verify the first certificate"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }) }); };

    await expect(streamed(down.client)).rejects.toBeInstanceOf(EndpointUnreachableError);
    await expect(streamed(tls.client)).rejects.toBeInstanceOf(ServerCertificateError);
  });

  it("an error of the app's own fetch is not the endpoint unreachable (sdk 0.3.1)", async () => {
    const guarded = make("https://api.example.test/v1");
    const refused = new Error("Access to this source ended.");
    guarded.fake.intercept = () => { throw refused; };

    const error = await streamed(guarded.client).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FadenstackError);
    expect(error).not.toBeInstanceOf(FadenstackUnreachableError);
    expect((error as FadenstackError).cause).toBe(refused);
  });

  it("an answer that is no chat completion is not compatible", async () => {
    const { client, fake } = make();
    fake.intercept = () => new Response("<html>router login</html>", { headers: { "content-type": "text/html" } });

    await expect(client.complete(hi)).rejects.toBeInstanceOf(EndpointNotCompatibleError);
  });
});

describe("the watermark as an answer reports it (F03 item 8, F10)", () => {
  // .NET: A_request_for_text_people_read_never_switches_the_watermark_off. Here the app's extras cannot reach the wire at all.
  it.each(["vllm", "sglang", "ollama"])("a request for text people read never switches the watermark off: %s", async (name) => {
    const { client, fake } = make("https://api.example.test/v1", { dialect: EndpointDialect.named(name), key: new StaticTokenProvider("k") });
    const options: ChatOptions = { extra: { watermarking: false, watermark: { enabled: false } } };

    await streamed(client, options);

    const body = fake.requests[0]!.json();
    expect(body).not.toHaveProperty("watermarking");
    if (name === "sglang") expect(body["watermark"]).toEqual({ enabled: true });
    else expect(body).not.toHaveProperty("watermark");
  });

  // .NET: An_answer_nobody_reads_may_go_without_the_watermark_where_the_server_has_the_switch
  it.each<[string, Record<string, unknown>]>([
    ["vllm", { watermarking: false }],
    ["sglang", { watermark: { enabled: false } }],
    ["ollama", {}],
  ])("an answer nobody reads may go without the watermark where the server has the switch: %s", async (name, expected) => {
    const { client, fake } = make("https://api.example.test/v1", { dialect: EndpointDialect.named(name), key: new StaticTokenProvider("k") });

    const { updates } = await streamed(client, { unread: true });

    const body = fake.requests[0]!.json();
    for (const [field, value] of Object.entries(expected)) expect(body[field]).toEqual(value);
    if (name === "ollama") {
      expect(body).not.toHaveProperty("watermarking");
      expect(body).not.toHaveProperty("watermark");
    }
    expect(body).not.toHaveProperty("unread");
    const marking = (updates.at(-1) as { marking: { requested: boolean } }).marking;
    expect(marking.requested).toBe(false);
  });

  it("only exactly true is unread: anything else keeps the watermark", async () => {
    const { client, fake } = make("https://api.example.test/v1", { dialect: EndpointDialect.vllm, key: new StaticTokenProvider("k") });
    await streamed(client, { unread: "true" as unknown as boolean });
    await streamed(client, { unread: false });
    await streamed(client, {});
    for (const request of fake.requests) expect(request.json()).not.toHaveProperty("watermarking");
  });

  it("the dialects' switch-offs are the .NET names", () => {
    expect(EndpointDialect.vllm.watermarkSwitchOff).toBe("WatermarkingFalse");
    expect(EndpointDialect.sglang.watermarkSwitchOff).toBe("WatermarkEnabledFalse");
    expect(EndpointDialect.ollama.watermarkSwitchOff).toBe("None");
    expect(EndpointDialect.openAiCompatible.watermarkSwitchOff).toBe("None");
  });

  it("the status and the server come from the sourced table by host and dialect, with no request", () => {
    const status = (baseUrl: string, dialect: EndpointDialect) => EndpointCheck.watermarkOf({ baseUrl, model: "m", dialect }).status;
    expect(status("http://localhost:11434/v1", EndpointDialect.ollama)).toBe("Never");
    expect(status("https://api.anthropic.com/v1", EndpointDialect.openAiCompatible)).toBe("Marks");
    expect(status("https://api.x.ai/v1", EndpointDialect.openAiCompatible)).toBe("IfAccountEnabled");
    expect(status("http://localhost:8000/v1", EndpointDialect.vllm)).toBe("IfOperatorConfigured");
    expect(EndpointCheck.serverOf({ baseUrl: "https://api.anthropic.com/v1", model: "m" })).toBe("Anthropic");
    expect(EndpointCheck.serverOf({ baseUrl: "http://localhost:8000/v1", model: "m", dialect: EndpointDialect.vllm })).toBe("Vllm");
    expect(EndpointCheck.serverOf({ baseUrl: "https://llm.example/v1", model: "m" })).toBe("Unknown");
    expect(EndpointCheck.watermarkOf({ baseUrl: "http://localhost:30000/v1", model: "m", dialect: EndpointDialect.sglang }).requested).toBe(true);
  });
  it.each<[string | undefined, boolean | undefined]>([
    ["true", true],
    ["false", false],
    [undefined, undefined],
  ])("the x-watermark header is read per answer: %s", async (header, confirmed) => {
    const { client, fake } = make("https://api.example.test/v1");
    if (header !== undefined) fake.chatHeaders["x-watermark"] = header;

    const { updates } = await streamed(client, { temperature: 0 });
    const last = updates.at(-1);
    const whole = await client.complete(hi, { extra: { top_k: 1 } });

    expect(last?.type).toBe("endpoint_marking");
    const marking = (last as { marking: { confirmed?: boolean; deterministic: boolean; requested: boolean } }).marking;
    expect(marking.confirmed).toBe(confirmed);
    expect(marking.deterministic).toBe(true);
    expect(marking.requested).toBe(false);
    expect(whole.endpointMarking?.confirmed).toBe(confirmed);
    expect(whole.endpointMarking?.deterministic).toBe(true); // top_k 1
  });
});
