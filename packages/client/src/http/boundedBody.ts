import { FadenstackError } from "../errors.js";

/** The longest answer body from the Fadenstack server read whole (not streamed), in bytes as they arrive. */
export const SERVER_MAX_BODY_BYTES = 32 * 1024 * 1024;

/** The message when a body passes the limit; the endpoint path says the same of "the endpoint's answer". */
export const SERVER_BODY_TOO_LARGE = "The server's answer was larger than the SDK accepts.";

/** A body past the limit. Still a plain `FadenstackError` to a caller; the class lets inner `catch` blocks pass it on. */
export class BodyTooLargeError extends FadenstackError {
  constructor() {
    super(SERVER_BODY_TOO_LARGE);
    this.name = "FadenstackError";
  }
}

/**
 * An answer's body as text, at most `maxBytes` long. A declared `Content-Length` over the limit is refused before a
 * byte is read; an undeclared or understated body is counted as it arrives and cancelled once it passes the limit.
 * Throws a `FadenstackError`. Bytes are counted after any transfer decompression, as the SDK receives them.
 */
export async function readBodyText(response: Response, maxBytes: number = SERVER_MAX_BODY_BYTES): Promise<string> {
  const declared = response.headers?.get("content-length");
  if (declared && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new BodyTooLargeError();
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      total += value.byteLength;
      if (total > maxBytes) throw new BodyTooLargeError();
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
