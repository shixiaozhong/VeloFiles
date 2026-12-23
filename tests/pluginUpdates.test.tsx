import { expect, open, test } from "nsh/test";
import { PluginHost } from "plugin-host";
import { APP_ENTRY, DESKTOP } from "./testHelpers";
import type { OfficialPluginCatalogItem } from "../src/store/plugins/types";
import { hasNewerPlugin, initialPluginCatalog, isCompatiblePlugin, mergePluginCatalog, PLUGIN_INDEX_URL, pluginRepo } from "../src/store/plugins/updates";

const platform = PluginHost.platformArchKey();
const bundled = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[])
  .find((item) => item.id === "official.dev-snippets")!;
function release(version: string, minAppVersion = "0.5.0"): OfficialPluginCatalogItem {
  const assetName = bundled.packages[platform].assetName;
  return {
    ...bundled, version, minAppVersion, name: "Snippets " + version, beta: false,
    packages: { [platform]: {
      assetName, sha256: "a".repeat(64), size: 1024,
      url: `${pluginRepo}/releases/download/plugin-dev-snippets-v${version}/${assetName}`,
    } },
  };
}

test("compares SemVer including numeric prereleases, ignores build metadata and rejects invalid versions", () => {
  expect(hasNewerPlugin("1.9.0", release("1.10.0"))).toBe(true);
  expect(hasNewerPlugin("1.10.0", release("1.9.0"))).toBe(false);
  expect(hasNewerPlugin("1.0.0", release("1.0.0"))).toBe(false);
  expect(hasNewerPlugin("1.0.0+123", release("1.0.0+456"))).toBe(false);
  expect(hasNewerPlugin("1.0.0-beta.2", release("1.0.0-beta.10"))).toBe(true);
  expect(hasNewerPlugin("1.0.0-beta.10", release("1.0.0"))).toBe(true);
  expect(hasNewerPlugin("1.0.0", release("1.0.1", "999.0.0"))).toBe(false);
  expect(isCompatiblePlugin(release("1.0.0", "invalid"))).toBe(false);
  expect(isCompatiblePlugin(release("01.0.0"))).toBe(false);
});

test("selects the newest compatible release per plugin and keeps the catalog on stale or invalid data", () => {
  const base = { ...bundled, version: "1.0.0" };
  const older = release("1.1.0");
  const newer = release("1.2.0", "0.6.0");
  const unsafe = release("1.5.0");
  unsafe.packages[platform].url = "https://example.org/fake.vfplugin";
  const missing = release("1.6.0");
  delete missing.packages[platform].sha256;
  const entries = [newer, older, release("1.0.1"), unsafe, missing, { ...newer, packages: {} }];
  const merged = mergePluginCatalog([base], entries, platform, "0.5.0");
  expect(merged[0].version).toBe("1.1.0");
  expect(mergePluginCatalog(merged, [release("1.0.0")], platform, "0.5.0")[0].version).toBe("1.1.0");
  expect(mergePluginCatalog([base], entries, platform, "0.6.0")[0].version).toBe("1.2.0");
  expect(mergePluginCatalog([], entries, platform, "0.4.0").length).toBe(0);
});

test("bundled release snapshots use the newest compatible published package and retain original URLs", () => {
  const original = release("1.0.0");
  original.packages[platform].url = `${pluginRepo}/releases/download/v0.6.0/${original.packages[platform].assetName}`;
  const independent = release("1.1.0", "0.7.0");
  const history = [independent, original, release("2.0.0", "1.0.0")];
  const before = initialPluginCatalog(history, platform, "0.6.1");
  expect(before.length).toBe(1);
  expect(before[0].packages[platform].url).toBe(original.packages[platform].url);
  const after = initialPluginCatalog(history, platform, "0.7.0");
  expect(after.length).toBe(1);
  expect(after[0].packages[platform].url).toBe(independent.packages[platform].url);
  expect(initialPluginCatalog([bundled], platform)[0].id).toBe(bundled.id);
});

test("checks the standalone index on entering Plugins, throttles re-entry and supports manual refresh", async () => {
  let checks = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: () => ({
        body: { schemaVersion: 1, plugins: [release(++checks === 1 ? "90.0.0" : "91.0.0")] },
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
  expect(checks).toBe(0);
  await app.press("id:settings-nav-plugins");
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
});

test("sends uncached downloads to the native host for checksum verification before review", async () => {
  const item = release("93.0.0");
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: { body: { schemaVersion: 1, plugins: [item] } },
      [item.packages[platform].url]: { body: "abc" },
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
});

test("falls back to the app registry on a broken index and keeps the last good list offline", async () => {
  let fallbackChecks = 0;
  const fallback = release("92.0.0");
  fallback.packages[platform].url = `${pluginRepo}/releases/download/v0.5.0/${fallback.packages[platform].assetName}`;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github" }) },
    network: {
      [PLUGIN_INDEX_URL]: () => ({ body: { schemaVersion: 1, plugins: [{ id: "broken" }] } }),
      [`${pluginRepo}/releases/latest/download/plugins-registry.json`]: () => ({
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
