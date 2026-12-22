/**
 * The server a person's data on this device belongs to (owner, 22 Dec 2026). Two servers can give the same tenant and user id:
 * a server chooses them. So the SDK keys a server person's stores by the server too: the id it keeps for the person is
 * `s.<key>.<user id>`, where the key comes from the address the client connects to (the API's address, else the server's).
 * The .NET and Python SDKs compute the same key (`FadenstackPaths.ServerKey`, `paths.server_key`). OWASP ASVS 5.0 V8.2.2.
 */

/** What starts the id the SDK keeps for a server's person: `s.`, then the server key and a dot. */
export const SERVER_USER_PREFIX = "s.";

/** How many hex characters of the address's SHA-256 make the key (96 bits). */
export const SERVER_KEY_LENGTH = 24;

/**
 * The address as the key is made from: an http or https address, scheme and host in lower case (the host in ASCII, as `URL`
 * gives it), no default port, the path without trailing slashes, no user, query or fragment. Undefined for anything else.
 */
export function normalizedServerUrl(value: string | URL | undefined): string | undefined {
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value.toString());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  let path = url.pathname;
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end--; // one pass, no pattern (ASVS 5.0 V1.3.10)
  path = path.slice(0, end);
  return `${url.protocol}//${url.host}${path}`;
}

/** The server key of an address: the first 24 hex characters of the SHA-256 of `normalizedServerUrl`; undefined when it has none. */
export async function serverKey(value: string | URL | undefined): Promise<string | undefined> {
  const text = normalizedServerUrl(value);
  if (text === undefined) return undefined;
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex.slice(0, SERVER_KEY_LENGTH);
}

/** The id the SDK keeps for a person of the server with `key`: `s.<key>.<userId>`. */
export function serverUserId(key: string, userId: string): string {
  return `${SERVER_USER_PREFIX}${key}.${userId}`;
}

/** Whether `userId` has the form `serverUserId` makes (`s.`, 24 lower-case hex characters, a dot). */
export function isServerUserId(userId: string): boolean {
  if (userId.length <= SERVER_USER_PREFIX.length + SERVER_KEY_LENGTH || !userId.startsWith(SERVER_USER_PREFIX)) return false;
  for (let i = SERVER_USER_PREFIX.length; i < SERVER_USER_PREFIX.length + SERVER_KEY_LENGTH; i++) {
    const c = userId.charCodeAt(i);
    if (!((c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66))) return false;
  }
  return userId.charCodeAt(SERVER_USER_PREFIX.length + SERVER_KEY_LENGTH) === 0x2e;
}
