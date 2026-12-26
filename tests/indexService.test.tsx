import { expect, open, test } from "nsh/test";
import type { IndexStatus } from "quick-search";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

const connected: IndexStatus = {
  mode: "service", state: "ready", serviceInstalled: true, serviceConnected: true,
  serviceUpdateAvailable: true, indexedFiles: 412, indexedApps: 3, indexedVolumes: ["C:"],
  usnWatching: true, scanMs: 15, isElevated: false,
};

test("service update awaits the helper, reports rollback and lets the user retry", async () => {
  let snap = connected;
  let probes = 0;
  let attempts = 0;
  let rejectSetup: (err: Error) => void = () => {};
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.status": () => { throw new Error("Unexpected synchronous probe"); },
        "QuickSearch.statusAsync": () => { probes++; return Promise.resolve(snap); },
        "QuickSearch.installService": () => {
          attempts++;
          if (attempts === 1) {
            return new Promise<void>((_, reject) => { rejectSetup = reject; });
          }
          snap = { ...connected, state: "indexing", serviceUpdateAvailable: false };
          return Promise.resolve();
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("id:settings-update-service-btn");
  expect(probes > 0).toBe(true);
  await app.press("id:settings-update-service-btn");
  expect(attempts).toBe(1);
  expect(app.accessibility("id:settings-update-service-btn")?.disabled).toBe(true);
  rejectSetup(new Error("Index service update failed. The previous version was restored. (exit 18)"));
  await app.waitFor("Index service update failed. The previous version was restored.");
  await app.waitUntil(() => app.accessibility("id:settings-update-service-btn")?.disabled === false);
  await app.press("id:settings-update-service-btn");
  await app.waitFor("id:settings-update-service-btn", { state: "gone" });
  expect(attempts).toBe(2);
  await app.waitFor("Background index service updated and running.");
  snap = { ...snap, state: "ready" };
  await app.waitFor("Service Active");
});

test("install and uninstall refresh asynchronously and restore the local index", async () => {
  const local = {
    ...connected, mode: "fallback", serviceInstalled: false, serviceConnected: false,
    serviceUpdateAvailable: false, usnWatching: false,
  };
  let snap = local;
  let starts = 0;
  let probes = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => { probes++; return snap; },
        "QuickSearch.startIndex": () => { starts++; return local; },
        "QuickSearch.installService": () => {
          snap = { ...connected, serviceUpdateAvailable: false };
        },
        "QuickSearch.uninstallService": () => { snap = local; },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("label:Install background NTFS index service");
  expect(probes > 0).toBe(true);
  await app.press("label:Install background NTFS index service");
  await app.waitFor("Service Active");
  expect(starts).toBe(0);
  await app.press("label:Uninstall background NTFS index service");
  await app.waitFor("label:Install background NTFS index service");
  expect(starts).toBe(1);
});

test("disabling search discards an old status request without restarting indexing", async () => {
  let starts = 0;
  let resolveProbe: (status: IndexStatus) => void = () => {};
  const pending = new Promise<IndexStatus>((resolve) => { resolveProbe = resolve; });
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => pending,
        "QuickSearch.startIndex": () => { starts++; return connected; },
        "QuickSearch.stopIndex": null,
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.press("label:Enable Quick Launcher and Search");
  await app.waitFor("label:Install background NTFS index service", { state: "gone" });
  resolveProbe({ ...connected, state: "idle", mode: "idle" });
  await app.wait(50);
  expect(starts).toBe(0);
});
