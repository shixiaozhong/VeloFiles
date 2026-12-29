import { resources, satisfied, resolveProvider } from "../src/store/plugins/extensions/platform";
import { t as gitText } from "../plugins/git-integration/ui/i18n";
import { t as organizerText } from "../plugins/smart-organize/ui/i18n";
import { setLocale } from "nsh/i18n";
import { expect, open, test } from "nsh/test";
import manifest from "../plugins/image-tools/plugin.json";
import { DESKTOP } from "./testHelpers";
import { parseManifestJson } from "../src/store/plugins/registry";

test("only declared extension runtimes and positive builds enter the UI registry", () => {
  const pure = { ...manifest, runtime: "nsh-extension", entry: "ui.nshpkg", permissions: [], contributes: {} };
  expect(parseManifestJson(JSON.stringify(pure))?.runtime).toBe("nsh-extension");
  for (const ui of [undefined, null, { ...pure.ui, api: "2.0" }, { ...pure.ui, api: "3.0" }, { ...pure.ui, build: 0 }]) {
    expect(parseManifestJson(JSON.stringify({ ...pure, ui }))).toBeNull();
  }
  expect(parseManifestJson(JSON.stringify({ ...manifest, ui: undefined }))?.runtime).toBe("sidecar");
});

for (const colorScheme of ["light", "dark"] as const) {
  test("extension settings, disable, update and cleanup in " + colorScheme, async () => {
    const record = {
      id: manifest.id, installDir: "", approval: "fixture", publisher: "VeloFiles", verifiedOfficial: true,
      manifestJson: JSON.stringify({ ...manifest, ui: { ...manifest.ui, build: 7 } }),
    };
    const app = await open("./fixtures/extensions.tsx", {
      ...DESKTOP, colorScheme,
      modules: { "plugin-host": {
        "PluginHost.scanPluginInventory": { installed: [record], legacyOfficialIds: [] },
      } },
    });
    const panel = "id:image-tools-extension-settings";
    await app.waitFor(panel);
    await app.press("id:image-option-jpegQuality-92");
    await app.press("Disable");
    await app.waitFor(panel, { state: "gone" });
    await app.press("Enable");
    await app.waitFor(panel);
    expect(app.accessibility("id:image-option-jpegQuality-92")?.selected).toBe(true);
    await app.press("Update");
    await app.waitFor("Slots ready");
    expect(app.shows(panel)).toBe(false);
    expect(app.texts()).toContain("Extension status");
    await app.waitFor("Injected");
    await app.waitFor("Lifecycle 1/0");
    await app.press("Signal");
    await app.waitFor("Count 1");
    await app.press("Toolbar demo");
    await app.waitFor("Stored 1 events 1");
    await app.press("Disable");
    await app.waitFor("Slots ready", { state: "gone" });
    await app.waitFor("Lifecycle 1/1");
    await app.press("Signal");
    await app.press("Check stale");
    await app.waitFor("Blocked events 1");
    expect(app.shows("Count 1")).toBe(false);
    expect(app.shows("Injected")).toBe(false);
    await app.press("Enable");
    await app.waitFor("Slots ready");
    await app.waitFor("Lifecycle 2/1");
    await app.press("Remove");
    await app.waitFor("Lifecycle 2/2");
    await app.waitFor("Extension status", { state: "gone" });
    expect(app.shows("Toolbar demo")).toBe(false);
  });
}

test("plugin catalogs resolve local and shared translations after language changes", () => {
  setLocale("zh-CN");
  expect(gitText("settings.git.notDetected")).toBe("未检测到 Git");
  expect(organizerText("settings.smart.secondsOption", { secs: 5 })).toBe("5 秒");
  setLocale("en");
  expect(gitText("settings.git.notDetected")).toBe("Git not detected");
  expect(organizerText("smartCollections.fields.name")).toBe("Name");
});

test("required services are ordered, versioned and cannot form a self-sustaining cycle", () => {
  const a = resources("a", 1);
  const b = resources("b", 2);
  const c = resources("c", 3);
  a.provides.push({ name: "one", version: "1.2.0", implementation: {} });
  b.requires.push({ name: "one", range: "^1.1.0" });
  b.provides.push({ name: "two", version: "0.1.3", implementation: {} });
  c.requires.push({ name: "two", range: "^0.1.0" });
  expect(satisfied([c, b, a]).map((o) => o.id).join("")).toBe("abc");
  expect(resolveProvider([b], "two", "^0.2.0")).toBeUndefined();
  expect(satisfied([b, c]).length).toBe(0);
  a.requires.push({ name: "two", range: "0.1.3" });
  expect(satisfied([a, b, c]).length).toBe(0);
});
