import { expect, open, test } from "nsh/test";
import { PluginHost } from "plugin-host";
import { PLUGIN_INDEX_URL, pluginRepo } from "../src/store/plugins/updates";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

const platform = PluginHost.platformArchKey();
const badge = "id:settings-plugin-updates-badge";
const nav = "id:settings-nav-plugins";
const prefs = "explorer.plugins.v1";

function release(name: string, version: string, extensionApi = "1.0") {
  const id = "official." + name;
  const assetName = id + "-" + platform + ".vfplugin";
  return {
    id, name, version, extensionApi, author: "Demo", description: "Test plugin", official: true,
    runtime: "sidecar", sandbox: "metadata-v1", category: "files", permissions: [], extensions: [],
    packages: { [platform]: {
      assetName, sha256: "a".repeat(64),
      url: pluginRepo + "/releases/download/plugin-" + name + "-v" + version + "/" + assetName,
    } },
  };
}

async function settings(options: {
  installed: string[];
  catalog: () => ReturnType<typeof release>[];
  saved?: string;
}) {
  const installed = options.installed.map((name) => {
    const item = release(name, "1.0.0");
    return {
      id: item.id, verifiedOfficial: true, publisher: item.author, installDir: "", approval: "test",
      manifestJson: JSON.stringify({ ...item, entry: "demo.exe" }),
    };
  });
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: {
      "explorer.prefs.v1": JSON.stringify({ updateRouteMode: "github", language: "en" }),
      [prefs]: options.saved ?? "{}",
    },
    network: {
      [PLUGIN_INDEX_URL]: () => ({ body: { schemaVersion: 1, plugins: options.catalog() } }),
    },
    modules: { "plugin-host": {
      "PluginHost.bundledCatalog": "[]",
      "PluginHost.scanPluginInventory": { installed, legacyOfficialIds: [] },
      "PluginHost.setPluginDisabled": () => {},
    } },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  return app;
}

test("plugin updates badge counts only newer installed releases and clears on viewing, not searching", async () => {
  const app = await settings({
    installed: ["one", "two", "current", "incompatible"],
    catalog: () => [
      release("one", "1.1.0"), release("one", "1.2.0"), release("two", "1.3.0"),
      release("current", "1.0.0"), release("incompatible", "2.0.0", "2.0"), release("other", "1.1.0"),
    ],
  });
  await app.waitFor(badge);
  expect(app.accessibility(nav)?.label).toBe("Plugins settings, unseen updates: 2");
  await app.type("id:settings-search-input", "plugins");
  await app.waitFor("id:plugins-catalog-view");
  expect(app.shows(badge)).toBe(true);
  await app.press(nav);
  await app.waitFor("id:plugins-installed-view");
  await app.waitFor(badge, { state: "gone" });
  await app.waitFor("text:Update to v1.2.0");
  await app.press("id:settings-nav-general");
  expect(app.shows(badge)).toBe(false);
  await app.waitUntil(() => JSON.parse(app.storage()[prefs]).seenUpdates?.["official.one"] === "1.2.0");
  expect(JSON.parse(app.storage()[prefs]).seenUpdates["official.two"]).toBe("1.3.0");

  const reopened = await settings({
    installed: ["one", "two"],
    saved: app.storage()[prefs],
    catalog: () => [release("one", "1.2.0"), release("two", "1.3.0")],
  });
  expect(reopened.shows(badge)).toBe(false);
  await reopened.press(nav);
  await reopened.waitFor("id:plugins-catalog-view");
  await reopened.press("id:plugins-tab-installed");
  await reopened.waitFor("text:Update to v1.2.0");
});

test("seen plugin versions survive restart and manual refresh can acknowledge a later release", async () => {
  let checks = 0;
  const app = await settings({
    installed: ["one", "two", "three"],
    saved: JSON.stringify({ seenUpdates: { "official.one": "2.0.0", "official.two": "2.1.0", "official.three": "1.9.0" } }),
    catalog: () => [
      release("one", "2.0.0"), release("two", "2.0.0"), release("three", ++checks === 1 ? "2.0.0" : "2.1.0"),
    ],
  });
  await app.waitFor(badge);
  expect(app.accessibility(nav)?.label).toBe("Plugins settings, unseen updates: 1");
  await app.press(nav);
  await app.waitFor("id:plugins-installed-view");
  await app.press("id:plugins-refresh-catalog-btn");
  await app.waitUntil(() => JSON.parse(app.storage()[prefs]).seenUpdates["official.three"] === "2.1.0");
  await app.press("id:settings-nav-general");
  expect(app.shows(badge)).toBe(false);
  expect(JSON.parse(app.storage()[prefs]).seenUpdates["official.two"]).toBe("2.1.0");
  expect(checks).toBe(2);
});

test("Settings skips the plugin update request without installed plugins", async () => {
  let checks = 0;
  const app = await settings({ installed: [], catalog: () => [release("one", "1.0." + ++checks)] });
  expect(checks).toBe(0);
  await app.press(nav);
  await app.waitFor("id:official-plugin-install-btn-official.one");
  expect(checks).toBe(1);
  expect(app.shows(badge)).toBe(false);
});
