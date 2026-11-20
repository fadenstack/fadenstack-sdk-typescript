// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";

import { MyDataSettingsViewModel, builtInStrings } from "@fadenstack/ui";
import { MyDataSettings } from "@fadenstack/ui-vue";

import { FakeMyData, IDENTITIES } from "../../ui/test/myDataFakes.js";

// The same checks as @fadenstack/ui-react's myDataIdentities.test.tsx, on the Vue skin (parity), over the real view model.

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount();
});

const LANGUAGES = ["en", "de", "fr", "es", "zh-Hans"] as const;

function show(language: string = "en") {
  const source = new FakeMyData("alone");
  source.identities_ = [...IDENTITIES];
  const strings = builtInStrings[language]!;
  const vm = new MyDataSettingsViewModel({ source, strings: () => strings });
  const wrapper = mount(MyDataSettings, { props: { settings: vm }, attachTo: document.body });
  wrappers.push(wrapper);
  return { source, vm, strings, wrapper };
}

const press = async (wrapper: VueWrapper, name: string) => {
  await wrapper.find<HTMLButtonElement>(`button[aria-label="${name}"]`).trigger("click");
  await flushPromises();
};

describe.each(LANGUAGES)("the other identities in the confirmation (Vue), in %s", (language) => {
  it("lists a checkbox per identity named by the identity, described by its detail, none ticked", async () => {
    const { strings, vm, wrapper } = show(language);
    await press(wrapper, strings.myDataRemoveName);

    const boxes = wrapper.findAll<HTMLInputElement>("input[type=checkbox]");
    expect(boxes).toHaveLength(IDENTITIES.length);
    expect(boxes.map((b) => b.element.checked)).toEqual([false, false, false, false]);
    const choices = vm.otherIdentities;
    boxes.forEach((box, i) => {
      const id = box.attributes("id")!;
      expect(wrapper.find(`label[for="${id}"]`).text()).toBe(choices[i]!.name); // the accessible name
      expect(document.getElementById(box.attributes("aria-describedby")!)!.textContent).toBe(choices[i]!.detail);
    });
    const group = wrapper.find("[role=group]");
    expect(document.getElementById(group.attributes("aria-labelledby")!)!.textContent).toBe(strings.myDataOthersHeading);
    expect(group.text()).toContain(strings.myDataOthersIntro);
    expect(wrapper.find("[data-stays]").text()).toBe(vm.staysText);
    expect(vm.staysText.length).toBeGreaterThan(0);
  });

  it("changes the stays line as the person ticks, in the same live line, and passes only the ticked to the removal", async () => {
    const { strings, source, vm, wrapper } = show(language);
    await press(wrapper, strings.myDataRemoveAllName);
    const line = wrapper.find("[data-stays]");
    expect(line.attributes("role")).toBe("status");
    const element = line.element;
    const before = line.text();

    const boxes = wrapper.findAll<HTMLInputElement>("input[type=checkbox]");
    await boxes[0]!.setValue(true);
    await boxes[3]!.setValue(true);
    await flushPromises();

    expect(wrapper.find("[data-stays]").element).toBe(element); // the same element: only its text changes
    expect(wrapper.find("[data-stays]").text()).not.toBe(before);
    expect(wrapper.find("[data-stays]").text()).toBe(vm.staysText);
    await press(wrapper, strings.myDataConfirmRemoveAllName);

    expect(source.deletedWith).toEqual([{ scope: "allApps", others: [IDENTITIES[0], IDENTITIES[3]] }]);
    expect(wrapper.text()).toContain(strings.myDataRemovedOthers("2"));
    expect(wrapper.find("[role=group]").exists()).toBe(false);
  });

  it("removes nothing of another identity when none is ticked", async () => {
    const { strings, source, wrapper } = show(language);
    await press(wrapper, strings.myDataRemoveName);
    await press(wrapper, strings.myDataConfirmRemoveName);
    expect(source.deletedWith).toEqual([]);
    expect(source.calls).toEqual(["remove:thisApp"]);
  });
});

describe("no list without other identities (Vue)", () => {
  it("shows no group and no stays line", async () => {
    const source = new FakeMyData("alone");
    const vm = new MyDataSettingsViewModel({ source, strings: () => builtInStrings.en! });
    const wrapper = mount(MyDataSettings, { props: { settings: vm }, attachTo: document.body });
    wrappers.push(wrapper);
    await press(wrapper, builtInStrings.en!.myDataRemoveName);
    expect(wrapper.find("[role=group]").exists()).toBe(false);
    expect(wrapper.find("[data-stays]").exists()).toBe(false);
  });
});
