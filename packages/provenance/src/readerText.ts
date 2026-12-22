import { normalizeText, textSha256 } from "@fadenstack/client";

import { bareType } from "./content.js";
import { isDelimiterRow, stripHeadingClose, trimBlank } from "./linearScan.js";

/**
 * The text a reader sees of HTML and Markdown -- what someone copies out of the editor, the mail or the rendered
 * page -- so a record of markup is found by the words people copy (`RecordRequest.text_sha256`) and an edit is judged
 * by its words, not its tags. Both SDKs extract it the same way; `reader-text-vectors.json` is the test.
 *
 * HTML: comments and the contents of `script`, `style`, `template`, `head` and `title` go; block elements (`p`, `div`,
 * `br`, `li`, headings, table rows and cells, ...) become line breaks; every other tag goes without a trace; entities
 * are decoded (HTML 4's named entities and `&apos;`, decimal and hex references; an unknown one stays as it is).
 *
 * Markdown, as a renderer shows it: front matter goes; fenced code keeps its lines and loses its fences; heading,
 * emphasis (`*`, `_`, `~`, matched as pairs), list, task and quote markers go; inline code keeps its text; a link
 * keeps its text and an image its alt text; reference definitions, thematic breaks and table delimiter rows go, table
 * cells are separated by white space; backslash escapes are resolved; HTML inside is read as HTML is. Lines are read one
 * by one: emphasis across a line break, indented code and HTML blocks are read as plain lines.
 */

/** A byte order mark, which no reader sees at the start of a text. */
const BOM = String.fromCharCode(0xfeff);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const MARKDOWN_TYPES = new Set(["text/markdown", "text/x-markdown"]);

/** Whether content of this media type has a reader's text other than itself: HTML, XHTML and Markdown. */
export function hasReaderText(mediaType: string): boolean {
  const type = bareType(mediaType);
  return HTML_TYPES.has(type) || MARKDOWN_TYPES.has(type);
}

/**
 * The longest markup read for its reader's text, in UTF-16 code units (`length`): a longer text is not read, so a text's size bounds
 * the time it takes (Compliance's blind review, 22 Dec). Every SDK uses the same number.
 */
export const MAX_READER_TEXT_LENGTH = 1_000_000;

/**
 * The text a reader sees of `text`: of HTML and Markdown as `htmlText` and `markdownText` read it, anything else as it is. Markup
 * longer than a million UTF-16 code units is not read: it comes back as it is.
 */
export function readerText(text: string, mediaType: string): string {
  if (text.length > MAX_READER_TEXT_LENGTH) return text;
  const type = bareType(mediaType);
  return HTML_TYPES.has(type) ? htmlText(text) : MARKDOWN_TYPES.has(type) ? markdownText(text) : text;
}

/**
 * For HTML and Markdown: SHA-256 of the text a reader sees, normalised as content is hashed (`textSha256`), hex --
 * the record request's `text_sha256`. Undefined for any other media type, and for markup with no text to read or longer than a
 * million UTF-16 code units (it is not read).
 */
export async function readerTextSha256(text: string, mediaType: string): Promise<string | undefined> {
  if (!hasReaderText(mediaType) || text.length > MAX_READER_TEXT_LENGTH) return undefined;
  const plain = normalizeText(readerText(text, mediaType));
  return plain ? textSha256(plain) : undefined;
}

// -- HTML -------------------------------------------------------------------------------------------

/** Elements whose content no reader sees. */
export const DROPPED = new Set(["script", "style", "template", "head", "title"]);

/** Elements that never have content or an end tag. */
export const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

/** Elements that start a line of their own. */
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "body", "br", "caption", "center", "dd", "details", "dialog", "dir", "div", "dl",
  "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr",
  "html", "legend", "li", "main", "menu", "nav", "ol", "option", "p", "pre", "section", "summary", "table", "tbody", "td",
  "tfoot", "th", "thead", "tr", "ul",
]);

/** Whether an element (by its name in lower case) is a block: it starts a line of its own and holds lines. `br` is a line break, not a block. */
export function isBlockElement(name: string): boolean {
  return BLOCKS.has(name) && name !== "br";
}

/** The plain text of HTML: what a reader sees, with a line break for each block element (see the module's notes). */
export function htmlText(html: string): string {
  return textOfHtml(html.startsWith(BOM) ? html.slice(1) : html);
}

/** Told each tag `textOfHtml` reads (but those of dropped elements): to follow which element the text is in. */
export interface HtmlTagHook {
  /** Whether the text from here to the next tag is kept. */
  readonly keeping: boolean;
  /** A tag: its name in lower case, whether it is an end tag, its attributes as written, whether it closes itself (`/>`). */
  tag(name: string, closing: boolean, attributes: string, selfClosing: boolean): void;
}

/** The reader's text of HTML; with a `hook`, only the text it keeps (line breaks for blocks always: they are white space). */
export function textOfHtml(html: string, hook?: HtmlTagHook): string {
  let out = "";
  scanHtml(html, (piece) => {
    if (piece.kind === "text") {
      if (!hook || hook.keeping) out += decodeHtmlEntities(html.slice(piece.start, piece.end));
    } else if (piece.kind === "tag") {
      hook?.tag(piece.name, piece.closing, piece.attributes, piece.selfClosing);
      if (BLOCKS.has(piece.name)) out += "\n";
    }
  });
  return out;
}

/**
 * A piece of HTML as `scanHtml` reads it, from `start` to `end`: text, a comment (or a doctype, CDATA, a processing
 * instruction), an element's start or end tag (its name in lower case, its attributes as written), or a dropped
 * element whole (`script`, `style`, ...: its start tag to its end tag).
 */
export type HtmlPiece =
  | { kind: "text"; start: number; end: number }
  | { kind: "comment"; start: number; end: number }
  | { kind: "dropped"; start: number; end: number; name: string }
  | { kind: "tag"; start: number; end: number; name: string; closing: boolean; attributes: string; selfClosing: boolean };

/** HTML in pieces, in order and covering all of it, as the reader's text reads it. */
export function scanHtml(html: string, visit: (piece: HtmlPiece) => void): void {
  const n = html.length;
  let text = 0; // where the text not yet visited starts
  const flush = (end: number) => {
    if (end > text) visit({ kind: "text", start: text, end });
  };
  // Each "<" that is not a tag would otherwise scan on to the end again: `lastGt` ends the search for a ">" at once, `name` keeps
  // where the last tag name scanned ends (any "<" inside it ends there too), and `unclosed` keeps where a tag is known not to close.
  const lastGt = html.lastIndexOf(">");
  const name = { from: -1, to: -1 };
  const unclosed = new Uint8Array(n + 1);
  let i = 0;
  while ((i = html.indexOf("<", i)) >= 0) {
    if (html.startsWith("<!--", i)) {
      flush(i);
      const close = html.indexOf("-->", i + 4);
      const end = close < 0 ? n : close + 3;
      visit({ kind: "comment", start: i, end });
      i = text = end;
      continue;
    }
    const next = html.charCodeAt(i + 1);
    if (next === 0x21 || next === 0x3f) {
      // <!DOCTYPE ...>, <![CDATA[...]]>, <?xml ...?>: to the next ">"
      const close = i + 2 > lastGt ? -1 : html.indexOf(">", i + 2);
      if (close < 0) {
        i++;
        continue;
      }
      flush(i);
      visit({ kind: "comment", start: i, end: close + 1 });
      i = text = close + 1;
      continue;
    }
    const closing = next === 0x2f;
    const nameAt = closing ? i + 2 : i + 1;
    if (!isAsciiLetter(html.charCodeAt(nameAt))) {
      i++; // a "<" in the text
      continue;
    }
    let j = nameAt;
    if (nameAt > name.from && nameAt < name.to) {
      j = name.to;
    } else {
      while (j < n && !endsTagName(html.charCodeAt(j))) j++;
      name.from = nameAt;
      name.to = j;
    }
    const close = tagEnd(html, j, unclosed);
    if (close < 0) {
      i++; // never closed: text
      continue;
    }
    flush(i);
    const tag = asciiLower(html.slice(nameAt, j));
    const selfClosing = html.charCodeAt(close - 2) === 0x2f;
    if (!closing && DROPPED.has(tag) && !selfClosing) {
      const end = afterEndTag(html, tag, close);
      visit({ kind: "dropped", start: i, end, name: tag });
      i = text = end;
      continue;
    }
    visit({ kind: "tag", start: i, end: close, name: tag, closing, attributes: html.slice(j, close - 1), selfClosing });
    i = text = close;
  }
  flush(n);
}

/** A tag name in lower case: ASCII letters only, so both SDKs agree on every name. */
function asciiLower(name: string): string {
  return name.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

function isAsciiLetter(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

/** HTML's white space: tab, line feed, form feed, carriage return, space. */
function isHtmlSpace(c: number): boolean {
  return c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
}

function endsTagName(c: number): boolean {
  return isHtmlSpace(c) || c === 0x2f || c === 0x3e;
}

/**
 * Just after the `>` of a tag whose attributes start at `from` (a `>` in a quoted value does not end it); -1 for none.
 * `unclosed` (one per place, a bit per state of the scan) keeps where a scan found no end: a later scan that gets to such a place in
 * the same state stops there, and a scan that finds no end marks the places it read. So each place is read at most once per state
 * by scans that fail, and the tags of a text take linear time.
 */
function tagEnd(html: string, from: number, unclosed?: Uint8Array): number {
  let quote = 0;
  let equals = false;
  let k = from;
  for (; k < html.length; k++) {
    if (unclosed && unclosed[k]! & stateBit(quote, equals)) break;
    const c = html.charCodeAt(k);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 0x3e) {
      return k + 1;
    } else if (c === 0x3d) {
      equals = true;
    } else if (equals && (c === 0x22 || c === 0x27)) {
      quote = c;
      equals = false;
    } else if (!isHtmlSpace(c)) {
      equals = false;
    }
  }
  if (unclosed) markUnclosed(html, from, k, unclosed);
  return -1;
}

/** The scan's state as one bit: outside a value, just after `=`, in a "-quoted value, in a '-quoted value. */
function stateBit(quote: number, equals: boolean): number {
  return quote === 0x22 ? 4 : quote === 0x27 ? 8 : equals ? 2 : 1;
}

/** Marks the places `from` to `to` in the states a scan from `from` had there: no tag end follows from any of them. */
function markUnclosed(html: string, from: number, to: number, unclosed: Uint8Array): void {
  let quote = 0;
  let equals = false;
  for (let k = from; k < to; k++) {
    unclosed[k]! |= stateBit(quote, equals);
    const c = html.charCodeAt(k);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 0x3d) {
      equals = true;
    } else if (equals && (c === 0x22 || c === 0x27)) {
      quote = c;
      equals = false;
    } else if (!isHtmlSpace(c)) {
      equals = false;
    }
  }
}

/** Just after the end tag `</name ...>` from `from` on, ignoring ASCII case; the text's end when there is none. */
function afterEndTag(html: string, name: string, from: number): number {
  for (let k = html.indexOf("</", from); k >= 0; k = html.indexOf("</", k + 2)) {
    const at = k + 2 + name.length;
    if (asciiLower(html.slice(k + 2, at)) === name && (at >= html.length || endsTagName(html.charCodeAt(at)))) {
      const gt = html.indexOf(">", at);
      return gt < 0 ? html.length : gt + 1;
    }
  }
  return html.length;
}

/** HTML 4's named entities and `apos`, by name and code point; the .NET SDK has the same table. */
const ENTITY_TABLE =
  "quot 34 amp 38 apos 39 lt 60 gt 62 nbsp 160 iexcl 161 cent 162 pound 163 curren 164 yen 165 brvbar 166 sect 167 uml 168 "
  + "copy 169 ordf 170 laquo 171 not 172 shy 173 reg 174 macr 175 deg 176 plusmn 177 sup2 178 sup3 179 acute 180 micro 181 "
  + "para 182 middot 183 cedil 184 sup1 185 ordm 186 raquo 187 frac14 188 frac12 189 frac34 190 iquest 191 Agrave 192 "
  + "Aacute 193 Acirc 194 Atilde 195 Auml 196 Aring 197 AElig 198 Ccedil 199 Egrave 200 Eacute 201 Ecirc 202 Euml 203 "
  + "Igrave 204 Iacute 205 Icirc 206 Iuml 207 ETH 208 Ntilde 209 Ograve 210 Oacute 211 Ocirc 212 Otilde 213 Ouml 214 "
  + "times 215 Oslash 216 Ugrave 217 Uacute 218 Ucirc 219 Uuml 220 Yacute 221 THORN 222 szlig 223 agrave 224 aacute 225 "
  + "acirc 226 atilde 227 auml 228 aring 229 aelig 230 ccedil 231 egrave 232 eacute 233 ecirc 234 euml 235 igrave 236 "
  + "iacute 237 icirc 238 iuml 239 eth 240 ntilde 241 ograve 242 oacute 243 ocirc 244 otilde 245 ouml 246 divide 247 "
  + "oslash 248 ugrave 249 uacute 250 ucirc 251 uuml 252 yacute 253 thorn 254 yuml 255 OElig 338 oelig 339 Scaron 352 "
  + "scaron 353 Yuml 376 fnof 402 circ 710 tilde 732 Alpha 913 Beta 914 Gamma 915 Delta 916 Epsilon 917 Zeta 918 Eta 919 "
  + "Theta 920 Iota 921 Kappa 922 Lambda 923 Mu 924 Nu 925 Xi 926 Omicron 927 Pi 928 Rho 929 Sigma 931 Tau 932 Upsilon 933 "
  + "Phi 934 Chi 935 Psi 936 Omega 937 alpha 945 beta 946 gamma 947 delta 948 epsilon 949 zeta 950 eta 951 theta 952 "
  + "iota 953 kappa 954 lambda 955 mu 956 nu 957 xi 958 omicron 959 pi 960 rho 961 sigmaf 962 sigma 963 tau 964 "
  + "upsilon 965 phi 966 chi 967 psi 968 omega 969 thetasym 977 upsih 978 piv 982 ensp 8194 emsp 8195 thinsp 8201 "
  + "zwnj 8204 zwj 8205 lrm 8206 rlm 8207 ndash 8211 mdash 8212 lsquo 8216 rsquo 8217 sbquo 8218 ldquo 8220 rdquo 8221 "
  + "bdquo 8222 dagger 8224 Dagger 8225 bull 8226 hellip 8230 permil 8240 prime 8242 Prime 8243 lsaquo 8249 rsaquo 8250 "
  + "oline 8254 frasl 8260 euro 8364 image 8465 weierp 8472 real 8476 trade 8482 alefsym 8501 larr 8592 uarr 8593 "
  + "rarr 8594 darr 8595 harr 8596 crarr 8629 lArr 8656 uArr 8657 rArr 8658 dArr 8659 hArr 8660 forall 8704 part 8706 "
  + "exist 8707 empty 8709 nabla 8711 isin 8712 notin 8713 ni 8715 prod 8719 sum 8721 minus 8722 lowast 8727 radic 8730 "
  + "prop 8733 infin 8734 ang 8736 and 8743 or 8744 cap 8745 cup 8746 int 8747 there4 8756 sim 8764 cong 8773 asymp 8776 "
  + "ne 8800 equiv 8801 le 8804 ge 8805 sub 8834 sup 8835 nsub 8836 sube 8838 supe 8839 oplus 8853 otimes 8855 perp 8869 "
  + "sdot 8901 lceil 8968 rceil 8969 lfloor 8970 rfloor 8971 lang 9001 rang 9002 loz 9674 spades 9824 clubs 9827 "
  + "hearts 9829 diams 9830";

let entityMap: Map<string, string> | undefined;

function namedEntities(): Map<string, string> {
  if (!entityMap) {
    const parts = ENTITY_TABLE.split(" ");
    entityMap = new Map();
    for (let k = 0; k < parts.length; k += 2) entityMap.set(parts[k]!, String.fromCodePoint(Number(parts[k + 1])));
  }
  return entityMap;
}

const ENTITY = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{0,31}));/g;

/**
 * Text with its character references decoded: the named ones of HTML 4 (and `&apos;`, case as written), decimal and
 * hex ones up to U+10FFFF but surrogates and U+0000. Anything else stays as it is.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(ENTITY, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return namedEntities().get(name) ?? whole;
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

// -- Markdown ---------------------------------------------------------------------------------------

const LINE_BREAK = /\r\n|\r|\n/;
const BLANK = /^[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const FENCE = /^[ \t]*(`{3,}|~{3,})([\s\S]*)$/;
const DEFINITION = /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*[^ \t]+(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}=+[ \t]*$/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
const BULLET = /^[ \t]*[-*+](?:[ \t]+|$)/;
const ORDERED = /^[ \t]*([0-9]{1,9})[.)](?:[ \t]+|$)/;
const TASK = /^\[[ xX]\](?:[ \t]+|$)/;
const INDENTED = /^[ \t]/;

type LineKind = "text" | "code" | "drop" | "row";
/** What the line before was, for the rules that depend on it (an underline, an ordered list after a paragraph). */
type LineState = "start" | "blank" | "paragraph" | "list" | "other";

/** A piece of the text: markup is read as HTML afterwards, a literal (code, an escaped character) stays as it is. */
interface Segment {
  literal: boolean;
  text: string;
}

const NEWLINE: Segment = { literal: false, text: "\n" };
const CELL: Segment = { literal: false, text: "\t" };

/** The plain text of Markdown, as a renderer shows it (see the module's notes). */
export function markdownText(markdown: string): string {
  let lines = (markdown.startsWith(BOM) ? markdown.slice(1) : markdown).split(LINE_BREAK);
  if (lines[0] === "---") {
    const close = lines.findIndex((line, k) => k > 0 && (line === "---" || line === "..."));
    if (close > 0) lines = lines.slice(close + 1);
  }
  const kinds: LineKind[] = lines.map(() => "text");
  const bodies: string[] = [];
  const definitions = new Set<string>();

  // Quotes, fenced code and reference definitions.
  let fence: { char: string; length: number; depth: number } | undefined;
  for (let k = 0; k < lines.length; k++) {
    let line = lines[k]!;
    if (fence) {
      for (let d = 0, q = QUOTE.exec(line); d < fence.depth && q; d++, q = QUOTE.exec(line)) line = line.slice(q[0].length);
      const close = FENCE.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length && BLANK.test(close[2]!)) {
        kinds[k] = "drop";
        fence = undefined;
      } else {
        kinds[k] = "code";
      }
      bodies.push(line);
      continue;
    }
    let depth = 0;
    for (let q = QUOTE.exec(line); q; q = QUOTE.exec(line)) {
      line = line.slice(q[0].length);
      depth++;
    }
    bodies.push(line);
    const open = FENCE.exec(line);
    if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
      kinds[k] = "drop";
      fence = { char: open[1]![0]!, length: open[1]!.length, depth };
      continue;
    }
    const definition = DEFINITION.exec(line);
    if (definition) {
      kinds[k] = "drop";
      definitions.add(labelOf(definition[1]!));
    }
  }
  let longest = 0;
  for (const label of definitions) longest = Math.max(longest, label.length);
  const defined: Definitions = { labels: definitions, longest };

  // Tables: a header row, a delimiter row, and the rows after it.
  for (let k = 1; k < lines.length; k++) {
    if (kinds[k] !== "text" || kinds[k - 1] !== "text") continue;
    if (!isDelimiterRow(bodies[k]!) || !bodies[k]!.includes("|") || !hasPipe(bodies[k - 1]!)) continue;
    kinds[k - 1] = "row";
    kinds[k] = "drop";
    for (let r = k + 1; r < lines.length && kinds[r] === "text" && !BLANK.test(bodies[r]!) && hasPipe(bodies[r]!); r++) kinds[r] = "row";
  }

  const segments: Segment[] = [];
  let previous: LineState = "start";
  for (let k = 0; k < lines.length; k++) {
    let body = bodies[k]!;
    switch (kinds[k]) {
      case "code":
        segments.push({ literal: true, text: body }, NEWLINE);
        previous = "other";
        continue;
      case "drop":
        previous = "other";
        continue;
      case "row":
        for (const cell of tableCells(body)) {
          inline(cell, defined, segments);
          segments.push(CELL);
        }
        segments.push(NEWLINE);
        previous = "other";
        continue;
    }
    if (BLANK.test(body)) {
      segments.push(NEWLINE);
      previous = "blank";
      continue;
    }
    if (THEMATIC_BREAK.test(body) || (SETEXT_UNDERLINE.test(body) && previous === "paragraph")) {
      previous = "other";
      continue;
    }
    let now: LineState = previous === "list" && INDENTED.test(body) ? "list" : "paragraph";
    const heading = HEADING.exec(body);
    if (heading) {
      body = stripHeadingClose(body.slice(heading[0].length));
      now = "other";
    } else {
      const bullet = BULLET.exec(body);
      const ordered = bullet ? null : ORDERED.exec(body);
      const marker = bullet ?? (ordered && (Number(ordered[1]) === 1 || previous !== "paragraph") ? ordered : null);
      if (marker) {
        body = body.slice(marker[0].length);
        const task = TASK.exec(body);
        if (task) body = body.slice(task[0].length);
        now = "list";
      }
    }
    inline(body, defined, segments);
    segments.push(NEWLINE);
    previous = now;
  }

  let out = "";
  let markup = "";
  for (const segment of segments) {
    if (segment.literal) {
      out += textOfHtml(markup) + segment.text;
      markup = "";
    } else {
      markup += segment.text;
    }
  }
  return out + textOfHtml(markup);
}

/** A reference label as definitions and references are matched: white space runs one space, trimmed, in lower case. */
function labelOf(label: string): string {
  return label.replace(/[ \t]+/g, " ").replace(/^ | $/g, "").toLowerCase();
}

/** Whether a line has a `|` that is not escaped. */
function hasPipe(line: string): boolean {
  for (let i = 0; i < line.length; i++) if (line[i] === "|" && (i === 0 || line[i - 1] !== "\\")) return true;
  return false;
}

/**
 * A table row's cells, as GFM splits them: the outer pipes go, every other `|` that is not escaped separates two cells
 * (inside code too), and `\|` is a `|` in its cell.
 */
function tableCells(row: string): string[] {
  let s = trimBlank(row);
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cell);
      cell = "";
    } else {
      cell += s[i];
    }
  }
  cells.push(cell);
  return cells;
}

type Token =
  | { kind: "text"; text: string }
  | { kind: "literal"; text: string }
  | { kind: "delimiter"; char: string; length: number; open: boolean; close: boolean; matched: boolean };

const ASCII_PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
const PUNCTUATION = /\p{P}/u;
const SPACES = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
  0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\x00-\x20<>]*)>/y;
const EMAIL_AUTOLINK = /<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/y;

function isPunctuation(c: string): boolean {
  return ASCII_PUNCTUATION.includes(c) || PUNCTUATION.test(c);
}

/** White space as hashing counts it. */
function isSpace(c: string): boolean {
  return SPACES.has(c.charCodeAt(0));
}

/** One line's inline Markdown, as segments: emphasis that pairs goes, code and escapes stay as they are. */
function inline(line: string, definitions: Definitions, segments: Segment[]): void {
  const tokens = tokenize(line, definitions);
  // Emphasis: a closing run takes the nearest opening run of its character; runs that pair go, the others stay text. A match drops
  // the openers after it. Each character keeps its own openers too (token index and place in `openers`), so a closer finds its
  // opener without passing those of other characters; an entry that a match dropped is skipped once and never valid again.
  const openers: number[] = [];
  const own = new Map<string, { token: number; at: number }[]>();
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "delimiter") continue;
    if (t.close) {
      const mine = own.get(t.char);
      while (mine?.length && !(mine[mine.length - 1]!.at < openers.length && openers[mine[mine.length - 1]!.at] === mine[mine.length - 1]!.token)) mine.pop();
      const nearest = mine?.pop();
      if (nearest) {
        (tokens[nearest.token] as { matched: boolean }).matched = true;
        t.matched = true;
        openers.length = nearest.at;
        continue;
      }
    }
    if (t.open) {
      let mine = own.get(t.char);
      if (!mine) own.set(t.char, (mine = []));
      mine.push({ token: k, at: openers.length });
      openers.push(k);
    }
  }
  for (const t of tokens) {
    if (t.kind === "literal") segments.push({ literal: true, text: t.text });
    else if (t.kind === "text") segments.push({ literal: false, text: t.text });
    else if (!t.matched) segments.push({ literal: false, text: t.char.repeat(t.length) });
  }
}

/** The labels of a text's reference definitions, and the length of the longest. */
interface Definitions {
  labels: ReadonlySet<string>;
  longest: number;
}

/** How deep link text is read for links inside it; deeper link text is read as text. */
export const MAX_LINK_DEPTH = 32;

/**
 * A line's inline Markdown as tokens. A link's text is read in place, as a part of the line of its own (`from` to `to`, then the
 * line goes on at `resume`), so nested links read no text twice and need no recursion; brackets are paired once for the whole
 * line (`bracketPairs`).
 */
function tokenize(s: string, definitions: Definitions): Token[] {
  const tokens: Token[] = [];
  const pairs = bracketPairs(s);
  const solid = definitions.labels.size > 0 ? solidBefore(s) : undefined;
  let runs: Map<number, number[]> | undefined;
  let text = "";
  const push = () => {
    if (text) tokens.push({ kind: "text", text });
    text = "";
  };
  const parts: { from: number; to: number; resume: number }[] = [];
  let from = 0;
  let to = s.length;
  let i = 0;
  for (;;) {
    if (i >= to) {
      push();
      const part = parts.pop();
      if (!part) break;
      i = part.resume;
      const outer = parts[parts.length - 1];
      from = outer ? outer.from : 0;
      to = outer ? outer.to : s.length;
      continue;
    }
    const c = s[i]!;
    if (c === "\\" && i + 1 < to && ASCII_PUNCTUATION.includes(s[i + 1]!)) {
      push();
      tokens.push({ kind: "literal", text: s[i + 1]! });
      i += 2;
      continue;
    }
    if (c === "`") {
      const run = runOf(s, i, "`", to);
      const close = nextBacktickRun((runs ??= backtickRuns(s)), i + run, run, to);
      if (close < 0) {
        text += s.slice(i, i + run);
        i += run;
        continue;
      }
      let code = s.slice(i + run, close);
      if (code.length >= 2 && code[0] === " " && code[code.length - 1] === " " && !/^ +$/.test(code)) code = code.slice(1, -1);
      push();
      tokens.push({ kind: "literal", text: code });
      i = close + run;
      continue;
    }
    if (c === "<") {
      AUTOLINK.lastIndex = i;
      EMAIL_AUTOLINK.lastIndex = i;
      const link = AUTOLINK.exec(s) ?? EMAIL_AUTOLINK.exec(s);
      // the link must end inside the part: both patterns end at the first ">" after the "<"
      if (link && i + link[0].length <= to) {
        push();
        tokens.push({ kind: "literal", text: link[1]! });
        i += link[0].length;
        continue;
      }
    }
    const image = c === "!" && i + 1 < to && s[i + 1] === "[";
    if (c === "[" || image) {
      const open = image ? i + 1 : i;
      const link = linkAt(s, open, to, pairs, definitions, solid);
      if (link && parts.length >= MAX_LINK_DEPTH) {
        // Deeper link text is read as text, as the .NET and Python SDKs read it: they read link text by recursion.
        push();
        tokens.push({ kind: "text", text: s.slice(open + 1, link.close) });
        i = link.end;
        continue;
      }
      if (link) {
        push();
        parts.push({ from: open + 1, to: link.close, resume: link.end });
        from = open + 1;
        to = link.close;
        i = from;
        continue;
      }
    }
    if (c === "*" || c === "_" || c === "~") {
      const run = runOf(s, i, c, to);
      const before = i > from ? s[i - 1]! : " ";
      const after = i + run < to ? s[i + run]! : " ";
      const left = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before));
      const right = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after));
      push();
      tokens.push({
        kind: "delimiter", char: c, length: run, matched: false,
        open: c === "_" ? left && (!right || isPunctuation(before)) : left,
        close: c === "_" ? right && (!left || isPunctuation(after)) : right,
      });
      i += run;
      continue;
    }
    text += c;
    i++;
  }
  return tokens;
}

/** How many `c` in a row from `at`, before `to`. */
function runOf(s: string, at: number, c: string, to = s.length): number {
  let k = at;
  while (k < to && s[k] === c) k++;
  return k - at;
}

/** Where each run of backticks of a line starts, by its length: read once, so no search for a closing run reads the line again. */
export function backtickRuns(s: string): Map<number, number[]> {
  const runs = new Map<number, number[]>();
  for (let k = s.indexOf("`"); k >= 0; k = s.indexOf("`", k)) {
    const run = runOf(s, k, "`");
    let starts = runs.get(run);
    if (!starts) runs.set(run, (starts = []));
    starts.push(k);
    k += run;
  }
  return runs;
}

/**
 * Where the next run of exactly `length` backticks from `from` on, before `to`, starts, or -1, from the line's `runs`. `from` is never
 * inside a run (it is just after the opening run), so the runs a search from there reads are the line's runs.
 */
export function nextBacktickRun(runs: Map<number, number[]>, from: number, length: number, to: number): number {
  const starts = runs.get(length);
  if (!starts) return -1;
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < starts.length && starts[lo]! < to ? starts[lo]! : -1;
}

/**
 * A link at `open` (its `[`) that ends before `to`: inline `[text](...)`, a reference `[text][ref]` or `[text][]`, or `[text]` that
 * is defined. `close`: its text's `]`; `end`: just after the link.
 */
function linkAt(
  s: string, open: number, to: number, pairs: BracketPairs, definitions: Definitions, solid: Int32Array | undefined,
): { close: number; end: number } | undefined {
  const close = closerOf(s, open, pairs, "[", "]");
  if (close < 0 || close >= to) return undefined;
  if (close + 1 < to && s[close + 1] === "(") {
    const end = closerOf(s, close + 1, pairs, "(", ")");
    return end < 0 || end >= to ? undefined : { close, end: end + 1 };
  }
  if (close + 1 < to && s[close + 1] === "[") {
    const end = closerOf(s, close + 1, pairs, "[", "]");
    if (end < 0 || end >= to) return undefined;
    const label = end === close + 2 ? [open + 1, close] as const : [close + 2, end] as const;
    return isDefined(s, label[0], label[1], definitions, solid) ? { close, end: end + 1 } : undefined;
  }
  return isDefined(s, open + 1, close, definitions, solid) ? { close, end: close + 1 } : undefined;
}

/**
 * The longest text that names a definition, in UTF-16 code units, as CommonMark's 999 characters of a link label: a longer one names
 * none, so no label is read longer than that, however long a defined label is. Every SDK uses the same number.
 */
export const MAX_LABEL_LENGTH = 999;

/**
 * Whether `s` from `from` to `to` (a `]`) is a defined reference label. A label is never shorter than its characters other than spaces
 * and tabs (`solid`), so a longer text is not compared (nested brackets would otherwise make each label read the text again), nor is
 * one longer than `MAX_LABEL_LENGTH`, nor one with a `]` (a definition's label has none, so only innermost brackets are compared,
 * and they never overlap).
 */
function isDefined(s: string, from: number, to: number, definitions: Definitions, solid: Int32Array | undefined): boolean {
  if (!solid || to - from > MAX_LABEL_LENGTH || solid[to]! - solid[from]! > definitions.longest) return false;
  if (s.indexOf("]", from) < to) return false;
  return definitions.labels.has(labelOf(s.slice(from, to)));
}

/** How many characters other than spaces and tabs `s` has before each place. */
function solidBefore(s: string): Int32Array {
  const counts = new Int32Array(s.length + 1);
  for (let k = 0; k < s.length; k++) counts[k + 1] = counts[k]! + (s[k] === " " || s[k] === "\t" ? 0 : 1);
  return counts;
}

/** Each `[` and `(` of a line with its closer (-1 for none), as `matching` finds it from there, and the escaped characters. */
interface BracketPairs {
  square: Int32Array;
  round: Int32Array;
  escaped: Uint8Array;
}

/** Pairs the brackets of a line in one pass: a backslash escapes the character after it, and each kind nests on its own. */
function bracketPairs(s: string): BracketPairs {
  const square = new Int32Array(s.length).fill(-1);
  const round = new Int32Array(s.length).fill(-1);
  const escaped = new Uint8Array(s.length);
  const squares: number[] = [];
  const rounds: number[] = [];
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === "\\") {
      if (k + 1 < s.length) escaped[k + 1] = 1;
      k++;
    } else if (c === "[") {
      squares.push(k);
    } else if (c === "]") {
      const o = squares.pop();
      if (o !== undefined) square[o] = k;
    } else if (c === "(") {
      rounds.push(k);
    } else if (c === ")") {
      const o = rounds.pop();
      if (o !== undefined) round[o] = k;
    }
  }
  return { square, round, escaped };
}

/** The closer of the bracket at `at`, from the line's pairs; a bracket the pass read as escaped (none that the tokens use) is scanned. */
function closerOf(s: string, at: number, pairs: BracketPairs, opener: string, closer: string): number {
  if (pairs.escaped[at]) return matching(s, at, opener, closer);
  return opener === "[" ? pairs.square[at]! : pairs.round[at]!;
}

/** The `closer` that closes the `opener` at `at`, nested pairs and escaped characters skipped; -1 for none. */
function matching(s: string, at: number, opener: string, closer: string): number {
  let depth = 0;
  for (let k = at; k < s.length; k++) {
    const c = s[k];
    if (c === "\\") {
      k++;
    } else if (c === opener) {
      depth++;
    } else if (c === closer && --depth === 0) {
      return k;
    }
  }
  return -1;
}
