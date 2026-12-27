import { isPicture, type MessageAttachment } from "@fadenstack/agents";

import { Observable } from "./observable.js";

export interface AttachmentOptions {
  title: string;
  /** A second line on the chip: its kind or where it is from. */
  subtitle?: string;
  /** Reads the content when the message is sent (so "the selection" is what is selected then). */
  resolve: (signal: AbortSignal) => Promise<MessageAttachment | undefined>;
  /**
   * Offered by the host (the current page, the selection): it stays between messages until the host replaces
   * it, and the user can switch it off.
   */
  implicit?: boolean;
  /** For an implicit chip: whether it starts switched on. Default on. */
  included?: boolean;
  /** A picture's `data:` URL: the chip shows it small. */
  image?: string;
  /**
   * A stable key of the item the chip stands for (a message id, a document's URL and range). Used only to keep one kept
   * chip per item: `chat.pinAttachment` adds nothing when a chip with the same non-empty `id` is already kept, and the
   * live chip is not sent a second time beside its kept copy. An empty `id` counts as none. When the host moves the chip to
   * another item, `update(title, subtitle, id)` gives the new item's key.
   */
  id?: string;
  /**
   * For an implicit chip: offer "Keep attached". Keeping reads the content now and adds it as a chip of its own, which
   * stays when the host moves the live chip to another item, so several items can be collected. Default off.
   */
  pinnable?: boolean;
}

/** What a chip made from known content shows in place of what the content says (a kept chip keeps the live chip's face). */
export type AttachmentFace = Pick<AttachmentOptions, "title" | "subtitle" | "image" | "id">;

/**
 * Context waiting in the composer to go with the next message: a chip the user can remove. An implicit chip
 * (as Copilot offers the current file) stays between messages and can be switched off.
 */
export class AttachmentViewModel extends Observable {
  readonly key = `a${++counter}`;
  readonly implicit: boolean;
  /** A picture's `data:` URL, shown small on the chip. */
  readonly image: string | undefined;
  /** The host offers "Keep attached" on this chip (`chat.pinAttachment`). Only an implicit chip can be kept. */
  readonly pinnable: boolean;
  readonly #resolve: AttachmentOptions["resolve"];
  #title: string;
  #subtitle: string | undefined;
  #id: string | undefined;
  #included: boolean;
  #pinning = false;

  constructor(options: AttachmentOptions) {
    super();
    this.#title = options.title;
    this.#subtitle = options.subtitle;
    this.#resolve = options.resolve;
    this.implicit = options.implicit ?? false;
    this.#included = options.included ?? true;
    this.image = options.image;
    this.#id = options.id;
    this.pinnable = options.pinnable ?? false;
  }

  /**
   * An attachment whose content is already known. `face` gives the chip the title, subtitle, picture and id of another
   * chip (the kept copy of a live chip); without it the chip shows the content's own title and kind.
   */
  static fromContent(attachment: MessageAttachment, face?: AttachmentFace): AttachmentViewModel {
    const options: AttachmentOptions = { title: face?.title ?? attachment.title, resolve: () => Promise.resolve(attachment) };
    const subtitle = face ? face.subtitle : attachment.kind;
    if (subtitle) options.subtitle = subtitle;
    const image = face?.image ?? (isPicture(attachment) ? attachment.content : undefined);
    if (image) options.image = image;
    if (face?.id) options.id = face.id;
    return new AttachmentViewModel(options);
  }

  get title(): string {
    return this.#title;
  }

  get subtitle(): string | undefined {
    return this.#subtitle;
  }

  /** The key of the item the chip stands for (see `AttachmentOptions.id`), when the host gave one; `update` can change it. */
  get id(): string | undefined {
    return this.#id;
  }

  /** For an implicit chip: whether it goes with the next message. */
  get included(): boolean {
    return this.#included;
  }

  /** Whether it goes with the next message. */
  get sends(): boolean {
    return !this.implicit || this.#included;
  }

  /** True while `chat.pinAttachment` reads the content to keep it. */
  get pinning(): boolean {
    return this.#pinning;
  }

  /** @internal Set by `chat.pinAttachment` around its read. */
  setPinning(value: boolean): void {
    if (this.#pinning === value) return;
    this.#pinning = value;
    this.notify();
  }

  toggle(): void {
    if (!this.implicit) return;
    this.#included = !this.#included;
    this.notify();
  }

  /**
   * Changes what the chip says (the host's selection moved). The chip says it all anew: a `subtitle` or `id` left out is
   * cleared, so a chip moved to another item never keeps the key of the last one (that would hide "Keep attached" and keep
   * the live item from being sent beside a kept chip of the earlier item).
   */
  update(title: string, subtitle?: string, id?: string): void {
    this.#title = title;
    this.#subtitle = subtitle;
    this.#id = id;
    this.notify();
  }

  resolve(signal: AbortSignal): Promise<MessageAttachment | undefined> {
    return this.#resolve(signal);
  }
}

let counter = 0;

/** What a sent message had attached, as shown under it. */
export interface AttachmentChip {
  title: string;
  subtitle: string | undefined;
  /** A picture: its `data:` URL, shown small. */
  image?: string;
  /** A skill the user picked for the message (the chip shows its name). */
  skill?: boolean;
}
