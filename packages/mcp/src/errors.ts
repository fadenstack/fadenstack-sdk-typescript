import { FadenstackError } from "@fadenstack/client";

/** Everything the MCP module throws is one of these, so a host can catch the family. .NET: the module's `ArgumentException`s and `McpException`. */
export class McpError extends FadenstackError {}

/** Why a server could not be attached. The message and the fields never carry the URL or a header. */
export type McpConnectFailure = "unreachable" | "timeout" | "unauthorized" | "protocol" | "stopped";

/** A server could not be attached (or lost): `reason` says which kind of failure it was. */
export class McpConnectError extends McpError {
  readonly label: string;
  readonly reason: McpConnectFailure;

  constructor(label: string, reason: McpConnectFailure, options?: { cause?: unknown }) {
    super(`The MCP server '${label}' could not be attached: ${REASONS[reason]}.`, options);
    this.label = label;
    this.reason = reason;
  }
}

const REASONS: Record<McpConnectFailure, string> = {
  unreachable: "it did not answer (the address is wrong, the server is down, or it does not allow this app's origin)",
  timeout: "it did not answer in time",
  unauthorized: "it refused the sign-in (check the headers)",
  protocol: "it does not speak a version of MCP this app supports over HTTP",
  stopped: "the attach was stopped",
};

/**
 * What kind of failure a server had, for a panel's own words (sdk 0.3.1-rc.4); `McpServerStatus.failure`. The same values as .NET's
 * `McpFailure` (a browser starts no program, so `programNotFound` and `keptStopping` are never set here). `detail` keeps the English.
 */
export type McpFailure = "other" | "noAnswer" | "programNotFound" | "signInRefused" | "unreachable" | "keptStopping" | "stopped";

/**
 * The kind of a failure to attach, from the error and what caused it (its `cause` chain), not from any message. .NET: `McpFailures.Of`.
 * A time limit is no answer; 401 and 403 are a refused sign-in; a network failure with no HTTP status is an unreachable address; any
 * other status, or anything else, is `other`.
 */
export function mcpFailureOf(error: unknown): McpFailure {
  let e: unknown = error;
  for (let depth = 0; e !== undefined && e !== null && depth < 8; depth++) {
    if (e instanceof McpConnectError) {
      switch (e.reason) {
        case "timeout": return "noAnswer";
        case "unauthorized": return "signInRefused";
        case "stopped": return "stopped";
        case "protocol": return "other";
        default: break; // unreachable: the cause may say more (an HTTP status)
      }
      const status = statusOf(e.cause);
      return status === undefined ? "unreachable" : status === 401 || status === 403 ? "signInRefused" : "other";
    }
    if (e instanceof McpConfigError || e instanceof McpPolicyError || e instanceof McpStoreError) return "other";
    const name = (e as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") return "noAnswer"; // a time limit: the caller's own stop is `stopped` upstream
    const status = statusOf(e);
    if (status !== undefined) return status === 401 || status === 403 ? "signInRefused" : "other";
    if (e instanceof TypeError) return "unreachable"; // fetch failed: refused, not found, TLS
    e = (e as { cause?: unknown }).cause;
  }
  return "other";
}

function statusOf(error: unknown): number | undefined {
  const e = error as { status?: unknown; statusCode?: unknown; data?: { status?: unknown } } | null | undefined;
  for (const candidate of [e?.data?.status, e?.status, e?.statusCode]) if (typeof candidate === "number") return candidate;
  return undefined;
}

/**
 * Which rule an entry breaks, so a host can say it in its own words (sdk/51 F05): the plain-http rules and the form of the label,
 * the address and the headers. A rule with no code here is a limit the host need not word. .NET: `McpProblem`.
 */
export type McpConfigProblem =
  | "labelMissing" | "labelInvalid" | "addressMissing" | "addressInvalid" | "nameInvalid" | "valueInvalid" | "tooManyHeaders"
  | "plainHttpWithHeaders" | "plainHttpNotLocal"
  | "importEmpty" | "importTooLarge" | "importNotJson" | "importNoList";

/** A server's address, label or headers break a rule (`checkServer`), or a pasted configuration is not usable. */
export class McpConfigError extends McpError {
  /** The plain-http rule it breaks, when it is one of those. */
  readonly problem: McpConfigProblem | undefined;

  constructor(message: string, problem?: McpConfigProblem) {
    super(message);
    this.problem = problem;
  }
}

/** The agent's policy or the machine policy does not allow a server. `reason` is the policy's own words. */
export class McpPolicyError extends McpError {
  readonly label: string;

  constructor(label: string, reason: string) {
    super(`The MCP server '${label}' is not allowed: ${reason}`);
    this.label = label;
  }
}

/** The person's servers could not be kept or read (no key to seal the headers, no store, a name that is taken). */
export class McpStoreError extends McpError {}
