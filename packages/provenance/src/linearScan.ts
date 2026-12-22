/**
 * Small scanners that read a text once, from left to right. Each returns what the pattern next to it in the comment
 * returned, for every input; the tests compare the two on generated strings.
 */

/** A character `\s` matches in a JavaScript pattern. */
export function isSpace(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0xa0) return false;
  return (
    code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 ||
    code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff
  );
}

/** `text.replace(/<[^>]*>/g, replacement)`: every `<` up to the next `>` becomes `replacement`; an unclosed `<` stays. */
export function replaceTags(text: string, replacement: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf("<", from);
    if (open < 0) break;
    const close = text.indexOf(">", open + 1);
    if (close < 0) break;
    out += text.slice(from, open) + replacement;
    from = close + 1;
  }
  return out + text.slice(from);
}

/** `text.replace(/^[ \t]+|[ \t]+$/g, "")`. */
export function trimBlank(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && (text[start] === " " || text[start] === "\t")) start++;
  while (end > start && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return text.slice(start, end);
}

const isBlank = (code: number) => code === 0x20 || code === 0x09;

/**
 * `/^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line)`: a table's delimiter row, such as
 * `| --- | :-: |`.
 */
export function isDelimiterRow(line: string): boolean {
  const n = line.length;
  const skip = (at: number) => {
    while (at < n && isBlank(line.charCodeAt(at))) at++;
    return at;
  };
  /** The end of a cell (`:?-+:?`) that starts at `at`, else -1. */
  const cell = (at: number) => {
    if (line[at] === ":") at++;
    const dashes = at;
    while (line[at] === "-") at++;
    if (at === dashes) return -1;
    if (line[at] === ":") at++;
    return at;
  };
  let i = skip(0);
  if (line[i] === "|") i++;
  i = skip(i);
  let end = cell(i);
  if (end < 0) return false;
  i = skip(end);
  for (;;) {
    if (i === n) return true;
    if (line[i] !== "|") return false;
    const next = skip(i + 1);
    if (next === n) return true;
    end = cell(next);
    if (end < 0) return false;
    i = skip(end);
  }
}

/** `text.replace(/(?:^|[ \t]+)#+[ \t]*$/, "")`: the closing `#` marks of a heading go, with the blanks before them. */
export function stripHeadingClose(text: string): string {
  let end = text.length;
  while (end > 0 && isBlank(text.charCodeAt(end - 1))) end--;
  let marks = end;
  while (marks > 0 && text[marks - 1] === "#") marks--;
  if (marks === end) return text;
  if (marks === 0) return "";
  let start = marks;
  while (start > 0 && isBlank(text.charCodeAt(start - 1))) start--;
  return start < marks ? text.slice(0, start) : text;
}

/** A start tag `START_TAG` finds: where it starts, where it ends, and the text of its attributes. */
export interface StartTag {
  readonly index: number;
  readonly end: number;
  readonly attributes: string;
}

const isLetter = (code: number) => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

/**
 * The start tags of an HTML text, as
 * `/<[a-zA-Z][^\s/>]*((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g` finds them with
 * `matchAll`: `index` is the match's index, `end` its end and `attributes` its group 1.
 *
 * An attribute is read in one way only, so the text a tag fails on is read once: a place where a tag cannot be
 * finished is remembered, and a later `<` that leads to it stops there.
 */
export function startTags(html: string): StartTag[] {
  const n = html.length;
  const tags: StartTag[] = [];
  const failed = new Set<number>();
  // The run of tag-name characters last read, for a `<` inside it.
  let runStart = 1;
  let runEnd = 0;
  let from = 0;
  while (from < n) {
    const open = html.indexOf("<", from);
    if (open < 0 || open + 1 >= n) break;
    if (!isLetter(html.charCodeAt(open + 1))) {
      from = open + 1;
      continue;
    }
    const nameAt = open + 2;
    if (nameAt < runStart || nameAt > runEnd) {
      let p = nameAt;
      while (p < n) {
        const c = html.charCodeAt(p);
        if (isSpace(c) || c === 0x2f || c === 0x3e) break;
        p++;
      }
      runStart = nameAt;
      runEnd = p;
    }
    const attributesAt = runEnd;
    const seen: number[] = [];
    let at = attributesAt;
    let end = -1;
    while (!failed.has(at)) {
      seen.push(at);
      let next = at;
      while (next < n && isSpace(html.charCodeAt(next))) next++;
      const c = next < n ? html.charCodeAt(next) : -1;
      if (next > at && c >= 0 && !isSpace(c) && c !== 0x3d && c !== 0x2f && c !== 0x3e) {
        // An attribute: its name, then `=` and a value if the name is followed by `=`.
        let k = next + 1;
        while (k < n) {
          const d = html.charCodeAt(k);
          if (isSpace(d) || d === 0x3d || d === 0x2f || d === 0x3e) break;
          k++;
        }
        let m = k;
        while (m < n && isSpace(html.charCodeAt(m))) m++;
        if (m < n && html.charCodeAt(m) === 0x3d) {
          m++;
          while (m < n && isSpace(html.charCodeAt(m))) m++;
          const q = m < n ? html[m]! : "";
          if (q === '"' || q === "'") {
            const close = html.indexOf(q, m + 1);
            if (close < 0) break;
            at = close + 1;
          } else {
            let v = m;
            while (v < n) {
              const d = html.charCodeAt(v);
              if (isSpace(d) || d === 0x22 || d === 0x27 || d === 0x3d || d === 0x3c || d === 0x3e || d === 0x60) break;
              v++;
            }
            if (v === m) break;
            at = v;
          }
        } else {
          at = k;
        }
        continue;
      }
      // The end of the tag: `/` and `>`, or `>`.
      let k = next;
      if (c === 0x2f) k++;
      if (k < n && html.charCodeAt(k) === 0x3e) end = k + 1;
      break;
    }
    if (end < 0) {
      for (const place of seen) failed.add(place);
      from = open + 1;
      continue;
    }
    tags.push({ index: open, end, attributes: html.slice(attributesAt, at) });
    from = end;
  }
  return tags;
}

/**
 * The texts `/=\s*("[^"]*"|'[^']*')|<!--([\s\S]*?)-->/g` finds in an HTML text, as `match[1] ?? match[2] ?? ""` for each
 * match: a quoted value after `=` (with its quotes) or the inside of a comment.
 */
export function quotedValuesAndComments(html: string): string[] {
  const n = html.length;
  const found: string[] = [];
  let comments = true;
  let at = 0;
  while (at < n) {
    const c = html.charCodeAt(at);
    if (c === 0x3d) {
      let k = at + 1;
      while (k < n && isSpace(html.charCodeAt(k))) k++;
      const q = k < n ? html[k]! : "";
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, k + 1);
        if (close >= 0) {
          found.push(html.slice(k, close + 1));
          at = close + 1;
          continue;
        }
      }
    } else if (c === 0x3c && comments && html.startsWith("<!--", at)) {
      const close = html.indexOf("-->", at + 4);
      if (close >= 0) {
        found.push(html.slice(at + 4, close));
        at = close + 3;
        continue;
      }
      comments = false;
    }
    at++;
  }
  return found;
}
