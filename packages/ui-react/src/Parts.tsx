import { useCallback, useRef, type ReactElement } from "react";

import {
  ApprovalPart,
  BypassPart,
  CardPart,
  CitationsPart,
  DiffPart,
  GrantPart,
  MarkdownPart,
  NoticePart,
  ProgressPart,
  ReasoningPart,
  TablePart,
  ToolCallPart,
  type ResponsePart,
  type SourceRow,
  type UiStrings,
} from "@fadenstack/ui";
import { MAX_REASON_CHARS } from "@fadenstack/agents";
import { approvalIcon, diffMarker, noticeIcon, noticeRole, toolBadges, toolClassName, toolDangerBadge, toolDecisionClassName, toolLineName, toolStatusIcon } from "@fadenstack/ui-web";

import { BypassCardView, GrantCardView } from "./Grants.js";
import { useViewModel } from "./hooks.js";
import { Icon, Spinner } from "./icons.js";
import { Markdown } from "./Markdown.js";

/** Views for parts modules add; tried before the built-in ones, again whenever the part changes. Return null to pass. */
export type PartRenderer = (part: ResponsePart, strings: UiStrings) => ReactElement | null;

export function PartView({ part, strings, renderers }: { part: ResponsePart; strings: UiStrings; renderers?: readonly PartRenderer[] }): ReactElement | null {
  useViewModel(part);
  for (const render of renderers ?? []) {
    const view = render(part, strings);
    if (view) return view;
  }
  if (part instanceof MarkdownPart) return <MarkdownView part={part} strings={strings} />;
  if (part instanceof ToolCallPart) return <ToolCallView part={part} strings={strings} />;
  if (part instanceof ApprovalPart) return <ApprovalView part={part} strings={strings} />;
  if (part instanceof NoticePart) return <NoticeView part={part} />;
  if (part instanceof ReasoningPart) return <ReasoningView part={part} />;
  if (part instanceof CitationsPart) return <CitationsView part={part} />;
  if (part instanceof CardPart) return <CardView part={part} />;
  if (part instanceof TablePart) return <TableView part={part} />;
  if (part instanceof ProgressPart) return <ProgressView part={part} />;
  if (part instanceof DiffPart) return <DiffView part={part} />;
  if (part instanceof GrantPart) return <GrantCardView part={part} />;
  if (part instanceof BypassPart) return <BypassCardView part={part} />;
  return null;
}

export function MarkdownView({ part, strings }: { part: MarkdownPart; strings: UiStrings }): ReactElement {
  useViewModel(part);
  // Stable callbacks, so blocks that did not change are not rendered again while the answer streams.
  const copyCode = useCallback((code: string) => part.copyCode(code), [part]);
  const copyTable = useCallback((table: Parameters<MarkdownPart["copyTable"]>[0]) => part.copyTable(table), [part]);
  const downloadTable = useCallback((table: Parameters<MarkdownPart["downloadTableCsv"]>[0]) => part.downloadTableCsv(table), [part]);
  return <Markdown blocks={part.blocks} strings={strings} streaming={part.isStreaming} onCopyCode={copyCode} onCopyTable={copyTable} onDownloadTable={downloadTable} />;
}

export function ToolCallView({ part, strings }: { part: ToolCallPart; strings: UiStrings }): ReactElement {
  useViewModel(part);
  const status = toolStatusIcon(part);
  const danger = toolDangerBadge(part);
  return (
    <div className={toolClassName(part)}>
      <button type="button" className="fdn-tool-line" aria-expanded={part.isExpanded} disabled={!part.hasDetails}
        aria-label={toolLineName(part, strings)} onClick={() => part.toggle()}>
        <span className="fdn-tool-status">{status ? <Icon name={status} size={14} /> : <Spinner />}</span>
        <span className="fdn-tool-title">{part.title}</span>
        {part.hasDecision && <span className={toolDecisionClassName(part)}>{part.decision}</span>}
        {toolBadges(part, strings).map((badge) => <span key={badge.className} className={badge.className}>{badge.text}</span>)}
        <span className="fdn-tool-duration">{part.durationText}</span>
        {part.hasDetails && <span className={part.isExpanded ? "fdn-chevron fdn-open" : "fdn-chevron"}><Icon name="chevron" size={14} /></span>}
      </button>
      {part.isExpanded && (
        <div className="fdn-tool-details">
          {/* What the folded approval card said: a danger badge and an MCP tool's origin, why it asked, what the call acts on,
              the reason given for declining, and the arguments where the line has none of its own. */}
          {(danger || part.sourceLine) && (
            <div className="fdn-tool-source">
              {danger && <span className={danger.className}>{danger.text}</span>}
              {part.sourceLine && <span className="fdn-approval-from"><Icon name="extension" size={14} /><span>{part.sourceLine}</span></span>}
            </div>
          )}
          {part.whyAsked && <p className="fdn-tool-why" dir="auto">{part.whyAsked}</p>}
          {part.target && <p className="fdn-tool-target" dir="auto">{part.target}</p>}
          {part.declinedReasonText && <p className="fdn-tool-reason" dir="auto">{part.declinedReasonText}</p>}
          {part.argumentsText && (
            <>
              <div className="fdn-label">{strings.arguments}</div>
              <pre dir="auto">{part.argumentsText}</pre>
              {part.argumentsNote && <p className="fdn-tool-why fdn-tool-args-note" dir="auto">{part.argumentsNote}</p>}
            </>
          )}
          {part.resultText && (
            <>
              <div className="fdn-label">{strings.result}</div>
              <pre dir="auto">{part.resultText}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ApprovalView({ part, strings }: { part: ApprovalPart; strings: UiStrings }): ReactElement {
  useViewModel(part);
  const why = useRef<HTMLButtonElement>(null);
  if (part.isFolded) return <></>; // its call's line says the answer (0.3.7); no element, so no gap
  return (
    <div className={`fdn-approval${part.isDangerous ? " fdn-approval-danger" : ""}`} role="group" aria-label={part.title}>
      <div className="fdn-approval-head">
        <Icon name={approvalIcon(part)} />
        <strong>{part.titleParts.map((p, i) => (p.code ? <code key={i}>{p.text}</code> : p.text))}</strong>
      </div>
      <div className="fdn-approval-source">
        <span className={`fdn-badge fdn-class-${part.request.toolClass}`}>{part.classLabel}</span>
        {part.hasSourceLine && (
          <span className="fdn-approval-from"><Icon name="extension" size={14} /><span>{part.sourceLine}</span></span>
        )}
      </div>
      {part.reason && <p className="fdn-approval-reason" dir="auto">{part.reason}</p>}
      {part.target && <p className="fdn-approval-target" dir="auto">{part.target}</p>}
      {part.argumentsText && <pre className="fdn-approval-args" dir="auto">{part.argumentsText}</pre>}
      {part.hasArgumentsNote && <p className="fdn-approval-reason fdn-approval-args-note" dir="auto">{part.argumentsNote}</p>}
      {part.isPending ? (
        <div className="fdn-approval-actions">
          {part.isReasonOpen && (
            <textarea
              className="fdn-approval-why-box"
              id={`${part.request.callId}-why`}
              rows={3}
              maxLength={MAX_REASON_CHARS}
              dir="auto"
              autoFocus
              value={part.denyReason}
              placeholder={strings.denyReasonPlaceholder}
              aria-label={strings.denyReasonName}
              onChange={(e) => part.setDenyReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                part.toggleReason(); // closes the box without deciding
                queueMicrotask(() => why.current?.focus());
              }}
            />
          )}
          {part.timeGrantChoices.length > 0 && <>
            <p className="fdn-approval-reason">{part.timeGrantHint}</p>
            <div className="fdn-approval-pair">
              {part.timeGrantChoices.map(choice => <button key={choice.minutes} type="button" className="fdn-button"
                onClick={() => part.allowForTime(choice.minutes)}>{choice.label}</button>)}
            </div>
          </>}
          <div className="fdn-approval-pair">
            <button type="button" className="fdn-button fdn-primary" onClick={() => part.allow()}>{strings.allow}</button>
            {part.canAllowForSession && (
              <button type="button" className="fdn-button" onClick={() => part.allowForSession()}>{strings.allowForChat}</button>
            )}
          </div>
          <div className="fdn-approval-pair">
            {part.canAllowAlways && (
              <button type="button" className="fdn-button" onClick={() => part.allowAlways()}>{strings.allowAlways}</button>
            )}
            <button type="button" className="fdn-button fdn-quiet" onClick={() => part.deny()}>{strings.deny}</button>
          </div>
          <button ref={why} type="button" className="fdn-link fdn-approval-why" aria-expanded={part.isReasonOpen}
            aria-controls={`${part.request.callId}-why`} onClick={() => part.toggleReason()}>{strings.sayWhy}</button>
        </div>
      ) : (
        <>
          <div className={`fdn-approval-state fdn-approval-${part.state}`}>{part.stateText}</div>
          {part.declinedReasonText && <p className="fdn-approval-declined" dir="auto" title={part.declinedReasonText}>{part.declinedReasonText}</p>}
        </>
      )}
    </div>
  );
}

export function NoticeView({ part }: { part: NoticePart; strings?: UiStrings }): ReactElement {
  return (
    <div className={`fdn-notice fdn-notice-${part.severity}`} role={noticeRole(part.severity)}>
      <Icon name={noticeIcon(part.severity)} />
      <div dir="auto">
        <strong>{part.title}</strong>
        <div>{part.message}</div>
        {part.detail && <div className="fdn-notice-detail">{part.detail}</div>}
      </div>
    </div>
  );
}

export function ReasoningView({ part }: { part: ReasoningPart; strings?: UiStrings }): ReactElement {
  useViewModel(part);
  return (
    <div className="fdn-collapsible">
      <button type="button" className="fdn-collapsible-head" aria-expanded={part.isExpanded} onClick={() => part.toggle()}>
        {part.isStreaming ? <Spinner /> : <Icon name="brain" size={14} />}
        <span>{part.title}</span>
        <span className={part.isExpanded ? "fdn-chevron fdn-open" : "fdn-chevron"}><Icon name="chevron" size={14} /></span>
      </button>
      {part.isExpanded && <div className="fdn-reasoning" dir="auto">{part.text}</div>}
    </div>
  );
}

/**
 * The sources. With an address, a card: "Sources · 3 sites", each row with its number, title and site; a row with an address is a
 * link that opens as a link in an answer does. Without any address it is "Used 3 references", a plain fold.
 */
export function CitationsView({ part }: { part: CitationsPart; strings?: UiStrings }): ReactElement {
  useViewModel(part);
  return (
    <div className={part.hasSites ? "fdn-collapsible fdn-sources" : "fdn-collapsible"}>
      <button type="button" className="fdn-collapsible-head" aria-expanded={part.isExpanded} onClick={() => part.toggle()}>
        <Icon name="book" size={14} />
        <span>{part.title}</span>
        <span className={part.isExpanded ? "fdn-chevron fdn-open" : "fdn-chevron"}><Icon name="chevron" size={14} /></span>
      </button>
      {part.isExpanded && (part.hasSites ? (
        <ol className="fdn-source-rows">
          {part.rows.map((row) => <li key={row.number}><SourceLine row={row} /></li>)}
        </ol>
      ) : (
        <ol className="fdn-citations">
          {part.rows.map((row) => (
            <li key={row.number} dir="auto">
              {row.title}
              {row.detail && <span className="fdn-muted"> · {row.detail}</span>}
            </li>
          ))}
        </ol>
      ))}
    </div>
  );
}

function SourceLine({ row }: { row: SourceRow }): ReactElement {
  const line = (
    <>
      <span className="fdn-source-number">{row.number}</span>
      <span className="fdn-source-text">
        <span dir="auto">{row.title}</span>
        {row.secondary && <span className="fdn-source-where" dir="auto">{row.secondary}</span>}
      </span>
    </>
  );
  return row.address ? (
    <a className="fdn-source" href={row.address} target="_blank" rel="noopener noreferrer" title={row.address} aria-label={row.accessibleName}>{line}</a>
  ) : (
    <div className="fdn-source">{line}</div>
  );
}

export function CardView({ part }: { part: CardPart; strings?: UiStrings }): ReactElement {
  return (
    <div className="fdn-card" dir="auto">
      <strong>{part.title}</strong>
      {part.subtitle && <div className="fdn-muted">{part.subtitle}</div>}
      <dl>
        {part.fields.map((f, i) => (
          <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>
        ))}
      </dl>
    </div>
  );
}

export function TableView({ part }: { part: TablePart; strings?: UiStrings }): ReactElement {
  return (
    <div className="fdn-md-table">
      {part.title && <div className="fdn-label">{part.title}</div>}
      <table dir="auto">
        <thead><tr>{part.headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>{part.rows.map((row, r) => <tr key={r}>{row.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function ProgressView({ part }: { part: ProgressPart; strings?: UiStrings }): ReactElement {
  useViewModel(part);
  return (
    <div className="fdn-progress">
      <span>{part.label}</span>
      <progress value={part.value} max={1} aria-label={part.label} />
    </div>
  );
}

export function DiffView({ part }: { part: DiffPart; strings?: UiStrings }): ReactElement {
  return (
    <div className="fdn-diff">
      <div className="fdn-label">{part.title}</div>
      <pre>
        {part.lines.map((l, i) => (
          <div key={i} className={`fdn-diff-${l.kind}`}>{diffMarker(l.kind)}{l.text}</div>
        ))}
      </pre>
    </div>
  );
}
