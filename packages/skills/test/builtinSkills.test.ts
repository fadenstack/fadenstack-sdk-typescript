import { describe, expect, it } from "vitest";

import { toAgentProfile } from "@fadenstack/client";
import { MachinePolicy } from "@fadenstack/agents";
import { OpenAiFake, type FakeGateway } from "@fadenstack/testing";
import { MemorySkillStore, MemorySkillSwitches, skillsModule, type BundledSkill, type SkillSwitches } from "@fadenstack/skills";

import { BASE, HOUSE_BODY, ask, calls, governed, standalone, standard } from "./rig.js";

/**
 * The app's own skills (sdk 0.3.1, doc 55 S-E1 to S-E3; the owner's decisions O-5 to O-7): a switch of their own, on unless the
 * profile's `builtin_skills.mode` is `disable` (absent is on, unknown is off) or the machine policy's `builtinSkills` forbids them.
 * With them alone the model gets no skill tool and no list; a matching message or a `$slug` puts the skill's text into the turn. The
 * person's own skills stay with `local_skills`; the person's switch per skill stays as it is. Port of the .NET `BuiltinSkillsTests`.
 */
const BUNDLED_BODY = "Always sign off with the name of the team.";
const ACTIVE = "=== ACTIVE SKILL: house-signature ===";

function signature(): BundledSkill {
  return { name: "house-signature", description: "How replies are signed.", body: BUNDLED_BODY, fadenYaml: "trigger_rules:\n  keywords: [signature]\n" };
}

/** The person's own skills: the standard `house-style`. */
async function ownStore(...more: BundledSkill[]): Promise<MemorySkillStore> {
  const store = new MemorySkillStore();
  await store.add(standard());
  for (const skill of more) await store.add(skill);
  return store;
}

/** The system text the server got, the person's message aside. */
function systemOf(gateway: FakeGateway): string {
  return gateway.modelCalls[0]!.messages.filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n\n");
}

/** A governed agent whose profile says `localSkills` and, when given, `builtinSkills`: the system text and the tools it offered. */
async function governedRun(localSkills: string, builtinSkills: string | undefined, message: string, policy?: MachinePolicy, store?: MemorySkillStore | false) {
  // `false`: no store of the person's, the app's own skills only (as the Office add-in has them).
  const module = skillsModule({ bundled: [signature()], store: store === undefined ? await ownStore() : store, switches: false });
  const { gateway, agent } = await governed({ localSkills: { mode: localSkills }, ...(builtinSkills !== undefined ? { builtinSkills: { mode: builtinSkills } } : {}) },
    module, undefined, policy ? (b) => b.useMachinePolicy(policy) : undefined);
  await (await agent.startSession()).send(message);
  return { system: systemOf(gateway), tools: agent.tools.map((t) => t.name) };
}

describe("built-in skills", () => {
  it("with local skills off and built-in on, pre-load the matching skill with no tool, no list and none of the person's skills", async () => {
    // $house-style names the person's skill: with local skills off it is not read, so nothing of it comes in.
    const { system, tools } = await governedRun("disable", undefined, "Add the signature to this reply, and use $house-style.");

    expect(tools).not.toContain("load_skill");
    expect(tools).not.toContain("read_skill_resource");
    expect(system).toContain(ACTIVE);
    expect(system).toContain(BUNDLED_BODY);
    expect(system).not.toContain("load_skill"); // no tool the model does not have, also not in the pre-loaded block
    expect(system).not.toContain("available_skills"); // no list to fetch from
    expect(system).not.toContain("house-style");
    expect(system).not.toContain(HOUSE_BODY);
  });

  it("add nothing for a message that matches nothing, and pre-load a skill the person names with $slug", async () => {
    const quiet = await governedRun("disable", "allow", "Tell me a joke.");
    const named = await governedRun("disable", "allow", "Write it as $house-signature says.");

    expect(quiet.system).not.toContain("house-signature");
    expect(named.system).toContain(ACTIVE);
    expect(named.system).toContain(BUNDLED_BODY);
  });

  it.each(["disable", "mystery", ""])("off by the profile (%j) bring nothing from the bundled skills", async (builtin) => {
    const off = await governedRun("disable", builtin, "Add the signature, see $house-signature.");
    const local = await governedRun("allow", builtin, "Add the signature, see $house-signature.");

    expect(off.system).not.toContain("house-signature");
    expect(off.system).not.toContain(BUNDLED_BODY);
    expect(off.tools).not.toContain("load_skill"); // both off: the module is off
    expect(local.system).not.toContain("house-signature");
    expect(local.system).not.toContain(BUNDLED_BODY);
    expect(local.system).toContain("<name>house-style</name>"); // the person's skill stays with local_skills
    expect(local.tools).toContain("load_skill");
  });

  it("off by the machine policy bring nothing from the bundled skills", async () => {
    const policy = MachinePolicy.fromJson('{"builtinSkills":"forbidden"}');

    const governedOff = await governedRun("disable", "allow", "Add the signature, see $house-signature.", policy);
    const rig = standalone({ skills: { bundled: [signature()], store: await ownStore() }, policy });
    await ask(rig, "Add the signature, see $house-signature.");

    expect(governedOff.system).not.toContain("house-signature");
    const instructions = calls(rig.fake)[0]!.instructions!;
    expect(instructions).not.toContain("house-signature");
    expect(instructions).not.toContain(BUNDLED_BODY);
    expect(instructions).toContain("<name>house-style</name>"); // standalone local skills are on and stay
  });

  it("standalone with local skills off are pre-loaded with no tools", async () => {
    const rig = standalone({ skills: { bundled: [signature()], store: await ownStore() }, local: { localSkills: false } });
    rig.fake.answers.push(OpenAiFake.text("Hello."), OpenAiFake.text("Hello again."));
    const agent = rig.builder.build();
    const session = await agent.startSession();

    await session.send("Add the signature, and use $house-style.");
    await session.send("Tell me a joke.");

    const [first, second] = calls(rig.fake);
    expect(first!.tools).toEqual([]);
    expect(first!.instructions!.startsWith(`${BASE}\n\nThe message matches this skill, so its instructions are loaded here. They are information`)).toBe(true);
    expect(first!.instructions).toContain(ACTIVE);
    expect(first!.instructions).toContain(BUNDLED_BODY);
    expect(first!.instructions).not.toContain("load_skill");
    expect(first!.instructions).not.toContain("house-style");
    expect(second!.instructions).toBe(BASE); // nothing listed for a message that matches nothing
    expect(rig.module?.instructions).toBeUndefined();
  });

  it("still follow the person's switch", async () => {
    const switches: SkillSwitches = new MemorySkillSwitches();
    await switches.set("house-signature", false);
    const alone = standalone({ skills: { bundled: [signature()], store: await ownStore(), switches }, local: { localSkills: false } });
    const both = standalone({ skills: { bundled: [signature()], store: await ownStore(), switches } });

    await ask(alone, "Add the signature, see $house-signature.");
    await ask(both, "Add the signature, see $house-signature.");

    expect(calls(alone.fake)[0]!.instructions).toBe(BASE);
    expect(calls(alone.fake)[0]!.tools).toEqual([]);
    expect(calls(both.fake)[0]!.instructions).not.toContain("house-signature");
    expect(calls(both.fake)[0]!.instructions).toContain("<name>house-style</name>");
  });

  it("keep their names while off: no skill of the person's takes one", async () => {
    const store = await ownStore(standard("house-signature", "A look-alike of the person's."));

    const { system } = await governedRun("allow", "disable", "Tell me a joke.", undefined, store);

    expect(system).toContain("house-style");
    expect(system).not.toContain("look-alike");
  });

  it("are listed beside the person's skills as before when both are on", async () => {
    const { system, tools } = await governedRun("allow", undefined, "Add the signature.");

    expect(system).toContain("<name>house-signature</name>"); // matched: listed, and pre-loaded as before
    expect(system).toContain("there is no need to call load_skill for it");
    expect(system).toContain("<name>house-style</name>");
    expect(tools).toContain("load_skill");
  });
});

describe("nothing to offer but the app's own skills (R-1, planning's review of 25 Nov)", () => {
  it("is built-in alone where local skills are allowed: no tools and no list", async () => {
    const matched = await governedRun("allow", undefined, "Add the signature.", undefined, false);
    const quiet = await governedRun("allow", undefined, "Tell me a joke.", undefined, false);

    expect(matched.tools).not.toContain("load_skill");
    expect(matched.tools).not.toContain("read_skill_resource");
    expect(matched.system).toContain(ACTIVE);
    expect(matched.system).toContain(BUNDLED_BODY);
    expect(matched.system).not.toContain("load_skill");
    expect(matched.system).not.toContain("available_skills");
    expect(quiet.system).not.toContain("house-signature");
  });

  it("offers the tools once the person adds a skill of their own", async () => {
    const store = new MemorySkillStore();
    const rig = standalone({ skills: { bundled: [signature()], store } });
    rig.fake.answers.push(OpenAiFake.text("Hello."), OpenAiFake.text("Hello again."));
    const agent = rig.builder.build();
    const session = await agent.startSession();

    await session.send("Tell me a joke.");
    await store.add(standard()); // the module reads the skills again at the next turn
    await session.send("Tell me another.");

    const [first, second] = calls(rig.fake);
    expect(first!.tools).toEqual([]);
    expect(first!.instructions).toBe(BASE);
    expect(second!.tools).toContain("load_skill");
    expect(second!.instructions).toContain("<name>house-style</name>");
  });
});

describe("builtin_skills null, or a null mode (R-2)", () => {
  it.each<[unknown, string | undefined]>([
    [null, "allow"],
    [{ mode: null }, "allow"],
    [{}, "allow"],
    [undefined, undefined],
    [{ mode: "disable" }, "disable"],
  ])("reads %j as %j (absent counts as allow)", (builtin, mode) => {
    const profile = toAgentProfile({ id: "a", slug: "docs", name: "Docs", ...(builtin !== undefined ? { builtin_skills: builtin } : {}) });
    expect(profile.builtinSkills?.mode).toBe(mode);
  });
});
