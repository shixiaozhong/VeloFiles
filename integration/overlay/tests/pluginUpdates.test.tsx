import registryConfig from "../plugin-registry.json";
import { expect, open, test } from "nsh/test";
import { PluginHost } from "plugin-host";
import { APP_ENTRY, DESKTOP } from "./testHelpers";
import type { OfficialPluginCatalogItem } from "../src/store/plugins/types";
import { hasOfficialAsset, hasNewerPlugin, isRegistryEntry, initialPluginCatalog, isCompatiblePlugin, mergePluginCatalog, PLUGIN_INDEX_URL, pluginRepo, appRepo } from "../src/store/plugins/updates";

const platform = PluginHost.platformArchKey();
const bundled = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[])
  .find((item) => item.id === "official.dev-snippets")!;
function release(version: string, api = "1.0"): OfficialPluginCatalogItem {
  const assetName = bundled.packages[platform].assetName;
  return {
    ...bundled, version, extensionApi: api as OfficialPluginCatalogItem["extensionApi"], name: "Snippets " + version, beta: false,
    packages: { [platform]: {
      assetName, sha256: "a".repeat(64), size: 1024,
      url: `${pluginRepo}/releases/download/plugin-dev-snippets-v${version}/${assetName}`,
    } },
  };
}

function batchItem(name: string, version: string, tag = "plugins-2027.01.02-12") {
  const item = release(version);
  item.id = "official." + name;
  const pkg = item.packages[platform];
  pkg.assetName = item.id + "-" + platform + ".vfplugin";
  pkg.url = pluginRepo + "/releases/download/" + tag + "/" + pkg.assetName;
  return item;
}

test("keeps versions independent in batches and restricts their download paths", () => {
  const first = batchItem("dev-snippets", "1.2.0");
  const second = batchItem("file-hasher", "2.0.0");
  second.beta = true;
  const next = batchItem("file-hasher", "2.1.0", "plugins-2027.01.02-13");
  const catalog = initialPluginCatalog([release("1.1.0"), first, second], platform);
  expect(catalog.length).toBe(2);
  expect(hasNewerPlugin("1.1.0", catalog[0])).toBe(true);
  expect(catalog[1].beta).toBe(true);
  const updated = mergePluginCatalog(catalog, [next], platform);
  expect(updated[0].version).toBe("1.2.0");
  expect(updated[1].version).toBe("2.1.0");
  const pkg = first.packages[platform];
  const url = pkg.url;
  for (const bad of [url.replace(pluginRepo, appRepo), url.replace(pluginRepo, pluginRepo + "-fork"),
    url.replace("2027.01.02-12", "2027.01.02"), url.replace("dev-snippets", "file-hasher"),
    url.replace("2027.01", "2027.13"), url + "?mirror=1", url + "/extra"]) {
    pkg.url = bad;
    expect(isRegistryEntry(first, platform)).toBe(false);
  }
});

test("compares SemVer including numeric prereleases, ignores build metadata and rejects invalid versions", () => {
  expect(hasNewerPlugin("1.9.0", release("1.10.0"))).toBe(true);
  expect(hasNewerPlugin("1.10.0", release("1.9.0"))).toBe(false);
  expect(hasNewerPlugin("1.0.0", release("1.0.0"))).toBe(false);
  expect(hasNewerPlugin("1.0.0+123", release("1.0.0+456"))).toBe(false);
  expect(hasNewerPlugin("1.0.0-beta.2", release("1.0.0-beta.10"))).toBe(true);
  expect(hasNewerPlugin("1.0.0-beta.10", release("1.0.0"))).toBe(true);
  expect(hasNewerPlugin("1.0.0", release("1.0.1", "2.0"))).toBe(false);
  expect(isCompatiblePlugin(release("1.0.0", "invalid"))).toBe(false);
  expect(isCompatiblePlugin(release("01.0.0"))).toBe(false);
});

test("uses the declared API for native and UI plugins, independent of legacy app version metadata", () => {
  const historical = { ...release("1.0.0"), minAppVersion: "999.0.0" };
  delete historical.extensionApi;
  expect(isCompatiblePlugin(historical)).toBe(true);
  const hybrid: OfficialPluginCatalogItem = {
    ...historical, ui: { runtime: "nsh-extension", entry: "ui.nshpkg", api: "1.0", build: 1 },
  };
  expect(isCompatiblePlugin(hybrid)).toBe(true);
  expect(isCompatiblePlugin({ ...hybrid, runtime: "nsh-extension", ui: undefined })).toBe(false);
  const unsupported = JSON.parse(JSON.stringify(hybrid));
  unsupported.ui.api = "2.0";
  expect(isCompatiblePlugin(unsupported)).toBe(false);
  expect(hasNewerPlugin("0.1.0", unsupported)).toBe(false);
  expect(initialPluginCatalog([{ ...unsupported, packages: {} }], platform).length).toBe(0);
  expect(mergePluginCatalog([], [unsupported], platform).length).toBe(0);
  expect(mergePluginCatalog([], [hybrid], platform).length).toBe(1);
});

test("selects the newest compatible release per plugin and keeps the catalog on stale or invalid data", () => {
  const base = { ...bundled, version: "1.0.0" };
  const older = release("1.1.0");
  const newer = release("1.2.0", "2.0");
  const unsafe = release("1.5.0");
  unsafe.packages[platform].url = "https://example.org/fake.vfplugin";
  const missing = release("1.6.0");
  delete missing.packages[platform].sha256;
  const entries = [newer, older, release("1.0.1"), unsafe, missing, { ...newer, packages: {} }];
  const merged = mergePluginCatalog([base], entries, platform);
  expect(merged[0].version).toBe("1.1.0");
  expect(mergePluginCatalog(merged, [release("1.0.0")], platform)[0].version).toBe("1.1.0");
  expect(mergePluginCatalog([base], [...entries, release("1.2.0")], platform)[0].version).toBe("1.2.0");
  expect(mergePluginCatalog([newer], [newer], platform).length).toBe(0);
});

test("bundled release snapshots use the newest compatible published package and retain original URLs", () => {
  const original = release("1.0.0");
  original.packages[platform].url = `https://github.com/${registryConfig.repository}/releases/download/v0.6.0/${original.packages[platform].assetName}`;
  const independent = release("1.1.0");
  const history = [release("2.0.0", "2.0"), original];
  const before = initialPluginCatalog(history, platform);
  expect(before.length).toBe(1);
  expect(before[0].packages[platform].url).toBe(original.packages[platform].url);
  const after = initialPluginCatalog([...history, independent], platform);
  expect(after.length).toBe(1);
  expect(after[0].packages[platform].url).toBe(independent.packages[platform].url);
  expect(initialPluginCatalog([bundled], platform)[0].id).toBe(bundled.id);
});

test("accepts migrated and historical packages only from the official release paths", () => {
  const item = release("1.0.2");
  const pkg = item.packages[platform];
  const suffix = "/releases/download/plugin-dev-snippets-v1.0.2/" + pkg.assetName;
  expect(PLUGIN_INDEX_URL).toBe("https://raw.githubusercontent.com/shixiaozhong/VeloFiles-Plugins/plugin-registry/plugins-registry.json");
  for (const repo of [appRepo, pluginRepo]) {
    pkg.url = repo + suffix;
    expect(isRegistryEntry(item, platform)).toBe(true);
    pkg.url = repo + suffix.replace("1.0.2", "1.0.1");
    expect(isRegistryEntry(item, platform)).toBe(false);
    pkg.url = repo + "-fork" + suffix;
    expect(isRegistryEntry(item, platform)).toBe(false);
    pkg.url = repo + suffix + "/other";
    expect(isRegistryEntry(item, platform)).toBe(false);
  }
  pkg.url = appRepo + suffix;
  expect(isRegistryEntry(item, platform)).toBe(true);
  const migrated = release("1.0.2");
  expect(mergePluginCatalog([item], [migrated], platform)[0].packages[platform].url).toBe(migrated.packages[platform].url);
  migrated.packages[platform].sha256 = "b".repeat(64);
  expect(mergePluginCatalog([item], [migrated], platform)[0].packages[platform].url).toBe(pkg.url);
  pkg.url = appRepo + "/releases/download/v0-plugins.1/" + pkg.assetName;
  expect(isRegistryEntry(item, platform)).toBe(false);
});

test("rejects unofficial records, flags and release repositories", () => {
  expect(hasOfficialAsset(bundled, platform)).toBe(true);
  expect(isRegistryEntry(bundled, platform)).toBe(false);
  const other = { ...bundled, id: "team.demo" };
  const unverified = { ...bundled, official: false };
  expect(initialPluginCatalog([other, unverified], platform).length).toBe(0);
  const foreign = release("1.0.0");
  foreign.packages[platform].url = foreign.packages[platform].url.replace(pluginRepo, pluginRepo + "-fork");
  expect(hasOfficialAsset(foreign, platform)).toBe(false);
  expect(mergePluginCatalog([other], [foreign, { ...release("1.0.0"), official: false }], platform).length).toBe(0);
});

test("checks installed plugin updates in Settings, throttles re-entry and supports manual refresh", async () => {
  let checks = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: () => ({
        body: { schemaVersion: 1, plugins: [batchItem("dev-snippets", ++checks === 1 ? "90.0.0" : "91.0.0")] },
      }),
    },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": {
        installed: [{
          id: bundled.id, manifestJson: JSON.stringify({ ...bundled, version: "89.0.0", entry: "demo.exe" }),
          installDir: "", publisher: bundled.author, approval: "", verifiedOfficial: true,
        }], legacyOfficialIds: [],
      },
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.waitFor("id:settings-plugin-updates-badge");
  expect(checks).toBe(1);
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:plugins-installed-view");
  await app.waitFor("id:settings-plugin-updates-badge", { state: "gone" });
  await app.press("id:plugins-tab-catalog");
  await app.waitFor("text:Snippets 90.0.0");
  await app.press("id:settings-nav-general");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:plugins-catalog-view");
  await app.press("id:plugins-tab-installed");
  await app.waitFor("text:Update to v90.0.0");
  expect(checks).toBe(1);
  await app.press("id:plugins-refresh-catalog-btn");
  await app.waitFor("text:Update to v91.0.0");
  expect(checks).toBe(2);
  await app.press("id:settings-nav-general");
  expect(app.shows("id:settings-plugin-updates-badge")).toBe(false);
});

test("sends uncached downloads to the native host for checksum verification before review", async () => {
  const item = batchItem("dev-snippets", "93.0.0");
  const other = batchItem("file-hasher", "92.0.0");
  other.name = "Other plugin";
  let otherDownloads = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: { body: { schemaVersion: 1, plugins: [item, other] } },
      [item.packages[platform].url]: { body: "abc" },
      [other.packages[platform].url]: () => { otherDownloads++; return { body: "other" }; },
    },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] },
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("text:Snippets 93.0.0");
  await app.press(`id:official-plugin-install-btn-${item.id}`);
  // The digest of the response body proves that the bytes reached the real Rust installer.
  await app.waitUntil(() => app.texts().some((text) =>
    text.includes("SHA-256 mismatch") && text.includes("ba7816bf8f01cfea414140de5dae2223")));
  expect(app.shows("id:plugin-review-approve")).toBe(false);
  expect(otherDownloads).toBe(0);
});

test("falls back to the app registry on a broken index and keeps the last good list offline", async () => {
  let fallbackChecks = 0;
  const fallback = release("92.0.0");
  fallback.packages[platform].url = `${appRepo}/releases/download/v0.6.0/${fallback.packages[platform].assetName}`;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: () => ({ body: { schemaVersion: 1, plugins: [{ id: "broken" }] } }),
      [`${appRepo}/releases/latest/download/plugins-registry.json`]: () => ({
        body: ++fallbackChecks === 1 ? { schemaVersion: 1, plugins: [fallback] } : {},
      }),
    },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] },
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("text:Snippets 92.0.0");
  await app.press("id:plugins-refresh-catalog-btn");
  await app.waitFor("Couldn’t check for updates. Showing the last available plugin list.");
  await app.waitFor("text:Snippets 92.0.0");
  expect(fallbackChecks).toBe(2);
});

test("discovers a new RPC plugin outside the built-in catalog and offers local installation", async () => {
  const id = "official.word-counter";
  const assetName = id + "-" + platform + ".vfplugin";
  const item: OfficialPluginCatalogItem = {
    ...release("1.0.0"), id, name: "Standalone counter", sandbox: "rpc-v1", permissions: [],
    ui: { runtime: "nsh-extension", entry: "ui.nshpkg", api: "1.0", build: 1 },
    packages: { [platform]: {
      assetName, sha256: "a".repeat(64),
      url: pluginRepo + "/releases/download/plugin-word-counter-v1.0.0/" + assetName,
    } },
  };
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: { [PLUGIN_INDEX_URL]: { body: { schemaVersion: 1, plugins: [item] } } },
    modules: { "plugin-host": {
      "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] },
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-plugins");
  await app.waitFor("id:official-plugin-install-btn-" + id);
  await app.press("id:plugins-install-local-btn");
  await app.waitFor("id:file-picker-cancel");
  await app.press("id:file-picker-cancel");
  await app.waitFor("id:file-picker-cancel", { state: "gone" });
  expect(app.shows("id:plugin-review-approve")).toBe(false);
});
