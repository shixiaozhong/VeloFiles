import { panelInventory } from "./fixtures/panelInventory";
// Headless desktop E2E tests for opt-in Smart Collections (`smart://`), Settings toggle, Sidebar, and Rule Editor.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { refreshInstalledPlugins } from "../src/store";
import { APP_ENTRY, approvePluginReview, chooseFolder, deletePluginFixture, DESKTOP } from "./testHelpers";

function makeTempFixture(tag: string): string {
  const base = FileSystem.currentDir();
  return FileSystem.createDir(
    base,
    `.smart_e2e_${tag}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
  );
}

test("Smart Collection folder picker keeps the draft and distinguishes quick folders from roots", async () => {
  const fixture = makeTempFixture("picker");
  try {
    const dirA = FileSystem.createDir(fixture, "folderA");
    const dirB = FileSystem.createDir(fixture, "folderB");
    const app = await open("./fixtures/pluginFolders.tsx", { ...DESKTOP, modules: panelInventory });
    await app.press("label:Create collection");
    await app.waitFor("id:smart-dialog-name-input");
    await app.type("id:smart-dialog-name-input", "Unfinished draft");
    await app.press("id:smart-dialog-add-cond-btn");
    await app.press("id:smart-quick-add-custom-btn");
    await chooseFolder(app, dirA);
    await app.waitFor("label:Remove folderA from quick add");
    expect(app.value("id:smart-dialog-name-input")).toBe("Unfinished draft");
    await app.press("label:Remove folderA from quick add");
    await app.waitFor("label:Remove folderA from quick add", { state: "gone" });
    expect(app.value("id:smart-dialog-name-input")).toBe("Unfinished draft");
    expect(app.shows("label:Remove folderA")).toBe(true);
    await app.press("id:smart-dialog-add-folder-btn");
    await chooseFolder(app, dirB);
    await app.waitFor("label:Remove folderB");
    expect(app.shows("label:Remove folderB from quick add")).toBe(false);
    expect(app.value("id:smart-dialog-name-input")).toBe("Unfinished draft");
    expect(await app.count("label:Remove rule")).toBe(2);
  } finally {
    FileSystem.deleteEntries([fixture]);
  }
});

test("Smart Collections are opt-in: hidden by default, enabled via Settings, and clean up tabs when disabled", async () => {
  const fixture = makeTempFixture("optin");
  PluginHost.setPluginsDirOverride(FileSystem.createDir(fixture, "_plugins"));
  await refreshInstalledPlugins();
  try {
    const dirA = FileSystem.createDir(fixture, "folderA");
    const dirB = FileSystem.createDir(fixture, "folderB");
    FileSystem.writeTextFile(`${dirA}\\report_2026.pdf`, "report-a");
    FileSystem.writeTextFile(`${dirA}\\ignore.txt`, "ignore");
    FileSystem.writeTextFile(`${dirB}\\report_2025.pdf`, "report-b");

    const customCollections = [
      {
        id: "e2e-reports",
        name: "E2E Reports",
        icon: "sparkles",
        roots: [dirA, dirB],
        recursive: true,
        maxDepth: 2,
        matchMode: "all",
        conditions: [
          { id: "c1", field: "name", op: "regex", value: "^report_\\d{4}\\.pdf$" },
        ],
      },
    ];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.smartCollections.v1": JSON.stringify(customCollections),
      },
    });
    await app.waitFor("App.tsx");

    expect(app.shows("id:sidebar-smart-tab-btn")).toBe(false);
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:plugins-catalog-view");
    await app.press("id:plugins-category-files");
    await app.press("id:official-plugin-install-btn-official.smart-collections");
    await approvePluginReview(app);
    await app.waitFor("id:official-plugin-manage-btn-official.smart-collections");
    await app.press("id:official-plugin-manage-btn-official.smart-collections");
    await app.waitFor("id:settings-smart-section");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:sidebar-smart-tab-btn");
    await app.press("id:sidebar-smart-tab-btn");
    await app.press("id:sidebar-smart-add-btn");
    await app.waitFor("id:smart-dialog-name-input");
    await app.keyboard.press("escape");
    await app.waitFor("id:smart-collection-dialog", { state: "gone" });
    await app.waitFor("id:sidebar-smart-e2e-reports");
    await app.press("id:sidebar-smart-e2e-reports");
    await app.waitFor("id:smart-collection-banner");
    await app.waitFor("report_2026.pdf", { timeout: 15000 });
    await app.waitFor("report_2025.pdf");
    expect(app.shows("ignore.txt")).toBe(false);
    // A new nested match should arrive without a manual refresh.
    const nested = FileSystem.createDir(dirA, "next");
    FileSystem.writeTextFile(`${nested}\\report_2027.pdf`, "new report");
    await app.waitFor("report_2027.pdf", { timeout: 15000 });
    await app.press("id:smart-banner-edit-btn");
    await app.waitFor("id:smart-collection-dialog");
    await app.press("id:smart-dialog-save-btn");
    await app.waitFor("id:smart-collection-dialog", { state: "gone" });

    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:official-plugin-manage-btn-official.smart-collections");
    await app.press("id:official-plugin-manage-btn-official.smart-collections");
    await app.waitFor("id:settings-smart-section");
    await app.press("id:plugin-subpage-enable-switch-official.smart-collections");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:sidebar-smart-tab-btn", { state: "gone" });
    expect(app.shows("id:smart-collection-banner")).toBe(false);
  } finally {
    PluginHost.stopService("official.smart-collections");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(fixture);
  }
});
