import { useEffect, useId, useLayoutEffect, useRef, type ClipboardEvent, type DragEvent, type ReactElement, type ReactNode } from "react";

import type { AgentChatViewModel, AttachmentViewModel, SkillPickerViewModel, UiStrings } from "@fadenstack/ui";
import { composerKey, fitToContent, focusAtEnd, picturesIn, readPicture } from "@fadenstack/ui-web";

import { ModeMenu } from "./Header.js";
import { useViewModel } from "./hooks.js";
import { Icon } from "./icons.js";
import { ReasoningMenu } from "./ReasoningMenu.js";
import { PendingList, SendChoices } from "./Steering.js";

/**
 * The message box: context chips, the text, and the bottom row: the host's controls, the tool mode, the thinking pill, send or stop. Enter sends, Shift+Enter is a new line, Esc stops. `$`
 * opens the skills to pick for the message; a pasted or dropped picture goes with it, for a model that sees pictures. While a turn
 * runs, Enter sends the message after its current step (steering): "Send after this step" and its menu are beside Stop, and the
 * messages waiting to go are above the text.
 */
export function Composer({ chat, accessory, placeholder }: {
  chat: AgentChatViewModel;
  /** The host's controls under the text (attach the page, the selection). */
  accessory?: ReactNode;
  placeholder?: string | undefined;
}): ReactElement {
  useViewModel(chat);
  const picker = chat.skillPicker;
  useViewModel(picker);
  const strings = chat.strings;
  const box = useRef<HTMLTextAreaElement>(null);
  // The AI notice is the field's description, so a screen reader says it when the field gets focus: at the first interaction
  // (AI Act Art. 50(5)). Before, Narrator read it only six or seven items after the field. The notice under the field stays.
  const noticeId = useId();
  const notice = strings.aiNotice;

  useEffect(() => chat.onComposerFocus(() => {
    if (box.current) focusAtEnd(box.current);
  }), [chat]);

  // Grows with its text, up to a third of the panel.
  useLayoutEffect(() => {
    if (box.current) fitToContent(box.current);
  }, [chat.input]);

  const send = () => {
    void chat.submit();
  };

  const addPictures = (files: readonly File[], pasted: boolean) => {
    for (const file of files) {
      void readPicture(file).then(
        (picture) => chat.attachPicture({ dataUrl: picture.dataUrl, ...(pasted ? {} : { title: file.name }) }),
        () => chat.pictureNotRead(file.name),
      );
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const pictures = picturesIn(e.clipboardData);
    if (pictures.length === 0) return; // text pastes as text
    e.preventDefault();
    addPictures(pictures, true);
  };
  const onDrop = (e: DragEvent) => {
    const pictures = picturesIn(e.dataTransfer);
    if (pictures.length === 0) return; // other files are the host's
    e.preventDefault();
    e.stopPropagation();
    addPictures(pictures, false);
  };

  const listId = `${picker.key}-list`;
  const open = picker.isOpen && chat.canPick;

  return (
    <div className="fdn-composer" onDrop={onDrop}>
      {open && <SkillPicker picker={picker} strings={strings} listId={listId} />}
      {(chat.attachments.length > 0 || chat.pickedSkills.length > 0) && (
        <div className="fdn-chips">
          {chat.pickedSkills.map((s) => (
            <span key={s.slug} className="fdn-chip fdn-chip-skill" title={s.description || undefined}>
              <Icon name="sparkle" size={12} />
              <span className="fdn-chip-title" dir="auto">{s.name}</span>
              <span className="fdn-chip-sub">{strings.skill}</span>
              <button type="button" className="fdn-chip-remove" aria-label={`${strings.removeAttachment} ${s.name}`}
                onClick={() => chat.removeSkill(s.slug)}>
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
          {chat.attachments.map((a) => <AttachmentChipView key={a.key} attachment={a} chat={chat} strings={strings} />)}
        </div>
      )}
      {(chat.isBusy || chat.hasPending) && <PendingList chat={chat} />}
      <textarea
        ref={box}
        rows={1}
        dir="auto"
        disabled={chat.isAgentOff}
        value={chat.input}
        placeholder={placeholder ?? strings.composerPlaceholder}
        aria-label={placeholder ?? strings.composerPlaceholder}
        aria-describedby={notice ? noticeId : undefined}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && picker.entries.length > 0 ? `${picker.key}-${picker.activeIndex}` : undefined}
        onChange={(e) => chat.setInput(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          const action = composerKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing }, chat.isBusy, open);
          if (!action) return;
          e.preventDefault();
          if (action === "send") send();
          else if (action === "stop") chat.stop();
          else if (action === "next") picker.move(1);
          else if (action === "previous") picker.move(-1);
          else if (action === "pick") picker.pick();
          else picker.close();
        }}
      />
      {notice && <span id={noticeId} hidden>{notice}</span>}
      <div className="fdn-composer-bar">
        <div className="fdn-composer-accessory">{accessory}</div>
        <ModeMenu chat={chat} />
        <div className="fdn-composer-end">
        {chat.offersReasoning && <ReasoningMenu chat={chat} />}
        {chat.isBusy ? (
          <>
            <div className="fdn-send-group">
              <button type="button" className="fdn-icon-button fdn-steer" aria-label={strings.sendAfterStep} title={strings.sendAfterStepTip}
                disabled={!chat.canSteer}
                onClick={() => {
                  chat.steer();
                  chat.requestComposerFocus(); // the composer is empty again: this button is off
                }}>
                <Icon name="send" />
              </button>
              <SendChoices chat={chat} />
            </div>
            <button type="button" className="fdn-send fdn-stop" aria-label={strings.stop} title={`${strings.stop} (Esc)`} onClick={() => chat.stop()}>
              <Icon name="stop" />
            </button>
          </>
        ) : (
          <button type="button" className="fdn-send" aria-label={strings.send} title={strings.send} disabled={!chat.canSend} onClick={send}>
            <Icon name="send" />
          </button>
        )}
        {chat.isStarting && <span className="fdn-composer-starting" role="status">{strings.toolsStateStarting}</span>}
        </div>
      </div>
    </div>
  );
}

/**
 * The skills to pick from, above the composer, narrowed by what follows the `$`. With a prompt store the user's own
 * prompts come first, in a section of their own; the headings between the sections are presentational.
 */
function SkillPicker({ picker, strings, listId }: { picker: SkillPickerViewModel; strings: UiStrings; listId: string }): ReactElement {
  const options = picker.options;
  const prompts = picker.promptOptions;
  const sections = picker.hasPromptStore;
  const active = picker.activeIndex;
  const skillOption = (s: (typeof options)[number], i: number) => (
    <div key={s.slug} id={`${picker.key}-${i}`} role="option" aria-selected={i === active} className="fdn-menu-item fdn-skill-option"
      // Picked on press, before the text box loses the focus (and the caret its place).
      onMouseDown={(e) => {
        e.preventDefault();
        picker.pick(s);
      }}>
      <span className="fdn-menu-check"><Icon name="sparkle" size={14} /></span>
      <span>
        <span className="fdn-menu-label" dir="auto">{s.name}</span>
        {s.description && <span className="fdn-menu-description" dir="auto">{s.description}</span>}
      </span>
    </div>
  );
  const skillNotes = picker.hasSkillSection && (picker.isLoading ? (
    <div className="fdn-menu-note" role="status">{strings.skillsLoading}</div>
  ) : picker.failed ? (
    <div className="fdn-menu-note" role="alert">{strings.skillsFailed}</div>
  ) : options.length === 0 ? (
    <div className="fdn-menu-note" role="status">{picker.hasSkills ? strings.noSkillMatches(picker.query) : strings.noSkills}</div>
  ) : null);
  if (!sections) {
    return (
      <div className="fdn-menu fdn-skill-picker">
        <span className="fdn-menu-heading" id={`${picker.key}-label`}>{strings.skills}</span>
        {skillNotes}
        <div className="fdn-skill-list" role="listbox" id={listId} aria-labelledby={`${picker.key}-label`}>
          {options.map((s, i) => skillOption(s, i))}
        </div>
        {options.length > 0 && <div className="fdn-menu-note fdn-skill-hint">{strings.skillPickerHint}</div>}
      </div>
    );
  }
  return (
    <div className="fdn-menu fdn-skill-picker">
      <div className="fdn-skill-list" role="listbox" id={listId}
        aria-label={picker.hasSkillSection ? strings.promptsAndSkills : strings.myPrompts}>
        <div className="fdn-menu-heading" role="presentation">{strings.myPrompts}</div>
        {prompts.length === 0 && (
          <div className="fdn-menu-note" role="presentation">{picker.hasPrompts ? strings.noPromptMatches(picker.query) : strings.noPrompts}</div>
        )}
        {prompts.map((p, i) => (
          <div key={p.id} id={`${picker.key}-${i}`} role="option" aria-selected={i === active} className="fdn-menu-item fdn-skill-option fdn-prompt-option"
            onMouseDown={(e) => {
              e.preventDefault();
              picker.pickPrompt(p);
            }}>
            <span className="fdn-menu-check"><Icon name="page" size={14} /></span>
            <span>
              <span className="fdn-menu-label" dir="auto">{p.title}</span>
              {p.text !== p.title && <span className="fdn-menu-description" dir="auto">{p.text}</span>}
            </span>
            <button type="button" className="fdn-icon-button fdn-small fdn-prompt-delete" tabIndex={-1} title={strings.deletePrompt}
              aria-label={`${strings.deletePrompt}: ${p.title}`}
              // Not a pick, and the text box keeps its focus.
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                void picker.removePrompt(p.id);
              }}>
              <Icon name="trash" size={14} />
            </button>
          </div>
        ))}
        {picker.hasSkillSection && (
          <>
            <div className="fdn-menu-heading" role="presentation">{strings.organisationSkills}</div>
            {skillNotes && <div role="presentation">{skillNotes}</div>}
            {options.map((s, i) => skillOption(s, prompts.length + i))}
          </>
        )}
      </div>
      {picker.entries.length > 0 && <div className="fdn-menu-note fdn-skill-hint">{strings.promptPickerHint}</div>}
    </div>
  );
}

function ChipMark({ attachment }: { attachment: AttachmentViewModel }): ReactElement {
  return attachment.image ? <img className="fdn-chip-image" src={attachment.image} alt="" /> : <Icon name="page" size={12} />;
}

/**
 * A chip in the composer. The text is plain content; the buttons after it act: an explicit chip has x (remove); an implicit chip has
 * x (leave out of the next message) or + (include it again), and, when the host offers it, + to keep it as a chip of its own.
 * The x or + says what it does, so it has no pressed state: a label that changed with aria-pressed would be read twice.
 */
function AttachmentChipView({ attachment, chat, strings }: { attachment: AttachmentViewModel; chat: AgentChatViewModel; strings: UiStrings }): ReactElement {
  useViewModel(attachment);
  const included = attachment.included;
  const includeLabel = included ? strings.excludeAttachment : strings.includeAttachment;
  return (
    <span className={`fdn-chip${attachment.implicit && !included ? " fdn-chip-off" : ""}`}>
      <ChipMark attachment={attachment} />
      <span className="fdn-chip-title" dir="auto">{attachment.title}</span>
      {attachment.subtitle && <span className="fdn-chip-sub">{attachment.subtitle}</span>}
      {attachment.implicit ? (
        <>
          {included && attachment.pinnable && !chat.isPinned(attachment) && (
            <button type="button" className="fdn-chip-action fdn-chip-pin" aria-label={`${strings.pinAttachment} ${attachment.title}`}
              title={strings.pinAttachment} disabled={attachment.pinning} onClick={() => void chat.pinAttachment(attachment)}>
              <Icon name="plus" size={12} />
            </button>
          )}
          <button type="button" className="fdn-chip-action fdn-chip-include"
            aria-label={`${includeLabel} ${attachment.title}`} title={includeLabel} onClick={() => attachment.toggle()}>
            <Icon name={included ? "close" : "plus"} size={12} />
          </button>
        </>
      ) : (
        <button type="button" className="fdn-chip-remove" aria-label={`${strings.removeAttachment} ${attachment.title}`}
          onClick={() => chat.removeAttachment(attachment)}>
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  );
}
