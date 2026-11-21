import type { AgentClientEvent, AgentProfile, ChatStreamer, EndpointServer, EndpointWatermarkStatus, FadenstackClient, GovernanceNotice, ToolClass } from "@fadenstack/client";

import type { AgentConnection } from "./backend.js";
import type { AppDescription } from "./builder.js";
import type { MachinePolicy } from "./machinePolicy.js";
import type { AgentTool, ToolCallContext } from "./tools.js";

/**
 * Where a stage sits: the builder owns the order. Outgoing: context → local PII masking → provenance (the turn's
 * receipts) → transport. A tool call: approval (the loop) → unmask arguments → provenance (did declared content go
 * through `place()`) → run → mask the result. A lower number is further from the transport; modules pick their
 * slot, not their call order.
 */
export const StageOrder = {
  context: 100,
  pii: 200,
  provenance: 300,
  custom: 500,
} as const;

/** Wraps the chat (e.g. to mask what goes out). */
export type ChatStage = (inner: ChatStreamer) => ChatStreamer;

/** One tool call on its way to the tool. */
export interface ToolInvocation {
  readonly tool: AgentTool;
  /** The arguments the tool gets; a stage may replace them (e.g. put masked values back). */
  arguments: Record<string, unknown>;
  readonly toolClass: ToolClass;
  readonly context: ToolCallContext;
  /**
   * SHA-256, lowercase hex, of the call's arguments as the model sent them (sdk 0.3.1-rc.4): the same value the hooks get
   * (`ToolCallContext.argumentsSha256` of the hooks), the approval card (`ApprovalRequest.argumentsSha256`) and the record of tool calls, so a host ties
   * what it looked at, what the person approved and what runs by one value. Taken before any stage changes `arguments`. Undefined for a call the SDK
   * makes itself. TS mirror of .NET `ToolInvocation.ArgumentsSha256`.
   */
  readonly argumentsSha256?: string;
}

export type ToolInvoker = (invocation: ToolInvocation) => Promise<unknown>;

/** Wraps a tool call: sees the arguments before, the result after. */
export interface ToolStage {
  invoke(invocation: ToolInvocation, next: ToolInvoker): Promise<unknown>;
}

/** What a tool source or module can see of the running agent. */
export interface AgentContext {
  /** The agent's Fadenstack client. An agent without a server (standalone) has none: this throws there; see `serverClient`. */
  readonly client: FadenstackClient;
  /** The agent's Fadenstack client; undefined for an agent without a server. */
  readonly serverClient: FadenstackClient | undefined;
  /** How the agent is connected (`FadenstackAgent.connection`). */
  readonly connection: AgentConnection;
  /** The app the agent runs in, as the host described it (describeApp); undefined when it did not. */
  readonly app: AppDescription | undefined;
  /** What IT set for this machine (`AgentBuilder.useMachinePolicy`); `MachinePolicy.none` when the app gave none. */
  readonly machinePolicy: MachinePolicy;
  /** For a standalone agent, its connection's text watermark status (FadenstackAgent.endpointWatermark); undefined with a server. */
  readonly endpointWatermark: EndpointWatermarkStatus | undefined;
  /** For a standalone agent, the kind of server behind its endpoint; undefined with a server. */
  readonly endpointServer: EndpointServer | undefined;
  readonly profile: AgentProfile;
  /** Reports an event to the server (names and counts, never content). */
  report(event: AgentClientEvent): Promise<void>;
  /**
   * For a module of the SDK, not for apps: a call to the server for a module that asks it itself (the provenance routes): refused on the device, without a request,
   * while the organisation has the agent turned off, and an `agent_disabled` answer turns it off. Absent in a context a test built.
   */
  route?<T>(call: () => Promise<T>): Promise<T>;
}

/** What a tool service's factory knows about the call it serves (`AgentBuilder.addToolService`). */
export interface ToolServiceCall {
  readonly tool: AgentTool;
  /** The class the call runs under: the stricter of the tool's own and the server's. */
  readonly toolClass: ToolClass;
  /** The arguments the tool gets (after the stages that change them, once the tool runs). */
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly callId: string;
  readonly sessionId: string;
  readonly turnId: string;
  /** Aborted when the turn is stopped. */
  readonly signal: AbortSignal;
  /** The running agent: its client and profile. */
  readonly agent: AgentContext;
  /**
   * Adds an entry of the module's own type (`provenance.placed`) to the session's transcript, under this call's turn.
   * Ids, names and counts, never content. A type of the SDK's own (`EntryTypes`) is refused: the transcript is what
   * requests are built from.
   */
  record(type: string, data: Record<string, unknown>): Promise<void>;
  /** Raises a notice on the turn, for the user (the provenance module's `provenance_refused`), as the gateway's are. */
  notice(notice: GovernanceNotice): Promise<void>;
}

/** Makes a module's service for one call; called on the call's first `services.get(key)`. */
export type ToolServiceFactory<T> = (call: ToolServiceCall) => T;

/** Adds tools once the agent's profile is known, e.g. MCP servers under the agent's policy. */
export interface ToolSource {
  getTools(context: AgentContext, signal?: AbortSignal): Promise<readonly AgentTool[]>;
  /**
   * The host tools the source brings, before the agent's contract settles them: the app manifest reports them, which is how
   * the server learns of tools its contract does not list yet.
   */
  declared?(): readonly AgentTool[];
  dispose?(): void | Promise<void>;
}

/**
 * A tool source whose tools can change while the agent runs (a setting that switches a group of tools on or off, a list a
 * host edits). The agent asks it again at the start of the next turn, never inside a turn, and settles its tools by the
 * same rules as at start; a tool that went away is refused with "(name) is no longer available." .NET:
 * `IChangingToolSource`.
 */
export interface ChangingToolSource extends ToolSource {
  /** Calls `listener`, from anywhere, when `getTools` would now answer differently; returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
}

export function isChangingToolSource(source: ToolSource): source is ChangingToolSource {
  return typeof (source as Partial<ChangingToolSource>).onChanged === "function";
}

/**
 * A package that plugs into the agent. It is active only when added to the builder, never by being installed.
 */
export interface FadenstackModule {
  /** The name an agent profile's `required_client_modules` uses (`pii.local`, `provenance`), or undefined. */
  readonly name?: string;
  configure(builder: import("./builder.js").AgentBuilder): void;
}
