import { describe, expect, it } from "vitest";

import { RESERVED_TOOL_NAMES, createSkillDocument } from "@fadenstack/agents";
import {
  CHAT_CARD_SKILLS, CHAT_SOURCES_SKILL, CHAT_SOURCES_SKILL_NAME, addChatCardSkills, checkSkill, checkSkillDocument,
  type BundledSkill,
} from "@fadenstack/skills";

import { ask, calls, standalone } from "./rig.js";

/**
 * The skills for the chat's cards (0.3.7): they pass the same checks every skill passes, stay short, use plain ASCII, keep their
 * examples on made-up data and reach a turn by name or by keyword. Port of the .NET `ChatCardSkillsTests`.
 */
const NAMES = CHAT_CARD_SKILLS.map((s) => s.name);
const skill = (name: string): BundledSkill => CHAT_CARD_SKILLS.find((s) => s.name === name)!;
const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** A standalone agent with the chat-card skills alone, and what its first model call got. */
async function firstCall(message: string) {
  const rig = standalone({ skills: addChatCardSkills({ store: false, switches: false }) });
  await ask(rig, message);
  const call = calls(rig.fake)[0]!;
  return { instructions: call.instructions ?? "", tools: call.tools };
}

describe("the chat-card skills", () => {
  it("are the skills of the cards a model can act on, in a fixed order", () => {
    expect(NAMES).toEqual(["chat-sources"]);
    expect(CHAT_SOURCES_SKILL_NAME).toBe("chat-sources");
    expect(CHAT_CARD_SKILLS[0]).toBe(CHAT_SOURCES_SKILL);
  });

  it.each(NAMES)("%s passes the checks every skill passes, with no error and no warning", (name) => {
    const { description, body } = skill(name);

    expect(checkSkill(skill(name), name)).toBeUndefined();
    expect(checkSkillDocument(createSkillDocument({ name, description, instructions: body }), name).issues).toEqual([]);
  });

  it("have names that are unique, and none is a name the SDK keeps or a tool", () => {
    expect(new Set(NAMES).size).toBe(NAMES.length);
    for (const name of NAMES) {
      expect(RESERVED_TOOL_NAMES).not.toContain(name);
      expect(["update_plan", "ask_person"]).not.toContain(name);
      expect(name).toMatch(/^chat-[a-z]+$/);
    }
  });

  it.each(NAMES)("%s is under 350 words, with short sentences, in plain ASCII", (name) => {
    const { body, description } = skill(name);

    expect(words(body)).toBeGreaterThanOrEqual(100);
    expect(words(body)).toBeLessThan(350);
    expect([...`${body}${description}`].filter((c) => c.codePointAt(0)! >= 128 && !"éâ".includes(c))).toEqual([]);
    for (const line of body.split("\n").filter((l) => !l.startsWith("#") && !l.startsWith("{"))) {
      for (const sentence of line.replace(/^[- 1234.]+/, "").split(/(?<=[.!?:])\s+/).filter(Boolean)) {
        expect(words(sentence), `${name}: ${sentence}`).toBeLessThanOrEqual(25);
      }
    }
  });

  it.each(NAMES)("%s has a description of one sentence with keywords in four languages", (name) => {
    const { description } = skill(name);

    expect(description.length).toBeGreaterThanOrEqual(60);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description.match(/\.(\s|$)/g)).toHaveLength(1); // one sentence: the full stop at its end
    expect(description.endsWith(").")).toBe(true);
    expect(description.split(";")).toHaveLength(4); // English, German, French and Spanish, in that order
  });

  it("say what the model can do with the sources card and what it cannot", () => {
    const { body } = CHAT_SOURCES_SKILL;

    expect(body).toContain("you cannot call it");
    expect(body).toContain("Nothing. There is no tool for this card.");
    expect(body).toContain("Only http and https addresses open"); // the card's rule
    expect(body).toContain("Never shorten, repair or invent one");
    expect(body).toContain("Citing by number"); // the model does not see the card's numbers
    expect(body).not.toContain("\r");
  });

  it("say which address to link, word for word as in .NET", () => {
    expect(CHAT_SOURCES_SKILL.body).toContain([
      "- Copy the address exactly as the source or search result gave it. Never shorten, repair or invent one.",
      "- Do not link an address that appears only inside a page's text, such as a sign-in link. Link the source's own address instead.",
      "- Never link an address with a key, token, password or signature in it, such as ?token=, ?key= or &sig=.",
    ].join("\n"));
    expect(CHAT_SOURCES_SKILL.body).not.toContain("as the tool gave it");
  });

  it("are added once each, and an app's own skill of that name stays", () => {
    const twice = addChatCardSkills(addChatCardSkills());
    const mine: BundledSkill = { name: "chat-sources", description: "The app's own.", body: "Its text." };
    const other: BundledSkill = { name: "house-style", description: "The app's style.", body: "Its text." };
    const options = { bundled: [mine, other], maxPreloaded: 2 };

    expect(twice.bundled!.map((b) => b.name)).toEqual(["chat-sources"]);
    expect(addChatCardSkills(options)).toEqual(options);
    expect(addChatCardSkills({ bundled: [other] }).bundled).toEqual([other, CHAT_SOURCES_SKILL]);
    expect(options.bundled).toEqual([mine, other]); // the app's options are not changed
  });

  it("can be picked by name, and an unknown name is refused", () => {
    const options = addChatCardSkills({}, "chat-sources", "chat-sources");

    expect(options.bundled!.map((b) => b.name)).toEqual(["chat-sources"]);
    expect(() => addChatCardSkills({}, "chat-mermaid")).toThrow("'chat-mermaid' is not a chat-card skill. The names are: chat-sources.");
  });

  it("come into the turn for a message that names one", async () => {
    const { instructions } = await firstCall("Answer as $chat-sources says.");

    expect(instructions).toContain("=== ACTIVE SKILL: chat-sources ===");
    expect(instructions).toContain("Cite a fact that came from a web page");
  });

  it.each([
    "Answer with sources, please.", "Bitte mit Quellen antworten.", "Réponds avec des sources.", "Con fuentes, por favor.",
  ])("come into the turn for %j, even where the app lists no skills", async (message) => {
    const { instructions, tools } = await firstCall(message);

    expect(instructions).toContain("=== ACTIVE SKILL: chat-sources ===");
    expect(tools).not.toContain("load_skill"); // the app's own skills alone: no list and no skill tool
  });

  it.each(["Plan a picnic for Sunday.", "What is the source of the Rhine?"])("stay out of %j", async (message) => {
    const { instructions } = await firstCall(message);

    expect(instructions).not.toContain("=== ACTIVE SKILL:");
  });
});
