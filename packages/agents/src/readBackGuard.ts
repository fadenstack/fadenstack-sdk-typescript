import type { ChatMessage, ChatOptions, ChatStreamer, ChatUpdate, FadenstackLogger } from "@fadenstack/client";
import { writeLog } from "@fadenstack/client";

import { withoutReadBack } from "./contextBuilder.js";
import { AgentLog } from "./log.js";
import { READ_RESULT_NAME } from "./readResult.js";

/**
 * The innermost chat stage (sdk 0.3.1-rc.4, compaction part B; found by the Nextcloud kit): it sees the request after every host stage.
 * When a host stage narrowed the tools so that `read_result` is gone (a scope policy that keeps only the app's own tools), the history's
 * read-back texts would point the model to a tool it does not have. They are turned into the texts without it (call the tool that gave
 * the result again), and a warning says so once. The SDK never puts the tool back: a host that narrows its tools decides what the model
 * may call. .NET: `ReadBackGuardChatClient`.
 */
export class ReadBackGuardChatStreamer implements ChatStreamer {
  #warned = false;

  constructor(private readonly inner: ChatStreamer, private readonly logger: FadenstackLogger | undefined) {}

  stream(messages: readonly ChatMessage[], options?: ChatOptions): AsyncIterable<ChatUpdate> {
    return this.inner.stream(this.#guard(messages, options), options);
  }

  #guard(messages: readonly ChatMessage[], options: ChatOptions | undefined): readonly ChatMessage[] {
    if (options?.tools?.some((t) => t.name === READ_RESULT_NAME)) return messages;
    const shown = withoutReadBack(messages);
    if (shown.changed && !this.#warned) {
      this.#warned = true;
      writeLog(this.logger, AgentLog.readBackRemovedByStage, {});
    }
    return shown.messages;
  }
}
