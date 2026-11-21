import type { ChatMessage, ChatOptions, ChatStreamer, ChatUpdate, FadenstackLogger } from "@fadenstack/client";
import { writeLog } from "@fadenstack/client";

import { withoutReadBack } from "./contextBuilder.js";
import { AgentLog } from "./log.js";
import { READ_RESULT_NAME } from "./readResult.js";

/**
 * What one request of a session's turn carried to the transport (`watchReadBack`): whether the SDK offered `read_result`, and whether it
 * was still in the tools when the request left the last stage. `reached` stays undefined while no request reached the guard.
 * .NET: `ReadBackProbe`.
 */
export interface ReadBackProbe {
  readonly offered: boolean;
  reached?: boolean;
}

/** The key the probe rides under in a request's options: a symbol, so a stage's spread keeps it and the wire never carries it. */
const READ_BACK_PROBE: unique symbol = Symbol("fadenstack.readBackProbe");

type Probed = ChatOptions & { [READ_BACK_PROBE]?: ReadBackProbe };

/**
 * Watches the request made with `options` (the session's turn sets it before each model call). A stage that sends with options of its
 * own leaves the probe unset, and the session then keeps the texts without `read_result`. .NET: `ReadBackGuardChatClient.Watch`, which
 * uses the call's flow, as a browser has no such thing.
 */
export function watchReadBack(options: ChatOptions, offered: boolean): ReadBackProbe {
  const probe: ReadBackProbe = { offered };
  (options as Probed)[READ_BACK_PROBE] = probe;
  return probe;
}

/**
 * The innermost chat stage (sdk 0.3.1-rc.4, compaction part B; found by the Nextcloud kit): it sees the request after every host stage.
 * It tells the session's turn whether `read_result` reached the transport (`watchReadBack`), and the session shortens earlier results to
 * previews and points to `read_result` only once its own request carried the tool there (the Nextcloud kit, 21 Nov: with the tool taken
 * out by a stage, a preview made a 14B model answer one file's question from another's). When a host stage takes the tool out after
 * that, the history's read-back texts are turned into the texts without it (call the tool that gave the result again), and a warning
 * says so once. The SDK never puts the tool back: a host that narrows its tools decides what the model may call.
 * .NET: `ReadBackGuardChatClient`.
 */
export class ReadBackGuardChatStreamer implements ChatStreamer {
  #warned = false;

  constructor(private readonly inner: ChatStreamer, private readonly logger: FadenstackLogger | undefined) {}

  stream(messages: readonly ChatMessage[], options?: ChatOptions): AsyncIterable<ChatUpdate> {
    return this.inner.stream(this.#guard(messages, options), options);
  }

  #guard(messages: readonly ChatMessage[], options: ChatOptions | undefined): readonly ChatMessage[] {
    const present = options?.tools?.some((t) => t.name === READ_RESULT_NAME) === true;
    const probe = (options as Probed | undefined)?.[READ_BACK_PROBE];
    if (probe) {
      // Any request of the turn's call that carried it (a stage may send a side request of its own besides).
      probe.reached = probe.reached === true || present;
      if (probe.offered && !present && options?.tools !== undefined) this.#warn();
    }
    if (present) return messages;
    const shown = withoutReadBack(messages);
    if (shown.changed) this.#warn();
    return shown.messages;
  }

  #warn(): void {
    if (this.#warned) return;
    this.#warned = true;
    writeLog(this.logger, AgentLog.readBackRemovedByStage, {});
  }
}
