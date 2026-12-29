import { panelInventory } from "./fixtures/panelInventory";
// Headless desktop E2E tests for opt-in Smart Organizer, Settings toggle, Sidebar, and Rule Editor.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { refreshInstalledPlugins } from "../src/store";
import { APP_ENTRY, approvePluginReview, chooseFolder, deletePluginFixture, DESKTOP, enterFolder } from "./testHelpers";

function makeTempFixture(tag: string): string {
  const base = FileSystem.currentDir();
  return FileSystem.createDir(
    base,
    `.smart_e2e_${tag}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
  );
}

async function installOrganizer(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:plugins-catalog-view");
  await app.press("id:plugins-category-automation");
  await app.press("id:official-plugin-install-btn-official.smart-organize");
  await approvePluginReview(app);
  await app.waitFor("id:official-plugin-manage-btn-official.smart-organize");
  await app.press("id:official-plugin-manage-btn-official.smart-organize");
  await app.waitFor("id:settings-tidy-new-btn");
}

test("organizer folder picker preserves the rule and move step across quick add and cancel", async () => {
  const root = makeTempFixture("picker");
  try {
    const source = FileSystem.createDir(root, "Source");
    const dest = FileSystem.createDir(root, "Destination");
    const app = await open("./fixtures/organizer.tsx", { modules: panelInventory, ...DESKTOP, height: 1060 });
    await app.waitFor("id:settings-tidy-new-btn");
    await app.press("id:settings-tidy-new-btn");
    await app.waitFor("id:tidy-rule-name-input");
    await app.type("id:tidy-rule-name-input", "Rule draft");
    await app.press("id:tidy-rule-browse-btn");
    await chooseFolder(app, root);
    await app.waitUntil(() => app.value("id:tidy-rule-folder-input") === root);
    await app.press("id:tidy-quick-add-custom-btn");
    await chooseFolder(app, source);
    await app.waitFor("label:Remove Source from quick add");
    expect(app.value("id:tidy-rule-folder-input")).toBe(source);
    expect(app.value("id:tidy-rule-name-input")).toBe("Rule draft");

    await app.press("id:tidy-edit-step-btn-0");
    await app.waitFor("id:tidy-action-browse-btn");
    await app.press("id:tidy-action-browse-btn");
    await chooseFolder(app, root);
    await app.waitUntil(() => app.value("id:tidy-action-dest-input") === root);
    await app.press("id:tidy-dest-quick-add-custom-btn");
    await app.waitFor("id:folder-picker-entry-Destination");
    await app.keyboard.press("escape");
    await app.waitFor("id:tidy-step-editor-dialog");
    expect(app.value("id:tidy-action-dest-input")).toBe(root);
    expect(app.shows("label:Remove Destination from quick add")).toBe(false);
    await app.press("id:tidy-dest-quick-add-custom-btn");
    await chooseFolder(app, dest);
    await app.waitFor("label:Remove Destination from quick add");
    expect(app.value("id:tidy-action-dest-input")).toBe(dest);
    await app.press("id:tidy-step-editor-save-btn");
    await app.waitFor("id:tidy-step-editor-dialog", { state: "gone" });
    expect(app.value("id:tidy-rule-folder-input")).toBe(source);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("organizer drags reorder rules and action steps on drop only", async () => {
  const key = "explorer.tidyRules.v1";
  const rules = ["first", "second"].map((id) => ({
    id, name: id, targetFolder: FileSystem.currentDir(), conditions: [],
    actions: [{ kind: "tag", color: "red" }, { kind: "move", destTemplate: "Sorted" }],
  }));
  const app = await open("./fixtures/organizer.tsx", { modules: panelInventory,
    ...DESKTOP, height: 1060, storage: { [key]: JSON.stringify(rules) },
  });
  const saved = () => JSON.parse(app.storage()["velofiles.data.v1/official.smart-organize/rules"] ?? "[]");
  const from = "id:settings-tidy-drag-first";
  const to = "id:settings-tidy-rule-second";
  await app.waitFor(from);
  await app.dragAndHold(from, to);
  await app.keyboard.press("escape");
  await app.drop();
  expect(saved()[0].id).toBe("first");
  await app.drag(from, to);
  await app.waitUntil(() => saved()[0].id === "second");
  await app.press("id:settings-tidy-edit-second");
  await app.waitFor("id:tidy-drag-step-1");
  await app.drag("id:tidy-drag-step-1", "id:tidy-action-step-0");
  expect(saved()[0].actions[0].kind).toBe("tag");
  await app.press("id:tidy-rule-save-btn");
  await app.waitFor("id:tidy-rule-dialog", { state: "gone" });
  await app.waitUntil(() => saved()[0].actions[0].kind === "move");
  expect(saved()[0].actions[1].kind).toBe("tag");
});

test("partial recycling keeps surviving moves undoable and removes only recycled tags", async () => {
  const fixture = makeTempFixture("partial_trash");
  PluginHost.setPluginsDirOverride(FileSystem.createDir(fixture, "_plugins"));
  await refreshInstalledPlugins();
  try {
    const first = fixture + "\\first.txt", second = fixture + "\\second.txt";
    const removed = fixture + "\\Out\\first.txt", survivor = fixture + "\\Out\\second.txt";
    FileSystem.writeTextFile(first, "first");
    FileSystem.writeTextFile(second, "second");
    const tagged = [first, second].map((path) => [path.toLowerCase(), { path, tags: ["red"] }]);
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.tags.v1": JSON.stringify(Object.fromEntries(tagged)),
        "explorer.tidyRules.v1": JSON.stringify([{
          id: "partial", name: "Move and recycle", targetFolder: fixture, conditions: [],
          actions: [{ kind: "move", destTemplate: "Out" }, { kind: "trash" }],
        }]),
      },
      modules: {
        "os-shell": {
          "OsShell.trashEntriesAsync": (paths: string[]) => {
            if (paths.length !== 2 || !paths.includes(removed) || !paths.includes(survivor)) {
              throw new Error("Unexpected recycle request");
            }
            FileSystem.renameEntry(removed, "recycled.tmp");
            throw new Error("Second item is locked");
          },
        },
      },
    });
    await installOrganizer(app);
    await app.press("label:Close Settings tab");
    await enterFolder(app, fixture);
    await app.waitFor("id:tidy-banner-run-btn");
    await app.press("id:tidy-banner-run-btn");
    await app.waitFor("id:tidy-plan-row-first.txt");
    await app.press("id:tidy-dryrun-apply-btn");
    await app.waitFor("id:tidy-dryrun-dialog", { state: "gone" });
    const audit = () => JSON.parse(app.storage()["velofiles.data.v1/official.smart-organize/audit"] ?? "[]")[0];
    const tags = () => Object.keys(JSON.parse(app.storage()["explorer.tags.v1"] ?? "{}"));
    await app.waitUntil(() => !!audit());
    expect(audit().appliedCount).toBe(3);
    expect(audit().pairs).toEqual([{ from: second, to: survivor }]);
    expect(tags()).toEqual([survivor.toLowerCase()]);
    await app.keyboard.press("mod+z");
    await app.waitFor("second.txt");
    expect((await FileSystem.statEntries([first, second, survivor])).map((e) => e.path)).toEqual([second]);
    expect(tags()).toEqual([second.toLowerCase()]);
  } finally {
    PluginHost.stopService("official.smart-organize");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(fixture);
  }
});

test("Folder Auto-Tidy banner previews Dry-Run plan, skips unchecked items, applies tidy, and undoes atomically with Ctrl+Z", async () => {
  const fixture = makeTempFixture("tidy");
  PluginHost.setPluginsDirOverride(FileSystem.createDir(fixture, "_plugins"));
  await refreshInstalledPlugins();
  try {
    FileSystem.writeTextFile(`${fixture}\\installer_a.exe`, "exe-a");
    FileSystem.writeTextFile(`${fixture}\\installer_b.exe`, "exe-b");
    FileSystem.writeTextFile(`${fixture}\\keep.txt`, "keep");

    const left = FileSystem.createDir(fixture, "Left") + "\\same.exe";
    const right = FileSystem.createDir(fixture, "Right") + "\\same.exe";
    FileSystem.writeTextFile(left, "keep");
    FileSystem.writeTextFile(right, "move");

    const customTidyRules = [
      {
        id: "legacy-invalid", name: "Old broken pattern", targetFolder: fixture, enabled: true,
        conditions: [{ id: "invalid", field: "name", op: "regex", value: "[" }],
        action: { kind: "move", destTemplate: "Wrong" },
      },
      {
        id: "e2e-tidy-exe",
        name: "Sort EXE",
        enabled: true,
        targetFolder: fixture,
        recursive: true,
        maxDepth: 2,
        matchMode: "all",
        conditions: [{ id: "tc1", field: "extension", op: "in", value: "exe" }],
        action: { kind: "move", destTemplate: "SortedExe", conflictPolicy: "keepBoth" },
      },
    ];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        "explorer.tidyRules.v1": JSON.stringify(customTidyRules),
      },
    });
    await installOrganizer(app);
    await app.press("label:Close Settings tab");
    // Sidebar Smart Collections tab stays hidden when only Auto-Tidy is enabled
    expect(await app.count("id:sidebar-smart-tab-btn")).toBe(0);
    expect(await app.count("id:sidebar-smart-section")).toBe(0);

    // Navigate to fixture folder -> Auto-Tidy banner appears
    await enterFolder(app, fixture);
    await app.waitFor("installer_a.exe");
    await app.waitFor("id:tidy-folder-banner");

    // Open Dry-Run preview dialog -> uncheck installer_b.exe -> Apply Tidy
    await app.press("id:tidy-banner-preview-btn");
    await app.waitFor("id:tidy-dryrun-dialog");
    await app.waitFor("id:tidy-plan-row-installer_a.exe");
    await app.waitFor("id:tidy-plan-row-installer_b.exe");
    await app.press("id:tidy-plan-row-installer_b.exe");
    await app.waitFor("Left\\same.exe");
    await app.waitFor("Right\\same.exe");
    await app.press("id:tidy-plan-row-Left\\same.exe");
    await app.press("id:tidy-dryrun-apply-btn");
    await app.waitFor("id:tidy-dryrun-dialog", { state: "gone" });

    // installer_a.exe moved into SortedExe/, installer_b.exe remained in fixture
    await app.waitFor("SortedExe");
    await app.waitFor("installer_b.exe");
    expect(await app.count("installer_a.exe")).toBe(0);
    expect((await FileSystem.statEntries([left, right])).map((e) => e.path)).toEqual([left]);

    // Ctrl+Z atomically restores installer_a.exe and removes empty SortedExe/ folder
    await app.keyboard.press("mod+z");
    await app.waitFor("installer_a.exe");
    await app.waitFor("SortedExe", { state: "gone" });
    expect((await FileSystem.statEntries([left, right])).length).toBe(2);
  } finally {
    PluginHost.stopService("official.smart-organize");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(fixture);
  }
});

test("Settings supports Auto-Watch toggle, JSON rule import/export dialog, and Audit Log one-click rollback", async () => {
  const fixture = makeTempFixture("phase3");
  PluginHost.setPluginsDirOverride(FileSystem.createDir(fixture, "_plugins"));
  await refreshInstalledPlugins();
  try {
    FileSystem.writeTextFile(`${fixture}\\doc_a.pdf`, "pdf-a");

    const bundle = JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      collections: [
        {
          id: "imp-col-1",
          name: "Imported PDFs",
          icon: "file-text",
          roots: [fixture],
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [{ id: "ic1", field: "extension", op: "in", value: "pdf" }],
        },
      ],
      tidyRules: [
        {
          id: "imp-rule-1",
          name: "Imported PDF Tidy",
          enabled: true,
          autoWatch: true,
          targetFolder: fixture,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [{ id: "ir1", field: "name", op: "regex", value: "\\.pdf$" }],
          action: { kind: "move", destTemplate: "ImportedDocs", conflictPolicy: "keepBoth" },
        },
      ],
    });

    const app = await open(APP_ENTRY, DESKTOP);
    await installOrganizer(app);
    await app.press("id:settings-tidy-new-btn");
    await app.waitFor("id:tidy-rule-dialog");
    await app.keyboard.press("escape");
    await app.waitFor("id:tidy-rule-dialog", { state: "gone" });
    await app.press("id:settings-tidy-autowatch-toggle");

    await app.press("id:settings-rules-import-btn");
    await app.waitFor("id:smart-rules-transfer-dialog");
    await app.type("id:rules-import-input", bundle);
    await app.waitFor("Imported PDF Tidy");
    await app.press("id:rules-import-commit-btn");
    await app.waitFor("id:smart-rules-transfer-dialog", { state: "gone" });

    // Scoped imports leave Smart Collections untouched.
    expect(app.shows("id:sidebar-smart-tab-btn")).toBe(false);
    await app.waitFor("id:settings-tidy-rule-imp-rule-1");
    await app.press("id:settings-tidy-edit-imp-rule-1");
    await app.waitFor("id:tidy-rule-dialog");
    await app.press("id:tidy-edit-step-btn-0");
    await app.waitFor("id:tidy-step-editor-dialog");
    await app.press("id:tidy-step-editor-save-btn");
    await app.waitFor("id:tidy-step-editor-dialog", { state: "gone" });
    await app.press("id:tidy-rule-save-btn");
    await app.waitFor("id:tidy-rule-dialog", { state: "gone" });
    await app.press("label:Close Settings tab");

    // 2. Navigate to fixture and click Tidy Now -> file moves into ImportedDocs/
    await enterFolder(app, fixture);
    await app.waitFor("id:tidy-folder-banner");
    await app.press("id:tidy-banner-run-btn");
    await app.waitFor("ImportedDocs");
    expect(await app.count("doc_a.pdf")).toBe(0);

    // 3. Open Settings -> Auto-Tidy Audit Log shows run with one-click Rollback -> restores doc_a.pdf!
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:official-plugin-manage-btn-official.smart-organize");
    await app.press("id:official-plugin-manage-btn-official.smart-organize");
    await app.waitFor("Rollback");
    await app.press("label:Rollback >> nth=0");
    await app.waitFor("Rolled back");
    // Opt into this rule, then let ReadDirectoryChangesW deliver a real arrival.
    await app.press("id:settings-tidy-autowatch-rule-imp-rule-1");
    await app.press("label:Close Settings tab");
    await enterFolder(app, fixture);
    await app.waitFor("doc_a.pdf");
    await app.waitFor("id:tidy-folder-banner");
    FileSystem.writeTextFile(fixture + "\\new.pdf", "pdf-b");
    await app.waitFor("ImportedDocs", { timeout: 15000 });
    expect((await FileSystem.statEntries([fixture + "\\ImportedDocs\\new.pdf"])).length).toBe(1);
    expect((await FileSystem.statEntries([fixture + "\\doc_a.pdf"])).length).toBe(1);
    await app.press("id:tidy-banner-rules-btn");
    await app.waitFor("id:settings-tidy-new-btn");
    await app.press("id:plugin-subpage-enable-switch-official.smart-organize");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:tidy-folder-banner", { state: "gone" });

    await enterFolder(app, fixture);
    await app.waitFor("doc_a.pdf");
    expect(await app.count("ImportedDocs")).toBe(1);
  } finally {
    PluginHost.stopService("official.smart-organize");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(fixture);
  }
});
