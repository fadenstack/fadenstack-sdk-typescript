// The skills that teach a model to use the chat's cards (0.3.7), as bundled skills an app adds to `SkillsOptions.bundled` with
// `addChatCardSkills()`. One skill for each card the model can act on. They sit in this package because a `BundledSkill` lives
// here and the packages that make the cards (`agents`, `ui`) cannot see it. Each text is short (under 350 words), ASCII only,
// with its examples on made-up data, and it is plain instructions that never change a tool's class or a grant (skill text is
// untrusted by the module either way). .NET: `ChatCardSkills`, whose texts these are word for word.

import type { BundledSkill, SkillsOptions } from "./module.js";

/** The sources card: how to cite what a tool gave the model. */
export const CHAT_SOURCES_SKILL_NAME = "chat-sources";

const SOURCES_TEXT = `# Cite your sources

The app may show a Sources card under your answer. You do not make it and you cannot call it.

## When to cite
- Cite a fact that came from a web page or a document a tool gave you.
- Do not cite a source no tool gave you.
- Do not cite facts from the chat itself.

## What the person sees
- A card headed "Sources" with the number of sites.
- One numbered row for each source, with its title and its site.
- A click on a row opens the page. Only http and https addresses open.
- A source without an address shows as plain text.
- The card appears only when the server sends sources. So link each page in the sentence that uses it.

## How to cite in your answer
- Say where a fact came from, in words: According to "Harbor tide tables", high tide is at 06:40.
- Link a page in Markdown when you have its address: [Harbor tide tables](https://example.org/tides).
- Copy the address exactly as the source or search result gave it. Never shorten, repair or invent one.
- Do not link an address that appears only inside a page's text, such as a sign-in link. Link the source's own address instead.
- Never link an address with a key, token, password or signature in it, such as ?token=, ?key= or &sig=.
- Keep it short. One citation for each claim is enough, even when two sources agree.

## What you get back
Nothing. There is no tool for this card.

## Common mistakes
- Citing by number. You do not see the card's numbers.
- Listing every address at the end of the answer. The card already lists the sources.
- Making up a title or an address that no tool returned.
- Writing "see the card" when no card appeared.
`;

/** The skill for the sources card: how to cite web pages and documents a tool gave the model. */
export const CHAT_SOURCES_SKILL: BundledSkill = Object.freeze({
  name: CHAT_SOURCES_SKILL_NAME,
  description: "Cites the web pages and documents a tool gave you, so the Sources card and your answer agree "
    + "(sources, citations, references, links; Quellen, Quellenangaben, Belege, Links; sources, citations, références, liens; "
    + "fuentes, citas, referencias, enlaces).",
  body: SOURCES_TEXT,
  // Words a person uses when they ask for sources: then the text comes into the turn even where the app lists no skills.
  fadenYaml: "trigger_rules:\n  keywords: [sources, cite, citations, references, Quellen, Quellenangaben, Belege, citer, références, "
    + "fuentes, citar, citas, referencias]\n",
});

/** Every chat-card skill, in a fixed order. */
export const CHAT_CARD_SKILLS: readonly BundledSkill[] = Object.freeze([CHAT_SOURCES_SKILL]);

/**
 * `options` with the chat-card skills among its bundled skills: all of them, or only those whose names are given
 * (`CHAT_SOURCES_SKILL_NAME`). A skill the app has already added under that name stays as it is. Returns a copy; `options`
 * is not changed: `skillsModule(addChatCardSkills({ bundled, store }))`. Throws for a name that is no chat-card skill.
 */
export function addChatCardSkills(options: SkillsOptions = {}, ...names: string[]): SkillsOptions {
  const chosen = names.length > 0 ? names.map(find) : CHAT_CARD_SKILLS;
  const bundled = [...(options.bundled ?? [])];
  for (const skill of chosen) {
    if (!bundled.some((b) => b.name === skill.name)) bundled.push(skill);
  }
  return { ...options, bundled };
}

function find(name: string): BundledSkill {
  const skill = CHAT_CARD_SKILLS.find((s) => s.name === name);
  if (skill) return skill;
  throw new Error(`'${name}' is not a chat-card skill. The names are: ${CHAT_CARD_SKILLS.map((s) => s.name).join(", ")}.`);
}
