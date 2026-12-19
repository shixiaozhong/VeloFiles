// E2E tests for VeloFiles Plugin System: user JS action plugins, custom KV/Markdown previewer
// plugins, plugin settings UI, enable/disable/uninstall lifecycle, and permission sandboxing.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import {
  findRecommendedPluginForExt,
  installPluginFromArchive,
  installPluginFromFolder,
  OFFICIAL_PREVIEW_PACK_PLUGIN_ID,
  refreshInstalledPlugins,
} from "../src/store";
import { APP_ENTRY, DESKTOP, enterFolder } from "./testHelpers";

function addUnsignedPlugin(root: string, id: string) {
  const dir = FileSystem.createDir(root, id);
  FileSystem.writeTextFile(FileSystem.createFile(dir, "plugin.json"), JSON.stringify({
    id, version: "1.0.0", name: "Untrusted legacy name", official: true,
    runtime: "script", entry: "index.js",
  }));
  FileSystem.writeTextFile(FileSystem.createFile(dir, "index.js"), "throw new Error('blocked');");
}

test("migrates unsigned official plugins only after review and keeps preferences", async () => {
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, `plugins-legacy-${Date.now()}`);
  const disabled = "official.batch-number";
  const enabled = "official.dev-snippets";
  const key = "explorer.plugins.v1";
  const prefs = {
    disabledIds: [disabled],
    settings: { [disabled]: { separator: "_", startIndex: 7 }, [enabled]: { quoteStyle: "single" } },
  };
  PluginHost.setPluginsDirOverride(root);
  try {
    for (const id of [disabled, enabled, "official.unknown"]) addUnsignedPlugin(root, id);
    expect((await PluginHost.scanPlugins()).length).toBe(0);
    const app = await open(APP_ENTRY, { ...DESKTOP, storage: { [key]: JSON.stringify(prefs) } });
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:plugin-migration-view");
    await app.press("id:plugin-migration-view");
    await app.waitFor(`id:plugin-migrate-${disabled}`);
    expect(app.shows("id:plugin-migrate-official.unknown")).toBe(false);
    expect(app.shows("id:plugins-empty-installed")).toBe(false);
    expect(app.texts().includes("Untrusted legacy name")).toBe(false);
    expect(app.texts()).toContain("Will stay disabled");
    expect(app.texts()).toContain("Will resume");
    await app.press(`id:plugin-migrate-${disabled}`);
    await app.waitFor("id:plugin-review-cancel");
    await app.press("id:plugin-review-cancel");
    await app.waitFor("id:plugin-access-dialog", { state: "gone" });
    expect((await PluginHost.scanPluginInventory()).unsignedOfficialIds.includes(disabled)).toBe(true);
    for (const id of [disabled, enabled]) {
      await app.press(`id:plugin-migrate-${id}`);
      await app.waitFor("id:plugin-review-approve");
      await app.press("id:plugin-review-approve");
      await app.waitFor(`id:installed-plugin-${id}`);
      expect(app.accessibility(`id:plugin-enable-switch-${id}`)?.checked).toBe(String(id === enabled));
    }
    await app.waitFor("id:plugin-migration-panel", { state: "gone" });
    const installed = await PluginHost.scanPlugins();
    expect(installed.length).toBe(2);
    expect(installed.every((p) => p.verifiedOfficial)).toBe(true);
    expect(JSON.parse(app.storage()[key])).toEqual(prefs);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    FileSystem.deleteEntries([root]);
  }
});

test("migrates the retired 3D plugin once, preferring an existing preview pack", async () => {
  const oldId = "official.model3d-preview";
  const id = OFFICIAL_PREVIEW_PACK_PLUGIN_ID;
  const key = "explorer.plugins.v1";
  for (const both of [false, true]) {
    const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, `plugins-3d-${Date.now()}`);
    PluginHost.setPluginsDirOverride(root);
    try {
      addUnsignedPlugin(root, oldId);
      if (both) addUnsignedPlugin(root, id);
      const settings = { [oldId]: { detail: "fast" }, ...(both ? { [id]: { detail: "high" } } : {}) };
      const app = await open(APP_ENTRY, {
        ...DESKTOP,
        storage: {
          [key]: JSON.stringify({ disabledIds: [oldId], settings }),
          "explorer.prefs.v1": JSON.stringify(both ? { previewModel3dDetail: "original" } : {}),
        },
      });
      await app.waitFor("App.tsx");
      await app.press("label:Settings");
      await app.press("id:settings-nav-plugins");
      await app.waitFor("id:plugin-migration-view");
      await app.press("id:plugin-migration-view");
      await app.waitFor(`id:plugin-migrate-${id}`);
      expect(app.shows(`id:plugin-migrate-${oldId}`)).toBe(false);
      await app.press(`id:plugin-migrate-${id}`);
      await app.waitFor("id:plugin-review-approve");
      await app.press("id:plugin-review-approve");
      await app.waitFor(`id:installed-plugin-${id}`);
      expect(app.accessibility(`id:plugin-enable-switch-${id}`)?.checked).toBe(String(both));
      const saved = JSON.parse(app.storage()[key]);
      expect(saved.settings[id].detail).toBe(both ? "high" : "fast");
      expect(JSON.parse(app.storage()["explorer.prefs.v1"]).previewModel3dDetail).toBe(both ? "original" : "fast");
      expect(saved.legacyPreviewReplaced).toBe(true);
      await app.press(`id:plugin-uninstall-btn-${id}`);
      await app.waitFor("id:plugins-empty-installed");
      expect(app.shows("id:plugin-migration-panel")).toBe(false);
    } finally {
      PluginHost.setPluginsDirOverride(null);
      FileSystem.deleteEntries([root]);
    }
  }
});

test("executes user JS context-menu action plugin, respects plugin settings, and enforces fs:write permission", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-action-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_installed_plugins");
  const workDir = FileSystem.createDir(root, "workspace");
  PluginHost.setPluginsDirOverride(pluginsDir);

  try {
    FileSystem.writeTextFile(FileSystem.createFile(workDir, "alpha.txt"), "A");
    FileSystem.writeTextFile(FileSystem.createFile(workDir, "beta.txt"), "B");

    // 1. Install bundled example `examples/plugins/number-files`
    await installPluginFromFolder(`${curDir}\\examples\\plugins\\number-files`);

    // 2. Also install an unprivileged plugin (missing `fs:write`) that tries to rename a file
    const unprivSrc = FileSystem.createDir(root, "_unpriv_src");
    FileSystem.writeTextFile(
      FileSystem.createFile(unprivSrc, "plugin.json"),
      JSON.stringify({
        id: "test.no-write-perm",
        name: "Unauthorized Renamer",
        version: "0.1.0",
        runtime: "script",
        entry: "index.js",
        permissions: ["fs:read"],
        contributes: {
          actions: [
            {
              id: "try-rename",
              title: "Try Unauthorized Rename",
              contexts: ["file"],
              selection: "single",
            },
          ],
        },
      }),
    );
    FileSystem.writeTextFile(
      FileSystem.createFile(unprivSrc, "index.js"),
      `exports.actions = {
        "try-rename": async function(ctx, velo) {
          await velo.fs.rename(ctx.entries[0].path, "hacked.txt");
        }
      };`,
    );
    await installPluginFromFolder(unprivSrc);

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    // 3. Configure `example.number-files` separator setting to "_" in Settings -> Plugin Marketplace -> Installed
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:settings-plugins-section");
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-example.number-files");
    expect(app.shows("id:plugin-setting-example.number-files-separator")).toBe(false);
    await app.press("id:plugin-open-settings-btn-example.number-files");
    await app.waitFor("id:plugin-settings-subpage");
    await app.press("id:plugin-setting-example.number-files-separator");
    await app.press("label:01_name");
    await app.press("id:plugin-settings-back-btn");
    await app.waitFor("id:installed-plugin-example.number-files");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });

    // 4. Verify unauthorized plugin is blocked by permission guard without modifying files
    await enterFolder(app, workDir);
    await app.waitFor("label:alpha.txt");
    await app.rightClick("label:alpha.txt");
    await app.waitFor("Try Unauthorized Rename");
    await app.press("label:Try Unauthorized Rename");
    await app.waitUntil(() =>
      app.texts().some((txt) => txt.includes("lacks required permission")),
    );
    expect(app.shows("label:alpha.txt")).toBe(true);
    expect(app.shows("label:hacked.txt")).toBe(false);

    // 5. Select all files and run "Number Selected Items" from context menu
    await app.press("label:alpha.txt");
    await app.keyboard.press("mod+a");
    await app.rightClick("label:alpha.txt");
    await app.waitFor("Number Selected Items");
    await app.press("label:Number Selected Items");
    await app.waitFor("label:01_alpha.txt");
    await app.waitFor("label:02_beta.txt");

    // 6. Verify Ctrl+Z undoes the plugin batch rename and Ctrl+Y redoes it cleanly
    await app.keyboard.press("mod+z");
    await app.waitFor("label:alpha.txt");
    await app.waitFor("label:beta.txt");
    expect(app.shows("label:01_alpha.txt")).toBe(false);

    await app.keyboard.press("mod+y");
    await app.waitFor("label:01_alpha.txt");
    await app.waitFor("label:02_beta.txt");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("renders custom JS previewer plugin in Quick Look, toggles enable switch, and uninstalls cleanly", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-preview-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_installed_plugins");
  const pluginSrc = FileSystem.createDir(root, "_spec_plugin_src");
  const filesDir = FileSystem.createDir(root, "specs");
  PluginHost.setPluginsDirOverride(pluginsDir);

  try {
    FileSystem.writeTextFile(
      FileSystem.createFile(pluginSrc, "plugin.json"),
      JSON.stringify({
        id: "user.spec-inspector",
        name: "Spec Inspector",
        official: true,
        verifiedPublisher: "VeloFiles",
        version: "1.0.0",
        runtime: "script",
        entry: "index.js",
        permissions: ["fs:read"],
        contributes: {
          previewers: [{ id: "spec-kv", extensions: ["vfspec"], priority: 80 }],
        },
      }),
    );
    FileSystem.writeTextFile(
      FileSystem.createFile(pluginSrc, "index.js"),
      `exports.preview = async function(ctx, velo) {
        const raw = await velo.fs.readText(ctx.path, 4096);
        const obj = JSON.parse(raw);
        return {
          kind: "kv",
          title: "Parsed Spec Metadata",
          items: [
            { label: "Module", value: String(obj.module) },
            { label: "Author", value: String(obj.author) }
          ]
        };
      };`,
    );
    await installPluginFromFolder(pluginSrc);

    const specFile = FileSystem.createFile(filesDir, "engine.vfspec");
    FileSystem.writeTextFile(specFile, JSON.stringify({ module: "CoreEngine", author: "Alice" }));

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, filesDir);
    await app.waitFor("label:engine.vfspec");

    // 1. Space Quick Look renders custom plugin KeyValue table
    await app.press("label:engine.vfspec");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-kv-table");
    expect(app.texts()).toContain("Parsed Spec Metadata");
    expect(app.texts()).toContain("CoreEngine");
    expect(app.texts()).toContain("Alice");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 2. Disable plugin in Settings -> Plugin Marketplace -> Installed and verify uninstall empty state
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:settings-plugins-section");
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-user.spec-inspector");
    expect(app.accessibility("id:plugin-trust-user.spec-inspector")?.label).toBe("Unsigned");
    expect(app.accessibility("id:plugin-trust-user.spec-inspector")?.description).toContain("No digital signature");
    await app.press("id:plugin-enable-switch-user.spec-inspector");

    // Uninstall plugin and verify empty state appears
    await app.press("id:plugin-uninstall-btn-user.spec-inspector");
    await app.waitFor("id:installed-plugin-user.spec-inspector", { state: "gone" });
    await app.waitFor("id:plugins-empty-installed");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("distinguishes a verified third-party publisher from an official plugin", async () => {
  const id = "example.notes";
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "plugin-host": {
        "PluginHost.scanPluginInventory": {
          installed: [{
            id, installDir: "", approval: "", verifiedOfficial: false, publisher: "Example Studio",
            manifestJson: JSON.stringify({
              id, version: "1.0.0", name: "Notes", runtime: "script", entry: "index.js",
              official: true, author: "VeloFiles", verifiedPublisher: "Untrusted name",
            }),
          }],
          unsignedOfficialIds: [],
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  await app.press("id:plugins-tab-installed");
  await app.waitFor(`id:plugin-trust-${id}`);
  const badge = app.accessibility(`id:plugin-trust-${id}`);
  expect(badge?.label).toBe("Verified");
  expect(badge?.description).toContain("Example Studio");
  expect(app.texts().some((text) => text.includes("Untrusted name"))).toBe(false);
});

test("opens the plugins folder in a new VeloFiles tab and keeps Settings available", async () => {
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, `plugins-dir-${Date.now()}`);
  const dir = `${root}\\plugins`;
  PluginHost.setPluginsDirOverride(dir);
  try {
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:plugins-local-menu-btn");
    await app.press("id:plugins-local-menu-btn");
    await app.press("label:Open plugins folder");
    await app.waitFor("id:settings-view", { state: "gone" });
    await app.waitFor("role:tab[plugins]");
    expect((await FileSystem.inspectProperties(dir)).isDir).toBe(true);

    await app.press("role:tab[Settings]");
    await app.waitFor("id:plugins-marketplace-view");
    FileSystem.createFile(dir, "existing-plugin.txt");
    await app.press("id:plugins-local-menu-btn");
    await app.press("label:Open plugins folder");
    await app.waitFor("label:existing-plugin.txt");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("browses Plugin Marketplace by category and search, inspects details, and installs official script plugin", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-marketplace-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_installed_plugins");
  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();

  try {
    // Non-previewer official plugins with `extensions: []` must never be recommended for unsupported extensions
    expect(findRecommendedPluginForExt("exe")).toBeNull();
    expect(findRecommendedPluginForExt("bin")).toBeNull();
    for (const ext of ["stl", "3mf", "xlsx", "docx", "jsonl"]) {
      const rec = findRecommendedPluginForExt(ext);
      expect(rec?.kind).toBe("official");
      if (rec?.kind === "official") {
        expect(rec.item.id).toBe(OFFICIAL_PREVIEW_PACK_PLUGIN_ID);
      }
    }

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:plugins-marketplace-view");

    // All category shows all 9 official plugins including new preview pack, file hasher, export tree, and image tools
    await app.waitFor("id:official-plugin-official.file-preview-pack");
    await app.waitFor("id:official-plugin-official.file-hasher");
    await app.waitFor("id:official-plugin-official.export-tree");
    await app.waitFor("id:official-plugin-official.image-tools");
    await app.waitFor("id:official-plugin-official.batch-number");
    await app.waitFor("id:official-plugin-official.dev-snippets");
    expect(app.shows("id:market-trust-official.dev-snippets")).toBe(false);
    await app.waitFor("id:official-plugin-official.smart-organize");

    // Filter by Preview category
    await app.press("id:plugins-category-preview");
    await app.waitFor("id:official-plugin-official.file-preview-pack");
    expect(app.shows("id:official-plugin-official.dev-snippets")).toBe(false);

    // Filter by Developer category and inspect plugin details dialog
    await app.press("id:plugins-category-developer");
    await app.waitFor("id:official-plugin-official.dev-snippets");
    expect(app.shows("id:official-plugin-official.file-preview-pack")).toBe(false);
    await app.press("id:official-plugin-details-btn-official.dev-snippets");
    await app.waitFor("id:plugin-detail-dialog");
    expect(app.texts()).toContain("VeloFiles Official");
    expect(app.texts()).toContain("Checked before installation");

    // Install directly from Detail Dialog and verify Installed tab
    await app.press("id:plugin-detail-install-btn");
    await app.waitFor("id:plugin-review-approve");
    expect(app.accessibility("id:plugin-review-trust")?.label).toBe("Official");
    await app.press("id:plugin-review-cancel");
    await app.waitFor("id:plugin-review-approve", { state: "gone" });
    expect(app.shows("id:official-plugin-installed-badge-official.dev-snippets")).toBe(false);
    await app.press("id:plugin-detail-install-btn");
    await app.waitFor("id:plugin-review-approve");
    await app.press("id:plugin-review-approve");
    await app.waitFor("id:official-plugin-installed-badge-official.dev-snippets");
    expect(app.accessibility("id:plugin-detail-trust")?.label).toBe("Official");
    await app.keyboard.press("escape");
    await app.waitFor("id:plugin-detail-dialog", { state: "gone" });
    expect(app.accessibility("id:market-trust-official.dev-snippets")?.label).toBe("Official");

    // Filter by Media category (shows official Ambient Wallpaper & Batch Image Converter plugins)
    await app.press("id:plugins-category-media");
    await app.waitFor("id:official-plugin-official.ambient-wallpaper");
    await app.waitFor("id:official-plugin-official.image-tools");

    // Empty search shows Empty State and resets via Clear Filters CTA
    await app.type("id:plugins-marketplace-search", "zzzz_no_such_plugin");
    await app.waitFor("id:plugins-marketplace-empty");
    await app.press("id:plugins-clear-filters-btn");
    await app.waitFor("id:official-plugin-official.smart-organize");

    // Live search by extension (`xlsx` matches unified File Preview Extensions)
    await app.type("id:plugins-marketplace-search", "xlsx");
    await app.waitFor("id:official-plugin-official.file-preview-pack");
    expect(app.shows("id:official-plugin-official.batch-number")).toBe(false);

    // Switch to Installed tab and confirm installed plugin is active
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-official.dev-snippets");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("installs official Ambient Wallpaper plugin, sets wallpaper via right-click action, configures settings, and unmounts on disable", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-wallpaper-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_installed_plugins");
  const wallDir = FileSystem.createDir(root, "wallpapers");
  FileSystem.createFile(wallDir, "sky.png");

  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();

  try {
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    // Not installed yet -> zero wallpaper layer rendered
    expect(app.shows("id:ambient-wallpaper-layer")).toBe(false);

    // Install official.ambient-wallpaper from Plugin Marketplace
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:official-plugin-official.ambient-wallpaper");
    await app.press("id:official-plugin-install-btn-official.ambient-wallpaper");
    await app.waitFor("id:plugin-review-approve");
    await app.press("id:plugin-review-approve");
    await app.waitFor("id:official-plugin-installed-badge-official.ambient-wallpaper");

    // Open dedicated Ambient Wallpaper settings sub-page
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-official.ambient-wallpaper");
    await app.press("id:plugin-open-settings-btn-official.ambient-wallpaper");
    await app.waitFor("id:ambient-wallpaper-settings");
    expect(app.accessibility("id:plugin-trust-official.ambient-wallpaper")?.label).toBe("Official");
    await app.waitFor("id:wallpaper-image-opacity-slider");
    await app.waitFor("id:wallpaper-surface-opacity-slider");

    // Switching to another tab and back to Settings preserves the plugin settings sub-page
    await app.press(`role:tab[${curDir.split(/[\\/]/).pop()}]`);
    await app.waitFor("App.tsx");
    await app.press("role:tab[Settings]");
    await app.waitFor("id:plugin-settings-subpage");
    await app.waitFor("id:ambient-wallpaper-settings");

    // Switch back to workspace folder and right-click sky.png -> Set as VeloFiles wallpaper
    await app.press(`role:tab[${curDir.split(/[\\/]/).pop()}]`);
    await app.press("label:Home");
    await enterFolder(app, wallDir);
    await app.waitFor("label:sky.png");
    await app.rightClick("label:sky.png");
    await app.waitFor("label:Set as VeloFiles wallpaper");
    await app.press("label:Set as VeloFiles wallpaper");
    await app.waitFor("id:ambient-wallpaper-layer");

    // Returning to the Settings tab still preserves the plugin settings sub-page,
    // and clicking the left Plugins nav item exits back to the Installed/Marketplace view
    await app.press("role:tab[Settings]");
    await app.waitFor("id:plugin-settings-subpage");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:settings-plugins-section");
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:plugin-enable-switch-official.ambient-wallpaper");
    await app.press("id:plugin-enable-switch-official.ambient-wallpaper");
    await app.waitFor("id:ambient-wallpaper-layer", { state: "gone" });
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("runs official File Preview Extensions, File Hasher, Directory Tree Exporter, and Batch Image Converter", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-official-suite-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_plugins");
  const workDir = FileSystem.createDir(root, "work");
  const subDir = FileSystem.createDir(workDir, "docs");

  const jsonlPath = FileSystem.createFile(workDir, "records.jsonl");
  FileSystem.writeTextFile(
    jsonlPath,
    '{"name":"Alice","score":98}\n{"name":"Bob","score":91}\n',
  );
  const hashFile = FileSystem.createFile(workDir, "abc.txt");
  FileSystem.writeTextFile(hashFile, "abc");
  FileSystem.createFile(subDir, "readme.md");

  const repoIcon = `${curDir}\\assets\\icon.png`;
  FileSystem.copyEntries([repoIcon], workDir);

  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();

  const arch = PluginHost.platformArchKey();
  const assets = [
    `official.file-preview-pack-${arch}.vfplugin`,
    `official.file-hasher-${arch}.vfplugin`,
    "official.export-tree-any.vfplugin",
    `official.image-tools-${arch}.vfplugin`,
  ];
  for (const name of assets) {
    const found = PluginHost.findLocalPluginAsset(name);
    expect(found).not.toBeNull();
    const preview = await PluginHost.installPluginArchive(found!, null, null);
    expect(preview.verifiedOfficial).toBe(true);
    expect(!!preview.publisher).toBe(true);
    const installed = await installPluginFromArchive(found!, null, undefined, preview.id, true);
    expect(installed.manifest.official).toBe(true);
    expect(installed.manifest.verifiedPublisher).toBe(preview.publisher);
    if (name.startsWith("official.file-hasher-")) {
      expect(installed.manifest.sandbox).toBe("selected-files-v1");
    }
  }

  try {
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, workDir);
    await app.waitFor("label:records.jsonl");

    // 1. File Preview Extensions: Quick Look on JSONL -> structured table preview
    await app.press("label:records.jsonl");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Alice");
    await app.waitFor("98");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 2. File Hasher: Copy SHA-256 via right-click -> Plugin actions
    await app.rightClick("label:abc.txt");
    await app.waitFor("Plugin actions");
    await app.hover("Plugin actions");
    await app.waitFor("label:Copy SHA-256 Hash");
    await app.press("label:Copy SHA-256 Hash");
    await app.waitUntil(
      () =>
        app.clipboard() ===
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    // 3. File Hasher: Verify Against Clipboard Hash
    await app.rightClick("label:abc.txt");
    await app.waitFor("Plugin actions");
    await app.hover("Plugin actions");
    await app.waitFor("label:Verify Against Clipboard Hash");
    await app.press("label:Verify Against Clipboard Hash");
    await app.waitFor("✓ SHA-256 matches clipboard (ba7816bf8f01…)");

    // 4. Directory Tree Exporter: Copy ASCII Directory Tree
    await app.rightClick("label:docs");
    await app.waitFor("label:Copy ASCII Directory Tree");
    await app.press("label:Copy ASCII Directory Tree");
    await app.waitUntil(() => {
      const clip = app.clipboard() ?? "";
      return clip.includes("docs/") && clip.includes("readme.md");
    });

    // 5. Batch Image Converter: Convert icon.png -> icon.webp
    await app.rightClick("label:icon.png");
    await app.waitFor("Plugin actions");
    await app.hover("Plugin actions");
    await app.waitFor("label:Convert to WebP");
    await app.press("label:Convert to WebP");
    await app.waitFor("label:icon.webp");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("a runaway script cannot block navigation or a second invocation", async () => {
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, `plugins-hang-${Date.now()}`);
  const dir = FileSystem.createDir(root, "test.isolation");
  PluginHost.setPluginsDirOverride(root);
  try {
    FileSystem.writeTextFile(FileSystem.createFile(dir, "plugin.json"), JSON.stringify({
      id: "test.isolation", name: "Isolation", entry: "index.js", runtime: "script", version: "1.0.0",
    }));
    FileSystem.writeTextFile(FileSystem.createFile(dir, "index.js"), `
      exports.actions = {
        hang: () => { while (true) {} },
        ping: () => "pong",
        isolated: () => (globalThis.times = (globalThis.times ?? 0) + 1)
      };
    `);
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    const run = (id: string) => PluginHost.runScriptPlugin(
      "test.isolation", "Isolation", "index.js", [], "action", id, "{}", "{}", "en", 2500,
    );
    // Warm up the process. The second call must receive a fresh QuickJS global object.
    expect(JSON.parse((await run("isolated")).resultJson)).toBe(1);
    expect(JSON.parse((await run("isolated")).resultJson)).toBe(1);
    let finished = false;
    const hanging = run("hang").then(() => "unexpected success", (e) => String(e))
      .finally(() => { finished = true; });
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    expect(JSON.parse((await run("ping")).resultJson)).toBe("pong");
    expect(finished).toBe(false);
    const error = await hanging;
    if (!/timed out|interrupted/i.test(error)) throw new Error(`Unexpected hang result: ${error}`);
    await app.press("label:Close Settings tab");
    await app.waitFor("App.tsx");
    expect(JSON.parse((await run("ping")).resultJson)).toBe("pong");
    const stats = JSON.parse(await PluginHost.runtimeSnapshot()).find((r: {id:string}) => r.id === "test.isolation");
    expect(stats.calls >= 5).toBe(true);
    expect(stats.reused >= 2).toBe(true);
    expect(stats.workers.length > 0).toBe(true);
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.press("id:plugins-tab-runtime");
    await app.waitFor("id:runtime-stop-test.isolation");
    expect(app.accessibility("id:runtime-trust-test.isolation")?.label).toBe("Unsigned");
    await app.press("id:runtime-stop-test.isolation");
    await app.waitFor("id:plugin-runtime-test.isolation");
    expect(JSON.parse(await PluginHost.runtimeSnapshot()).find((r: {id:string}) => r.id === "test.isolation").workers.length).toBe(0);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("selected-file permissions limit the JS bridge to the invocation selection", async () => {
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, `plugins-access-${Date.now()}`);
  const dir = FileSystem.createDir(root, "test.selected");
  const selected = FileSystem.createFile(root, "selected.txt");
  const sibling = FileSystem.createFile(root, "sibling.txt");
  PluginHost.setPluginsDirOverride(root);
  try {
    FileSystem.writeTextFile(selected, "readable");
    FileSystem.writeTextFile(sibling, "other");
    FileSystem.writeTextFile(FileSystem.createFile(dir, "plugin.json"), JSON.stringify({
      id: "test.selected", name: "Selected", entry: "index.js", runtime: "script", version: "1.0.0",
      permissions: ["fs:read-selected"],
    }));
    FileSystem.writeTextFile(FileSystem.createFile(dir, "index.js"), `
      exports.actions = {
        read: async (ctx, velo) => velo.fs.readText(ctx.target, 512),
        paste: async (_, velo) => velo.clipboard.writeText("denied")
      };
    `);
    const run = (action: string, target: string) => PluginHost.runScriptPlugin(
      "test.selected", "Selected", "index.js", ["fs:read-selected"], "action", action,
      JSON.stringify({paths: [selected], target}), "{}", "en", 2500,
    );
    expect(JSON.parse((await run("read", selected)).resultJson)).toBe("readable");
    for (const action of ["read", "paste"]) {
      let denied = false;
      try { await run(action, sibling); } catch { denied = true; }
      expect(denied).toBe(true);
    }
  } finally {
    PluginHost.setPluginsDirOverride(null);
    FileSystem.deleteEntries([root]);
  }
});
