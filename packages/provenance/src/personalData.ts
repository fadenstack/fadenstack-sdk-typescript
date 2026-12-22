import { RECORD_ID_IN_TEXT } from "./content.js";

/** Personal data found in text a mark carries. */
export interface PersonalDataFinding {
  readonly kind: "email" | "phone" | "iban" | "ip-address" | "known";
  readonly value: string;
}

/** Where each match of a kind is in a text, as start and end. */
type Finder = (text: string) => [number, number][];

const PATTERNS: { kind: PersonalDataFinding["kind"]; find: Finder; valid?: (value: string) => boolean }[] = [
  // The same matches as /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, in one pass (`emails`).
  { kind: "email", find: emails },
  { kind: "iban", find: matchesOf(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g) },
  { kind: "ip-address", find: matchesOf(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g) },
  // Seven digits or more, with the separators phone numbers are written with; not inside an id or a date. The same matches as
  // /(?<![\w.:-])\+?\d[\d ()/.-]{5,}\d(?![\w-])/g, in one pass (`phones`).
  { kind: "phone", find: phones, valid: (v) => v.replace(/\D/g, "").length >= 7 },
];

/** A pattern's matches (`g`): for patterns with bounded repetition only. */
function matchesOf(pattern: RegExp): Finder {
  return (text) => [...text.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length]);
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const isLetter = (c: string | undefined) => c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"));
const isWord = (c: string | undefined) => isDigit(c) || isLetter(c) || c === "_";
const isLabel = (c: string | undefined) => isDigit(c) || isLetter(c) || c === "-";
const isLocal = (c: string | undefined) => isLabel(c) || c === "." || c === "_" || c === "%" || c === "+";

/**
 * Mail addresses, as /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g finds them, in linear time (the pattern
 * reads a long run without "@" again from each of its characters). A match starts where the run of local characters before an "@"
 * starts (not before the last match's end). Its domain is a label, then as many ".label" as there are, given back from the last
 * until a "." and two letters or more follow; the match ends after those letters.
 */
function emails(text: string): [number, number][] {
  const found: [number, number][] = [];
  let last = 0;
  for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1)) {
    let start = at;
    while (start > last && isLocal(text[start - 1])) start--;
    if (start === at) continue;
    let k = at + 1;
    while (isLabel(text[k])) k++;
    if (k === at + 1) continue;
    // the labels after the first: where each starts; the last one that starts with two letters ends the match
    let end = -1;
    while (text[k] === "." && isLabel(text[k + 1])) {
      const label = k + 1;
      let letters = label;
      while (isLetter(text[letters])) letters++;
      k = label;
      while (isLabel(text[k])) k++;
      // the label read here is the final ".letters" when no later one is; a later one that qualifies wins
      if (letters - label >= 2) end = letters;
    }
    if (end < 0) continue;
    found.push([start, end]);
    last = end;
    if (end > at) at = end - 1;
  }
  return found;
}

/**
 * Phone numbers, as /(?<![\w.:-])\+?\d[\d ()/.-]{5,}\d(?![\w-])/g finds them, in linear time (the pattern reads a long run of digits
 * and separators again from each digit). A match starts at a digit (or a "+" and a digit) that no word character, ".", ":" or "-"
 * comes before, and ends after the last digit of the run of digits and separators after it that no word character or "-" follows,
 * with five characters or more between them.
 */
function phones(text: string): [number, number][] {
  const n = text.length;
  const isPart = (c: string | undefined) => isDigit(c) || c === " " || c === "(" || c === ")" || c === "/" || c === "." || c === "-";
  // For each place: where its run of digits and separators ends, and the last digit in that run that may end a match.
  const runEnd = new Int32Array(n + 1);
  const lastEnd = new Int32Array(n + 1);
  runEnd[n] = n;
  lastEnd[n] = -1;
  for (let k = n - 1; k >= 0; k--) {
    if (isPart(text[k])) {
      runEnd[k] = runEnd[k + 1]!;
      const ends = isDigit(text[k]) && !isWord(text[k + 1]) && text[k + 1] !== "-";
      lastEnd[k] = lastEnd[k + 1]! >= 0 ? lastEnd[k + 1]! : ends ? k : -1;
    } else {
      runEnd[k] = k;
      lastEnd[k] = -1;
    }
  }
  const found: [number, number][] = [];
  for (let s = 0; s < n; s++) {
    if (s > 0) {
      const before = text[s - 1];
      if (isWord(before) || before === "." || before === ":" || before === "-") continue;
    }
    const digit = text[s] === "+" && isDigit(text[s + 1]) ? s + 1 : isDigit(text[s]) ? s : -1;
    if (digit < 0) continue;
    const end = lastEnd[digit + 1]!;
    if (end < 0 || end < digit + 6) continue;
    found.push([s, end + 1]);
    s = end;
  }
  return found;
}

/** Times (2026-10-18T09:30:00.000Z) and record ids look like numbers; they are not personal. */
const TIMES = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;

/**
 * Personal data in `text`: mail addresses, phone numbers, IBANs, IP addresses, and any of `known` (a user's name, a
 * prompt), case-insensitively. Record ids and times are left out first. For checking what marks carry: a mark holds
 * ids, kinds and times, never any of these.
 */
export function findPersonalData(text: string, known: readonly string[] = []): PersonalDataFinding[] {
  const found: PersonalDataFinding[] = [];
  const lower = text.toLowerCase();
  for (const value of known) {
    if (value.trim().length >= 3 && lower.includes(value.trim().toLowerCase())) found.push({ kind: "known", value });
  }
  let cleaned = text.replace(RECORD_ID_IN_TEXT, " ").replace(TIMES, " ");
  for (const { kind, find, valid } of PATTERNS) {
    const matches = find(cleaned);
    let rest = "";
    let from = 0;
    for (const [start, end] of matches) {
      const value = cleaned.slice(start, end);
      if (!valid || valid(value)) found.push({ kind, value });
      // What one pattern found is not found again by the next (an IBAN's digits are no phone number).
      rest += cleaned.slice(from, start) + " ";
      from = end;
    }
    cleaned = rest + cleaned.slice(from);
  }
  return found;
}
