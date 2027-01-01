import { panelInventory } from "./fixtures/panelInventory";
import "./fixtures/plugins";
// Official plugin installation, execution, migration and trust boundaries.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { FilePreview } from "file-preview";
import { PluginHost } from "plugin-host";
import {
  findRecommendedPluginForExt,
  getCatalogPackageForCurrentPlatform,
  type OfficialPluginCatalogItem,
  installPluginFromArchive,
  refreshInstalledPlugins,
} from "../src/store";
import { APP_ENTRY, approvePluginReview, chooseFolder, DESKTOP, enterFolder, enterPickerPath } from "./testHelpers";

test("bundled catalog only selects native packages for the current platform", () => {
  const catalog = JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[];
  const ids = new Set(catalog.map((item) => item.id));
  expect(ids.size).toBe(catalog.length);
  expect(ids.has(OFFICIAL_PREVIEW_PACK_PLUGIN_ID)).toBe(true);
  for (const item of catalog) {
    expect(item.runtime).toBe("sidecar");
    expect(!!item.sandbox).toBe(true);
    expect(item.id.startsWith("official.")).toBe(true);
    for (const platform of ["windows-x64", "windows-arm64"]) {
      expect(item.packages[platform].assetName).toBe(item.id + "-" + platform + ".vfplugin");
    }
    const packages = { ...item.packages };
    delete packages[PluginHost.platformArchKey()];
    expect(getCatalogPackageForCurrentPlatform({ ...item, packages })).toBeNull();
  }
});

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
    expect((await PluginHost.scanPluginInventory()).legacyOfficialIds.includes(disabled)).toBe(true);
    for (const id of [disabled, enabled]) {
      await app.press(`id:plugin-migrate-${id}`);
      await approvePluginReview(app);
      await app.waitFor(`id:installed-plugin-${id}`);
      expect(app.accessibility(`id:plugin-enable-switch-${id}`)?.checked).toBe(String(id === enabled));
    }
    await app.waitFor("id:plugin-migration-panel", { state: "gone" });
    const installed = await PluginHost.scanPlugins();
    expect(installed.length).toBe(2);
    expect(installed.every((p) => p.verifiedOfficial)).toBe(true);
    expect(JSON.parse(app.storage()[key])).toEqual(prefs);
    // Verify that the migrated native formatter honors the saved quote style.
    const sample = FileSystem.createFile(root, "sample.txt");
    await app.press("label:Close Settings tab");
    await enterFolder(app, root);
    await app.waitFor("label:sample.txt");
    await app.rightClick("label:sample.txt");
    await app.waitFor("Plugin actions");
    await app.hover("Plugin actions");
    await app.waitFor("label:Copy POSIX Path(s)");
    await app.press("label:Copy POSIX Path(s)");
    await app.waitUntil(() => app.clipboard() === "'" + sample.replace(/\\/g, "/") + "'");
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
      await approvePluginReview(app);
      await app.waitFor(`id:installed-plugin-${id}`);
      expect(app.accessibility(`id:plugin-enable-switch-${id}`)?.checked).toBe(String(both));
      const saved = JSON.parse(app.storage()[key]);
      expect(saved.settings[id].detail).toBe(both ? "high" : "fast");
      expect(JSON.parse(app.storage()["explorer.prefs.v1"]).previewModel3dDetail).toBe(both ? "original" : undefined);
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

test("migrates the active native preview detail once even when the plugin is disabled", async () => {
  const id = OFFICIAL_PREVIEW_PACK_PLUGIN_ID;
  const key = "explorer.plugins.v1";
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "preview-upgrade-" + Date.now());
  PluginHost.setPluginsDirOverride(root);
  try {
    // Simulate the old inventory in the first app only. Install the signed replacement on disk.
    const old = {
      id, version: "1.0.0", name: "File Preview", runtime: "sidecar", entry: "preview.exe",
      contributes: { settings: [{ key: "detail", type: "select" }] },
    };
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: {
        [key]: JSON.stringify({ disabledIds: [id], settings: { [id]: { detail: "fast", maxTableRows: "500" } } }),
        "explorer.prefs.v1": JSON.stringify({ previewModel3dDetail: "high" }),
      },
      modules: { "plugin-host": {
        "PluginHost.scanPluginInventory": {
          installed: [{ id, manifestJson: JSON.stringify(old), installDir: root, publisher: "VeloFiles",
            approval: "fixture", verifiedOfficial: true }],
          legacyOfficialIds: [],
        },
      } },
    });
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.waitFor("id:settings-plugin-updates-badge");
    await app.press("id:settings-nav-plugins");
    const item = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[]).find((p) => p.id === id)!;
    const update = "text:Update to v" + item.version;
    await app.waitFor(update);
    await app.press(update);
    await approvePluginReview(app);
    await app.waitUntil(() => JSON.parse(app.storage()[key]).settings[id].detail === "high");
    const prefs = JSON.parse(app.storage()[key]);
    expect(prefs.disabledIds).toEqual([id]);
    expect(prefs.settings[id].maxTableRows).toBe("500");

    const restarted = await open(APP_ENTRY, { ...DESKTOP, storage: app.storage() });
    await restarted.waitFor("App.tsx");
    await restarted.press("label:Settings");
    await restarted.press("id:settings-nav-plugins");
    await restarted.press("id:plugins-tab-installed");
    const toggle = "id:plugin-enable-switch-" + id;
    await restarted.waitFor(toggle);
    expect(restarted.accessibility(toggle)?.checked).toBe("false");
    await restarted.press(toggle);
    await restarted.waitUntil(() => restarted.accessibility(toggle)?.checked === "true");
    await restarted.press("id:plugin-open-settings-btn-" + id);
    await restarted.waitFor("id:preview-3d-detail-high");
    expect(restarted.accessibility("id:preview-3d-detail-high")?.selected).toBe(true);
    await restarted.press("id:preview-3d-detail-original");
    await restarted.waitUntil(() => JSON.parse(restarted.storage()[key]).settings[id].detail === "original");

    // A later edit belongs to the plugin. Starting the UI must not import the host value again.
    const again = await open(APP_ENTRY, { ...DESKTOP, storage: restarted.storage() });
    await again.waitFor("App.tsx");
    await again.press("label:Settings");
    await again.press("id:settings-nav-plugins");
    await again.press("id:plugins-tab-installed");
    await again.press("id:plugin-open-settings-btn-" + id);
    await again.waitFor("id:preview-3d-detail-original");
    expect(again.accessibility("id:preview-3d-detail-original")?.selected).toBe(true);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    FileSystem.deleteEntries([root]);
  }
});

test("rejects signed packages with a different version or Beta status before installing", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "plugins-release-mismatch-" + Date.now());
  const item = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[])
    .find((entry) => entry.id === "official.batch-number")!;
  const asset = PluginHost.findLocalPluginAsset(item.packages[PluginHost.platformArchKey()].assetName)!;
  PluginHost.setPluginsDirOverride(root);
  try {
    const preview = await PluginHost.installPluginArchive(asset, null, null);
    expect(preview.verifiedOfficial).toBe(true);
    for (const expected of [{ ...item, version: item.version + "+other" }, { ...item, beta: !item.beta }]) {
      const installed = await installPluginFromArchive(asset, null, undefined, expected).then(() => true, () => false);
      expect(installed).toBe(false);
      expect((await PluginHost.scanPlugins()).length).toBe(0);
    }
  } finally {
    PluginHost.setPluginsDirOverride(null);
    FileSystem.deleteEntries([root]);
  }
});

test("runs signed batch numbering with configured settings, undo and redo", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-action-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_installed_plugins");
  const workDir = FileSystem.createDir(root, "workspace");
  PluginHost.setPluginsDirOverride(pluginsDir);

  try {
    FileSystem.writeTextFile(FileSystem.createFile(workDir, "alpha.txt"), "A");
    FileSystem.writeTextFile(FileSystem.createFile(workDir, "beta.txt"), "B");

    const asset = PluginHost.findLocalPluginAsset("official.batch-number-" + PluginHost.platformArchKey() + ".vfplugin");
    expect(asset).not.toBeNull();
    await installPluginFromArchive(asset!, null, undefined, "official.batch-number");

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:settings-plugins-section");
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-official.batch-number");
    expect(app.shows("id:plugin-setting-official.batch-number-separator")).toBe(false);
    await app.press("id:plugin-open-settings-btn-official.batch-number");
    await app.waitFor("id:plugin-settings-subpage");
    await app.press("id:plugin-setting-official.batch-number-separator");
    await app.press("label:01_name");
    await app.press("id:plugin-settings-back-btn");
    await app.waitFor("id:installed-plugin-official.batch-number");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });

    await enterFolder(app, workDir);
    await app.waitFor("label:alpha.txt");
    // Select all files and run "Number Selected Items" from context menu
    await app.press("label:alpha.txt");
    await app.keyboard.press("mod+a");
    await app.rightClick("label:alpha.txt");
    await app.waitFor("Number Selected Items");
    await app.press("label:Number Selected Items");
    await app.waitFor("label:01_alpha.txt");
    await app.waitFor("label:02_beta.txt");

    // Verify Ctrl+Z undoes the plugin batch rename and Ctrl+Y redoes it cleanly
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

test("rejects manually copied plugins on every execution path and leaves their files intact", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "plugins-blocked-" + Date.now());
  PluginHost.setPluginsDirOverride(root);
  try {
    addUnsignedPlugin(root, "user.script");
    const id = "official.fake";
    const dir = FileSystem.createDir(root, id);
    FileSystem.writeTextFile(FileSystem.createFile(dir, "plugin.json"), JSON.stringify({
      id, version: "1", name: "Fake", runtime: "sidecar", entry: "fake.exe", official: true,
    }));
    const exe = FileSystem.createFile(dir, "fake.exe");
    expect((await PluginHost.scanPluginInventory()).installed.length).toBe(0);
    const blocked = async (request: Promise<unknown>, message: string) => {
      const result = await request.then(() => "unexpected success", (e) => String(e));
      expect(result).toContain(message);
    };
    await blocked(PluginHost.runSidecarAction("user.script", "index.js", "{}", 500), "Legacy script");
    await blocked(PluginHost.runSidecarAction(id, "fake.exe", "{}", 500), "signature");
    await blocked(PluginHost.serviceCallAsync(id, "fake.exe", "{}"), "signature");
    await blocked(FilePreview.runPreviewSidecar(id, "fake.exe", exe, "{}", 500), "signature");
    expect((await FileSystem.inspectProperties(exe)).isDir).toBe(false);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("ignores third-party records and hides local imports even in the empty state", async () => {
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
          legacyOfficialIds: [],
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  await app.press("id:plugins-tab-installed");
  await app.waitFor("id:plugins-empty-installed");
  expect(app.shows("id:installed-plugin-example.notes")).toBe(false);
  expect(app.shows("id:plugins-local-menu-btn")).toBe(false);
  expect(app.shows("label:Install .vfplugin package…")).toBe(false);
  expect(app.texts()).toContain("Browse Plugins");
  await app.press("id:plugins-go-catalog-btn");
  await app.waitFor("id:plugins-catalog-view");
});

test("filters Beta plugins and displays the status of each offered and installed version", async () => {
  const catalog = JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[];
  const [offered, stable] = catalog.slice(0, 2);
  const record = (item: OfficialPluginCatalogItem) => ({
    id: item.id, installDir: "", approval: "", verifiedOfficial: true, publisher: item.author,
    manifestJson: JSON.stringify({ ...item, entry: "test.exe", version: item === offered ? item.version : "0.9.0", beta: true }),
  });
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "plugin-host": {
        "PluginHost.bundledCatalog": JSON.stringify([{ ...offered, beta: true }, { ...stable, beta: false }]),
        "PluginHost.scanPluginInventory": { installed: [record(stable)], legacyOfficialIds: [] },
        "PluginHost.findLocalPluginAsset": "test.vfplugin",
        "PluginHost.installPluginArchive": record(offered),
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  // The older installed release opens the updates list first.
  await app.waitFor("id:plugins-installed-view");
  await app.press("id:plugins-tab-catalog");
  await app.waitFor("id:plugins-catalog-view");
  const badges = () => app.texts().filter((text) => text === "Beta").length;
  expect(badges()).toBe(1);
  const hint = "This plugin is still in testing and may be unstable.";
  expect(app.accessibility("label:Beta")?.description).toBe(hint);
  await app.hover("label:Beta");
  await app.waitFor("text:" + hint);
  await app.hover("id:plugins-catalog-search");
  await app.waitFor("text:" + hint, { state: "gone" });
  await app.type("id:plugins-catalog-search", "测试版 Beta");
  await app.waitFor("id:official-plugin-" + offered.id);
  expect(app.shows("id:official-plugin-" + stable.id)).toBe(false);
  await app.press("id:official-plugin-details-btn-" + offered.id);
  await app.waitFor("id:plugin-detail-dialog");
  expect(badges()).toBe(2);
  await app.press("id:plugin-detail-install-btn");
  await app.waitFor("id:plugin-review-approve");
  expect(badges()).toBe(3);
  await app.press("id:plugin-review-cancel");
  await app.waitFor("id:plugin-review-approve", { state: "gone" });
  await app.press("id:plugin-detail-close-btn");
  await app.waitFor("id:plugin-detail-dialog", { state: "gone" });
  await app.press("id:plugins-tab-installed");
  await app.waitFor("id:installed-plugin-" + stable.id);
  expect(badges()).toBe(1);
});

test("keeps the plugin review intact during cancellation and resets before reopening", async () => {
  const [item] = JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[];
  const app = await open(APP_ENTRY, {
    ...DESKTOP, clock: {}, reducedMotion: false,
    storage: { "explorer.prefs.v1": JSON.stringify({ designTheme: "heroui" }) },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] },
      "PluginHost.findLocalPluginAsset": "test.vfplugin",
      "PluginHost.installPluginArchive": {
        id: item.id, verifiedOfficial: true, publisher: item.author,
        manifestJson: JSON.stringify({ ...item, entry: "test.exe" }),
      },
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  const install = "id:official-plugin-install-btn-" + item.id;
  const clock = app.clock!;
  await app.waitFor(install);
  for (const method of ["cancel", "escape"]) {
    await app.press(install);
    await app.waitFor("id:plugin-review-name");
    await app.wait(400);
    const height = app.layout("id:plugin-access-dialog")!.height;
    clock.pause();
    if (method === "cancel") await app.press("id:plugin-review-cancel");
    else await app.keyboard.press("escape");
    await clock.runFor(32);
    expect(app.shows("id:plugin-review-name")).toBe(true);
    expect(app.layout("id:plugin-access-dialog")!.height).toBe(height);
    await clock.runFor(500);
    clock.resume();
    await app.waitFor("id:plugin-access-dialog", { state: "gone" });
    expect(app.shows("id:plugin-review-name")).toBe(false);
    expect(app.accessibility(install)?.disabled).toBe(false);
  }
});

test("keeps the plugin install label readable while blocking repeat presses", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ designTheme: "heroui" }) },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] },
      "PluginHost.findLocalPluginAsset": null,
    } },
    network: { "GET *": { open: true } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  const install = "id:official-plugin-install-btn-official.ambient-wallpaper";
  const details = "id:official-plugin-details-btn-official.ambient-wallpaper";
  await app.waitFor(install);
  await app.press(install);
  await app.waitFor("Installing…");
  expect(app.accessibility(install)?.disabled).toBe(true);
  expect(app.accessibility(install)?.busy).toBe(true);
  for (const scheme of ["light", "dark"] as const) {
    await app.setColorScheme(scheme);
    expect(app.viewStyle(install)?.opacity).toBe(1);
    expect(app.spanStyle(install + " >> text:Installing…").color).toBe(app.spanStyle(details + " >> text:Details").color);
  }
});

const emptyInventory = {
  "plugin-host": { "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] } },
};

test("shows Browse Plugins in Chinese and keeps runtime details off the cards", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, locale: "zh-CN", modules: emptyInventory });
  await app.waitFor("App.tsx");
  await app.press("label:设置");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:plugins-catalog-view");
  expect(app.accessibility("id:settings-nav-plugins")?.label).toBe("插件设置");
  expect(app.accessibility("id:plugins-tab-catalog")?.label).toBe("浏览插件");
  await app.type("id:plugins-catalog-search", "xlsx");
  await app.waitFor("id:official-plugin-official.file-preview-pack");
  expect(app.shows("id:official-plugin-official.batch-number")).toBe(false);
  expect(app.texts().includes("原生二进制")).toBe(false);
  await app.press("id:official-plugin-details-btn-official.file-preview-pack");
  await app.waitFor("id:plugin-detail-dialog");
  const preview = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[])
    .find((item) => item.id === OFFICIAL_PREVIEW_PACK_PLUGIN_ID)!;
  expect(app.texts()).toContain(`v${preview.version}`);
  const name = app.layout("id:plugin-detail-name")!;
  const version = app.layout("id:plugin-detail-version")!;
  expect(version.x >= name.x + name.width).toBe(true);
  expect(version.height < name.height).toBe(true);
  expect(app.texts().some((text) => text.includes(preview.id))).toBe(false);
  expect(app.texts()).toContain("原生二进制");
});

test("keeps refresh available without local plugin controls on all plugin tabs", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, modules: emptyInventory });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:plugins-catalog-view");
  expect(app.accessibility("id:settings-nav-plugins")?.label).toBe("Plugins settings");
  expect(app.accessibility("id:plugins-tab-catalog")?.label).toBe("Browse Plugins");
  for (const tab of ["catalog", "installed", "runtime"]) {
    await app.press("id:plugins-tab-" + tab);
    expect(app.shows("id:plugins-refresh-catalog-btn")).toBe(true);
    expect(app.shows("id:plugins-open-dir-btn")).toBe(false);
    expect(app.shows("id:plugins-local-menu-btn")).toBe(false);
  }
});

test("browses the official plugin catalog by category and search, inspects details, and installs an official native plugin", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `plugins-catalog-e2e-${Date.now()}`);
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
    await app.waitFor("id:plugins-catalog-view");

    // The default category includes plugins from all categories.
    await app.waitFor("id:official-plugin-official.file-preview-pack");
    await app.waitFor("id:official-plugin-official.file-hasher");
    await app.waitFor("id:official-plugin-official.export-tree");
    await app.waitFor("id:official-plugin-official.image-tools");
    await app.waitFor("id:official-plugin-official.batch-number");
    await app.waitFor("id:official-plugin-official.dev-snippets");
    expect(app.shows("id:catalog-trust-official.dev-snippets")).toBe(false);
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
    expect(app.accessibility("id:plugin-review-trust")?.label).toBe("Verified");
    await app.press("id:plugin-review-cancel");
    await app.waitFor("id:plugin-review-approve", { state: "gone" });
    expect(app.shows("id:official-plugin-installed-badge-official.dev-snippets")).toBe(false);
    await app.press("id:plugin-detail-install-btn");
    await approvePluginReview(app);
    await app.waitFor("id:official-plugin-installed-badge-official.dev-snippets");
    expect(app.accessibility("id:plugin-detail-trust")?.label).toBe("Verified");
    await app.keyboard.press("escape");
    await app.waitFor("id:plugin-detail-dialog", { state: "gone" });
    expect(app.accessibility("id:catalog-trust-official.dev-snippets")?.label).toBe("Verified");

    // Filter by Media category (shows official Ambient Wallpaper & Batch Image Converter plugins)
    await app.press("id:plugins-category-media");
    await app.waitFor("id:official-plugin-official.ambient-wallpaper");
    await app.waitFor("id:official-plugin-official.image-tools");

    // Empty search shows Empty State and resets via Clear Filters CTA
    await app.type("id:plugins-catalog-search", "zzzz_no_such_plugin");
    await app.waitFor("id:plugins-catalog-empty");
    expect(app.shows("label:Install .vfplugin package…")).toBe(false);
    await app.press("id:plugins-clear-filters-btn");
    await app.waitFor("id:official-plugin-official.smart-organize");

    // Live search by extension (`xlsx` matches unified File Preview Extensions)
    await app.type("id:plugins-catalog-search", "xlsx");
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

test("wallpaper file picker filters images, checks typed names and reopens the chosen file", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "picker-images-" + Date.now());
  try {
    FileSystem.createDir(root, "Album");
    FileSystem.createFile(root, "notes.txt");
    const photo = FileSystem.createFile(root, "Photo.PNG");
    const app = await open("./fixtures/pluginFolders.tsx", { ...DESKTOP, modules: panelInventory });
    await app.waitFor("id:wallpaper-pick-image-btn");
    await app.press("id:wallpaper-pick-image-btn");
    await enterPickerPath(app, root);
    await app.waitFor("id:file-picker-entry-Photo.PNG");
    await app.press("id:file-picker-type");
    const supported = "Supported files (*.png, *.jpg, *.jpeg, *.webp, *.bmp, *.gif, *.avif)";
    await app.waitFor("label:" + supported);
    expect(app.shows("label:All files (*.*)")).toBe(false);
    await app.press("label:" + supported);
    expect(app.shows("id:file-picker-entry-Album")).toBe(true);
    expect(app.shows("id:file-picker-entry-notes.txt")).toBe(false);
    await app.type("id:file-picker-name", "notes.txt");
    await app.press("id:file-picker-confirm");
    await app.waitFor("Choose a PNG, JPG, JPEG, WebP, BMP, GIF or AVIF image.");
    await app.press("id:file-picker-entry-Photo.PNG");
    await app.press("id:file-picker-entry-Photo.PNG");
    await app.waitFor("id:file-picker", { state: "gone" });
    await app.waitFor(photo);

    await app.press("id:wallpaper-pick-image-btn");
    await app.waitUntil(() => app.value("id:file-picker-name") === "Photo.PNG");
    expect(app.value("id:file-picker-path")).toBe(root);
    expect(app.shows("id:file-picker-entry-notes.txt")).toBe(false);
    FileSystem.deleteEntries([photo]);
    await app.press("id:file-picker-confirm");
    await app.waitFor("File not found. Check the name or path.");
    await app.press("id:file-picker-cancel");
    await app.waitFor(photo);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("wallpaper folder picker starts at home and preserves the selected folder on cancel", async () => {
  const app = await open("./fixtures/pluginFolders.tsx", { ...DESKTOP, modules: panelInventory });
  await app.waitFor("id:wallpaper-mode-folder");
  await app.press("id:wallpaper-mode-folder");
  await app.press("id:wallpaper-pick-folder-btn");
  await app.waitFor("id:folder-picker-path");
  expect(app.value("id:folder-picker-path")).toBe(FileSystem.homeDir());
  const wallDir = FileSystem.currentDir() + "\\assets";
  await chooseFolder(app, wallDir);
  await app.waitUntil(() => app.texts().some((text) => text.includes(wallDir)));
  await app.press("id:wallpaper-pick-folder-btn");
  await app.waitFor("id:folder-picker-path");
  expect(app.value("id:folder-picker-path")).toBe(wallDir);
  await app.press("id:folder-picker-up");
  await app.press("id:folder-picker-cancel");
  await app.waitFor("id:folder-picker", { state: "gone" });
  expect(app.texts().some((text) => text.includes(wallDir))).toBe(true);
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

    // Install official.ambient-wallpaper from the official plugin catalog
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:official-plugin-official.ambient-wallpaper");
    await app.press("id:official-plugin-install-btn-official.ambient-wallpaper");
    await approvePluginReview(app);
    await app.waitFor("id:official-plugin-installed-badge-official.ambient-wallpaper");

    // Open dedicated Ambient Wallpaper settings sub-page
    await app.press("id:plugins-tab-installed");
    await app.waitFor("id:installed-plugin-official.ambient-wallpaper");
    await app.press("id:plugin-open-settings-btn-official.ambient-wallpaper");
    await app.waitFor("id:ambient-wallpaper-settings");
    expect(app.accessibility("id:plugin-trust-official.ambient-wallpaper")?.label).toBe("Verified");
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
    // and clicking the left Plugins nav item exits back to the Installed/Browse Plugins view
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
    "official.export-tree-" + arch + ".vfplugin",
    `official.image-tools-${arch}.vfplugin`,
  ];
  for (const name of assets) {
    const found = PluginHost.findLocalPluginAsset(name);
    expect(found).not.toBeNull();
    const preview = await PluginHost.installPluginArchive(found!, null, null);
    expect(preview.verifiedOfficial).toBe(true);
    expect(!!preview.publisher).toBe(true);
    const installed = await installPluginFromArchive(found!, null, undefined, preview.id);
    expect(installed.manifest.official).toBe(true);
    expect(installed.manifest.verifiedPublisher).toBe(preview.publisher);
    if (name.startsWith("official.file-preview-pack-")) {
      expect(installed.manifest.capabilities).toEqual(["preview-v1"]);
      const obj = FileSystem.createFile(subDir, "part.obj");
      FileSystem.writeTextFile(obj, "mtllib color.mtl\nusemtl red\nv 0 0 0\nv 4 0 0\nv 0 4 0\nf 1 2 3\n");
      FileSystem.writeTextFile(FileSystem.createFile(subDir, "color.mtl"), "newmtl red\nKd 0.9 0.1 0.1\n");
      const model = await FilePreview.runPreviewSidecar(installed.id, installed.manifest.entry, obj,
        JSON.stringify({ op: "preview", path: "ignored", extension: "obj" }), 5000);
      expect(model.model3d?.triangleCount).toBe(1);

      const gltf = FileSystem.createFile(subDir, "triangle.gltf");
      // 0 and 0.5 are little-endian floats with only ASCII bytes, so the
      // normal explorer text fixture API can write this binary buffer exactly.
      const vertices = String.fromCharCode(...new Uint8Array(new Float32Array([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0]).buffer));
      FileSystem.writeTextFile(FileSystem.createFile(subDir, "vertices.bin"), vertices);
      FileSystem.writeTextFile(FileSystem.createFile(workDir, "outside.bin"), vertices);
      const previewModel = (uri: string) => {
        FileSystem.writeTextFile(gltf, JSON.stringify({
          asset: { version: "2.0" },
          nodes: [{ mesh: 0 }],
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          buffers: [{ uri, byteLength: 36 }],
          bufferViews: [{ buffer: 0, byteLength: 36 }],
          accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [0.5, 0.5, 0] }],
        }));
        return FilePreview.runPreviewSidecar(installed.id, installed.manifest.entry, gltf,
          JSON.stringify({ op: "preview", extension: "gltf" }), 5000);
      };
      expect((await previewModel("vertices.bin")).model3d?.triangleCount).toBe(1);
      expect(await previewModel("../outside.bin").then(() => true, () => false)).toBe(false);
    }
    if (name.startsWith("official.file-hasher-")) {
      expect(installed.manifest.capabilities).toEqual(["selected-files-v1"]);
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
    // Reuse the same sandbox, saving alongside the previous file without overwriting it.
    await app.rightClick("label:icon.png");
    await app.waitFor("Plugin actions");
    await app.hover("Plugin actions");
    await app.waitFor("label:Convert to WebP");
    await app.press("label:Convert to WebP");
    await app.waitFor("label:icon (1).webp");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

test("signed native workers can be reused and stopped, and tampering prevents further calls", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "plugins-worker-" + Date.now());
  const id = "official.image-tools";
  PluginHost.setPluginsDirOverride(root);
  try {
    const asset = PluginHost.findLocalPluginAsset("official.image-tools-" + PluginHost.platformArchKey() + ".vfplugin");
    expect(asset).not.toBeNull();
    const mismatch = await PluginHost.installPluginArchive(asset!, null, "wrong-approval")
      .then(() => "unexpected success", (e) => String(e));
    expect(mismatch).toContain("changed after permission review");
    expect((await PluginHost.scanPluginInventory()).installed.length).toBe(0);
    const plugin = await installPluginFromArchive(asset!, null, undefined, id);
    const run = () => PluginHost.runSidecarAction(
      id, plugin.manifest.entry, JSON.stringify({ actionId: "convert-webp", entries: [], locale: "en" }), 5000,
    );
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await run();
    await run();
    const stats = async () => JSON.parse(await PluginHost.runtimeSnapshot()).find((r: {id:string}) => r.id === id);
    expect((await stats()).reused > 0).toBe(true);
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.press("id:plugins-tab-runtime");
    await app.waitFor("id:runtime-stop-" + id);
    expect(app.accessibility("id:runtime-trust-" + id)?.label).toBe("Verified");
    await app.press("id:runtime-stop-" + id);
    expect((await stats()).workers.length).toBe(0);
    await run();
    FileSystem.writeTextFile(FileSystem.createFile(plugin.installDir, "modified.txt"), "changed");
    expect(await run().then(() => "unexpected success", (e) => String(e))).toContain("signature");
    expect((await PluginHost.scanPluginInventory()).installed.length).toBe(0);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});

const OFFICIAL_PREVIEW_PACK_PLUGIN_ID = "official.file-preview-pack";
