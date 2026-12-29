// The sources card (0.3.7): which addresses become links, the clean title, and a source's line in the card. A source comes from
// a model, a tool or a server, so its words and its address are untrusted. .NET: Parts/Sources.cs and Parts/UntrustedText.cs.

import { cleanUntrusted } from "@fadenstack/agents";

import { opensFromAnswer } from "./markdown/parse.js";
import type { Citation } from "./parts.js";
import type { UiStrings } from "./strings.js";

/** The longest address a source's link is made from. */
const MAX_ADDRESS_CHARS = 2000;

/** A source's line in the sources card: its number, its title and its site. A row with an address is a link to it. */
export interface SourceRow {
  /** From 1, in the order the sources came. */
  readonly number: number;
  readonly citation: Citation;
  readonly title: string;
  /** "Part 3" in the panel's language when the source says its part; else what the source says about the place. */
  readonly detail: string | undefined;
  /** The page to open: the citation's address, only where a link in an answer would open it too; else undefined. */
  readonly address: string | undefined;
  /** The address's host name without `www.` ("github.com"); undefined without an address. */
  readonly site: string | undefined;
  /** The line under the title: the site, then the detail; empty when the source has neither. */
  readonly secondary: string;
  /** What a screen reader says: "Open Search results on github.com" for a row with an address, else the title and what follows it. */
  readonly accessibleName: string;
}

/** @internal */
export function sourceRow(number: number, citation: Citation, strings: UiStrings): SourceRow {
  const url = sourceAddress(citation.address);
  const site = url ? siteOf(url) : undefined;
  const { title } = citation;
  const detail = citation.chunk !== undefined ? strings.part(citation.chunk) : citation.detail;
  const secondary = [site, detail].filter(Boolean).join(" \u00b7 ");
  const accessibleName = site ? strings.sourceOpenName(title, site) : secondary ? `${title}, ${secondary}` : title;
  return { number, citation, title, detail, address: url?.href, site, secondary, accessibleName };
}

/**
 * The page a source came from, when it may open: an absolute `http` or `https` address (the rule for links in answers,
 * `opensFromAnswer`) without a user name, at most 2,000 characters; else undefined. .NET: `CitationsRenderer.Address`.
 *
 * @internal
 */
export function sourceAddress(address: string | undefined): URL | undefined {
  const raw = address?.trim();
  if (!raw || raw.length > MAX_ADDRESS_CHARS || !opensFromAnswer(raw)) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  return url.username || url.password || !url.hostname ? undefined : url;
}

/**
 * The host name without `www.`. An international name stays as it is sent (`xn--...`), so a look-alike cannot pass for
 * another site.
 *
 * @internal
 */
export function siteOf(url: URL): string {
  const host = url.hostname;
  return host.startsWith("www.") && host.length > 4 ? host.slice(4) : host;
}

/**
 * Words from the outside as one line of plain text: hidden and control characters out, every run of white space one space,
 * cut at `max` with an ellipsis, never between the two halves of a surrogate pair. .NET: `UntrustedText.OneLine`.
 *
 * @internal
 */
export function oneLine(text: string | undefined, max: number): string {
  const line = cleanUntrusted(text ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  let keep = Math.max(0, max - 1);
  const last = line.charCodeAt(keep - 1);
  if (keep > 0 && last >= 0xd800 && last <= 0xdbff) keep--;
  return `${line.slice(0, keep)}\u2026`;
}
