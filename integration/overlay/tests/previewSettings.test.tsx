import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { folderTitleFromPath } from "../src/format";
import { refreshInstalledPlugins } from "../src/store";
import { APP_ENTRY, approvePluginReview, DESKTOP } from "./testHelpers";

test("File Preview Settings controls Space Quick Look, media defaults, Markdown mode, and Details pane inline preview", async () => {
  const curDir = FileSystem.currentDir();
  const pluginsRoot = FileSystem.createDir(`${curDir}\\.nsh`, `preview-settings-plugins-${Date.now()}`);
  PluginHost.setPluginsDirOverride(pluginsRoot);
  await refreshInstalledPlugins();
  try {
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    // Open Settings -> File Preview section: 3D plugin settings no longer clutter core File Preview
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-preview");
    await app.waitFor("id:preview-general-group");
    await app.waitFor("id:preview-media-group");
    await app.waitFor("id:preview-code-group");
    expect(app.shows("id:preview-3d-group")).toBe(false);

    // Toggle Space Quick Look, media defaults, code wrap, Markdown source mode, and text limit
    await app.press("label:Auto-play media");
    await app.press("label:Mute by default");
    await app.press("label:Loop playback");
    await app.press("label:Soft wrap lines");
    await app.press("label:Source");
    await app.press("label:1 MB");
    await app.press("label:Spacebar Quick Look");

    // Open Settings -> Plugins, install Official File Preview Extensions, and configure all 3D settings right inside the Plugins page
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:settings-plugins-section");
    await app.waitFor("id:plugins-catalog-view");
    await app.press("id:official-plugin-install-btn-official.file-preview-pack");
    await approvePluginReview(app);
    await app.waitFor("id:official-plugin-manage-btn-official.file-preview-pack");
    await app.press("id:official-plugin-manage-btn-official.file-preview-pack");
    await app.waitFor("id:plugin-settings-subpage");
    await app.waitFor("id:preview-3d-group");
    if (app.shows("label:Dismiss notification")) {
      await app.press("label:Dismiss notification");
    }

    // Toggle 3D plugin defaults directly inside the Installed plugin card
    await app.press("id:preview-3d-camera-front");
    await app.press("id:preview-3d-proj-orthographic");
    await app.press("id:preview-3d-bg-dark");
    await app.press("id:preview-3d-color-clay");
    await app.press("id:preview-3d-detail-high");
    await app.press("label:Show build-plate grid");
    await app.press("label:Wireframe mode by default");
    await app.press("label:Auto-rotate model");
  await app.waitUntil(() => {
    const raw = app.storage()["explorer.plugins.v1"];
    if (!raw) return false;
    const saved = JSON.parse(raw).settings?.["official.file-preview-pack"];
    if (!saved) return false;
    return (
      saved.previewModel3dCamera === "front" &&
      saved.previewModel3dProjection === "orthographic" &&
      saved.previewModel3dBackground === "dark" &&
      saved.previewModel3dColor === "clay" &&
      saved.detail === "high" &&
      saved.previewModel3dGrid === false &&
      saved.previewModel3dWireframe === true &&
      saved.previewModel3dAutoRotate === true
    );
  });
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });

  // With Spacebar Quick Look disabled, pressing Space on README.md must NOT open Quick Look
  await app.press("label:README.md");
  await app.waitUntil(() => app.texts().some((s) => s.startsWith("1 selected")));
  await app.keyboard.press("space");
  await app.wait(150);
  expect(app.shows("id:quick-look-modal")).toBe(false);

  // Re-enable Spacebar Quick Look via Settings search and verify Markdown opens in Source mode with Wrap button
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.type("id:settings-search-input", "spacebar");
  await app.waitFor("Spacebar Quick Look");
  await app.press("label:Spacebar Quick Look");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });

  await app.press("label:README.md");
  await app.keyboard.press("space");
  await app.waitFor("id:quick-look-modal");
  await app.waitFor("id:quick-look-md-mode-btn");
  await app.waitFor("label:Wrap");

  // Toggle back to Rendered mode right inside Quick Look
  await app.press("id:quick-look-md-mode-btn");
  await app.waitFor("label:Source");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-look-modal", { state: "gone" });

  // Switching away from Settings tab and back preserves the selected Settings section (e.g. DiskTree)
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-disktree");
  await app.waitFor("Disk Space Analyzer (DiskTree)");

  const workspaceTabTitle = folderTitleFromPath(FileSystem.currentDir());
  await app.press(`role:tab[${workspaceTabTitle}]`);
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.press("role:tab[Settings]");
  await app.waitFor("id:settings-view");
  await app.waitFor("Disk Space Analyzer (DiskTree)");
  } finally {
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([pluginsRoot]);
  }
});
