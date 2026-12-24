import { memo, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

import type { Inline, MarkdownBlock, UiStrings } from "@fadenstack/ui";

import { COPIED_MS, headingTag } from "@fadenstack/ui-web";

import { CloseNote } from "./CloseNote.js";
import { Icon } from "./icons.js";

type TableBlock = Extract<MarkdownBlock, { kind: "table" }>;

export interface MarkdownProps {
  blocks: readonly MarkdownBlock[];
  strings: UiStrings;
  /** Copies a code block (the part's clipboard). */
  onCopyCode?: (code: string) => void;
  /** Copies a table (tab-separated and as HTML); without it tables have no copy button. */
  onCopyTable?: (table: TableBlock) => void;
  /** Saves a table as a CSV file (`"refused"` when its signed record could not be made); without it tables have no download button. */
  onDownloadTable?: (table: TableBlock) => unknown;
  /** A cursor after the last block while the answer streams. */
  streaming?: boolean;
}

/** What a block's buttons do. */
interface BlockActions {
  copyCode: ((code: string) => void) | undefined;
  copyTable: ((table: TableBlock) => void) | undefined;
  downloadTable: ((table: TableBlock) => unknown) | undefined;
}

/**
 * Markdown blocks as React elements -- never as HTML. Each block is memoized: while streaming, only the last one
 * re-renders. Text blocks take their direction from their own text (`dir="auto"`), code runs left to right.
 */
export function Markdown({ blocks, strings, onCopyCode, onCopyTable, onDownloadTable, streaming }: MarkdownProps): ReactElement {
  const actions = useMemo<BlockActions>(() => ({ copyCode: onCopyCode, copyTable: onCopyTable, downloadTable: onDownloadTable }), [onCopyCode, onCopyTable, onDownloadTable]);
  return (
    <div className={streaming ? "fdn-md fdn-md-streaming" : "fdn-md"}>
      {blocks.map((block) => (
        <Block key={block.key} block={block} strings={strings} actions={actions} />
      ))}
    </div>
  );
}

const Block = memo(function Block({ block, strings, actions }: {
  block: MarkdownBlock;
  strings: UiStrings;
  actions: BlockActions;
}): ReactElement {
  return renderBlock(block, strings, actions);
});

function renderBlock(block: MarkdownBlock, strings: UiStrings, actions: BlockActions): ReactElement {
  switch (block.kind) {
    case "paragraph":
      return <p dir="auto">{inlines(block.inlines, strings)}</p>;
    case "heading": {
      const Tag = headingTag(block.level); // answers sit under the panel's own headings
      return <Tag className={`fdn-md-h${block.level}`} dir="auto">{inlines(block.inlines, strings)}</Tag>;
    }
    case "code":
      return <CodeBlock language={block.language} code={block.code} complete={block.complete} diagram={block.diagram} strings={strings} onCopy={actions.copyCode} />;
    case "preview":
      return <PreviewBlock block={block} strings={strings} actions={actions} />;
    case "list": {
      const items = block.items.map((item, i) => (
        <li key={i} className={item.checked === undefined ? undefined : "fdn-md-task"} dir="auto">
          {item.checked !== undefined && <input type="checkbox" checked={item.checked} readOnly disabled />}
          {item.blocks.map((b) => (b.kind === "paragraph" ? <span key={b.key} className="fdn-md-li">{inlines(b.inlines, strings)}</span>
            : <Block key={b.key} block={b} strings={strings} actions={actions} />))}
        </li>
      ));
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "quote":
      return <blockquote dir="auto">{block.blocks.map((b) => <Block key={b.key} block={b} strings={strings} actions={actions} />)}</blockquote>;
    case "table":
      return <TableView block={block} strings={strings} onCopy={actions.copyTable} onDownload={actions.downloadTable} />;
    case "rule":
      return <hr />;
  }
}

/**
 * A copy button that shows a tick for a moment after copying. A copy the agent's policy refused (`onCopy` gives `"refused"`) shows why
 * instead, and one copied without the mark shows its note; such a sentence stays until the person closes it or copies again. A copy that
 * ends after a later one started shows nothing, and a copy the clipboard did not take shows nothing.
 */
function CopyButton({ label, strings, onCopy }: { label: string; strings: UiStrings; onCopy: () => unknown }): ReactElement {
  const [state, setState] = useState<"copied" | "unmarked" | "unsigned" | "refused" | undefined>();
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="fdn-icon-button fdn-small"
        aria-label={label}
        title={state === "copied" || state === "unmarked" || state === "unsigned" ? strings.copied : state === "refused" ? strings.copyRefused : label}
        onClick={() => {
          const run = ++latest.current;
          void Promise.resolve(onCopy()).then((result) => {
            if (result === "failed" || run !== latest.current) return;
            const sentence = result === "refused" || result === "unmarked" || result === "unsigned";
            setState(sentence ? result : "copied");
            clearTimeout(timer.current);
            if (!sentence) timer.current = setTimeout(() => setState(undefined), COPIED_MS);
          }, () => undefined);
        }}
      >
        <Icon name={state === "copied" || state === "unmarked" || state === "unsigned" ? "check" : "copy"} size={14} />
      </button>
      {state === "refused" && <span className="fdn-copy-status fdn-refused" role="alert">{strings.copyRefused}</span>}
      {state === "unmarked" && <span className="fdn-copy-status" role="status">{strings.unmarkedNote}</span>}
      {state === "unsigned" && <span className="fdn-copy-status" role="status">{strings.unsignedNote}</span>}
      {state !== undefined && state !== "copied" && <CloseNote strings={strings} onClose={() => { setState(undefined); button.current?.focus(); }} />}
    </>
  );
}

/**
 * "Download CSV": a download refused for want of its signed record says why (nothing was saved); one saved without the mark, because the
 * server adds none or the own AI's device could not sign it, shows its note. Such a sentence stays until the person closes it or downloads
 * again; a download that ends after a later one started shows nothing.
 */
function DownloadButton({ strings, onDownload }: { strings: UiStrings; onDownload: () => unknown }): ReactElement {
  const [outcome, setOutcome] = useState<"refused" | "unmarked" | "unsigned" | undefined>();
  const latest = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="fdn-icon-button fdn-small" aria-label={strings.downloadCsv} title={strings.downloadCsv}
        onClick={() => {
          const run = ++latest.current;
          void Promise.resolve(onDownload()).then((result) => {
            if (run !== latest.current) return;
            setOutcome(result === "refused" || result === "unmarked" || result === "unsigned" ? result : undefined);
          }, () => undefined);
        }}>
        <Icon name="download" size={14} />
      </button>
      {outcome === "refused" && <span className="fdn-copy-status fdn-refused" role="alert">{strings.downloadRefused}</span>}
      {outcome === "unmarked" && <span className="fdn-copy-status" role="status">{strings.unmarkedNote}</span>}
      {outcome === "unsigned" && <span className="fdn-copy-status" role="status">{strings.csvUnsignedNote}</span>}
      {outcome !== undefined && <CloseNote strings={strings} onClose={() => { setOutcome(undefined); button.current?.focus(); }} />}
    </>
  );
}

function TableView({ block, strings, onCopy, onDownload }: { block: TableBlock; strings: UiStrings; onCopy: ((table: TableBlock) => void) | undefined;
  onDownload: ((table: TableBlock) => unknown) | undefined }): ReactElement {
  return (
    <div className="fdn-md-table">
      <div className="fdn-md-table-scroll">
        <table dir="auto">
          <thead>
            <tr>{block.header.map((cell, i) => <th key={i} style={{ textAlign: block.align[i] ?? undefined }}>{inlines(cell, strings)}</th>)}</tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, i) => <td key={i} style={{ textAlign: block.align[i] ?? undefined }}>{inlines(cell, strings)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {(onCopy || onDownload) && (
        <div className="fdn-md-table-bar">
          {onCopy && <CopyButton label={strings.copyTable} strings={strings} onCopy={() => onCopy(block)} />}
          {onDownload && <DownloadButton strings={strings} onDownload={() => onDownload(block)} />}
        </div>
      )}
    </div>
  );
}

/** A `markdown` fence: its content rendered, or its source (a code block) by the switch in the header. */
function PreviewBlock({ block, strings, actions }: { block: Extract<MarkdownBlock, { kind: "preview" }>; strings: UiStrings; actions: BlockActions }):
  ReactElement {
  const [source, setSource] = useState(false);
  return (
    <div className="fdn-md-preview">
      <div className="fdn-md-preview-bar" role="group">
        <button type="button" className="fdn-md-switch" aria-pressed={!source} onClick={() => setSource(false)}>{strings.markdownPreview}</button>
        <button type="button" className="fdn-md-switch" aria-pressed={source} onClick={() => setSource(true)}>{strings.markdownSource}</button>
      </div>
      {source
        ? <CodeBlock language={block.source.language} code={block.source.code} complete={block.source.complete} diagram={false} strings={strings} onCopy={actions.copyCode} />
        : <div className="fdn-md-preview-body">{block.blocks.map((b) => <Block key={b.key} block={b} strings={strings} actions={actions} />)}</div>}
    </div>
  );
}

function CodeBlock({ language, code, complete, diagram, strings, onCopy }: {
  language: string | null;
  code: string;
  complete: boolean;
  /** A diagram in text form (a `mermaid` fence): marked as one, not drawn. */
  diagram: boolean;
  strings: UiStrings;
  onCopy: ((code: string) => void) | undefined;
}): ReactElement {
  return (
    <div className="fdn-md-code" dir="ltr">
      <div className="fdn-md-code-bar">
        <span>{diagram ? strings.diagramMermaid : language ?? ""}</span>
        {onCopy && complete && <CopyButton label={strings.copyCode} strings={strings} onCopy={() => onCopy(code)} />}
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

function inlines(list: readonly Inline[], strings: UiStrings): ReactNode[] {
  return list.map((inline, i) => {
    switch (inline.kind) {
      case "text":
        return inline.text;
      case "strong":
        return <strong key={i}>{inlines(inline.children, strings)}</strong>;
      case "em":
        return <em key={i}>{inlines(inline.children, strings)}</em>;
      case "del":
        return <del key={i}>{inlines(inline.children, strings)}</del>;
      case "code":
        return <code key={i}>{inline.text}</code>;
      case "link":
        return <a key={i} href={inline.href} target="_blank" rel="noopener noreferrer" title={inline.href}>{inlines(inline.children, strings)}</a>;
      case "image":
        // Never loaded: a remote image can carry data out. Its alt text, and where it is.
        return <span key={i} className="fdn-md-image" title={inline.href}>[{inline.alt || strings.image}]</span>;
      case "break":
        return <br key={i} />;
    }
  });
}
