import { describe, expect, it } from "vitest";

import {
  EndpointContextLengthError,
  EndpointKeyRejectedError,
  EndpointModelNotFoundError,
  EndpointNotCompatibleError,
  ErrorCodes,
  FadenstackApiError,
  FadenstackClient,
  FadenstackRateLimitedError,
  FadenstackSignInRequiredError,
  FadenstackStreamError,
  FadenstackUnreachableError,
  loginWithPassword,
  type FetchLike,
} from "@fadenstack/client";
import { FadenstackAgent, MemorySessionStore } from "@fadenstack/agents";
import { AgentChatViewModel, ApprovalBroker, NoticePart, builtInStrings, englishStrings, failureText, hostErrorText, immediateScheduler } from "@fadenstack/ui";
import { FakeGateway } from "@fadenstack/testing";
import { testServices } from "./services.js";

// What a person is told about a failure (sdk 0.3.1-rc.4; OWASP ASVS 5.0 V16.5.1, V16.2): an endpoint's own words can echo what was sent
// (Ollama's "error parsing tool call: raw='{…}'" carries the model's arguments), so they never reach the screen; each kind the SDK knows
// has a sentence in the panel's language; a Fadenstack server's refusal keeps the server's words; anything else is generic.
// .NET: FailureTextTests.

const german = builtInStrings["de"]!;
const fromEndpoint = <T extends Error & { fromEndpoint: boolean; endpointMessage: string | undefined }>(error: T, said: string): T => {
  error.fromEndpoint = true;
  error.endpointMessage = said;
  return error;
};

describe("failureText", () => {
  it("says for a failed chat turn answered 404 that the model may be gone or the address wrong; elsewhere not compatible", () => {
    const notFound = new EndpointNotCompatibleError(404, "x");
    expect(failureText(englishStrings, notFound, { turn: true })).toBe(englishStrings.failureChatNotFound);
    expect(failureText(german, notFound, { turn: true })).toBe(german.failureChatNotFound);
    expect(failureText(englishStrings, notFound)).toBe(englishStrings.wizardProblem.NotCompatible);
    expect(failureText(englishStrings, new EndpointNotCompatibleError(405, "x"), { turn: true })).toBe(englishStrings.wizardProblem.NotCompatible);
  });

  it("gives each kind its sentence and never an app's own message", () => {
    expect(failureText(englishStrings, new Error("C:\\Users\\someone\\Offer for Mustermann.docx is locked"))).toBe(englishStrings.failureGeneric);
    expect(failureText(englishStrings, undefined)).toBe(englishStrings.failureGeneric);
    expect(failureText(englishStrings, new EndpointKeyRejectedError(401, "x"))).toBe(englishStrings.wizardProblem.KeyRejected);
    expect(failureText(englishStrings, new FadenstackUnreachableError("x"))).toBe(englishStrings.wizardProblem.Unreachable);
    expect(failureText(englishStrings, new FadenstackSignInRequiredError("x"))).toBe(englishStrings.wizardSignInEnded);
    expect(failureText(englishStrings, new EndpointContextLengthError(400, "x"))).toBe(englishStrings.failureTooLong);
    expect(failureText(englishStrings, new Error("wrapper", { cause: new EndpointModelNotFoundError(404, "x") }))).toBe(englishStrings.wizardProblem.ModelNotFound);
    expect(failureText(german, new Error("x"))).toBe("Etwas ist schiefgelaufen. Versuchen Sie es erneut.");
  });

  it("says only the status for an endpoint's error, and that its answer broke off, whatever the endpoint said", () => {
    const said = "error parsing tool call: raw='{\"iban\":\"DE02120300000000202051\"}'";
    expect(failureText(englishStrings, fromEndpoint(new FadenstackApiError(500, "The endpoint answered 500"), said))).toBe("The AI server could not answer (error 500). Try again.");
    expect(failureText(englishStrings, fromEndpoint(new FadenstackStreamError("The endpoint's answer broke off."), said))).toBe("The answer broke off. Try again.");
    expect(failureText(englishStrings, fromEndpoint(new FadenstackStreamError("x", ErrorCodes.contextLengthExceeded), said))).toBe(englishStrings.failureTooLong);
    expect(failureText(englishStrings, fromEndpoint(new FadenstackRateLimitedError(429, "x", undefined, undefined), said))).toBe(englishStrings.wizardProblem.RateLimited);
  });

  it("keeps a server's refusal in the server's words and gives a picture refusal the panel's sentence", () => {
    expect(failureText(englishStrings, new FadenstackApiError(403, "Your organisation turned this agent off.", { code: ErrorCodes.agentDisabled }))).toBe("Your organisation turned this agent off.");
    expect(failureText(englishStrings, new FadenstackRateLimitedError(429, "Your monthly budget is used up until 1 December.", "budget_exceeded", undefined)))
      .toBe("Your monthly budget is used up until 1 December.");
    const pictures = new FadenstackApiError(403, "server text", { code: ErrorCodes.piiPicturesRefused });
    expect(failureText(englishStrings, pictures)).toBe(englishStrings.picturesRefusedUnchecked);
    expect(failureText(german, pictures).startsWith("Bilder werden nicht auf personenbezogene Daten geprüft, und Ihre Organisation")).toBe(true);
  });

  it("lets a host's own hook keep its sentence, and an SDK error through it still gets the panel's", () => {
    expect(hostErrorText(englishStrings, new Error("Select a file first."))).toBe("Select a file first.");
    expect(hostErrorText(englishStrings, new Error(""))).toBe(englishStrings.failureGeneric);
    expect(hostErrorText(englishStrings, fromEndpoint(new FadenstackApiError(502, "x"), "raw"))).toBe("The AI server could not answer (error 502). Try again.");
  });
});

describe("a model request the app's own fetch refuses during a turn (sdk 0.3.1)", () => {
  it("fails the turn with the generic sentence, never 'the server cannot be reached'", async () => {
    const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page" }], model: () => ({ text: "A summary." }) });
    let open = true;
    const guarded: FetchLike = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!open && url.includes("chat/completions")) return Promise.reject(new Error("Access to this source ended."));
      return gateway.fetch(input, init);
    };
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: guarded });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: guarded }));
    const approvals = new ApprovalBroker();
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
    const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
    await vm.initialize();
    await vm.send("Summarise the file.");
    expect(vm.turns.at(-1)!.errorMessage).toBeUndefined();

    open = false;
    await vm.send("And the second file?");
    expect(vm.turns.at(-1)!.errorMessage).toBe(englishStrings.failureGeneric);
  });
});

describe("the note for pictures that went unchecked (faden.pii_pictures_unchecked)", () => {
  async function chat(count: number) {
    const event = (n: string) => ({ type: "CUSTOM", name: "faden.pii_pictures_unchecked", value: { count, message: `The gateway's English (${n}).` } });
    const gateway = new FakeGateway({ agents: [{ slug: "page", name: "Page" }], model: () => ({ text: "A cat.", events: [event("first"), event("again")] }) });
    const { client, tokens } = FadenstackClient.forAgent({ serverUrl: gateway.serverUrl, agent: "page", fetch: gateway.fetch });
    await tokens.signIn(await loginWithPassword({ apiUrl: gateway.serverUrl, email: "user@example.com", password: "secret", fetch: gateway.fetch }));
    const approvals = new ApprovalBroker();
    const agent = FadenstackAgent.createBuilder().useClient(client).useSessionStore(new MemorySessionStore()).useApprovals(approvals).build();
    const vm = new AgentChatViewModel(agent, approvals, { ...testServices(), scheduler: immediateScheduler, automaticLanguage: "en" });
    await vm.initialize();
    await vm.send("What is in the picture?");
    return vm.turns.at(-1)!.parts.filter((p): p is NoticePart => p instanceof NoticePart);
  }

  it.each([
    [1, "Pictures are not checked for personal data, so the picture went to the model as it is."],
    [2, "Pictures are not checked for personal data, so 2 pictures went to the model as they are."],
  ])("is one line in the panel's words, never the gateway's, once per answer (%i)", async (count, line) => {
    const notices = await chat(count);
    expect(notices.map((n) => n.message)).toEqual([line]);
  });
});
