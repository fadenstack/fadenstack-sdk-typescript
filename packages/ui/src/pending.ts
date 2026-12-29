import type { SkillOption } from "@fadenstack/client";

import { AttachmentViewModel, type AttachmentOptions } from "./attachments.js";
import type { UiStrings } from "./strings.js";

/**
 * How a message the person sends while a turn runs goes out (steering, sdk 0.3.7, after VS Code Copilot): `steer` after the
 * turn's current step (the turn ends there, `ChatSession.requestYield`), `queue` when the turn has ended by itself.
 */
export type PendingKind = "steer" | "queue";

/** @internal What a waiting message took from the composer when it was sent. */
export interface PendingTake {
  /** The composer's attachments it took (not the implicit ones): back into the composer if it does not go. */
  attachments: readonly AttachmentViewModel[];
  /** The implicit chips that were on, read when it was sent. */
  context: readonly AttachmentViewModel[];
  skills: readonly SkillOption[];
  /** The chat it was written in: it never goes to another one. */
  chat: number;
}

/**
 * A message the person sent while the chat was busy, waiting to go out (`AgentChatViewModel.pending`). It takes what the composer
 * held when it was sent: its attachments and picked skills, and the current context (an implicit chip) as read then. What is
 * attached later stays in the composer for the next message. .NET: `PendingMessageViewModel`.
 */
export class PendingMessageViewModel {
  readonly key = `p${++counter}`;
  /** The message as the person wrote it. */
  readonly text: string;
  readonly kind: PendingKind;
  readonly #strings: () => UiStrings;
  /** @internal */
  readonly took: PendingTake;

  /** @internal The chat makes them. */
  constructor(text: string, kind: PendingKind, strings: () => UiStrings, took: PendingTake) {
    this.text = text;
    this.kind = kind;
    this.#strings = strings;
    this.took = took;
  }

  /** When it goes out: after the current step, or when the answer is finished. */
  get hint(): string {
    return this.kind === "steer" ? this.#strings().pendingAfterStep : this.#strings().pendingWhenFinished;
  }
}

let counter = 0;

/** @internal An implicit chip read now, for a waiting message: its content is what the person saw when they sent it. */
export function readNow(chip: AttachmentViewModel): AttachmentViewModel {
  const reading = new AbortController();
  const read = (async () => chip.resolve(reading.signal))();
  read.catch(() => undefined); // a failed read is said when the message goes
  const options: AttachmentOptions = {
    title: chip.title,
    // The message's own stop ends the read too.
    resolve: (signal) => new Promise((resolve, reject) => {
      const stop = () => {
        reading.abort(signal.reason);
        reject(signal.reason);
      };
      if (signal.aborted) {
        stop();
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
      void read.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    }),
  };
  if (chip.subtitle !== undefined) options.subtitle = chip.subtitle;
  if (chip.image !== undefined) options.image = chip.image;
  return new AttachmentViewModel(options);
}
