// E2E tests for the dedicated Git settings section, TortoiseGit badge controls, and StatusBar Git branch pill.
import { expect, open, test } from "nsh/test";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

test("opens dedicated Git settings section, shows StatusBar branch pill, adjusts parameters, and clears cache", async () => {
  // Plain-value stand-ins return synchronously for sync Rust module methods.
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      git: {
        "Git.isAvailable": true,
        "Git.probeEnvironment": {
          available: true,
          version: "2.47.1.windows.1",
          executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
          error: null,
        },
        "Git.probeEnvironmentAsync": {
          available: true,
          version: "2.47.1.windows.1",
          executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
          error: null,
        },
        "Git.setExecutablePath": {
          available: true,
          version: "2.47.1.windows.1",
          executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
          error: null,
        },
        "Git.setExecutablePathAsync": {
          available: true,
          version: "2.47.1.windows.1",
          executablePath: "C:\\Program Files\\Git\\cmd\\git.exe",
          error: null,
        },
        "Git.startDirQuery": 1,
        "Git.pollJob": {
          jobId: 1,
          done: true,
          repoSummary: {
            repoRoot: "C:\\VeloFiles",
            branch: "main",
            detached: false,
            ahead: 1,
            behind: 0,
            modifiedCount: 2,
            stagedCount: 0,
            untrackedCount: 1,
            conflictCount: 0,
            isClean: false,
          },
          updates: [],
        },
        "Git.releaseJob": null,
        "Git.cancelAllJobs": null,
        "Git.invalidatePath": null,
        "Git.clearCache": null,
        "Git.setWatchedRepos": null,
        "Git.stopAllWatchers": null,
        "Git.unwatchUnder": null,
        "Git.takeDirtyRepos": [],
      },
    },
  });

  await app.waitFor("App.tsx");
  // Status bar shows the Git branch pill
  await app.waitFor("id:statusbar-git-pill");
  await app.waitFor("main");

  // Open Settings -> Git dedicated section
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-git");
  await app.waitFor("id:settings-git-section");
  await app.waitFor("Git 2.47.1.windows.1");
  await app.waitFor("Show green checkmark on clean items");
  await app.waitFor("Scan child Git repositories in parent folders");

  // Toggle options and adjust scan parameters
  await app.press("id:settings-git-show-clean-switch");
  await app.press("id:settings-git-show-ignored-switch");
  await app.press("id:settings-git-live-watch-switch");
  await app.press("id:settings-git-live-watch-switch");
  await app.press("label:Set Git query timeout to 10 seconds");
  await app.press("label:Use 4 worker threads for child repositories");

  // Clear cache button gives confirmation feedback
  await app.press("id:settings-git-clear-cache-btn");
  await app.waitFor("Cleared");

  // Turning off Git status hides the status bar branch pill cleanly
  await app.press("id:settings-git-enabled-switch");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  expect(app.shows("id:statusbar-git-pill")).toBe(false);
});

test("gracefully degrades when Git CLI is unavailable", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      git: {
        "Git.isAvailable": false,
        "Git.probeEnvironment": {
          available: false,
          version: "",
          executablePath: "",
          error: "Failed to spawn git",
        },
        "Git.probeEnvironmentAsync": {
          available: false,
          version: "",
          executablePath: "",
          error: "Failed to spawn git",
        },
        "Git.setExecutablePath": {
          available: false,
          version: "",
          executablePath: "",
          error: "Failed to spawn git",
        },
        "Git.setExecutablePathAsync": {
          available: false,
          version: "",
          executablePath: "",
          error: "Failed to spawn git",
        },
        "Git.startDirQuery": 1,
        "Git.pollJob": { jobId: 1, done: true, repoSummary: null, updates: [] },
        "Git.releaseJob": null,
        "Git.cancelAllJobs": null,
        "Git.invalidatePath": null,
        "Git.clearCache": null,
        "Git.setWatchedRepos": null,
        "Git.stopAllWatchers": null,
        "Git.unwatchUnder": null,
        "Git.takeDirtyRepos": [],
      },
    },
  });

  await app.waitFor("App.tsx");
  expect(app.shows("id:statusbar-git-pill")).toBe(false);

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-git");
  await app.waitFor("Git not detected");
});

test("scans live workspace repository via real ext/git native module", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  // Real ext/git module detects this workspace repo and populates the StatusBar branch pill
  await app.waitFor("id:statusbar-git-pill");
});
