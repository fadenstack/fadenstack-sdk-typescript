// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MyDataSettingsViewModel, builtInStrings } from "@fadenstack/ui";
import { MyDataSettings } from "@fadenstack/ui-react";

import { FakeMyData, IDENTITIES } from "../../ui/test/myDataFakes.js";

// The other identities in the removal's confirmation, React skin (parity with ui-vue's myDataIdentities.test.ts), over the real view model.

afterEach(() => cleanup());

const LANGUAGES = ["en", "de", "fr", "es", "zh-Hans"] as const;

function show(language: string = "en") {
  const source = new FakeMyData("alone");
  source.identities_ = [...IDENTITIES];
  const strings = builtInStrings[language]!;
  const vm = new MyDataSettingsViewModel({ source, strings: () => strings });
  const view = render(<MyDataSettings settings={vm} />);
  return { source, vm, strings, view };
}

const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

describe.each(LANGUAGES)("the other identities in the confirmation (React), in %s", (language) => {
  it("lists a checkbox per identity named by the identity, described by its detail, none ticked", async () => {
    const { strings, vm, view } = show(language);
    await press(strings.myDataRemoveName);

    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(IDENTITIES.length);
    expect(boxes.map((b) => b.checked)).toEqual([false, false, false, false]);
    const choices = vm.otherIdentities;
    boxes.forEach((box, i) => {
      expect(box.getAttribute("id")).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: choices[i]!.name })).toBe(box);
      expect(document.getElementById(box.getAttribute("aria-describedby")!)!.textContent).toBe(choices[i]!.detail);
    });
    const group = screen.getByRole("group", { name: strings.myDataOthersHeading });
    expect(group.textContent).toContain(strings.myDataOthersIntro);
    expect(view.container.querySelector("[data-stays]")!.textContent).toBe(vm.staysText);
    expect(vm.staysText.length).toBeGreaterThan(0);
  });

  it("changes the stays line as the person ticks, in the same live line, and passes only the ticked to the removal", async () => {
    const { strings, source, vm, view } = show(language);
    await press(strings.myDataRemoveAllName);
    const line = view.container.querySelector("[data-stays]")!;
    expect(line.getAttribute("role")).toBe("status");
    const before = line.textContent;

    const boxes = screen.getAllByRole("checkbox");
    await act(async () => { fireEvent.click(boxes[0]!); });
    await act(async () => { fireEvent.click(boxes[3]!); });

    expect(view.container.querySelector("[data-stays]")).toBe(line); // the same element: only its text changes
    expect(line.textContent).not.toBe(before);
    expect(line.textContent).toBe(vm.staysText);
    await press(strings.myDataConfirmRemoveAllName);

    expect(source.deletedWith).toEqual([{ scope: "allApps", others: [IDENTITIES[0], IDENTITIES[3]] }]);
    expect(view.container.textContent).toContain(strings.myDataRemovedOthers("2"));
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("removes nothing of another identity when none is ticked", async () => {
    const { strings, source } = show(language);
    await press(strings.myDataRemoveName);
    await press(strings.myDataConfirmRemoveName);
    expect(source.deletedWith).toEqual([]);
    expect(source.calls).toEqual(["remove:thisApp"]);
  });
});

describe("no list without other identities (React)", () => {
  it("shows no group and no stays line", async () => {
    const source = new FakeMyData("alone");
    const vm = new MyDataSettingsViewModel({ source, strings: () => builtInStrings.en! });
    const view = render(<MyDataSettings settings={vm} />);
    await press(builtInStrings.en!.myDataRemoveName);
    expect(screen.queryByRole("group")).toBeNull();
    expect(view.container.querySelector("[data-stays]")).toBeNull();
  });
});
