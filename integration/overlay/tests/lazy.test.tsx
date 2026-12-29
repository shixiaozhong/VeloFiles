import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { DESKTOP, deletePluginFixture } from "./testHelpers";

test("disabled UI stays unloaded through startup, toggles, stale enables and restart", async () => {
  const id = "official.batch-number";
  const key = "explorer.plugins.v1";
  const saved = JSON.stringify({ disabledIds: [id], settings: { [id]: { startIndex: 7 } } });
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "lazy-" + Date.now());
  PluginHost.setPluginsDirOverride(root);
  try {
    const file = PluginHost.findLocalPluginAsset(id + "-" + PluginHost.platformArchKey() + ".vfplugin")!;
    const preview = await PluginHost.installPluginArchive(file, null, null);
    await PluginHost.installPluginArchive(file, null, preview.approval);
    const app = await open("./fixtures/lazy.tsx", { ...DESKTOP, storage: { [key]: saved } });
    await app.waitFor("0/0/0/0/false/0");
    await app.press("Update");
    await app.waitFor("updated while disabled");
    await app.press("Enable");
    await app.waitFor("1/0/0/1/true/1");
    await app.press("Disable");
    await app.waitFor("1/1/1/1/false/0");
    await app.press("Enable");
    await app.waitFor("2/1/1/2/true/1");
    await app.press("Disable");
    await app.waitFor("2/2/2/2/false/0");
    await app.press("Rapid");
    await app.wait(250);
    expect(app.texts()).toContain("2/2/2/2/false/0");
    const prefs = app.storage()[key];
    expect(JSON.parse(prefs).disabledIds).toEqual([id]);
    expect(JSON.parse(prefs).settings[id].startIndex).toBe(7);
    const restarted = await open("./fixtures/lazy.tsx", { ...DESKTOP, storage: { [key]: prefs } });
    await restarted.waitFor("0/0/0/0/false/0");
    expect((await PluginHost.scanPlugins()).length).toBe(1);
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await deletePluginFixture(root);
  }
});
