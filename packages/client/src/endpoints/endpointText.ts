// What of an endpoint's own words about an error the SDK keeps, and where (sdk 0.3.1-rc.4; OWASP ASVS 5.0 V16.2, V16.5.1): they can
// echo what was sent (Ollama's "error parsing tool call: raw='{…}'"), so they never go into an error's message. .NET: the same in
// `EndpointTransport` (`SafeCode`, `CleanText`).

const CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

/** An endpoint's error code when it is a plain token (`A-Za-z0-9_.:-`, at most 64 characters), else undefined: a code can be any text. */
export function safeEndpointCode(code: string | undefined): string | undefined {
  return code !== undefined && CODE_PATTERN.test(code) ? code : undefined;
}

/** The endpoint's text for `FadenstackError.endpointMessage`: control characters out, at most 300 characters; undefined when empty. */
export function cleanEndpointText(text: string | undefined): string | undefined {
  // eslint-disable-next-line no-control-regex
  const clean = (text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
  if (clean === "") return undefined;
  return clean.length <= 300 ? clean : `${clean.slice(0, 300)}...`;
}
