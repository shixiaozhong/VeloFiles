import { expect, open, test } from "nsh/test";
import { panelInventory } from "./fixtures/panelInventory";
import { DESKTOP } from "./testHelpers";

const entry = "./fixtures/themeControls.tsx";

for (const label of ["Collection", "Organizer"]) {
  test(label + " keeps checkbox state and updates dependent condition selectors", async () => {
    const app = await open(entry, { ...DESKTOP, modules: panelInventory });
    await app.press("label:" + label);
    const smart = label === "Collection";
    await app.waitFor(smart ? "id:smart-collection-dialog" : "id:tidy-rule-dialog");
    if (!smart) await app.press("id:tidy-select-conditions-btn");

    const box = "label:Toggle whether this condition is active";
    await app.waitFor(box);
    expect(app.accessibility(box)?.checked).toBe("true");
    await app.press(box);
    expect(app.accessibility(box)?.checked).toBe("false");
    await app.press(box);

    await app.press("label:Condition field");
    await app.press("Category");
    await app.press("label:Condition operator");
    await app.press("is not");
    await app.press("label:Condition value");
    await app.press("Video");
    await app.waitFor("Video");
    expect(app.shows("is not")).toBe(true);
    expect(app.accessibility(box)?.checked).toBe("true");
  });
}

test("3D settings retain independent segment and swatch selections", async () => {
  const app = await open(entry, { ...DESKTOP, modules: panelInventory });
  const choices = ["camera-front", "proj-orthographic", "bg-dark", "color-clay", "detail-high"];
  for (const choice of choices) await app.press("id:preview-3d-" + choice);
  for (const choice of choices) {
    expect(app.accessibility("id:preview-3d-" + choice)?.selected).toBe(true);
  }
  expect(app.accessibility("id:preview-3d-camera-iso")?.selected).toBe(false);
});
