/** The longest answer a time-stamp authority may send, in bytes (a token is a few kilobytes). Python: `_MAX_TIMESTAMP_ANSWER`. */
export const MAX_TIMESTAMP_ANSWER_BYTES = 1024 * 1024;

/**
 * An answer's body as bytes, or null when it is longer than `maxBytes`. A declared `Content-Length` over the limit is
 * refused before a byte is read; otherwise the bytes are counted while reading, and the body is cancelled once the limit
 * is passed.
 */
export async function readBoundedBytes(response: Response, maxBytes: number = MAX_TIMESTAMP_ANSWER_BYTES): Promise<Uint8Array | null> {
  const declared = response.headers.get("content-length")?.trim();
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) return null;
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}
