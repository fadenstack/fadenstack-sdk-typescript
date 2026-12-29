import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import type { AgentChatViewModel } from "@fadenstack/ui";
import { focusCurrentItem, menuKey } from "@fadenstack/ui-web";

import { useDismiss, useKeepInside, useViewModel } from "./hooks.js";
import { Icon } from "./icons.js";

/**
 * The messages written while a turn runs (steering), in the order they go out, each with when it goes and a remove button. The
 * list is there while the turn runs, so a screen reader hears what is added to it.
 */
export function PendingList({ chat }: { chat: AgentChatViewModel }): ReactElement {
  useViewModel(chat);
  const strings = chat.strings;
  return (
    <ul className="fdn-pending" role="list" aria-label={strings.pendingMessages} aria-live="polite" aria-relevant="additions">
      {chat.pending.map((p) => (
        <li key={p.key} className="fdn-pending-message">
          <span className="fdn-pending-body">
            <span id={`fdn-pending-${p.key}`} className="fdn-pending-title" dir="auto" title={p.text}>{p.text}</span>
            <span className="fdn-pending-hint">{p.hint}</span>
          </span>
          <button type="button" className="fdn-icon-button fdn-small" aria-label={strings.removePending} title={strings.removePending}
            aria-describedby={`fdn-pending-${p.key}`}
            onClick={() => {
              chat.removePending(p);
              chat.requestComposerFocus(); // the button goes with its message
            }}>
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Beside "Send after this step": the other ways to send while a turn runs, when the answer is finished or at once after a stop.
 * Enter or Space opens the menu, the arrows move, Enter or Space picks, Escape closes and the focus returns to the button.
 */
export function SendChoices({ chat }: { chat: AgentChatViewModel }): ReactElement {
  useViewModel(chat);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, anchor);
  useKeepInside(open, menu);
  useEffect(() => {
    if (open && menu.current) focusCurrentItem(menu.current);
  }, [open]);
  const s = chat.strings;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (menu.current && menuKey(menu.current, e) === "close") {
      close();
      button.current?.focus();
    }
  };
  const item = (label: string, send: () => boolean) => (
    <button type="button" role="menuitem" className="fdn-menu-item" disabled={!chat.canSteer}
      onClick={() => {
        close();
        send();
        chat.requestComposerFocus(); // the composer is empty again: the button that opened this is off
      }}>
      <span className="fdn-menu-label">{label}</span>
    </button>
  );
  return (
    <div className="fdn-menu-anchor" ref={anchor}>
      <button ref={button} type="button" className="fdn-icon-button fdn-send-more" aria-haspopup="menu" aria-expanded={open}
        aria-label={s.sendChoices} title={s.sendChoices} disabled={!chat.canSteer} onClick={() => setOpen(!open)}>
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div className="fdn-menu" role="menu" aria-label={s.sendChoices} ref={menu} onKeyDown={onKeyDown}>
          {item(s.sendWhenFinished, () => chat.queue())}
          {item(s.stopAndSend, () => chat.stopAndSend())}
        </div>
      )}
    </div>
  );
}
