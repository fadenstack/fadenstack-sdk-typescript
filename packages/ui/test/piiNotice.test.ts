import { describe, expect, it } from "vitest";

import { FadenstackClient, loginWithPassword } from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, NoticePart, builtInStrings, englishStrings, immediateScheduler } from "@fadenstack/ui";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

const pii = {
  type: "CUSTOM",
  name: "faden.pii",
  value: { mode: "tokenize", entities: { LOCATION: 38, PERSON: 21, IP_ADDRESS: 4, URL: 4, EMPLOYEE_ID: 2, EMAIL_ADDRESS: 0 } },
};

async function chat() {
  const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page" }], model: () => ({ text: "Answer.", events: [pii] }) });
  const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
  await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
  const approvals = new ApprovalBroker();
  const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
  const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
  await vm.initialize();
  return vm;
}

const notice = (vm: AgentChatViewModel) => vm.turns.at(-1)!.parts.find((p): p is NoticePart => p instanceof NoticePart)!;

describe("the notice for personal data kept from the model (faden.pii)", () => {
  it("names each kind in the panel's language with its count, one it does not know by its key, and follows a change of language", async () => {
    const vm = await chat();
    await vm.send("Hi");
    expect(notice(vm).message).toBe("69 values kept from the model: location (38), person (21), IP address (4), URL (4), employee id (2)");
    await vm.setLanguage("de");
    expect(notice(vm).message).toBe("69 Werte vom Modell ferngehalten: Ort (38), Person (21), IP-Adresse (4), URL (4), employee id (2)");
    await vm.setLanguage("zh-Hans");
    expect(notice(vm).message).toBe("已对模型隐藏 69 个值：地点（38）、人名（21）、IP 地址（4）、网址（4）、employee id（2）");
  });

  it("has a word for every type the server's PII check knows, in every language (the same 41 as the .NET SDK)", () => {
    const types = Object.keys(englishStrings.piiTypes).sort();
    expect(types).toHaveLength(41);
    for (const strings of Object.values(builtInStrings)) {
      expect(Object.keys(strings!.piiTypes).sort()).toEqual(types);
      expect(Object.values(strings!.piiTypes).every((word) => word.trim().length > 0)).toBe(true);
    }
  });
});
