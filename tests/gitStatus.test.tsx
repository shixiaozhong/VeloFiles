// E2E tests for the optional `official.git-integration` sidecar plugin:
// zero-cost absence before install, one-click install from the official plugin catalog, dedicated Git
// settings sub-page, StatusBar live branch pill, invalid CLI degradation, and clean uninstall.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { PluginHost } from "plugin-host";
import {
  applyGitExecutablePath,
  cleanupGitStatusJobs,
  refreshInstalledPlugins,
} from "../src/store";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

test("keeps Git inactive until installed from the official plugin catalog, then enables live StatusBar branch pill and dedicated Git settings subpage", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `git-plugin-e2e-${Date.now()}`);
  const pluginsDir = FileSystem.createDir(root, "_plugins");
  PluginHost.setPluginsDirOverride(pluginsDir);
  await refreshInstalledPlugins();

  try {
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");

    // 1. Without the Git plugin installed, StatusBar shows no Git pill and Settings has no top-level Git nav item
    expect(app.shows("id:statusbar-git-pill")).toBe(false);

    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    expect(app.shows("id:settings-nav-git")).toBe(false);

    // 2. Open Plugins -> Developer, install official Git Integration
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:plugins-catalog-view");
    await app.press("id:plugins-category-developer");
    await app.waitFor("id:official-plugin-official.git-integration");
    await app.press("id:official-plugin-install-btn-official.git-integration");
    await app.waitFor("id:plugin-review-approve");
    await app.press("id:plugin-review-approve");
    await app.waitFor("id:official-plugin-manage-btn-official.git-integration");

    // 3. Close Settings immediately -> real `velofiles-git-integration.exe` auto-probes and populates StatusBar branch pill live!
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });
    await app.waitFor("id:statusbar-git-pill");

    // 4. Open dedicated Git plugin settings subpage via plugin settings icon and verify detected Git CLI + settings
    await app.press("label:Settings");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-plugins");
    await app.waitFor("id:official-plugin-manage-btn-official.git-integration");
    await app.press("id:official-plugin-manage-btn-official.git-integration");
    await app.waitFor("id:plugin-settings-subpage");
    await app.waitFor("id:settings-git-section");
    await app.waitUntil(() =>
      app.texts().some((txt) => /^Git \d+\./.test(txt)),
    );
    await app.waitFor("Show green checkmark on clean items");
    await app.waitFor("Scan child Git repositories in parent folders");

    // 5. Wait for any transient install toast to clear, then toggle options, adjust scan parameters, and clear cache
    await app.waitUntil(() =>
      !app.texts().some((txt) => txt.includes("Installed plugin")),
    );
    await app.press("id:settings-git-show-clean-switch");
    await app.press("id:settings-git-show-ignored-switch");
    await app.press("id:settings-git-live-watch-switch");
    await app.press("id:settings-git-live-watch-switch");
    await app.press("label:Set Git query timeout to 10 seconds");
    await app.press("label:Use 4 worker threads for child repositories");
    await app.press("id:settings-git-clear-cache-btn");
    await app.waitFor("Cleared");

    // 6. Test graceful degradation with invalid Git executable path, then restore auto-detection
    await app.type("id:settings-git-exe-input", "Z:\\missing_git_bin_99999.exe");
    await app.press("id:settings-git-exe-apply-btn");
    await app.waitFor("Git not detected");

    // Restore auto-detection and disable the Git plugin via its top switch -> hides StatusBar branch pill cleanly
    await app.press("id:settings-git-exe-reset-btn");
    await app.waitUntil(() =>
      app.texts().some((txt) => /^Git \d+\./.test(txt)),
    );
    await app.press("id:plugin-subpage-enable-switch-official.git-integration");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });
    expect(app.shows("id:statusbar-git-pill")).toBe(false);
  } finally {
    await applyGitExecutablePath("");
    cleanupGitStatusJobs();
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    FileSystem.deleteEntries([root]);
  }
});
