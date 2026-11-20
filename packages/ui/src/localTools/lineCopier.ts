import type { Clipboard } from "../services.js";

/** How long "Copied" shows (as the .NET `LineCopier.CopiedMilliseconds`). */
export const COPIED_MILLISECONDS = 3000;

/**
 * A line a person copies out to send, such as a test's result on the add sheet or in a server's details: it goes on the clipboard and
 * "Copied" shows for a few seconds; a newer copy keeps its own time. .NET: `LineCopier` (`Fadenstack.UI.Tools`). The .NET one masks the
 * user's profile folder first; there is no such masking in the TypeScript packages, so the line is copied as it is.
 */
export class LineCopier {
  #copies = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Copies `text` and says `copied` through `status`; the status is empty again after `COPIED_MILLISECONDS` unless the line was copied
   * once more meanwhile. A clipboard that rejects copied nothing: no "Copied".
   */
  async copy(clipboard: Clipboard, text: string, copied: string, status: (text: string) => void): Promise<void> {
    const copy = ++this.#copies;
    try {
      await clipboard.setText(text);
    } catch {
      return;
    }
    // A new line (or a later copy) came while the clipboard took this one: "Copied" would be about the wrong line.
    if (copy !== this.#copies) return;
    status(copied);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (copy === this.#copies) status("");
    }, COPIED_MILLISECONDS);
  }

  /** A new line: "Copied" was about the old one. */
  forget(status: (text: string) => void): void {
    this.#copies++;
    clearTimeout(this.#timer);
    status("");
  }

  /** Stops the timer (the view model is gone). */
  dispose(): void {
    this.#copies++;
    clearTimeout(this.#timer);
  }
}
