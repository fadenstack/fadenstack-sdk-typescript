import type { ReactElement } from "react";

import type { UiStrings } from "@fadenstack/ui";

import { Icon } from "./icons.js";

/**
 * Closes a refusal or a note after a copy or download. Such a sentence has no time limit (WCAG 2.2.1): it stays until the person closes it
 * or acts again. The skin then puts the focus back on the button that made it. The Vue skin's `CloseNote.vue` draws the same markup.
 */
export function CloseNote({ strings, onClose }: { strings: UiStrings; onClose: () => void }): ReactElement {
  return (
    <button type="button" className="fdn-icon-button fdn-small fdn-note-close" aria-label={strings.close} title={strings.close} onClick={onClose}>
      <Icon name="close" size={14} />
    </button>
  );
}
