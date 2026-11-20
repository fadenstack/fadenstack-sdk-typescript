import { describe, expect, it } from "vitest";

import { AgentTokenProvider, MemoryTokenStore, forgetSignIn, type TokenSet } from "../src/index.js";

const tokens = (agent: string): TokenSet => ({ accessToken: "a", accessExpiresAt: 1, refreshToken: "r", refreshExpiresAt: 2, deviceId: "d", agentId: "i", agent });

/** A host whose person removed another identity's data forgets that identity's kept sign-in: the key is the provider's own. .NET: `AgentTokenProvider.ForgetAsync`. */
describe("forgetSignIn", () => {
  it("deletes the sign-in kept for the server and the agent under the key the provider keeps it, and no other", async () => {
    const store = new MemoryTokenStore();
    await store.save(AgentTokenProvider.storeKey("https://ai.example.test", "docs"), tokens("docs"));
    await store.save(AgentTokenProvider.storeKey("https://ai.example.test", "other"), tokens("other"));
    await store.save(AgentTokenProvider.storeKey("https://faden.test", "docs"), tokens("docs"));

    await forgetSignIn(store, "https://ai.example.test", "docs"); // the address as MyDataIdentity.server names it: with or without the slash

    expect(await store.load(AgentTokenProvider.storeKey("https://ai.example.test/", "docs"))).toBeUndefined();
    expect(await store.load(AgentTokenProvider.storeKey("https://ai.example.test", "other"))).toBeDefined();
    expect(await store.load(AgentTokenProvider.storeKey("https://faden.test", "docs"))).toBeDefined();
    await forgetSignIn(store, new URL("https://faden.test/"), "docs");
    expect(await store.load(AgentTokenProvider.storeKey("https://faden.test", "docs"))).toBeUndefined();
  });

  it("refuses a relative address and a blank agent, and deletes nothing", async () => {
    const store = new MemoryTokenStore();
    const key = AgentTokenProvider.storeKey("https://faden.test", "docs");
    await store.save(key, tokens("docs"));

    await expect(forgetSignIn(store, "/relative", "docs")).rejects.toBeInstanceOf(TypeError);
    await expect(forgetSignIn(store, "https://faden.test", "  ")).rejects.toBeInstanceOf(TypeError);

    expect(await store.load(key)).toBeDefined();
  });
});
