import { describe, expect, it } from "vitest";

import { MyDataSettingsViewModel, builtInStrings, englishStrings, type UiStrings } from "@fadenstack/ui";

import { FakeMyData, IDENTITIES } from "./myDataFakes.js";

// "Remove my data" also offers the device's other identities (owner, 20 and 21 Nov 2026): named by the own AI or the server's address,
// none ticked, what stays said as it changes, only the ticked passed on, how many went in the result. .NET: MyDataIdentitiesViewTests.

const LANGUAGES = ["en", "de", "fr", "es", "zh-Hans"] as const;
const list = (names: string[], language = "en") => new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(names);

const model = (strings: UiStrings = englishStrings, identities = IDENTITIES, locale: string | undefined = "en-US") => {
  const source = new FakeMyData("alone");
  source.identities_ = [...identities];
  return { source, vm: new MyDataSettingsViewModel({ source, strings: () => strings, locale }) };
};

describe("the other identities in the removal's confirmation", () => {
  it("lists them with names and details, none ticked, and says what stays", async () => {
    const { vm, source } = model();
    await vm.askRemoveThisApp();

    expect(vm.otherIdentities.map((c) => [c.name, c.detail, c.checked])).toEqual([
      ["Your own AI", "Chats: 85 · last used 11/20/26", false],
      ["ai.example.test", "Chats: 5 · last used 11/12/26", false],
      ["lab.example.test:8443", "Chats: 1", false], // the port when not the default; no date when none is known
      ["An earlier server connection", "Chats: 200 · last used 10/3/26", false],
    ]);
    expect(vm.othersHeading).toBe("Your other connections in this browser");
    expect(vm.othersIntro).toBe("Their data stays unless you tick them:");
    expect(vm.staysText).toBe(`Stays in this browser: ${list(["Your own AI", "ai.example.test", "lab.example.test:8443", "An earlier server connection"])}.`);
    expect(source.identityScopes).toEqual(["thisApp"]);
    expect(JSON.stringify(vm.otherIdentities)).not.toMatch(/user|tenant/i);
  });

  it("asks for the identities of the scope of the question", async () => {
    const { vm, source } = model();
    await vm.askRemoveAll();
    expect(source.identityScopes).toEqual(["allApps"]);
    expect(vm.hasOtherIdentities).toBe(true);
  });

  it("changes what stays with each tick, and says nothing when all are ticked", async () => {
    const { vm } = model();
    await vm.askRemoveThisApp();
    const ids = vm.otherIdentities.map((c) => c.id);

    vm.setIdentityChecked(ids[0]!, true);
    expect(vm.otherIdentities[0]!.checked).toBe(true);
    expect(vm.staysText).toBe(`Stays in this browser: ${list(["ai.example.test", "lab.example.test:8443", "An earlier server connection"])}.`);
    for (const id of ids.slice(1)) vm.setIdentityChecked(id, true);
    expect(vm.staysText).toBe("");
    vm.setIdentityChecked(ids[1]!, false);
    expect(vm.staysText).toBe("Stays in this browser: ai.example.test.");
    vm.setIdentityChecked("identity-99", true); // an unknown id changes nothing
    vm.setIdentityChecked("nonsense", true);
    expect(vm.otherIdentities.filter((c) => c.checked)).toHaveLength(3);
  });

  it("passes only the ticked identities to the removal, and says how many went", async () => {
    const { vm, source } = model();
    await vm.askRemoveThisApp();
    vm.setIdentityChecked("identity-0", true);
    vm.setIdentityChecked("identity-3", true);

    await vm.confirm();

    expect(source.deletedWith).toEqual([{ scope: "thisApp", others: [IDENTITIES[0], IDENTITIES[3]] }]);
    expect(vm.statusText).toContain("Other connections removed: 2.");
    expect(vm.otherIdentities).toEqual([]); // outside a question
    expect(vm.staysText).toBe("");
  });

  it("removes nothing of another identity without a tick", async () => {
    const { vm, source } = model();
    await vm.askRemoveAll();

    await vm.confirm();

    expect(source.deletedWith).toEqual([]);
    expect(source.calls).toEqual(["remove:allApps"]);
    expect(vm.statusText).not.toContain("Other connections");
  });

  it("says it in the result of a removal of everything too", async () => {
    const { vm } = model();
    await vm.askRemoveAll();
    vm.setIdentityChecked("identity-1", true);
    await vm.confirm();
    expect(vm.statusText).toBe(`${englishStrings.myDataRemovedAll} Other connections removed: 1.`);
  });

  it("shows no list when the source lists none, or fails to, and a cancelled question leaves none", async () => {
    const { vm } = model();
    const quiet = new FakeMyData("alone");
    (quiet as { identities?: unknown }).identities = undefined;
    const without = new MyDataSettingsViewModel({ source: quiet, strings: () => englishStrings });
    await without.askRemoveThisApp();
    expect([without.hasOtherIdentities, without.othersHeading, without.othersIntro, without.staysText]).toEqual([false, "", "", ""]);

    const broken = new FakeMyData("alone");
    broken.identities = () => Promise.reject(new Error("boom"));
    const failing = new MyDataSettingsViewModel({ source: broken, strings: () => englishStrings });
    await failing.askRemoveThisApp();
    expect(failing.hasOtherIdentities).toBe(false);
    await failing.confirm(); // the plain removal still works
    expect(broken.calls).toEqual(["remove:thisApp"]);

    await vm.askRemoveThisApp();
    vm.cancel();
    expect(vm.otherIdentities).toEqual([]);
    await vm.askRemoveThisApp();
    expect(vm.otherIdentities.every((c) => !c.checked)).toBe(true); // asking again starts with none ticked
  });

  it("writes the date in the person's regional format, whatever the texts' language (owner, 21 Nov 2026)", async () => {
    const german = model(builtInStrings.de!, IDENTITIES, "en-US");
    const english = model(englishStrings, IDENTITIES, "de-DE");
    const source = new FakeMyData("alone");
    source.identities_ = [...IDENTITIES];
    const unset = { vm: new MyDataSettingsViewModel({ source, strings: () => englishStrings }) }; // no locale (model() would default it)
    await Promise.all([german.vm.askRemoveThisApp(), english.vm.askRemoveThisApp(), unset.vm.askRemoveThisApp()]);

    expect(german.vm.otherIdentities[0]!.detail).toBe(builtInStrings.de!.myDataIdentityChatsUsed("85", "11/20/26"));
    expect(english.vm.otherIdentities[0]!.detail).toBe("Chats: 85 · last used 20.11.26");
    const browsers = new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(new Date("2026-11-20T11:00:00.000Z"));
    expect(unset.vm.otherIdentities[0]!.detail).toBe(`Chats: 85 · last used ${browsers}`); // none given: the browser's
  });

  describe.each(LANGUAGES)("in %s", (language) => {
    const strings = builtInStrings[language]!;

    it("says every text in the language", async () => {
      const { vm } = model(strings, IDENTITIES, strings.language);
      await vm.askRemoveThisApp();
      const date = (iso: string) => new Intl.DateTimeFormat(strings.language, { dateStyle: "short" }).format(new Date(iso));

      expect(vm.othersHeading).toBe(strings.myDataOthersHeading);
      expect(vm.othersIntro).toBe(strings.myDataOthersIntro);
      expect(vm.otherIdentities[0]!.name).toBe(strings.myDataOwnAi);
      expect(vm.otherIdentities[3]!.name).toBe(strings.myDataEarlierServer);
      expect(vm.otherIdentities[0]!.detail).toBe(strings.myDataIdentityChatsUsed("85", date("2026-11-20T11:00:00.000Z")));
      expect(vm.otherIdentities[2]!.detail).toBe(strings.myDataIdentityChats("1"));
      expect(vm.staysText).toBe(strings.myDataStays(list([strings.myDataOwnAi, "ai.example.test", "lab.example.test:8443", strings.myDataEarlierServer], strings.language)));
      vm.setIdentityChecked("identity-0", true);
      await vm.confirm();
      expect(vm.statusText).toContain(strings.myDataRemovedOthers("1"));
    });

    it("has all eight texts, written for the language", () => {
      for (const text of [strings.myDataOthersHeading, strings.myDataOthersIntro, strings.myDataOwnAi, strings.myDataEarlierServer,
        strings.myDataIdentityChats("7"), strings.myDataIdentityChatsUsed("7", "D"), strings.myDataStays("N"), strings.myDataRemovedOthers("3")]) {
        expect(text.length).toBeGreaterThan(3);
      }
      expect(strings.myDataIdentityChats("7")).toContain("7");
      expect(strings.myDataIdentityChatsUsed("7", "D")).toContain("D");
      expect(strings.myDataStays("N")).toContain("N");
      expect(strings.myDataRemovedOthers("3")).toContain("3");
      if (language !== "en") {
        expect(strings.myDataOthersHeading).not.toBe(englishStrings.myDataOthersHeading);
        expect(strings.myDataOwnAi).not.toBe(englishStrings.myDataOwnAi);
        expect(strings.myDataStays("N")).not.toBe(englishStrings.myDataStays("N"));
      }
    });
  });

  it("uses the German wording of the SDK session: the intro does not read as 'your data'", () => {
    expect(builtInStrings["de"]!.myDataOthersIntro).toBe("Die Daten dieser Verbindungen bleiben, außer Sie haken sie an:");
  });
});
