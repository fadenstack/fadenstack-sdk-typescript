import { useCallback, useRef, type ReactElement, type ReactNode } from "react";

import type { AgentChatViewModel } from "@fadenstack/ui";

import { AboutPanel } from "./About.js";
import { ApprovalsSection } from "./Grants.js";
import { useDismiss, useKeepInside, useViewModel } from "./hooks.js";
import { Icon } from "./icons.js";
import { ReportProblemSheet } from "./ReportProblem.js";
import { ToolsPanel } from "./Tools.js";

/**
 * The panel's top bar: the agent's title, the host's small badge right after it (`titleExtra`, e.g. an icon-only chip), the
 * history, a new chat, the host's own buttons, and the settings (the language, the host's own items: `settingsExtra`, and
 * About). The tool mode and the thinking pill are in the composer's bottom row.
 */
export function ChatHeader({ chat, extra, titleExtra, settingsExtra }: {
  chat: AgentChatViewModel;
  extra?: ReactNode;
  titleExtra?: ReactNode;
  settingsExtra?: ReactNode;
}): ReactElement {
  useViewModel(chat);
  const s = chat.strings;
  return (
    <header className="fdn-header">
      <div className="fdn-header-heading">
        <div className="fdn-header-title" title={chat.title} dir="auto">{chat.title}</div>
        {titleExtra}
      </div>
      <HistoryMenu chat={chat} />
      <button type="button" className="fdn-icon-button" title={s.newChat} aria-label={s.newChat} disabled={!chat.isReady || chat.isBusy}
        onClick={() => chat.newChat()}>
        <Icon name="plus" />
      </button>
      {extra}
      <SettingsMenu chat={chat} extra={settingsExtra} />
    </header>
  );
}

/** The tool-mode picker, in the composer's bottom row after the host's own buttons; its menu opens upwards. */
export function ModeMenu({ chat }: { chat: AgentChatViewModel }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => chat.setModeMenuOpen(false), [chat]);
  useDismiss(chat.isModeMenuOpen, close, ref);
  const menu = useRef<HTMLDivElement>(null);
  useKeepInside(chat.isModeMenuOpen, menu);
  const current = chat.toolModes.find((o) => o.mode === chat.toolMode);
  return (
    <div className="fdn-menu-anchor" ref={ref}>
      <button type="button" className="fdn-mode-button" aria-haspopup="menu" aria-expanded={chat.isModeMenuOpen} data-mode={chat.toolMode}
        aria-label={`${chat.strings.toolMode}: ${current?.label ?? ""}`}
        title={`${chat.strings.toolMode}: ${chat.toolModeHint}`} disabled={!chat.isReady}
        onClick={() => chat.setModeMenuOpen(!chat.isModeMenuOpen)}>
        <Icon name="tool" size={14} />
        <span>{current?.label}</span>
        <Icon name="chevron" size={14} />
      </button>
      {chat.isModeMenuOpen && (
        <div className="fdn-menu" role="menu" aria-label={chat.strings.toolMode} ref={menu}>
          {chat.toolModes.map((o) => (
            <button key={o.mode} type="button" role="menuitemradio" aria-checked={o.mode === chat.toolMode} disabled={!o.available}
              className="fdn-menu-item" onClick={() => chat.selectToolMode(o.mode)}>
              <span className="fdn-menu-check">{o.mode === chat.toolMode && <Icon name="check" size={14} />}</span>
              <span>
                <span className="fdn-menu-label">{o.label}</span>
                <span className="fdn-menu-description">{o.description}</span>
              </span>
            </button>
          ))}
          {chat.toolModeHint !== chat.toolModeDescription && (
            <div className="fdn-menu-note">{chat.toolModeHint}</div>
          )}
          <button type="button" role="menuitem" className="fdn-menu-item" onClick={() => void chat.resetApprovals()}>
            <span className="fdn-menu-check" />
            <span className="fdn-menu-label">{chat.strings.resetApprovals}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The settings: the language to pick (or the one the organisation fixed), the host's own items, and last About,
 * which opens below the same gear.
 */
function SettingsMenu({ chat, extra }: { chat: AgentChatViewModel; extra?: ReactNode }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => chat.setSettingsOpen(false), [chat]);
  const dismissAbout = useCallback(() => chat.setAboutOpen(false), [chat]);
  const dismissTools = useCallback(() => chat.setToolsOpen(false), [chat]);
  const closeTools = useCallback((returnFocus: boolean) => {
    chat.setToolsOpen(false);
    if (returnFocus) gear.current?.focus();
  }, [chat]);
  const closeAbout = useCallback((returnFocus: boolean) => {
    chat.setAboutOpen(false);
    if (returnFocus) gear.current?.focus();
  }, [chat]);
  const dismissReport = useCallback(() => chat.closeReportProblem(), [chat]);
  const closeReport = useCallback((returnFocus: boolean) => {
    chat.closeReportProblem();
    if (returnFocus) gear.current?.focus();
  }, [chat]);
  useDismiss(chat.isSettingsOpen, close, ref);
  const menu = useRef<HTMLDivElement>(null);
  useKeepInside(chat.isSettingsOpen, menu);
  useDismiss(chat.isAboutOpen, dismissAbout, ref);
  useDismiss(chat.isToolsOpen, dismissTools, ref);
  useDismiss(chat.isReportProblemOpen, dismissReport, ref);
  const s = chat.strings;
  const languages = chat.canChangeLanguage || chat.isLanguageLocked;
  return (
    <div className="fdn-menu-anchor" ref={ref}>
      <button ref={gear} type="button" className={chat.isAboutOpen || chat.isToolsOpen || chat.isReportProblemOpen ? "fdn-icon-button fdn-open" : "fdn-icon-button"} title={s.settings}
        aria-label={s.settings} aria-haspopup="menu" aria-expanded={chat.isSettingsOpen} onClick={() => chat.setSettingsOpen(!chat.isSettingsOpen)}>
        <Icon name="settings" />
      </button>
      {chat.isSettingsOpen && (
        <div className="fdn-menu fdn-settings" role="menu" aria-label={s.settings} ref={menu}>
          {languages && (
            <div role="group" aria-label={s.languageMenu}>
              <div className="fdn-menu-heading">{s.languageMenu}</div>
              {chat.languageOptions.map((o) => (
                <button key={o.id} type="button" role="menuitemradio" aria-checked={o.selected} disabled={!chat.canChangeLanguage}
                  className="fdn-menu-item" lang={o.lang} onClick={() => void chat.setLanguage(o.id)}>
                  <span className="fdn-menu-check">{o.selected && <Icon name="check" size={14} />}</span>
                  <span className="fdn-menu-label">{o.label}</span>
                </button>
              ))}
              {chat.isLanguageLocked && <div className="fdn-menu-note">{s.languageLocked}</div>}
            </div>
          )}
          <div role="group" aria-label={s.settingsUnmarked} className={languages ? "fdn-menu-extra" : undefined}>
            <button type="button" role="menuitemcheckbox" aria-checked={chat.showUnmarkedNotice} className="fdn-menu-item"
              onClick={() => void chat.setShowUnmarkedNotice(!chat.showUnmarkedNotice)}>
              <span className="fdn-menu-check">{chat.showUnmarkedNotice && <Icon name="check" size={14} />}</span>
              <span className="fdn-menu-label">{s.settingsUnmarked}</span>
            </button>
          </div>
          <ApprovalsSection grants={chat.grants} />
          {extra && <div className={languages ? "fdn-menu-extra" : undefined}>{extra}</div>}
          <div className={languages || extra ? "fdn-menu-extra" : undefined}>
            <button type="button" role="menuitem" aria-haspopup="dialog" className="fdn-menu-item" onClick={() => chat.pickTools()}>
              <span className="fdn-menu-check" />
              <span className="fdn-menu-label">{s.tools}</span>
            </button>
            <button type="button" role="menuitem" className="fdn-menu-item" disabled={!chat.canExport} onClick={() => void chat.saveChatMarkdown()}>
              <span className="fdn-menu-check" />
              <span className="fdn-menu-label">{s.exportChat}</span>
            </button>
            <button type="button" role="menuitem" aria-haspopup="dialog" className="fdn-menu-item" onClick={() => chat.setAboutOpen(true)}>
              <span className="fdn-menu-check" />
              <span className="fdn-menu-label">{s.about}</span>
            </button>
          </div>
        </div>
      )}
      {chat.isAboutOpen && <AboutPanel chat={chat} onClose={closeAbout} />}
      {chat.isToolsOpen && <ToolsPanel chat={chat} onClose={closeTools} />}
      {chat.isReportProblemOpen && <ReportProblemSheet chat={chat} onClose={closeReport} />}
    </div>
  );
}

function HistoryMenu({ chat }: { chat: AgentChatViewModel }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => chat.setHistoryOpen(false), [chat]);
  useDismiss(chat.isHistoryOpen, close, ref);
  const menu = useRef<HTMLDivElement>(null);
  useKeepInside(chat.isHistoryOpen, menu);
  const s = chat.strings;
  return (
    <div className="fdn-menu-anchor" ref={ref}>
      <button type="button" className="fdn-icon-button" title={s.history} aria-label={s.history} aria-haspopup="menu"
        aria-expanded={chat.isHistoryOpen} disabled={!chat.isReady} onClick={() => void chat.toggleHistory()}>
        <Icon name="history" />
      </button>
      {chat.isHistoryOpen && (
        <div className="fdn-menu fdn-history" role="menu" aria-label={s.history} ref={menu}>
          {chat.sessions.length === 0 && <div className="fdn-menu-note">{s.noHistory}</div>}
          {chat.sessions.map((session) => (
            <div key={session.id} className={`fdn-history-item${session.isCurrent ? " fdn-current" : ""}`}>
              <button type="button" role="menuitem" className="fdn-history-open" disabled={chat.isBusy}
                onClick={() => void chat.openSession(session.id)}>
                <span className="fdn-history-title" dir="auto">{session.title}</span>
                <span className="fdn-history-when">{session.whenText}</span>
                {session.bypassText && <span className="fdn-history-bypass">{session.bypassText}</span>}
              </button>
              <button type="button" className="fdn-icon-button fdn-small" title={s.deleteSession} aria-label={`${s.deleteSession}: ${session.title}`}
                disabled={chat.isBusy && session.isCurrent} onClick={() => void chat.deleteSession(session.id)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
