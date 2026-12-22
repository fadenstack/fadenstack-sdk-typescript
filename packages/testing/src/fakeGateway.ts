import {
  DEFAULT_PROVENANCE_POLICY,
  MARK_LAYERS,
  PLACEMENT_FAILURE,
  PROVENANCE_CONTRACT,
  REASON_CODES,
  RECEIPT_HEADER,
  bytesSha256,
  decideTool,
  digitalSourceType,
  isEditKind,
  parseToolClass,
  parseToolMode,
  textSha256,
  type ChatMessage,
  type EditKind,
  type FetchLike,
  type GenerationReceipt,
  type PlacementReport,
  type ProvenancePolicy,
  type ProvenanceRecordPayload,
  type SignedRecord,
  type ToolClass,
  type ToolDefinition,
  type WatermarkStatus,
} from "@fadenstack/client";

import { FakeGrants, type FakeGrantsOptions } from "./fakeGrants.js";

/**
 * The agent SDKs' own tools as core 0.7.1 knows them (`tool_classes.SDK_TOOLS`, core b8d54846): `find_tool`, `load_skill` and
 * `read_skill_resource` read; `web_search` read and open-world (it asks below Auto); `run_skill_script` no class. An admin's rule or
 * the contract still decides the class, after which `web_search` keeps its open-world mark.
 */
const SDK_TOOLS: Readonly<Record<string, { toolClass: ToolClass; openWorld?: boolean }>> = Object.freeze({
  find_tool: { toolClass: "read" },
  read_result: { toolClass: "read" }, // sdk 0.3.1-rc.4: an earlier result of the chat read back; core 0.7.2 takes the name as the SDK's own
  load_skill: { toolClass: "read" },
  read_skill_resource: { toolClass: "read" },
  web_search: { toolClass: "read", openWorld: true },
  run_skill_script: { toolClass: "unknown" },
});

/**
 * Whether the profile lets the agent use one of the SDKs' own tools (core's `sdk_tools_allowed`): `find_tool` always; the skill
 * tools where the agent allows local skills (or its developer mode); `web_search` where it allows local MCP servers, until core has
 * a switch of its own; `run_skill_script` never. The fake reads the agent's settings only: a user's own developer mode, which the
 * real gateway also counts for local MCP, is not seen here.
 */
function sdkToolAllowed(agent: FakeAgent, name: string): boolean {
  switch (name) {
    case "find_tool":
    case "read_result":
      return true;
    case "load_skill":
    case "read_skill_resource":
      return agent.localSkills?.mode === "allow" || agent.localSkills?.developerMode === true;
    case "web_search":
      return agent.localMcpMode === "allow";
    default:
      return false;
  }
}

/** A user the fake server knows. */
export interface FakeUser {
  email: string;
  password: string;
  id?: string;
  /** The agents granted to the user (slugs); all of them when not given. */
  agents?: string[];
  developerMode?: boolean;
  /** Has `agents:create`: may create agents (`POST /api/agents`), which they then maintain. */
  createsAgents?: boolean;
  /** The language the user picked for every client (`user.language` in the profile); `PATCH .../user` changes it. */
  language?: string | null;
}

/** An agent the fake server serves. */
export interface FakeAgent {
  slug: string;
  name?: string;
  id?: string;
  version?: number;
  model?: string;
  /** The host tool contract, as the server keeps it: `[{ name, risk }]`. Empty: no restriction. */
  contract?: { name: string; risk?: "read" | "write" | "destructive"; approval?: string; target_type?: string; target_argument?: string }[];
  ui?: Record<string, unknown>;
  localMcpMode?: "disable" | "allow";
  /** The profile's `local_mcp.plain_http` (core 0.7.1rc19, sdk/51 F05); not sent at all unless set, as an older server. */
  localMcpPlainHttp?: "allow" | "deny";
  /** The profile's `local_skills`, as the wire carries it (core 0.7.1); `mode` is left out when undefined. Not sent at all unless set, as an older server. */
  localSkills?: { mode?: string; developerMode?: boolean };
  /** The profile's `builtin_skills` (sdk 0.3.1); `mode` is left out when undefined. Not sent at all unless set, as an older server. */
  builtinSkills?: { mode?: string };
  /** A tool-mode ceiling, as an administrator's rules set it. */
  ceiling?: "off" | "read_only" | "ask" | "auto";
  /** The agent version's default level (`tool_modes.default`; `ask` unless set). Any string, as a later server may send. */
  defaultLevel?: string;
  /** The agent version's highest level (`tool_modes.max`; not sent unless set, as an older server). Any string. */
  maxLevel?: string;
  requiredClientModules?: string[];
  /** The profile's `local_retention`, as the wire carries it (any JSON: a test may send an invalid one). */
  localRetention?: unknown;
  /** Whether its model sees pictures (`vision` in the profile); not said by default, as an older server. */
  vision?: boolean;
  /**
   * The profile's `context_length` (core 0.7.2: the model's window in tokens, the smallest over its instances); not sent at all unless set,
   * as an older server. The SDK's history budget follows it (sdk 0.3.1-rc.4). .NET test kit: `Gateway.ContextLength`.
   */
  contextLength?: number;
  /** The profile's `thinks_when_off` (the model reasons even when told not to); not sent unless set. .NET test kit: `Gateway.ThinksWhenOff`. */
  thinksWhenOff?: boolean;
  /**
   * The profile's `images` (whether the server has an image model for the agent's tools); false unless set, as core 0.7.1 says
   * it always. The images route answers as core 0.7.1 does whatever this says: 403, `invalid_request_error`, `images_disabled`.
   */
  images?: boolean;
  /**
   * The skills its users can pick (`GET .../skills`; the profile says `skills: true`). Without it the server has no
   * skills module: the route answers `available: false`.
   */
  skills?: { slug: string; name?: string; description?: string; activation?: string }[];
  /**
   * The organisation's MCP tools the server lists for this agent (`GET /v1/agents/{agent}/tools`: names, servers,
   * whether allowed and switched on). Without it the route answers 404, as a server from before the list does.
   */
  serverTools?: { name: string; server?: string; description?: string; allowed?: boolean; enabled?: boolean }[];
  /** Its marking policy, over the server's (`provenance.policy`): `GET .../provenance/policy` answers with both. */
  provenancePolicy?: ProvenancePolicy;
}

/**
 * The server's provenance module, as the agents' routes show it: the policy, signed records, placement reports, the
 * anchors and the detector. On by default; receipts on chat answers only when `receipts` is on.
 */
export interface FakeProvenanceOptions {
  /** False: a server without the module, whose provenance routes answer 404. */
  enabled?: boolean;
  /** The module's service is not running: its routes answer 503 and streamed answers end with an unsigned receipt. */
  down?: boolean;
  /**
   * Chat answers carry receipts: a streamed one ends with a `faden.provenance` event, one that was not streamed
   * names its receipt in `x-faden-provenance`. Off by default, so a turn's events are only the model's.
   */
  receipts?: boolean;
  /** The server's policy; the contract's defaults where it says nothing. */
  policy?: ProvenancePolicy;
  /** What receipts say about the watermark (default: none, the runtime does not watermark). */
  watermark?: WatermarkStatus;
}

/** One model call, as the fake model sees it. */
export interface FakeModelRequest {
  agent: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  stream: boolean;
  toolMode: string | null;
  conversationId: string | null;
  turnId: string | null;
  body: Record<string, unknown>;
}

/** What the fake model answers. Parts are sent in this order: events, gateway tool, reasoning, text, tool calls. */
export interface FakeReply {
  text?: string;
  reasoning?: string;
  toolCalls?: { name: string; arguments?: Record<string, unknown> | string; id?: string }[];
  /** Raw gateway events (`event: faden`) sent first, e.g. citations or a PII notice. */
  events?: Record<string, unknown>[];
  /** The gateway refuses the request as malformed: a 400 `invalid_request_error` with this code (core 0.7.1 rc23: `picture_type_not_allowed`, `picture_missing`, `embeds_not_allowed`). */
  badRequest?: { code: string; message?: string; param?: string };
  /** The gateway refuses: the prompt (422) or the answer (`faden.governance`, finish `content_filter`). */
  refuse?: { stage: "input" | "output"; message: string; decisionId?: string; category?: string };
  /**
   * A tool the gateway runs itself before the answer: start and end events, the round to keep. With
   * `approval`, it first waits for the client's answer (`faden.approval_required`).
   */
  gatewayTool?: {
    name: string;
    /** The call's id (default `gw-<n>`), for a test that has a grant cover it. */
    callId?: string;
    arguments?: Record<string, unknown>;
    result?: string;
    /**
     * It waits for the client's answer. `rule` (whether an admin's rule asks), `toolClass` and `openWorld` (the
     * gateway holds the tool open-world, from 0.7.1) are sent when given, as a current gateway sends them; without them
     * the event is an older gateway's.
     */
    approval?: { message?: string; timeoutS?: number; rule?: boolean; toolClass?: string; openWorld?: boolean;
      /**
       * What core 0.7.1 rc22 adds to the event of a call it holds: `arguments` (the call's text, cut at 8000 characters), `argumentsTruncated` (only when
       * it was cut) and `argumentsSha256` (of the whole text). An older gateway sends none.
       */
      argumentsEvent?: { arguments?: string; argumentsTruncated?: true; argumentsSha256?: string } };
  };
  /** A client tool the gateway refuses (`faden.tool_denied`), e.g. by a tool rule. */
  deniedTool?: { name: string; message: string; callId?: string };
  usage?: { prompt: number; completion: number };
  /** A stream error after the text (the answer broke off). */
  streamError?: { message: string; code?: string };
  /** The finish reason, in place of the one its parts give (`tool_calls` or `stop`): `length` for a model out of tokens. */
  finish?: string;
  /** A rate limit (429) instead of an answer. */
  rateLimit?: { retryAfterS?: number; code?: string; message?: string };
  /** Milliseconds between chunks. */
  delayMs?: number;
  /**
   * This answer's receipt, when the server sends receipts (`provenance.receipts`): false sends none, `unsigned` one
   * the server could not sign, `watermark` what it says about the watermark.
   */
  receipt?: false | { unsigned?: boolean; watermark?: WatermarkStatus };
}

export type FakeModel = (request: FakeModelRequest) => FakeReply | Promise<FakeReply>;

/** An admin's tool rule, as the gateway applies it: the first whose pattern (`*` for any characters) matches. */
export interface FakeToolRule {
  pattern: string;
  action: "deny" | "approval_required";
  message: string;
}

export interface FakeGatewayOptions {
  /** More features the profile lists (`approvals.idempotent`, ...), after the ones the fake always has. */
  features?: readonly string[];
  agents?: FakeAgent[];
  users?: FakeUser[];
  model?: FakeModel;
  /** The URL the in-process `fetch` answers for (default `https://faden.test`). */
  serverUrl?: string;
  accessTtlSeconds?: number;
  refreshTtlSeconds?: number;
  /** Characters per streamed text chunk (default 6). */
  chunkSize?: number;
  now?: () => number;
  /** The chat models `GET /v1/models` lists for a signed-in user (default `["fake-model"]`). */
  models?: string[];
  /**
   * The tenant's tool rules. As the gateway does: a tool a deny rule covers is not offered; a call of the client's
   * own tool that a rule says needs approval is marked (`faden.approval_required` without an approvalId,
   * `rule: true`), and such a tool is not offered to a client that does not read events.
   */
  toolRules?: FakeToolRule[];
  provenance?: FakeProvenanceOptions;
  /**
   * Grants held by the server (`approval_scopes.grant`): the routes under `/v1/agents/{agent}/grants` and the second
   * sign-in, for the first agent; `gateway.grants` is the server's side of them. Off by default: an older server.
   */
  grants?: FakeGrantsOptions | true;
  /** The profile names the signed-in user and device (`principal`), as a 0.7 server does. On with `grants`. */
  principal?: boolean;
  /**
   * Sign-in by pairing (RFC 8628: `POST /api/agent-tokens/pairings`, `.../pairings/token`), as core 0.7.1 serves it. Off by
   * default: an older server answers 404; `{ unsupported: 405 }` is core 0.7.0, whose route of the same path takes another
   * method. `gateway.pairings` is the server's side; `approvePairing` is the person in the console.
   */
  pairing?: FakePairingOptions | true;
}

/** How the fake server pairs. */
export interface FakePairingOptions {
  /** An older server: the status the pairing routes answer (404 or 405). */
  unsupported?: 404 | 405;
  /** Seconds between polls the server asks for (default 5). */
  interval?: number;
  /** Seconds a code lives (default 600). */
  expiresIn?: number;
  /** The polls (counted from 1, per pairing) the server answers `slow_down`. */
  slowDown?: number[];
  /** Names this origin for the console page instead of the server's own: a hostile or misconfigured server. */
  pageOrigin?: string;
  /** The starts one address may make before the server answers 429 (default: no limit). */
  startLimit?: number;
  /** An older 0.7.1 candidate: the start ignores `agents` (only the first agent is stored and redeemable, the answer has no `agents`). */
  ignoreAgents?: boolean;
}

/** A pairing the fake server started, for assertions. */
export interface FakePairing {
  /** The secret the app polls with; a test checks it never reaches a log or a page. */
  readonly pairingCode: string;
  readonly userCode: string;
  readonly agent: string;
  /** Every agent the pairing names, the first included. */
  readonly agents: readonly string[];
  /** The agents whose tokens were collected. */
  readonly redeemed: readonly string[];
  readonly deviceLabel: string | null;
  readonly client: { name: string; version: string; os: string };
  readonly state: "pending" | "approved" | "denied" | "consumed";
  /** How often the app polled. */
  readonly polls: number;
}

/** A record the fake server signed, with the agent and the request it was signed for. */
export interface FakeSignedRecord {
  agent: string;
  request: Record<string, unknown>;
  signed: SignedRecord;
}

/** A request the fake server got. */
export interface CapturedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

interface PairingRow extends FakePairing {
  expiresAt: number;
  userId?: string;
  /** The agents the approval covers (set at approval). */
  approvedAgents?: string[];
  redeemed: string[];
  // the row is changed in place by the routes; the public view is a copy
  state: FakePairing["state"];
  polls: number;
}

interface SignIn {
  deviceId: string;
  userId: string;
  agent: string;
  access: string;
  accessExpires: number;
  refresh: string;
  refreshExpires: number;
  revoked: boolean;
  label: string | null;
  /** Refresh tokens already used: a replay ends the sign-in. */
  spent: Set<string>;
}

/** The fields the real gateway accepts per event type (`extra=forbid`): anything else is a 422. */
const EVENT_FIELDS: Record<string, readonly string[]> = {
  "tool.executed": ["tool", "source", "server", "duration_ms", "outcome"],
  "approval.decided": ["tool", "decision", "wait_ms", "scope", "grant_id"],
  "local_mcp.attached": ["label", "command", "url", "tools"],
  "local_mcp.plain_http": ["source", "state"],
  "session.stats": ["turns", "compactions", "retention_sessions", "retention_days"],
};
const EVENT_COMMON = ["type", "occurred_at", "conversation_id"];
/** The feature that lets a client send `arguments_sha256` (sdk/51 8.10). */
const ARGUMENTS_SHA256_FEATURE = "client_events.arguments_sha256";
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** The server key of the fake gateway's default address, https://faden.test (`serverKey` in @fadenstack/client). */
export const FAKE_GATEWAY_KEY = "7bb80ba80d36625e5c61c105";

/** The id the SDK keeps on the device for `userId` of the default fake gateway: `s.<key>.<userId>` (`serverUserId`). */
export function keptUserId(userId: string): string {
  return `s.${FAKE_GATEWAY_KEY}.${userId}`;
}

/**
 * A Fadenstack server in a box, for tests and demos: the backend's sign-in and agent tokens, and the gateway's
 * agent routes (profile, chat completions with events, events, approvals), with a scripted model. It checks
 * what the real server checks -- tokens, grants, the host tool contract, event fields -- so an SDK bug shows
 * here before it shows against a server.
 */
export class FakeGateway {
  readonly serverUrl: string;
  /** Every request, in order. */
  readonly requests: CapturedRequest[] = [];
  /** Every model call. */
  readonly modelCalls: FakeModelRequest[] = [];
  #off = false;
  /** How many requests were recorded when the switch was turned (`turnOff`). */
  offAt = 0;
  /** The events clients reported, as sent. */
  readonly reported: Record<string, unknown>[] = [];
  /** The manifests apps sent (`PUT /v1/agents/{agent}/manifest`), as sent. */
  readonly manifests: { agent: string; manifest: Record<string, unknown> }[] = [];
  /**
   * The `device` block of the latest manifest an agent sent (`os`, `app_version`, `plugins`, `mcp_programs`), as sent; undefined
   * when it sent none. Checked like core 0.7.1 does (limits, lowercase hex): a block that does not fit is a 400.
   */
  deviceOf(agent: string): Record<string, unknown> | undefined {
    const latest = [...this.manifests].reverse().find((x) => x.agent === agent);
    return (latest?.manifest["device"] ?? undefined) as Record<string, unknown> | undefined;
  }
  /** Tools the gateway held back from requests because the contract does not list them. */
  readonly heldTools: string[] = [];
  /** Agents created through the API, by whom, with the body sent. */
  readonly createdAgents: { slug: string; by: string; body: Record<string, unknown> }[] = [];
  /** Answers to gateway approvals. */
  readonly approvals: { approvalId: string; approved: boolean; argumentsSha256?: string }[] = [];
  /** The records the server signed for placements, in order. */
  readonly provenanceRecords: FakeSignedRecord[] = [];
  /** The placement reports clients sent, as sent. */
  readonly placements: { agent: string; report: PlacementReport }[] = [];
  /** The receipts chat answers carried, in order. */
  readonly receipts: GenerationReceipt[] = [];
  /** The server's grants, when `grants` is on. */
  readonly grants: FakeGrants | undefined;
  #provenanceDown: boolean;
  #provenanceOff = false;
  #provenancePolicyDown = false;
  readonly #agents: Map<string, Required<Pick<FakeAgent, "slug" | "name" | "id" | "version">> & FakeAgent>;
  readonly #users: (FakeUser & { id: string })[];
  readonly #signIns: SignIn[] = [];
  readonly #pairings: PairingRow[] = [];
  #pairingStarts = 0;
  readonly #logins = new Map<string, string>();
  readonly #pendingApprovals = new Map<string, (approved: boolean) => void>();
  readonly #options: FakeGatewayOptions;
  #model: FakeModel;
  #counter = 0;

  constructor(options: FakeGatewayOptions = {}) {
    this.#options = options;
    this.serverUrl = (options.serverUrl ?? "https://faden.test").replace(/\/$/, "");
    const agents = options.agents ?? [{ slug: "test-agent" }];
    this.#agents = new Map(agents.map((a, i) => [a.slug, { name: a.slug, id: `agent-${i + 1}`, version: 1, ...a }]));
    this.#users = (options.users ?? [{ email: "user@example.com", password: "secret" }]).map((u, i) => ({ id: `user-${i + 1}`, ...u }));
    this.#model = options.model ?? (() => ({ text: "Hello from the fake gateway." }));
    this.#provenanceDown = options.provenance?.down ?? false;
    if (options.grants) {
      const first = this.#agents.get(agents[0]!.slug)!;
      this.grants = new FakeGrants(first.id, first.version, options.grants === true ? {} : options.grants);
    }
  }

  /** Changes what an agent is served as from now on (its ceiling, its contract...), as a new version or an admin would. */
  updateAgent(slug: string, change: Partial<FakeAgent>): void {
    const agent = this.#agents.get(slug);
    if (!agent) throw new Error(`No agent ${slug}.`);
    Object.assign(agent, change);
  }

  /** Makes the approval ids answerable (200) although no gateway tool waits on them, as a test that sends the events itself needs. */
  acceptApprovals(...ids: string[]): void {
    for (const id of ids) this.#pendingApprovals.set(id, () => undefined);
  }

  /** Replaces the model. */
  setModel(model: FakeModel): void {
    this.#model = model;
  }

  /** Stops or starts the provenance module's service (`provenance.down`). */
  setProvenanceDown(down: boolean): void {
    this.#provenanceDown = down;
  }

  /** Only the provenance policy route fails (503): records are still signed. */
  setProvenancePolicyDown(down: boolean): void {
    this.#provenancePolicyDown = down;
  }

  /** The provenance module not switched on: its routes answer 503 `provenance_off`, as the gateway does. */
  setProvenanceOff(off: boolean): void {
    this.#provenanceOff = off;
  }

  /** Ends every sign-in (or one device's), as revoking a grant does. */
  revoke(deviceId?: string): void {
    for (const s of this.#signIns) if (!deviceId || s.deviceId === deviceId) s.revoked = true;
  }

  /** Makes every access token expire now, so the next request refreshes. */
  expireAccessTokens(): void {
    for (const s of this.#signIns) s.accessExpires = 0;
  }

  /** The devices signed in, for assertions. */
  get signIns(): readonly { deviceId: string; agent: string; userId: string; label: string | null; revoked: boolean }[] {
    return this.#signIns.map(({ deviceId, agent, userId, label, revoked }) => ({ deviceId, agent, userId, label, revoked }));
  }

  /** The pairings started, in order (see `FakeGatewayOptions.pairing`). */
  get pairings(): readonly FakePairing[] {
    return this.#pairings.map((p) => ({ pairingCode: p.pairingCode, userCode: p.userCode, agent: p.agent, agents: [...p.agents], redeemed: [...p.redeemed],
      deviceLabel: p.deviceLabel, client: p.client, state: p.state, polls: p.polls }));
  }

  /**
   * The person approves the newest pending pairing (or the one with `userCode`) in the console, as `email`. One approval
   * covers every agent the pairing names except those in `refuse` (agents the person may not use).
   */
  approvePairing(email = this.#users[0]!.email, userCode?: string, refuse: readonly string[] = []): void {
    const user = this.#users.find((u) => u.email === email);
    if (!user) throw new Error(`No user ${email}.`);
    const row = this.#pendingPairing(userCode);
    row.state = "approved";
    row.userId = user.id;
    row.approvedAgents = row.agents.filter((a) => !refuse.includes(a));
  }

  /** The person denies the newest pending pairing (or the one with `userCode`). */
  denyPairing(userCode?: string): void {
    this.#pendingPairing(userCode).state = "denied";
  }

  /** Every pending pairing's code runs out now. */
  expirePairings(): void {
    for (const p of this.#pairings) p.expiresAt = 0;
  }

  #pendingPairing(userCode?: string): PairingRow {
    const row = [...this.#pairings].reverse().find((p) => p.state === "pending" && (userCode === undefined || p.userCode === userCode));
    if (!row) throw new Error("No pending pairing.");
    return row;
  }

  /** An in-process `fetch` that answers for `serverUrl`. */
  readonly fetch: FetchLike = (input, init) => this.handle(new Request(input instanceof URL ? input.href : input, init));

  /** Answers one request. */
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    let body: unknown = text;
    if ((request.headers.get("content-type") ?? "").includes("json") && text) {
      try {
        body = JSON.parse(text);
      } catch {
        return json(400, { detail: "Invalid JSON." });
      }
    } else if ((request.headers.get("content-type") ?? "").includes("form")) {
      body = Object.fromEntries(new URLSearchParams(text));
    }
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => (headers[key] = value));
    this.requests.push({ method: request.method, path: url.pathname, headers, body });
    try {
      return await this.#route(request, url, body);
    } catch (error) {
      return json(500, { detail: `Fake gateway: ${(error as Error).message}` });
    }
  }

  /** Serves the fake over HTTP on this machine (for a browser or another process). */
  async listen(port = 0, host = "127.0.0.1"): Promise<{ url: string; close: () => Promise<void> }> {
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const init: RequestInit = { method: req.method ?? "GET", headers: req.headers as Record<string, string> };
        if (chunks.length) init.body = Buffer.concat(chunks);
        void this.handle(new Request(`http://${host}${req.url ?? "/"}`, init)).then(async (response) => {
          const out: Record<string, string> = {};
          response.headers.forEach((value, key) => (out[key] = value));
          res.writeHead(response.status, out);
          if (!response.body) return void res.end();
          const reader = response.body.getReader();
          req.on("close", () => void reader.cancel().catch(() => undefined));
          for (;;) {
            const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
            if (done) break;
            res.write(value);
          }
          res.end();
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(port, host, resolve));
    const address = server.address();
    const actual = typeof address === "object" && address ? address.port : port;
    return {
      url: `http://${host}:${actual}`,
      close: () => new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    };
  }

  // -- routes ---------------------------------------------------------------------------------------

  async #route(request: Request, url: URL, body: unknown): Promise<Response> {
    const path = url.pathname;
    const method = request.method;
    if (method === "POST" && path === "/api/auth/jwt/login") return this.#login(body);
    if (method === "POST" && path === "/api/agent-tokens") return this.#issue(request, body);
    if (method === "POST" && path === "/api/agents") return this.#createAgent(request, body);
    if (method === "POST" && path === "/api/agent-tokens/refresh") return this.#refresh(body);
    if (path === "/api/agent-tokens/revoke") return method === "POST" ? this.#revokeTokens(body) : json(405, { detail: "Method Not Allowed" });
    if (path === "/api/agent-tokens/pairings" || path === "/api/agent-tokens/pairings/token") return this.#pairingRoute(request, path, body);
    if (path === "/api/agent-tokens/step-ups" || path === "/api/agent-tokens/step-ups/token") return this.#stepUp(request, path, body);
    if (method === "GET" && path === "/api/health") return json(200, { status: "ok" });
    if (method === "GET" && path === "/v1/features") return json(200, { edition: "community", features: ["agents"] });
    if (method === "GET" && path === "/v1/models") {
      if (!this.#logins.has(bearer(request) ?? "")) return openAiError(401, "The token is not valid.", "invalid_token", "authentication_error");
      return json(200, { object: "list", data: (this.#options.models ?? ["fake-model"]).map((id) => ({ id, object: "model" })) });
    }
    if (path === "/v1/provenance/anchors" || path === "/v1/provenance/verify") return this.#provenanceRoute(request, path, body);
    const match = /^\/v1\/agents\/([^/]+)\/(profile|user|skills|tools|chat\/completions|images\/generations|events|manifest|approvals\/([^/]+)|provenance\/(policy|records|placements|verify)|grants((?:\/[^/]+){0,2}))$/
      .exec(path);
    if (!match) return json(404, { detail: "Not Found" });
    const agent = decodeURIComponent(match[1]!);
    const auth = this.#authorize(request, agent);
    if (auth instanceof Response) return auth;
    const route = match[2]!;
    if (this.#off && this.refusesWhileOff(method, route)) {
      return openAiError(403, "Your organisation turned this agent off.", "agent_disabled", "permission_error");
    }
    if (method === "GET" && route === "profile") return json(200, this.#profile(agent, auth, request.headers.get("x-faden-client-supports")));
    if (method === "GET" && route === "skills") return json(200, this.#skills(agent, url));
    if (method === "GET" && route === "tools") return this.#serverTools(agent);
    if (method === "PATCH" && route === "user") return this.#userSettings(auth, body);
    if (method === "POST" && route === "chat/completions") return this.#chat(request, agent, body);
    // Core 0.7.1 refuses every picture before it reaches a model (EU AI Act, Article 5).
    if (method === "POST" && route === "images/generations") {
      return openAiError(403, "Image generation is turned off in this version.", "images_disabled", "invalid_request_error");
    }
    if (method === "POST" && route === "events") return this.#events(body);
    if (method === "PUT" && route === "manifest") return this.#manifest(agent, body);
    if (method === "POST" && route.startsWith("approvals/")) return this.#approve(decodeURIComponent(match[3]!), body);
    if (route.startsWith("provenance/")) return this.#agentProvenance(method, agent, match[4]!, body);
    if (route.startsWith("grants") && this.grants && agent === [...this.#agents.keys()][0]) {
      const answer = this.grants.handle(method, match[5] ?? "", (body ?? {}) as Record<string, unknown>, request.headers, auth.deviceId);
      return json(answer.status, answer.body, answer.headers);
    }
    return json(405, { detail: "Method Not Allowed" });
  }

  /**
   * The off-switch (core 0.7.1): every agent route but the profile, the events, the manifest and `DELETE` of a grant answers 403
   * `agent_disabled`, the profile says `enabled: false`, and the grants end with `revoked_by: agent_turned_off`. Someone the agent does not
   * let in still hears the refusal of the sign-in first. .NET: the test gateway's `TurnOff()`.
   */
  turnOff(): this {
    this.#off = true;
    this.offAt = this.requests.length;
    this.grants?.endAll("agent_turned_off");
    return this;
  }

  /** The agent is turned on again: the routes answer, the profile says `enabled: true`. */
  turnOn(): this {
    this.#off = false;
    return this;
  }

  /** Whether the agent is turned off. */
  get isOff(): boolean {
    return this.#off;
  }

  /** The requests to agent routes the off-switch refuses, recorded since `from` requests. */
  refusedWhileOff(from = 0): CapturedRequest[] {
    return this.requests.slice(from).filter((r) => {
      const match = /^\/v1\/agents\/[^/]+\/(.*)$/.exec(r.path);
      return match !== null && this.refusesWhileOff(r.method, match[1]!);
    });
  }

  private refusesWhileOff(method: string, route: string): boolean {
    if ((method === "GET" && route === "profile") || (method === "POST" && route === "events") || (method === "PUT" && route === "manifest")) return false;
    return !(method === "DELETE" && route.startsWith("grants/"));
  }

  // -- pairing --------------------------------------------------------------------------------------

  /** `POST /api/agent-tokens/revoke`: ends the sign-in the refresh token belongs to; 204 whatever it names, as core does. */
  #revokeTokens(body: unknown): Response {
    const token = String(((body ?? {}) as Record<string, unknown>)["refresh_token"] ?? "");
    for (const s of this.#signIns) if (s.refresh === token || s.spent.has(token)) s.revoked = true;
    return new Response(null, { status: 204 });
  }

  #pairingRoute(request: Request, path: string, body: unknown): Response {
    const options = this.#options.pairing === true ? {} : this.#options.pairing;
    if (!options) return json(404, { detail: "Not Found" });
    if (options.unsupported) return json(options.unsupported, { detail: options.unsupported === 404 ? "Not Found" : "Method Not Allowed" });
    if (request.method !== "POST") return json(405, { detail: "Method Not Allowed" });
    const b = (body ?? {}) as Record<string, unknown>;
    const noStore = { "cache-control": "no-store" };
    if (path.endsWith("/token")) {
      const row = this.#pairings.find((p) => p.pairingCode === b["pairing_code"]);
      const error = (code: string, extra: Record<string, unknown> = {}) =>
        json(400, { error: code, error_description: code, ...extra }, noStore);
      if (!row || row.state === "consumed") return error("invalid_grant");
      const wanted = typeof b["agent"] === "string" && b["agent"] ? b["agent"] : row.agent;
      if (!row.agents.includes(wanted)) return error("invalid_grant");
      if (row.expiresAt <= this.#now()) return error("expired_token");
      row.polls += 1;
      if (row.state === "denied") return error("access_denied");
      if (row.state === "approved") {
        if (!row.approvedAgents!.includes(wanted) || row.redeemed.includes(wanted)) return error("invalid_grant");
        const agent = this.#agents.get(wanted);
        const signIn: SignIn = {
          deviceId: `device-${this.#next()}`, userId: row.userId!, agent: agent?.slug ?? wanted, access: "", accessExpires: 0, refresh: "",
          refreshExpires: 0, revoked: false, label: row.deviceLabel, spent: new Set(),
        };
        this.#signIns.push(signIn);
        row.redeemed.push(wanted);
        if (row.approvedAgents!.every((a) => row.redeemed.includes(a))) row.state = "consumed";
        return json(201, this.#tokens(signIn, agent?.id ?? ""), noStore);
      }
      if (options.slowDown?.includes(row.polls)) return error("slow_down", { interval: (options.interval ?? 5) + 5 });
      return error("authorization_pending");
    }
    const client = (b["client"] ?? {}) as Record<string, unknown>;
    if (typeof b["agent"] !== "string" || !b["agent"] || [client["name"], client["version"], client["os"]].some((v) => typeof v !== "string")) {
      return json(422, { detail: [{ msg: "agent and client (name, version, os) are required" }] });
    }
    this.#pairingStarts += 1;
    if (options.startLimit !== undefined && this.#pairingStarts > options.startLimit) {
      return json(429, { detail: { code: "too_many_requests", message: "Too many sign-in requests from this address; try again later." } },
        { "retry-after": "60" });
    }
    let agents = [b["agent"] as string];
    if (b["agents"] !== undefined && !options.ignoreAgents) {
      const sent = b["agents"];
      if (!Array.isArray(sent) || sent.length === 0 || sent.length > 8 || sent.some((a) => typeof a !== "string" || !a) || sent[0] !== b["agent"]
        || new Set(sent).size !== sent.length) {
        return json(422, { detail: [{ msg: "agents: at most 8 slugs, the first being agent, no repeats" }] });
      }
      agents = sent as string[];
    }
    const n = this.#next();
    const userCode = `ABCD-${String(1000 + Number(n)).slice(-4)}`;
    const row: PairingRow = {
      pairingCode: `pairing-secret-${n}`, userCode, agent: b["agent"] as string, agents, redeemed: [], deviceLabel: typeof b["device_label"] === "string" ? b["device_label"] : null,
      client: { name: String(client["name"]), version: String(client["version"]), os: String(client["os"]) },
      state: "pending", polls: 0, expiresAt: this.#now() + (options.expiresIn ?? 600) * 1000,
    };
    this.#pairings.push(row);
    const page = `${options.pageOrigin ?? this.serverUrl}/pair`;
    return json(201, {
      pairing_code: row.pairingCode, user_code: userCode, verification_uri: page, verification_uri_complete: `${page}#code=${userCode}`,
      expires_in: options.expiresIn ?? 600, interval: options.interval ?? 5,
      ...(options.ignoreAgents ? {} : { agents }),
    }, noStore);
  }

  /** `GET /v1/agents/{agent}/tools`: the organisation's MCP tools, or 404 as a server from before the list. */
  #serverTools(slug: string): Response {
    const tools = this.#agents.get(slug)?.serverTools;
    if (!tools) return json(404, { detail: "Not Found" });
    return json(200, { tools: tools.map((t) => ({ name: t.name, server: t.server ?? "", description: t.description ?? "",
      allowed: t.allowed ?? true, enabled: t.enabled ?? true })) });
  }

  /** The second sign-in for Bypass (`/api/agent-tokens/step-ups`): started by a signed-in app, polled with the code. */
  #stepUp(request: Request, path: string, body: unknown): Response {
    if (!this.grants) return json(404, { detail: "Not Found" });
    if (request.method !== "POST") return json(405, { detail: "Method Not Allowed" });
    const b = (body ?? {}) as Record<string, unknown>;
    if (path.endsWith("/token")) {
      const answer = this.grants.pollStepUp(b);
      return json(answer.status, answer.body, answer.headers);
    }
    const token = bearer(request);
    if (!this.#signIns.some((s) => s.access === token && !s.revoked && s.accessExpires > this.#now())) {
      return json(401, { detail: "Unauthorized" });
    }
    const answer = this.grants.startStepUp(b, new URL(request.url).origin);
    return json(answer.status, answer.body, answer.headers);
  }

  // -- provenance -----------------------------------------------------------------------------------

  /** A provenance route's answer when the module is missing (404) or down (503), else undefined. */
  #provenanceUnavailable(): Response | undefined {
    if (this.#options.provenance?.enabled === false) return json(404, { detail: "Not Found" });
    if (this.#provenanceOff) return openAiError(503, "Content provenance is not switched on here.", "provenance_off", "provenance_unavailable");
    if (this.#provenanceDown) {
      return openAiError(503, "The provenance service is not available.", "provenance_unavailable", "server_error");
    }
    return undefined;
  }

  /** `.../provenance/policy`, `records` and `placements`, checked as the gateway checks them (no extra fields). */
  async #agentProvenance(method: string, agent: string, route: string, body: unknown): Promise<Response> {
    const unavailable = this.#provenanceUnavailable();
    if (unavailable) return unavailable;
    if (method === "GET" && route === "policy" && this.#provenancePolicyDown) {
      return openAiError(503, "The provenance service is not available.", "provenance_unavailable", "server_error");
    }
    if (method === "GET" && route === "policy") {
      return json(200, { ...DEFAULT_PROVENANCE_POLICY, ...this.#options.provenance?.policy, ...this.#agents.get(agent)!.provenancePolicy });
    }
    if (method === "POST" && route === "records") return this.#signRecord(agent, body);
    if (method === "POST" && route === "verify") return this.#verify(body);
    if (method === "POST" && route === "placements") {
      const problem = placementProblem(body);
      if (problem) return json(422, { detail: [{ msg: problem }] });
      this.placements.push({ agent, report: body as PlacementReport });
      return json(202, { stored: true });
    }
    return json(405, { detail: "Method Not Allowed" });
  }

  async #signRecord(agent: string, body: unknown): Promise<Response> {
    const b = (body ?? {}) as Record<string, unknown>;
    const allowed = ["content_sha256", "text_sha256", "media_type", "edit_kind", "receipt_id", "model"];
    const extra = Object.keys(b).filter((k) => !allowed.includes(k));
    const problem = extra.length ? `extra fields not permitted: ${extra.join(", ")}`
      : typeof b["content_sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(b["content_sha256"]) ? "content_sha256 is a SHA-256 in hex"
      : b["text_sha256"] !== undefined && b["text_sha256"] !== null
        && (typeof b["text_sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(b["text_sha256"])) ? "text_sha256 is a SHA-256 in hex"
      : typeof b["media_type"] !== "string" || !b["media_type"] ? "media_type is required"
      : !isEditKind(b["edit_kind"]) ? "edit_kind is not an edit kind"
      : ["receipt_id", "model"].some((k) => b[k] !== undefined && b[k] !== null && typeof b[k] !== "string") ? "receipt_id and model are strings"
      : undefined;
    if (problem) return json(422, { detail: [{ msg: problem }] });
    const record: ProvenanceRecordPayload = {
      contract: PROVENANCE_CONTRACT,
      id: globalThis.crypto.randomUUID(),
      digital_source_type: digitalSourceType(b["edit_kind"] as EditKind),
      edit_kind: b["edit_kind"] as EditKind,
      system: { name: "Fadenstack", version: "fake" },
      provider: "Example organisation",
      model: typeof b["model"] === "string" ? { id: b["model"], version: null } : null,
      created_at: new Date(this.#now()).toISOString(),
      receipt_id: typeof b["receipt_id"] === "string" ? b["receipt_id"] : null,
      media_type: b["media_type"] as string,
      content_hash: await keyedHash(b["content_sha256"] as string),
      hash_key_version: 1,
      text_hash: typeof b["text_sha256"] === "string" ? await keyedHash(b["text_sha256"]) : null,
    };
    const signed: SignedRecord = { record, signature: fakeJws(record), timestamp: null };
    this.provenanceRecords.push({ agent, request: b, signed });
    return json(200, signed);
  }

  /**
   * `GET /v1/provenance/anchors` (anyone) and `POST /v1/provenance/verify` (a signed-in user; an agent token is
   * refused there, as the gateway refuses it outside its agent's routes).
   */
  async #provenanceRoute(request: Request, path: string, body: unknown): Promise<Response> {
    const unavailable = this.#provenanceUnavailable();
    if (unavailable) return unavailable;
    if (path === "/v1/provenance/anchors" && request.method === "GET") {
      return json(200, {
        contract: PROVENANCE_CONTRACT, signing_chains: [FAKE_CERTIFICATE], trust_anchors: [FAKE_CERTIFICATE],
        detector: { id: "fadenstack-provenance/fake", methods: ["record"] },
      });
    }
    if (path !== "/v1/provenance/verify" || request.method !== "POST") return json(405, { detail: "Method Not Allowed" });
    const token = bearer(request) ?? "";
    if (this.#signIns.some((s) => s.access === token && !s.revoked && s.accessExpires > this.#now())) {
      return openAiError(403, "Agent tokens are accepted only on their agent's routes (/v1/agents/{agent}/...).",
        "agent_token_not_allowed", "permission_error");
    }
    if (!this.#logins.has(token)) return openAiError(401, "The token is not valid.", "invalid_token", "authentication_error");
    return this.#verify(body);
  }

  /**
   * The detector, as both verify routes run it: the content's hash looked up among the records signed here, as the
   * content's or as the text a reader sees of HTML and Markdown.
   */
  async #verify(body: unknown): Promise<Response> {
    const b = (body ?? {}) as Record<string, unknown>;
    const text = typeof b["text"] === "string" ? b["text"] : undefined;
    const file = typeof b["file"] === "string" ? Uint8Array.from(atob(b["file"]), (c) => c.charCodeAt(0)) : undefined;
    if ((text === undefined) === (file === undefined)) {
      return openAiError(400, "Send either text or file, not both and not neither.", "validation_error", "invalid_request_error");
    }
    const sha = text !== undefined ? await textSha256(text) : await bytesSha256(file!);
    const hash = await keyedHash(sha);
    const found = this.provenanceRecords.find((r) => r.signed.record.content_hash === hash || r.signed.record.text_hash === hash);
    return json(200, {
      contract: PROVENANCE_CONTRACT,
      verdict: found ? "ai-generated" : "no-mark-found",
      findings: [{
        layer: "metadata", method: "record", found: found !== undefined,
        detail: found ? "A signed record of this installation matches the content." : "No record matches the content.",
        record_id: found?.signed.record.id ?? null, receipt_id: found?.signed.record.receipt_id ?? null, score: null,
      }],
      content_hash: sha, detector: "fadenstack-provenance/fake", checked_at: new Date(this.#now()).toISOString(), signature: null,
    });
  }

  /**
   * The receipt an answer ends with, when the server sends receipts: the event's value (`faden.provenance`), or
   * undefined for none. A refused or broken-off answer gets none.
   */
  #receipt(reply: FakeReply, agent: FakeAgent): { value: Record<string, unknown>; id?: string } | undefined {
    if (!this.#options.provenance?.receipts || this.#options.provenance.enabled === false || reply.receipt === false) return undefined;
    if (reply.refuse || reply.streamError || (!reply.text && !reply.toolCalls?.length)) return undefined;
    if (this.#provenanceDown || this.#provenanceOff || reply.receipt?.unsigned) return { value: { receipt: null, status: "unsigned", reason: "server-unavailable" } };
    const id = globalThis.crypto.randomUUID();
    const receipt: GenerationReceipt = {
      contract: PROVENANCE_CONTRACT, id, kind: "text", model: { id: agent.model ?? "fake-model", version: null },
      created_at: new Date(this.#now()).toISOString(),
      watermark: reply.receipt?.watermark ?? this.#options.provenance.watermark ?? { applied: "none", reason: "runtime-without-watermark" },
      output_hash: id.replace(/-/g, "").padEnd(64, "0"), hash_key_version: 1,
    };
    this.receipts.push(receipt);
    return { value: { receipt, signature: fakeJws(receipt) }, id };
  }

  #login(body: unknown): Response {
    const form = (body ?? {}) as Record<string, string>;
    const user = this.#users.find((u) => u.email === form["username"] && u.password === form["password"]);
    if (!user) return json(400, { detail: "LOGIN_BAD_CREDENTIALS" });
    const token = `login.${user.id}.${this.#next()}`;
    this.#logins.set(token, user.id);
    return json(200, { access_token: token, token_type: "bearer" });
  }

  #issue(request: Request, body: unknown): Response {
    const userId = this.#logins.get(bearer(request) ?? "");
    if (!userId) return json(401, { detail: "Unauthorized" });
    const b = (body ?? {}) as Record<string, unknown>;
    const agent = this.#agents.get(String(b["agent"] ?? ""));
    if (!agent) return json(404, { detail: "Agent not found" });
    const user = this.#users.find((u) => u.id === userId)!;
    if (user.agents && !user.agents.includes(agent.slug)) {
      return json(403, { detail: { code: "no_grant", message: "Neither the user nor a team of theirs is granted the agent." } });
    }
    const label = typeof b["device_label"] === "string" ? (b["device_label"] as string) : null;
    if (label !== null && label.length > 200) return json(422, { detail: [{ msg: "device_label is too long" }] });
    const signIn: SignIn = {
      deviceId: `device-${this.#next()}`, userId, agent: agent.slug, access: "", accessExpires: 0, refresh: "",
      refreshExpires: 0, revoked: false, label, spent: new Set(),
    };
    this.#signIns.push(signIn);
    return json(201, this.#tokens(signIn, agent.id));
  }

  /** A new agent as a draft its creator maintains (and so may use), for someone with agents:create. */
  #createAgent(request: Request, body: unknown): Response {
    const userId = this.#logins.get(bearer(request) ?? "");
    if (!userId) return json(401, { detail: "Unauthorized" });
    const user = this.#users.find((u) => u.id === userId)!;
    if (!user.createsAgents) return json(403, { detail: "Permission denied: agents:create" });
    const b = (body ?? {}) as Record<string, unknown>;
    const slug = String(b["slug"] ?? "");
    if (!/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug) || !b["name"]) {
      return json(422, { detail: [{ msg: "slug and name are required" }] });
    }
    if (this.#agents.has(slug)) return json(409, { detail: `An agent '${slug}' exists.` });
    const version = (b["version"] ?? {}) as Record<string, unknown>;
    const agent = {
      slug, name: String(b["name"]), id: `agent-${this.#agents.size + 1}`, version: 1,
      contract: (version["host_tool_contract"] ?? []) as FakeAgent["contract"],
      ui: (version["ui"] ?? {}) as Record<string, unknown>,
      ...(typeof version["model_alias"] === "string" ? { model: version["model_alias"] } : {}),
    };
    this.#agents.set(slug, agent);
    if (user.agents) user.agents.push(slug);
    this.createdAgents.push({ slug, by: user.email, body: b });
    return json(201, { id: agent.id, slug, name: agent.name, status: "draft", published_version: null, latest_version: 1 });
  }

  #refresh(body: unknown): Response {
    const token = String(((body ?? {}) as Record<string, unknown>)["refresh_token"] ?? "");
    const signIn = this.#signIns.find((s) => s.refresh === token || s.spent.has(token));
    if (!signIn || signIn.revoked) return json(401, { detail: { code: "invalid_refresh_token", message: "Sign in again." } });
    if (signIn.spent.has(token)) {
      signIn.revoked = true; // a replayed refresh token ends the whole sign-in
      return json(401, { detail: { code: "refresh_token_reused", message: "This sign-in was ended: its refresh token was used twice." } });
    }
    if (signIn.refreshExpires <= this.#now()) return json(401, { detail: { code: "expired", message: "The sign-in expired." } });
    signIn.spent.add(token);
    return json(200, this.#tokens(signIn, this.#agents.get(signIn.agent)!.id));
  }

  #tokens(signIn: SignIn, agentId: string): Record<string, unknown> {
    const access = this.#options.accessTtlSeconds ?? 300;
    const refresh = this.#options.refreshTtlSeconds ?? 86_400;
    signIn.access = `access.${signIn.deviceId}.${this.#next()}`;
    signIn.refresh = `refresh.${signIn.deviceId}.${this.#next()}`;
    signIn.accessExpires = this.#now() + access * 1000;
    signIn.refreshExpires = this.#now() + refresh * 1000;
    return {
      access_token: signIn.access, token_type: "bearer", expires_in: access, refresh_token: signIn.refresh,
      refresh_expires_in: refresh, device_id: signIn.deviceId, agent_id: agentId, agent: signIn.agent,
      // As core 0.7.1 answers: who signed in.
      user: this.#userOf(signIn),
    };
  }

  #userOf(signIn: SignIn): Record<string, unknown> | null {
    const user = this.#users.find((u) => u.id === signIn.userId);
    return user ? { id: user.id, email: user.email, display_name: user.email.split("@")[0] } : null;
  }

  #authorize(request: Request, agent: string): SignIn | Response {
    const token = bearer(request);
    if (!token) return openAiError(401, "Missing Authorization header.", "missing_authorization", "invalid_request_error");
    const signIn = this.#signIns.find((s) => s.access === token);
    if (!signIn || signIn.revoked || signIn.accessExpires <= this.#now()) {
      return openAiError(401, "The token is not valid.", "invalid_token", "authentication_error");
    }
    if (signIn.agent !== agent) return openAiError(403, "This token is for another agent.", "agent_mismatch", "permission_error");
    return signIn;
  }

  #profile(slug: string, signIn: SignIn, supports: string | null = null): Record<string, unknown> {
    this.grants?.noteDevice(signIn.deviceId);
    const agent = this.#agents.get(slug)!;
    const user = this.#users.find((u) => u.id === signIn.userId)!;
    return {
      object: "agent.profile", id: agent.id, slug: agent.slug, name: agent.name, version: agent.version, draft: false,
      model: agent.model ?? "fake-model", ...(agent.vision !== undefined ? { vision: agent.vision } : {}),
      ...(agent.contextLength !== undefined ? { context_length: agent.contextLength } : {}),
      ...(agent.thinksWhenOff !== undefined ? { thinks_when_off: agent.thinksWhenOff } : {}), images: agent.images === true,
      enabled: !this.#off, skills: agent.skills !== undefined, instructions_sha256: "0".repeat(64),
      host_tool_contract: agent.contract ?? [], server_tools: null, knowledge: [],
      local_mcp: { mode: agent.localMcpMode ?? "disable", developer_mode: user.developerMode ?? false,
        ...(agent.localMcpPlainHttp !== undefined ? { plain_http: agent.localMcpPlainHttp } : {}) },
      ...(agent.localSkills ? { local_skills: { ...(agent.localSkills.mode !== undefined ? { mode: agent.localSkills.mode } : {}), developer_mode: agent.localSkills.developerMode ?? false } } : {}),
      ...(agent.builtinSkills ? { builtin_skills: agent.builtinSkills.mode !== undefined ? { mode: agent.builtinSkills.mode } : {} } : {}),
      tool_modes: { default: agent.defaultLevel ?? "ask", ceiling: agent.ceiling ?? null,
        ...(agent.maxLevel !== undefined ? { max: agent.maxLevel } : {}), open_world_enforced: false },
      ui: agent.ui ?? {}, extensions: {}, required_client_modules: agent.requiredClientModules ?? [],
      ...(agent.localRetention !== undefined ? { local_retention: agent.localRetention } : {}),
      edition: "community", features: [...(this.grants ? ["agents", "approval_scopes.grant"] : ["agents"]), ...(this.#options.features ?? [])], user: { language: user.language ?? null },
      ...(this.grants || this.#options.principal
        ? { principal: { tenant_id: "tenant-1", user_id: user.id, agent_id: agent.id, device_id: signIn.deviceId } } : {}),
      ...(this.grants && slug === [...this.#agents.keys()][0] ? { approvals: this.grants.profileApprovals(supports) } : {}),
    };
  }

  /** `GET /v1/agents/{agent}/skills`: the agent's skills, `q` matching name, slug or description; `limit` at most 100. */
  #skills(slug: string, url: URL): Record<string, unknown> {
    const skills = this.#agents.get(slug)!.skills;
    if (skills === undefined) return { object: "list", available: false, data: [] };
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
    const data = skills
      .filter((s) => !q || [s.slug, s.name ?? "", s.description ?? ""].some((t) => t.toLowerCase().includes(q)))
      .slice(0, limit)
      .map((s) => ({ id: `skill-${s.slug}`, slug: s.slug, name: s.name ?? s.slug, description: s.description ?? "", activation: s.activation ?? "manual" }));
    return { object: "list", available: true, data };
  }

  /** The language a user picked for every client, as the server keeps it. */
  languageOf(email: string): string | null {
    return this.#users.find((u) => u.email === email)?.language ?? null;
  }

  /** `PATCH /v1/agents/{agent}/user`: a language tag, or null to forget it; a body without it changes nothing. */
  #userSettings(signIn: SignIn, body: unknown): Response {
    const b = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
    const language = b?.["language"];
    const tag = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/;
    if (!b || Object.keys(b).some((k) => k !== "language") || (language !== undefined && language !== null &&
        (typeof language !== "string" || !tag.test(language)))) {
      return openAiError(400, "language must be a language tag such as de, de-AT or zh-Hans, or null.", "invalid_language", "invalid_request_error");
    }
    const user = this.#users.find((u) => u.id === signIn.userId)!;
    if (language !== undefined) user.language = language as string | null;
    return json(200, { object: "agent.user", language: user.language ?? null });
  }

  async #chat(request: Request, slug: string, body: unknown): Promise<Response> {
    const b = (body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(b["messages"]) || typeof b["model"] !== "string") {
      return openAiError(400, "model and messages are required.", "invalid_request", "invalid_request_error");
    }
    const agent = this.#agents.get(slug)!;
    const tools: ToolDefinition[] = (Array.isArray(b["tools"]) ? b["tools"] : []).map((t: Record<string, unknown>) => {
      const fn = (t["function"] ?? {}) as Record<string, unknown>;
      const def: ToolDefinition = { name: String(fn["name"] ?? "") };
      if (typeof fn["description"] === "string") def.description = fn["description"];
      if (fn["parameters"]) def.parameters = fn["parameters"] as ToolDefinition["parameters"];
      return def;
    });
    // As the gateway does: tools outside the contract are held back -- the model never sees them -- and named. The SDKs' own
    // tools follow the profile instead (core b8d54846): one its feature allows is never held back by the contract, one it forbids
    // is held back with or without a contract.
    const contract = agent.contract ?? [];
    const held = tools.filter((t) => SDK_TOOLS[t.name]
      ? !sdkToolAllowed(agent, t.name)
      : contract.length > 0 && !contract.some((c) => c.name === t.name));
    if (held.length) this.heldTools.push(...held.map((t) => t.name));
    const events = request.headers.get("x-faden-events") !== null;
    // A tool a rule refuses is not offered, nor one a rule asks about to a client that cannot be told.
    const refused = tools.filter((t) => !held.includes(t) && this.#refusedAtOffer(t.name, events));
    const offered = tools.filter((t) => !held.includes(t) && !refused.includes(t));
    const leading = refused.map((t) => toolDenied("", t.name, this.#rule(t.name)!.message, this.#decision()));
    const screen = (calls: WireCall[]) =>
      events ? [...leading, ...this.#screen(agent, request.headers.get("x-faden-tool-mode"), calls)] : [];
    const modelRequest: FakeModelRequest = {
      agent: slug, messages: b["messages"] as ChatMessage[], tools: offered, stream: b["stream"] === true,
      toolMode: request.headers.get("x-faden-tool-mode"), conversationId: request.headers.get("x-faden-conversation-id"),
      turnId: request.headers.get("x-faden-turn-id"), body: b,
    };
    this.modelCalls.push(modelRequest);
    const reply = await this.#model(modelRequest);
    if (reply.rateLimit) {
      const headers: Record<string, string> = {};
      if (reply.rateLimit.retryAfterS !== undefined) headers["retry-after"] = String(reply.rateLimit.retryAfterS);
      return openAiError(429, reply.rateLimit.message ?? "Too many requests.", reply.rateLimit.code ?? "rate_limit_rpm",
        "rate_limit_error", headers);
    }
    if (reply.badRequest) {
      return json(400, { error: { message: reply.badRequest.message ?? "The request was refused.", type: "invalid_request_error",
        param: reply.badRequest.param ?? null, code: reply.badRequest.code } });
    }
    if (reply.refuse?.stage === "input") {
      const governance = this.#governance("prompt_blocked", "input", reply.refuse);
      return json(422, {
        error: { message: reply.refuse.message, type: "governance_error", param: null, code: "policy_blocked" },
        faden: { governance },
      });
    }
    const receipt = this.#receipt(reply, agent);
    const response = modelRequest.stream ? this.#stream(reply, events, screen, receipt?.value) : this.#whole(reply, events, screen);
    if (held.length) response.headers.set("x-faden-held-tools", held.map((t) => t.name).sort().join(","));
    // As the gateway does: an answer that was not streamed names its receipt in a header.
    if (!modelRequest.stream && receipt?.id) response.headers.set(RECEIPT_HEADER, receipt.id);
    return response;
  }

  /** What the app brings, checked as the gateway checks it, and kept in `manifests`. */
  #manifest(agent: string, body: unknown): Response {
    const m = (body ?? {}) as Record<string, unknown>;
    const app = (m["app"] ?? {}) as Record<string, unknown>;
    const tools = Array.isArray(m["tools"]) ? (m["tools"] as Record<string, unknown>[]) : [];
    const names = tools.map((t) => String(t["name"] ?? ""));
    const problem = !app["name"] ? "app.name is required"
      : names.some((n) => !/^[A-Za-z0-9_.:-]{1,128}$/.test(n)) ? "a tool name is not valid"
      : new Set(names).size !== names.length ? "tool names must be unique"
      : tools.some((t) => !["read", "write", "destructive", "unknown", undefined].includes(t["class"] as string)) ? "a tool class is not valid"
      : deviceProblem(m["device"]);
    if (problem) return openAiError(400, problem, "invalid_manifest", "invalid_request_error");
    const key = JSON.stringify(m);
    const isNew = !this.manifests.some((x) => x.agent === agent && JSON.stringify(x.manifest) === key);
    this.manifests.push({ agent, manifest: m });
    return json(200, { sha256: `fake-${this.manifests.length}`, new: isNew });
  }

  #governance(outcome: string, stage: string, refuse: NonNullable<FakeReply["refuse"]>): Record<string, unknown> {
    return {
      outcome, stage, category: refuse.category ?? "policy", message: refuse.message,
      decision_id: refuse.decisionId ?? `decision-${this.#next()}`, request_id: `request-${this.#next()}`,
    };
  }

  /** Whether a rule keeps `name` from being offered at all. */
  #refusedAtOffer(name: string, events: boolean): boolean {
    const rule = this.#rule(name);
    return rule !== undefined && (rule.action === "deny" || !events);
  }

  #rule(name: string): FakeToolRule | undefined {
    return (this.#options.toolRules ?? []).find((r) => globMatch(r.pattern, name));
  }

  /**
   * What the gateway says about the client's own calls as it hands them over: a call a rule refuses or the mode
   * hides is `faden.tool_denied`; one a rule or the mode asks about is `faden.approval_required` without an
   * approvalId, with the class the gateway holds (the contract's risk; else an SDK tool's own class; else unknown), whether a rule
   * asks, and web_search's open-world mark.
   */
  #screen(agent: FakeAgent, modeHeader: string | null, calls: WireCall[]): Record<string, unknown>[] {
    const mode = parseToolMode(modeHeader) ?? "ask";
    const events: Record<string, unknown>[] = [];
    for (const call of calls) {
      const name = call.function.name;
      const rule = this.#rule(name);
      const risk = (agent.contract ?? []).find((c) => c.name === name)?.risk;
      const toolClass: ToolClass = risk ? parseToolClass(risk) : SDK_TOOLS[name]?.toolClass ?? "unknown";
      const openWorld = SDK_TOOLS[name]?.openWorld === true;
      const decision = decideTool(mode, toolClass, undefined, openWorld);
      if (rule?.action === "deny" || decision === "hidden") {
        events.push(toolDenied(call.id, name, rule?.action === "deny" ? rule.message : `The tool mode is ${mode}.`, this.#decision()));
      } else if (rule?.action === "approval_required") {
        events.push({ type: "CUSTOM", name: "faden.approval_required", value: {
          toolCallId: call.id, toolCallName: name, message: rule.message, decisionId: this.#decision(), toolClass, rule: true,
          ...(openWorld ? { openWorld: true } : {}),
        } });
      } else if (decision === "ask") {
        events.push({ type: "CUSTOM", name: "faden.approval_required", value: {
          toolCallId: call.id, toolCallName: name,
          message: openWorld ? `What '${name}' is given leaves the organisation; the tool mode is ${mode}.` : `'${name}' is ${toolClass}; the tool mode is ${mode}.`,
          decisionId: null, toolClass, rule: false, ...(openWorld ? { openWorld: true } : {}),
        } });
      }
    }
    return events;
  }

  #decision(): string {
    return `decision-${this.#next()}`;
  }

  #whole(reply: FakeReply, events: boolean, screen: (calls: WireCall[]) => Record<string, unknown>[]): Response {
    const message: Record<string, unknown> = { role: "assistant", content: reply.text ?? null };
    if (reply.reasoning) message["reasoning_content"] = reply.reasoning;
    const calls = this.#calls(reply);
    if (calls.length) message["tool_calls"] = calls;
    const out: Record<string, unknown> = {
      id: `chatcmpl-${this.#next()}`, object: "chat.completion", model: "fake-model",
      choices: [{ index: 0, message, finish_reason: reply.refuse ? "content_filter" : reply.finish ?? (calls.length ? "tool_calls" : "stop") }],
      usage: usage(reply),
    };
    const faden: Record<string, unknown> = {};
    const all = [...(reply.events ?? []), ...screen(calls)];
    if (events && all.length) faden["events"] = all;
    if (reply.refuse?.stage === "output") faden["governance"] = this.#governance("response_blocked", "output", reply.refuse);
    if (Object.keys(faden).length) out["faden"] = faden;
    return json(200, out);
  }

  #stream(reply: FakeReply, events: boolean, screen: (calls: WireCall[]) => Record<string, unknown>[],
    receipt: Record<string, unknown> | undefined): Response {
    const id = `chatcmpl-${this.#next()}`;
    const chunkSize = this.#options.chunkSize ?? 6;
    const encoder = new TextEncoder();
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: "fake-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const faden = (event: Record<string, unknown>) => (events ? `event: faden\ndata: ${JSON.stringify(event)}\n\n` : "");
    const self = this;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = async (text: string) => {
          if (!text) return;
          controller.enqueue(encoder.encode(text));
          if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
        };
        try {
          for (const event of reply.events ?? []) await send(faden(event));
          if (reply.gatewayTool) await self.#gatewayTool(reply.gatewayTool, send, faden);
          if (reply.deniedTool) {
            await send(faden({ type: "CUSTOM", name: "faden.tool_denied", value: {
              toolCallId: reply.deniedTool.callId ?? "", toolCallName: reply.deniedTool.name,
              message: reply.deniedTool.message, decisionId: `decision-${self.#next()}`,
            } }));
          }
          await send(chunk({ role: "assistant", content: "" }));
          for (let i = 0; reply.reasoning && i < reply.reasoning.length; i += chunkSize) {
            await send(chunk({ reasoning_content: reply.reasoning.slice(i, i + chunkSize) }));
          }
          for (let i = 0; reply.text && i < reply.text.length; i += chunkSize) {
            await send(chunk({ content: reply.text.slice(i, i + chunkSize) }));
          }
          if (reply.refuse?.stage === "output") {
            await send(faden({ type: "CUSTOM", name: "faden.governance",
              value: self.#governance("response_blocked", "output", reply.refuse) }));
            await send(chunk({}, "content_filter"));
          } else if (reply.streamError) {
            await send(`data: ${JSON.stringify({ error: { message: reply.streamError.message, code: reply.streamError.code ?? "upstream_error" } })}\n\n`);
          } else {
            const calls = self.#calls(reply);
            for (const event of screen(calls)) await send(faden(event));
            calls.forEach((call, index) => {
              // Split each call over two chunks, as models stream them.
              const args = call.function.arguments;
              const half = Math.floor(args.length / 2);
              controller.enqueue(encoder.encode(chunk({ tool_calls: [{ index, id: call.id, type: "function",
                function: { name: call.function.name, arguments: args.slice(0, half) } }] })));
              controller.enqueue(encoder.encode(chunk({ tool_calls: [{ index, function: { arguments: args.slice(half) } }] })));
            });
            await send(chunk({}, reply.finish ?? (calls.length ? "tool_calls" : "stop")));
          }
          await send(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: "fake-model", choices: [], usage: usage(reply) })}\n\n`);
          // The receipt comes last, as the stream closes, before [DONE].
          if (receipt) await send(faden({ type: "CUSTOM", name: "faden.provenance", value: receipt }));
          await send("data: [DONE]\n\n");
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  async #gatewayTool(
    tool: NonNullable<FakeReply["gatewayTool"]>,
    send: (text: string) => Promise<void>,
    faden: (event: Record<string, unknown>) => string,
  ): Promise<void> {
    const callId = tool.callId ?? `gw-${this.#next()}`;
    if (tool.approval) {
      const approvalId = `approval-${this.#next()}`;
      const answered = new Promise<boolean>((resolve) => {
        this.#pendingApprovals.set(approvalId, resolve);
        setTimeout(() => resolve(false), (tool.approval!.timeoutS ?? 300) * 1000);
      });
      await send(faden({ type: "CUSTOM", name: "faden.approval_required", value: {
        approvalId, toolCallId: callId, toolCallName: tool.name, message: tool.approval.message ?? `Run ${tool.name}?`,
        timeoutS: tool.approval.timeoutS ?? 300,
        ...(tool.approval.toolClass !== undefined ? { toolClass: tool.approval.toolClass } : {}),
        ...(tool.approval.rule !== undefined ? { rule: tool.approval.rule } : {}),
        ...(tool.approval.openWorld !== undefined ? { openWorld: tool.approval.openWorld } : {}),
        ...(tool.approval.argumentsEvent ?? {}),
      } }));
      const approved = await answered;
      this.#pendingApprovals.delete(approvalId);
      if (!approved) {
        await send(faden({ type: "CUSTOM", name: "faden.tool_denied", value: {
          toolCallId: callId, toolCallName: tool.name, message: "The user declined it.", decisionId: null,
        } }));
        return;
      }
    }
    await send(faden({ type: "TOOL_CALL_START", toolCallId: callId, toolCallName: tool.name, kind: "system" }));
    await send(faden({ type: "TOOL_CALL_END", toolCallId: callId, toolCallName: tool.name, durationMs: 12, error: false }));
    await send(faden({ type: "CUSTOM", name: "faden.gateway_round", value: { messages: [
      { role: "assistant", content: null, tool_calls: [{ id: callId, type: "function",
        function: { name: tool.name, arguments: JSON.stringify(tool.arguments ?? {}) } }] },
      { role: "tool", tool_call_id: callId, content: tool.result ?? "done" },
    ] } }));
  }

  #events(body: unknown): Response {
    const events = ((body ?? {}) as Record<string, unknown>)["events"];
    if (!Array.isArray(events) || events.length < 1 || events.length > 100) {
      return json(422, { detail: [{ msg: "events must hold 1 to 100 events" }] });
    }
    for (const event of events as Record<string, unknown>[]) {
      // `arguments_sha256` is taken only where the profile lists the feature (core is asked to list it): else the whole batch is refused.
      const base = EVENT_FIELDS[String(event["type"])];
      const allowed = base && ["tool.executed", "approval.decided"].includes(String(event["type"])) && this.#lists(ARGUMENTS_SHA256_FEATURE)
        ? [...base, "arguments_sha256"] : base;
      if (!allowed) return json(422, { detail: [{ msg: `unknown event type ${String(event["type"])}` }] });
      const extra = Object.keys(event).filter((k) => !allowed.includes(k) && !EVENT_COMMON.includes(k));
      if (extra.length) return json(422, { detail: [{ msg: `extra fields not permitted: ${extra.join(", ")}` }] });
      const conversation = event["conversation_id"];
      if (conversation !== undefined && conversation !== null && !ID_PATTERN.test(String(conversation))) {
        return json(422, { detail: [{ msg: "conversation_id does not match the pattern" }] });
      }
    }
    this.reported.push(...(events as Record<string, unknown>[]));
    return json(202, { accepted: events.length });
  }

  #approve(approvalId: string, body: unknown): Response {
    const answer = (body ?? {}) as Record<string, unknown>;
    const approved = answer["approved"] === true;
    const hash = answer["arguments_sha256"];
    if (hash !== undefined && (!this.#lists(ARGUMENTS_SHA256_FEATURE) || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)))
      return json(422, { detail: [{ msg: "extra fields not permitted: arguments_sha256" }] });
    const pending = this.#pendingApprovals.get(approvalId);
    if (!pending) return json(404, { detail: "No such approval." });
    this.approvals.push({ approvalId, approved, ...(typeof hash === "string" ? { argumentsSha256: hash } : {}) });
    pending(approved);
    return json(200, { status: approved ? "approved" : "rejected" });
  }

  #calls(reply: FakeReply): WireCall[] {
    return (reply.toolCalls ?? []).map((c) => ({
      id: c.id ?? `call_${this.#next()}`,
      type: "function" as const,
      function: { name: c.name, arguments: typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {}) },
    }));
  }

  /** Whether the profile lists `feature` (the ones the fake always has and the options add). */
  #lists(feature: string): boolean {
    return (this.#options.features ?? []).includes(feature);
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #next(): string {
    this.#counter += 1;
    return String(this.#counter);
  }
}

function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7) : undefined;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function openAiError(status: number, message: string, code: string, type: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { message, type, param: null, code } }, headers);
}

function usage(reply: FakeReply): Record<string, number> {
  const prompt = reply.usage?.prompt ?? 10;
  const completion = reply.usage?.completion ?? Math.max(1, Math.ceil((reply.text ?? "").length / 4));
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

/** The last user message's text (attachments and all), for a fake model's rules. */
export function lastUserText(request: FakeModelRequest): string {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const m = request.messages[i]!;
    if (m.role === "user") return typeof m.content === "string" ? m.content : m.content.map((p) => ("text" in p ? p.text : "")).join("");
  }
  return "";
}

/** The results of the tools the model called last, by tool call id (empty before any tool ran). */
export function lastToolResults(request: FakeModelRequest): Map<string, string> {
  const results = new Map<string, string>();
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const m = request.messages[i]!;
    if (m.role !== "tool") break;
    results.set(m.tool_call_id, m.content);
  }
  return results;
}

/** A tool call as the model sends it. */
type WireCall = { id: string; type: "function"; function: { name: string; arguments: string } };

function toolDenied(callId: string, name: string, message: string, decisionId: string): Record<string, unknown> {
  return { type: "CUSTOM", name: "faden.tool_denied", value: { toolCallId: callId, toolCallName: name, message, decisionId } };
}

/** What is wrong with a placement report for the server (it forbids extra fields), or undefined. */
function placementProblem(body: unknown): string | undefined {
  const b = (body ?? {}) as Record<string, unknown>;
  const fields = ["record_id", "tool", "sink_kind", "media_type", "edit_kind", "length_class", "layers", "written", "failure"];
  const extra = Object.keys(b).filter((k) => !fields.includes(k));
  if (extra.length) return `extra fields not permitted: ${extra.join(", ")}`;
  // record_id is optional: exempt content, an unsigned record and unmarked content have none; written is true by default.
  const missing = fields.filter((k) => !["record_id", "written", "failure"].includes(k) && (b[k] === undefined || b[k] === null));
  if (missing.length) return `required: ${missing.join(", ")}`;
  if (["tool", "sink_kind", "media_type"].some((k) => typeof b[k] !== "string" || !b[k])) return "names are strings";
  const recordId = b["record_id"];
  if (recordId !== undefined && recordId !== null && (typeof recordId !== "string" || recordId.length > 128)) {
    return "record_id is a string of 128 characters at most";
  }
  if (!isEditKind(b["edit_kind"])) return "edit_kind is not an edit kind";
  if (!["short", "medium", "long"].includes(b["length_class"] as string)) return "length_class is short, medium or long";
  if (b["written"] !== undefined && typeof b["written"] !== "boolean") return "written is true or false";
  if ((b["failure"] !== undefined) !== (b["written"] === false)) return "failure comes with written false, and only then";
  if (b["failure"] !== undefined && (typeof b["failure"] !== "string" || !PLACEMENT_FAILURE.test(b["failure"]))) {
    return "failure is a short code of letters, digits and _.:-";
  }
  if (!Array.isArray(b["layers"])) return "layers is a list";
  if ((b["layers"] as unknown[]).length > 32) return "32 layers at most";
  for (const layer of b["layers"] as Record<string, unknown>[]) {
    const extraLayer = Object.keys(layer ?? {}).filter((k) => !["layer", "method", "applied", "reason", "verified"].includes(k));
    if (extraLayer.length) return `extra fields not permitted in a layer: ${extraLayer.join(", ")}`;
    if (!(MARK_LAYERS as readonly unknown[]).includes(layer["layer"])) return "a layer is metadata, watermark, fingerprint or label";
    if (typeof layer["method"] !== "string" || typeof layer["applied"] !== "boolean") return "a layer has a method and applied";
    if ((layer["method"] as string).length > 64) return "a layer's method is 64 characters at most";
    const reason = layer["reason"];
    if (reason !== undefined && reason !== null && !(REASON_CODES as readonly unknown[]).includes(reason)) return `not a reason code: ${String(reason)}`;
    const verified = layer["verified"];
    if (verified !== undefined && verified !== null && typeof verified !== "boolean") return "a layer's verified is true, false or absent";
  }
  return undefined;
}

/** The fake's keyed hash of a content hash: what the server keeps instead of the content's own hash. */
async function keyedHash(contentSha256: string): Promise<string> {
  return textSha256(`fake-hash-key:${contentSha256}`);
}

/** A JWS in the server's shape (ES256 header, the canonical JSON payload) with a signature nobody can check. */
function fakeJws(payload: unknown): string {
  const header = { alg: "ES256", typ: "faden-provenance+jws", kid: "fake-1" };
  return [canonical(header), canonical(payload), "fake signature"].map(base64Url).join(".");
}

/** JSON with sorted keys and no spaces, as the server signs it. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Not a certificate: what the fake's anchors list in place of one. */
const FAKE_CERTIFICATE = "-----BEGIN CERTIFICATE-----\nZmFrZSBjZXJ0aWZpY2F0ZQ==\n-----END CERTIFICATE-----\n";

/** A tool rule's pattern: `*` stands for any characters, everything else for itself (fnmatch, as the gateway). */
function globMatch(pattern: string, name: string): boolean {
  const parts = pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".*")}$`).test(name);
}

/**
 * The manifest's `device` block as core 0.7.1 checks it (the 16 Nov contract, item 2): `os` up to 100 characters, `app_version`
 * up to 50, up to 100 plugins and 100 MCP programs, `name` up to 128, `version` up to 50, `program` up to 255, `sha256` required
 * (64 lowercase hex). A block that does not fit is a 400 `invalid_manifest`. No block, or a `null` one, is fine.
 */
function deviceProblem(device: unknown): string | undefined {
  if (device === undefined || device === null) return undefined;
  if (typeof device !== "object" || Array.isArray(device)) return "device must be an object";
  const d = device as Record<string, unknown>;
  const text = (value: unknown, max: number): boolean => value === undefined || (typeof value === "string" && value.length <= max);
  if (!text(d["os"], 100)) return "device.os is not valid";
  if (!text(d["app_version"], 50)) return "device.app_version is not valid";
  const list = (value: unknown): Record<string, unknown>[] | undefined =>
    value === undefined ? [] : Array.isArray(value) && value.length <= 100 && value.every((e) => e !== null && typeof e === "object")
      ? (value as Record<string, unknown>[]) : undefined;
  const plugins = list(d["plugins"]);
  if (!plugins) return "device.plugins is not valid";
  const programs = list(d["mcp_programs"]);
  if (!programs) return "device.mcp_programs is not valid";
  const hex = (value: unknown): boolean => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  if (plugins.some((p) => typeof p["name"] !== "string" || p["name"].length > 128 || !text(p["version"], 50) || !hex(p["sha256"]))) return "a device plugin is not valid";
  if (programs.some((p) => typeof p["name"] !== "string" || p["name"].length > 128 || typeof p["program"] !== "string" || p["program"].length > 255 || !hex(p["sha256"]))) {
    return "a device MCP program is not valid";
  }
  return undefined;
}
