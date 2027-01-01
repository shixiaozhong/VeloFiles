import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { routeExternalNavigation } from "../src/store/externalNavigation";
import {
  createTabsStore,
  registerTabsStore,
  unregisterTabsStore,
  SETTINGS_VIEW_PATH,
} from "../src/store/tabs";
import { openWindows, removeExplorerWindow } from "../src/store/windows";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

test("external navigation is opt-in, searchable, and persists the switch", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.type("id:settings-search-input", "external navigation");
  const id = "id:external-navigation-switch";
  await app.waitFor(id);
  expect(app.accessibility(id)?.checked).toBe("false");
  for (const enabled of [true, false, true, false]) {
    await app.press(id);
    await app.waitUntil(() => {
      const saved = app.storage()["explorer.prefs.v1"];
      return typeof saved === "string" && JSON.parse(saved).externalNavigationEnabled === enabled;
    });
    expect(app.accessibility(id)?.checked).toBe(String(enabled));
    expect(app.count("Could not start external navigation. Turn this option off and on to retry.")).toBe(0);
  }
});

test("navigation targets the active pane, distinguishes virtual tabs and selects without launching", () => {
  const root = FileSystem.currentDir();
  const store = createTabsStore({ windowId: "main", initialPath: root });
  registerTabsStore("main", store);
  const call = (method: string, path = "") => JSON.parse(routeExternalNavigation(method, "", path));
  try {
    expect(call("getCurrentFolder").path).toBe(root);
    store.toggleDualPane();
    store.setActivePane("right");
    expect(call("openFolder", root + "\\src").ok).toBe(true);
    expect(store.paneState("left").path).toBe(root);
    expect(call("getCurrentFolder").path).toBe(root + "\\src");
    expect(call("openNewTab", root + "\\ext").ok).toBe(true);
    store.openNewTab(SETTINGS_VIEW_PATH);
    expect(call("getCurrentFolder").path).toBe(null);
    const tabs = call("getTabs").tabs;
    expect(tabs.length).toBe(3);
    expect(tabs[0].path).toBe(root + "\\src");
    expect(tabs[1].path).toBe(root + "\\ext");
    expect(tabs[2].path).toBe(null);
    expect(tabs[2].active).toBe(true);
    expect(call("openFolderAndSelectFile", root + "\\App.tsx").ok).toBe(true);
    expect(store.currentPath()).toBe(root);
    expect(store.selectedPaths()[0]).toBe(root + "\\App.tsx");
    expect(JSON.parse(routeExternalNavigation("openFolder", "0", root + "\\src")).error).toBe("invalidWindow");
    expect(store.currentPath()).toBe(root);
    expect(call("openNewWindow", root + "\\src").ok).toBe(true);
    const second = openWindows()[1];
    expect(second.initialPath).toBe(root + "\\src");
    expect(call("getTabs").error).toBe("notReady");
    removeExplorerWindow(second.id);
  } finally {
    unregisterTabsStore("main", store);
  }
});
