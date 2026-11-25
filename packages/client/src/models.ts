import { parseToolMode, type ToolMode } from "./tools/toolModes.js";

/** New levels are projected without making legacy clients advertise Bypass support. */
export type ApprovalLevel = ToolMode | "bypass";
export type AnswerScope = "once" | "chat" | "always";
export type StandingApproval = "chat" | "time" | "grant" | "always";
export interface ApprovalSettings {
  /** Null means any supported standing choice; an empty list means once only. */
  standing: StandingApproval[] | null;
  longestGrantMinutes: number;
  grantClasses: ("read" | "write")[];
  bypass?: BypassSettings;
}
export interface BypassSettings { allowed: boolean; longestMinutes: number; evidence: string; stepUp: StepUpSettings }
export interface StepUpSettings { required: true; maxAge: number; start: string }
export interface ToolModeSettings { default: ToolMode; ceiling: ToolMode | null; max?: ApprovalLevel; openWorldEnforced: boolean }

/** What the SDK caches about its agent (`GET /v1/agents/{agent}/profile`): never its instructions. */
export interface AgentProfile {
  /** Authenticated identity returned by newer gateways; absent on older servers. Never inferred from JWT text. */
  principal?: AgentPrincipal;
  id: string;
  slug: string;
  name: string;
  version: number | null;
  /** A maintainer's draft, not the published version. */
  draft: boolean;
  model: string | null;
  /** Whether the agent's model sees pictures; null: the server does not say (an older one). */
  vision: boolean | null;
  /**
   * The model's context window in tokens (core 0.7.2's `context_length`, the smallest over its instances; in standalone mode the endpoint
   * check's), or missing when nobody knows it. The history budget follows it (sdk 0.3.1-rc.4). .NET: `AgentProfile.ContextLength`.
   */
  contextLength?: number;
  /**
   * The model reasons even when told not to (standalone: the endpoint check's `thinksWhenOff`, gpt-oss for one), or missing when nobody
   * knows. The answer's reserve in the history budget is then the one for reasoning, 8,192 tokens (sdk 0.3.1-rc.4). .NET: `AgentProfile.ThinksWhenOff`.
   */
  thinksWhenOff?: boolean;
  /** Whether the agent's tools can make pictures: an image model is set up. */
  images: boolean;
  /**
   * Whether the organisation has the agent turned on (the profile's `enabled`, core 0.7.1). True when the key is missing, as from an
   * older server. False: every other agent route is refused (`ErrorCodes.agentDisabled`); `FadenstackAgent.turnedOff` says it for
   * the app. .NET: `AgentProfile.Enabled`.
   */
  enabled: boolean;
  /** Whether the user can pick skills for a message (`AgentResource.listSkills`): the server runs the skills module. */
  skills: boolean;
  instructionsSha256: string | null;
  /** The tools the host application may offer; any other tool is refused. Empty: no restriction. */
  hostToolContract: ToolContractEntry[];
  /** The gateway's own tools the model may be offered; null: what a chat gets. */
  serverTools: string[] | null;
  knowledge: string[];
  /**
   * Local MCP servers (`local_mcp`). `plainHttp` (sdk/51 F05, core 0.7.1rc19): plain http to MCP servers on the local network is
   * `allow`ed or `deny` (the default); absent or anything else reads as `deny`, and developer mode does not override it.
   * .NET: `LocalMcpSettings.PlainHttp`.
   */
  localMcp: { mode: string; developerMode: boolean; plainHttp: "allow" | "deny" };
  /**
   * Whether the agent may load skills kept on this device (`local_skills`, core 0.7.1): `disable` unless the administrator
   * allowed them. Absent from a server that does not say (read as `disable`). .NET: `AgentProfile.LocalSkills`.
   */
  localSkills?: { mode: string; developerMode: boolean };
  /**
   * Whether the agent may use the skills its app ships with (`builtin_skills`, sdk 0.3.1; the owner's decision O-6): `allow`, or
   * absent (a server that does not say), means on; `disable` or anything else means off. The agent sets it to `disable` where the
   * machine policy forbids built-in skills. .NET: `AgentProfile.BuiltinSkills`.
   */
  builtinSkills?: { mode: string };
  toolModes: ToolModeSettings;
  /** Absent on pre-0.7 servers. Never infer grants from the feature name alone. */
  approvals?: ApprovalSettings;
  /** What the SDKs show: `greeting`, `suggestions`. */
  ui: Record<string, unknown>;
  extensions: Record<string, unknown>;
  /** SDK modules the agent needs (e.g. `pii.local`, from an extension); the SDK refuses to run without them. */
  requiredClientModules: string[];
  edition: string;
  features: string[];
  /** The signed-in user's own settings, shared by all their clients and the console. */
  user: UserSettings;
  /** How long and how many sessions the server lets a device keep (`local_retention`); absent when it sets none. */
  localRetention?: LocalRetention;
}

/** The limits on local sessions a server sets; a limit it leaves out, or states invalidly, is absent (none). .NET: `LocalRetention`. */
export interface LocalRetention {
  maxAgeDays?: number;
  maxSessions?: number;
}

/** Reads `local_retention`: only positive whole numbers count; undefined when no limit is left. */
export function toLocalRetention(value: unknown): LocalRetention | undefined {
  const r = obj(value);
  const limit = (name: string): number | undefined => {
    const n = r[name];
    return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : undefined;
  };
  const maxAgeDays = limit("max_age_days");
  const maxSessions = limit("max_sessions");
  if (maxAgeDays === undefined && maxSessions === undefined) return undefined;
  return { ...(maxAgeDays !== undefined ? { maxAgeDays } : {}), ...(maxSessions !== undefined ? { maxSessions } : {}) };
}

export interface AgentPrincipal {
  tenantId: string;
  userId: string;
  agentId: string;
  deviceId: string | null;
}

/**
 * What a governed server's user id gets in front when the person would share the standalone person's stores: the tenant
 * and the user are both `standalone`, the standalone principal's own pair (the person's own AI keeps its chats, keys and
 * skills under it). `userStoreName` of `@fadenstack/agents` keeps an id with this start apart from every other name.
 */
export const GOVERNED_USER_MARKER = "governed:";

/** Verified response fields only. Missing identity remains unavailable. */
export function toAgentPrincipal(value: unknown): AgentPrincipal | undefined {
  const p = obj(value);
  if (!str(p["tenant_id"]) || !str(p["user_id"]) || !str(p["agent_id"])) return undefined;
  const tenantId = str(p["tenant_id"])!;
  const user = str(p["user_id"])!;
  // An id that already starts with the marker gets it once more (sdk 0.3.1-rc.4): a server id literally `governed:standalone` would
  // otherwise make the same store names as the governed `standalone` person. .NET: `FadenstackPaths.GovernedUserId`.
  const userId = (tenantId === "standalone" && user === "standalone") || user.startsWith(GOVERNED_USER_MARKER) ? GOVERNED_USER_MARKER + user : user;
  return { tenantId, userId, agentId: str(p["agent_id"])!, deviceId: str(p["device_id"]) ?? null };
}

/** What every client of a user shares (`user` in the profile; `AgentResource.setUserLanguage` changes it). */
export interface UserSettings {
  /** The language the user picked, in any client or the console (a BCP 47 tag); null: each client follows its host. */
  language: string | null;
}

/** One tool of an agent's host tool contract. */
export interface ToolContractEntry {
  name: string;
  /** `read`, `write` or `destructive`: the tool's class. Absent: unknown. */
  risk?: string;
  schemaSha256?: string;
  approval?: string;
  /** The reviewed target mapping used by server-held work grants. */
  targetType?: "document" | "folder" | "site" | "app" | "desk";
  targetArgument?: string;
}

/** A skill the user can pick for a message (`AgentResource.listSkills`); never its instructions. */
export interface SkillOption {
  id: string;
  /** What a message names it by (`ChatOptions.skills`). */
  slug: string;
  name: string;
  description: string;
  /** `always` (in every chat anyway), `auto` (when the question matches), `manual` (only when picked). */
  activation: string;
}

/** The skills a user can pick, and whether the server offers skills at all. */
export interface SkillList {
  available: boolean;
  skills: SkillOption[];
}

/** `GET /v1/agents/{agent}/skills` from its snake_case JSON. */
export function toSkillList(json: unknown): SkillList {
  const p = obj(json);
  const skills = (Array.isArray(p["data"]) ? (p["data"] as unknown[]) : []).map((e): SkillOption => {
    const s = obj(e);
    return {
      id: str(s["id"]) ?? "",
      slug: str(s["slug"]) ?? "",
      name: str(s["name"]) ?? str(s["slug"]) ?? "",
      description: str(s["description"]) ?? "",
      activation: str(s["activation"]) ?? "auto",
    };
  }).filter((s) => s.slug);
  return { available: p["available"] !== false, skills };
}

/** `GET /v1/features`: the server's edition and features. */
export interface ServerFeatures {
  edition: string;
  features: string[];
}

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The profile from the gateway's snake_case JSON. */
export function toAgentProfile(json: unknown): AgentProfile {
  const p = obj(json);
  const localMcp = obj(p["local_mcp"]);
  const modes = obj(p["tool_modes"]);
  const max = modes["max"] === "bypass" ? "bypass" : toLevel(modes["max"]);
  return {
    ...(toAgentPrincipal(p["principal"]) ? { principal: toAgentPrincipal(p["principal"])! } : {}),
    id: str(p["id"]) ?? "",
    slug: str(p["slug"]) ?? "",
    name: str(p["name"]) ?? str(p["slug"]) ?? "",
    version: typeof p["version"] === "number" ? (p["version"] as number) : null,
    draft: p["draft"] === true,
    model: str(p["model"]) ?? null,
    vision: typeof p["vision"] === "boolean" ? (p["vision"] as boolean) : null,
    ...(typeof p["context_length"] === "number" && Number.isFinite(p["context_length"]) && p["context_length"] > 0
      ? { contextLength: Math.floor(p["context_length"]) } : {}),
    ...(typeof p["thinks_when_off"] === "boolean" ? { thinksWhenOff: p["thinks_when_off"] as boolean } : {}),
    images: p["images"] === true,
    enabled: p["enabled"] !== false,
    skills: p["skills"] === true,
    instructionsSha256: str(p["instructions_sha256"]) ?? null,
    hostToolContract: Array.isArray(p["host_tool_contract"])
      ? (p["host_tool_contract"] as unknown[]).map((e) => {
          const t = obj(e);
          const entry: ToolContractEntry = { name: str(t["name"]) ?? "" };
          const risk = str(t["risk"]);
          const sha = str(t["schema_sha256"]);
          const approval = str(t["approval"]);
          if (risk !== undefined) entry.risk = risk;
          if (sha !== undefined) entry.schemaSha256 = sha;
          if (approval !== undefined) entry.approval = approval;
          const targetType = str(t["target_type"]);
          const targetArgument = str(t["target_argument"]);
          // A mapping this SDK cannot read is left out: a work grant then never covers the tool (it asks).
          if (["document", "folder", "site", "app", "desk"].includes(targetType ?? "")
            && targetArgument?.startsWith("/") && !/~(?:[^01]|$)/.test(targetArgument)) {
            entry.targetType = targetType as NonNullable<ToolContractEntry["targetType"]>;
            entry.targetArgument = targetArgument;
          }
          return entry;
        })
      : [],
    serverTools: Array.isArray(p["server_tools"]) ? strings(p["server_tools"]) : null,
    knowledge: strings(p["knowledge"]),
    localMcp: { mode: str(localMcp["mode"]) ?? "disable", developerMode: localMcp["developer_mode"] === true,
      plainHttp: localMcp["plain_http"] === "allow" ? "allow" : "deny" },
    ...(p["local_skills"] !== undefined ? { localSkills: { mode: str(obj(p["local_skills"])["mode"]) ?? "disable",
      developerMode: obj(p["local_skills"])["developer_mode"] === true } } : {}),
    ...(p["builtin_skills"] !== undefined ? { builtinSkills: { mode: str(obj(p["builtin_skills"])["mode"]) ?? "allow" } } : {}),
    toolModes: {
      // Never Bypass (sdk/38 D2): a default the server names as Bypass is Ask.
      default: ((d) => (d && d !== "bypass" ? d : "ask"))(parseToolMode(str(modes["default"]))),
      // No ceiling, or Bypass as the ceiling: no limit below Bypass (the agent narrows it to Auto where Bypass is not offered).
      ceiling: modes["ceiling"] === "bypass" ? null : toLevel(modes["ceiling"]) ?? null,
      ...(max ? { max } : {}),
      openWorldEnforced: modes["open_world_enforced"] === true,
    },
    ...(p["approvals"] !== undefined ? { approvals: toApprovalSettings(p["approvals"]) } : {}),
    ui: obj(p["ui"]),
    extensions: obj(p["extensions"]),
    requiredClientModules: strings(p["required_client_modules"]),
    edition: str(p["edition"]) ?? "community",
    features: strings(p["features"]),
    user: { language: str(obj(p["user"])["language"]) || null },
    ...(toLocalRetention(p["local_retention"]) ? { localRetention: toLocalRetention(p["local_retention"])! } : {}),
  };
}

/**
 * A level from the profile: none (absent or null) is no limit; one this SDK does not know narrows to read-only -- it
 * cannot be taken for none, and a later server's new level must not break the profile.
 */
function toLevel(value: unknown): ToolMode | undefined {
  if (value === undefined || value === null) return undefined;
  return parseToolMode(str(value)) ?? "read_only";
}

/** Known members only, each once: a value this SDK does not know grants nothing. */
function known<T extends string>(value: unknown, allowed: readonly T[]): T[] {
  return Array.isArray(value) ? [...new Set(value.filter((x): x is T => typeof x === "string" && allowed.includes(x as T)))] : [];
}

const minutesOr = (value: unknown, missing: number): number =>
  value === undefined ? missing : Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0;

/**
 * What the agent's approval card may offer. Never throws: a later server may add values. What is malformed or unknown
 * narrows -- no standing choice, no grant class, no minutes, Bypass not allowed -- and never widens.
 */
function toApprovalSettings(value: unknown): ApprovalSettings {
  // Not an object at all: nothing standing, no grant -- never read as "any" the way a missing field is.
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { standing: [], grantClasses: [], longestGrantMinutes: 0 };
  const p = obj(value);
  const standing = p["standing"];
  const result: ApprovalSettings = {
    standing: standing === null || standing === undefined ? null : known(standing, ["chat", "time", "grant", "always"]),
    grantClasses: p["grant_classes"] === undefined ? ["read", "write"] : known(p["grant_classes"], ["read", "write"]),
    longestGrantMinutes: minutesOr(p["longest_grant_minutes"], 120),
  };
  if (p["bypass"] !== undefined) {
    const b = obj(p["bypass"]), step = obj(b["step_up"]);
    const maxAge = Number.isSafeInteger(step["max_age"]) && (step["max_age"] as number) > 0 ? (step["max_age"] as number) : 300;
    // Allowed only as the server describes it in full: a second sign-in, at the one route this SDK starts it at.
    const longest = minutesOr(b["longest_minutes"], 120);
    const allowed = b["allowed"] === true && step["required"] === true && step["start"] === "/api/agent-tokens/step-ups" && longest > 0;
    result.bypass = { allowed, longestMinutes: longest,
      evidence: str(b["evidence"]) ?? "calls", stepUp: { required: true, maxAge, start: "/api/agent-tokens/step-ups" } };
  }
  return result;
}

/**
 * What the SDK reports about its work: names, counts, durations, outcomes -- never arguments,
 * results or messages. The server refuses any other field.
 */
export type AgentClientEvent =
  | ToolExecutedEvent
  | ApprovalDecidedEvent
  | LocalMcpAttachedEvent
  | LocalMcpPlainHttpEvent
  | SessionStatsEvent;

interface ClientEventBase {
  /** When it happened (default: when it was reported). */
  occurredAt?: Date;
  conversationId?: string;
}

/** A tool ran on the device. */
export interface ToolExecutedEvent extends ClientEventBase {
  type: "tool.executed";
  tool: string;
  /** `host`, `mcp` or `gateway`. */
  source?: "host" | "mcp" | "gateway";
  server?: string;
  durationMs: number;
  outcome: "ok" | "error" | "denied" | "cancelled";
  /**
   * SHA-256 (lowercase hex) of the arguments' JSON text, as the audit log keeps it. Send it only where the profile's `features` list
   * `client_events.arguments_sha256` (an older server refuses the whole batch, 400 `invalid_events`). .NET: `ArgumentsSha256`.
   */
  argumentsSha256?: string;
}

/** A call that needed approval was decided: by the user, or by an approval that stood (this chat, always, bypass mode). */
export interface ApprovalDecidedEvent extends ClientEventBase {
  type: "approval.decided";
  tool: string;
  decision: "approved" | "denied" | "timeout";
  /** How long the user took; not given when nobody was asked. */
  waitMs?: number;
  /** What let an approved call through: the user once, this chat, always on this device, or bypass mode. */
  scope?: "once" | "chat" | "always" | "bypass" | "grant";
  grantId?: string;
  /** SHA-256 (lowercase hex) of the call's arguments' JSON text; only where the profile lists `client_events.arguments_sha256`. .NET: `ArgumentsSha256`. */
  argumentsSha256?: string;
}

/** A local MCP server was attached, and the tools it offers. */
export interface LocalMcpAttachedEvent extends ClientEventBase {
  type: "local_mcp.attached";
  label: string;
  command?: string;
  url?: string;
  tools: string[];
}

/**
 * The person switched plain http on the local network on or off for one of their MCP servers (sdk/51 F05; core 0.7.1rc19):
 * content-free, which server (its origin only) and on or off. Core refuses a whole batch with a type it does not know, so the SDK
 * sends it only where the profile's `features` list `client_events.local_mcp_plain_http`. .NET: `LocalMcpPlainHttpEvent`.
 */
export interface LocalMcpPlainHttpEvent extends ClientEventBase {
  type: "local_mcp.plain_http";
  /** The server's origin: `http://host[:port]`, no user, path, query or fragment. */
  source: string;
  state: "on" | "off";
}

/** Counts of one local session. */
export interface SessionStatsEvent extends ClientEventBase {
  type: "session.stats";
  turns: number;
  compactions?: number;
  retentionSessions?: number;
  retentionDays?: number;
}

/** An event in the server's snake_case shape, without the fields that are not set. */
export function toWireEvent(event: AgentClientEvent): Record<string, unknown> {
  const wire: Record<string, unknown> = { type: event.type };
  const put = (key: string, value: unknown) => {
    if (value !== undefined && value !== null) wire[key] = value;
  };
  put("occurred_at", (event.occurredAt ?? new Date()).toISOString());
  put("conversation_id", event.conversationId);
  switch (event.type) {
    case "tool.executed":
      put("tool", event.tool);
      put("source", event.source);
      put("server", event.server);
      put("duration_ms", Math.max(0, Math.round(event.durationMs)));
      put("outcome", event.outcome);
      put("arguments_sha256", event.argumentsSha256);
      break;
    case "approval.decided":
      put("tool", event.tool);
      put("decision", event.decision);
      put("wait_ms", event.waitMs === undefined ? undefined : Math.max(0, Math.round(event.waitMs)));
      put("scope", event.scope);
      put("grant_id", event.grantId);
      put("arguments_sha256", event.argumentsSha256);
      break;
    case "local_mcp.attached":
      put("label", event.label);
      put("command", event.command);
      put("url", event.url);
      put("tools", event.tools);
      break;
    case "local_mcp.plain_http":
      put("source", event.source);
      put("state", event.state);
      break;
    case "session.stats":
      put("turns", event.turns);
      put("compactions", event.compactions ?? 0);
      put("retention_sessions", event.retentionSessions);
      put("retention_days", event.retentionDays);
      break;
  }
  return wire;
}
