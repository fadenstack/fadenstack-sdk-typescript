import { describe, expect, it } from "vitest";

import { isServerUserId, normalizedServerUrl, serverKey, serverUserId } from "../src/index.js";

// The same vectors are in the .NET and Python SDKs' tests: the three SDKs key a server's stores alike (ASVS 5.0 V8.2.2).
describe("server key", () => {
  it.each([
    ["https://Example.COM:443/", "https://example.com", "100680ad546ce6a577f42f52"],
    ["https://example.com", "https://example.com", "100680ad546ce6a577f42f52"],
    ["http://localhost:8080/api/", "http://localhost:8080/api", "82af95de8f8876e6c0b3e0f9"],
    ["http://localhost:8080/api", "http://localhost:8080/api", "82af95de8f8876e6c0b3e0f9"],
    ["https://example.com/a", "https://example.com/a", "2dce0a4c50441bfccfa9caf4"],
    ["https://example.com/b", "https://example.com/b", "d7fe568b31ae0fb9ee8a1311"],
    ["https://fadenstack.example:8443/gateway//", "https://fadenstack.example:8443/gateway", "fb027e1441de68b7dd2507e4"],
  ])("%s is keyed as %s", async (address, normalized, key) => {
    expect(normalizedServerUrl(address)).toBe(normalized);
    expect(await serverKey(address)).toBe(key);
  });

  it("drops the user, query and fragment, and knows no other scheme", async () => {
    expect(normalizedServerUrl("https://user:pw@example.com/?q=1#f")).toBe("https://example.com");
    expect(await serverKey("ftp://example.com")).toBeUndefined();
    expect(await serverKey("not an address")).toBeUndefined();
  });

  it("makes ids no earlier id of another server can equal", () => {
    const id = serverUserId("100680ad546ce6a577f42f52", "alice");
    expect(id).toBe("s.100680ad546ce6a577f42f52.alice");
    expect(isServerUserId(id)).toBe(true);
    expect(isServerUserId("s.100680ad546ce6a577f42f5.alice")).toBe(false);
    expect(isServerUserId("s.100680AD546CE6A577F42F52.alice")).toBe(false);
    expect(isServerUserId("alice")).toBe(false);
  });

  it("trims a long run of slashes in one pass", () => {
    const started = performance.now();
    expect(normalizedServerUrl(`https://example.com/${"/".repeat(200_000)}x${"/".repeat(200_000)}`)).toMatch(/x$/);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
