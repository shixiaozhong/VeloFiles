import { expect, open, test } from "nsh/test";
import type { IndexStatus } from "quick-search";
import { FileSystem } from "explorer-fs";
import { APP_ENTRY, DESKTOP, enterFolder } from "./testHelpers";

const connected: IndexStatus = {
  mode: "service", state: "ready", serviceInstalled: true, serviceConnected: true,
  serviceUpdateAvailable: true, indexedFiles: 412, indexedApps: 3, indexedVolumes: ["C:"],
  usnWatching: true, scanMs: 15, isElevated: false,
};

test("folder sizes use an active index and recover after a journal reset or old service", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "sizes-index-" + Date.now());
  const dir = FileSystem.createDir(root, "indexed-child");
  const file = FileSystem.createDir(dir, "deep") + "\\example.txt";
  let cursor = "first";
  let reads = 0;
  try {
    FileSystem.writeTextFile(file, "1234567");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
          "QuickSearch.folderSizeChanges": (_root: string, from: string) => {
            reads++;
            return { cursor, reset: from !== cursor, keys: [], subtrees: [] };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:indexed-child");
    expect(reads).toBe(0);
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.type("id:settings-search-input", "folder size");
    await app.press("label:Show folder sizes");
    await enterFolder(app, root);
    await app.waitFor("7 B");
    await app.waitUntil(() => reads >= 2);
    // A write in a grandchild need not touch the listed directory's mtime.
    FileSystem.writeTextFile(file, "1234567890123");
    cursor = "rebuilt";
    await app.waitFor("13 B", { timeout: 8000 });
    FileSystem.writeTextFile(file, "1234567890123456789");
    cursor = "";
    await app.waitFor("19 B", { timeout: 8000 });
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("folder size index reports live drive states separately from its Files switch", async () => {
  let snap: IndexStatus = {
    ...connected, serviceUpdateAvailable: false, indexedVolumes: ["C:\\", "F:\\"],
    folderSizeIndex: { ready: ["C:\\"], building: ["F:\\"], pending: [], scan: [] },
  };
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => snap,
        "QuickSearch.indexCacheBytes": () => 0,
        "QuickSearch.configureIndex": () => {},
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("Index status");
  await app.waitFor("Folder size index");
  await app.waitFor("Off");
  await app.waitFor("Service Active");
  expect(app.shows("id:index-advanced")).toBe(false);
  expect(app.shows("id:index-service-action")).toBe(false);
  expect(app.shows("label:Show folder sizes")).toBe(false);
  await app.press("id:settings-nav-files");
  await app.waitFor("Automatically calculate and show folder sizes in the file list.");
  await app.press("label:Show folder sizes");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("Ready (C:)");
  await app.waitFor("Preparing (F:)");

  const healthy = snap;
  const refresh = async (next: IndexStatus, expected: string) => {
    await app.press("id:settings-nav-files");
    snap = next;
    await app.press("id:settings-nav-launcher");
    await app.waitFor(expected);
  };
  await refresh({ ...healthy, indexedVolumes: ["C:\\"], resyncingVolumes: ["F:\\"] }, "Resyncing (F:)");
  expect(app.shows("Service Active")).toBe(false);
  expect(app.shows("id:index-service-action")).toBe(false);
  await refresh({ ...healthy, indexedVolumes: [], resyncingVolumes: ["C:\\", "F:\\"] },
    "Search results will appear as each drive finishes syncing.");
  await refresh(healthy, "Service Active");
  await refresh({
    ...snap, folderSizeIndex: { ready: [], building: [], pending: ["F:\\"], scan: ["C:\\"] },
  }, "On demand (F:)");
  await app.waitFor("Using folder scans (C:)");
  await refresh(connected, "Enabled, details unavailable from this service");
  await app.waitFor("Update available");
  expect(app.shows("Service Active")).toBe(false);
  await app.waitFor("label:Update service");
  await refresh({
    ...connected, serviceConnected: false, serviceUpdateAvailable: false, mode: "fallback", usnWatching: false,
  }, "Using folder scans");
  await app.waitFor("Disconnected");
  await app.waitFor("label:Repair service");
  await refresh({ ...connected, state: "error", serviceUpdateAvailable: false }, "Service error");
  await app.waitFor("Index results are unavailable. Try again shortly.");
  await refresh({ ...snap, serviceConnected: false, mode: "fallback" }, "Index error");
});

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
        "QuickSearch.indexCacheBytes": () => 0,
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
  await app.waitFor("label:Update service");
  expect(probes > 0).toBe(true);
  await app.press("id:index-service-action");
  expect(attempts).toBe(1);
  await app.waitFor("Updating…");
  expect(app.shows("Update available")).toBe(false);
  expect(app.accessibility("id:index-service-action")?.disabled).toBe(true);
  rejectSetup(new Error("Index service update failed. The previous version was restored. (exit 18)"));
  await app.waitFor("Index service update failed. The previous version was restored.");
  await app.waitUntil(() => app.accessibility("id:index-service-action")?.disabled === false);
  await app.press("id:index-service-action");
  await app.waitUntil(() => attempts === 2);
  expect(attempts).toBe(2);
  await app.waitFor("Background index service updated and running.");
  await app.waitFor("id:index-service-action", { state: "gone" });
  await app.waitFor("Indexing");
  snap = { ...snap, state: "ready" };
  await app.waitFor("Service Active");
});

test("a successful helper exit cannot mask an incompatible service or a failed probe", async () => {
  let attempts = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => {
          if (attempts === 2) throw new Error("Pipe timed out");
          if (attempts >= 3) return { ...connected, serviceUpdateAvailable: false };
          return { ...connected, mode: "fallback", serviceConnected: false, usnWatching: false };
        },
        "QuickSearch.indexCacheBytes": () => {
          if (attempts < 3) throw new Error("Unknown request: inspect");
          return 321;
        },
        "QuickSearch.installService": () => { attempts++; },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  const cacheError = "Could not access the index cache. Check the service or retry.";
  const success = "Background index service updated and running.";
  await app.waitFor(cacheError);
  expect(app.accessibility("id:index-clear")?.disabled).toBe(true);
  await app.press("label:Update service");
  await app.waitFor("The index service is still incompatible. Check the service file in the app package.");
  expect(app.shows(success)).toBe(false);
  expect(app.shows("Updating…")).toBe(false);
  await app.waitUntil(() => app.accessibility("id:index-service-action")?.disabled === false);
  await app.press("label:Update service");
  await app.waitFor("Could not confirm the index service connection. Check its status again shortly.");
  expect(app.shows(success)).toBe(false);
  await app.waitUntil(() => app.accessibility("id:index-service-action")?.disabled === false);
  await app.press("label:Update service");
  await app.waitFor(success);
  await app.waitFor("Index cache · 321 B");
  expect(app.shows(cacheError)).toBe(false);
  expect(app.shows("id:index-service-action")).toBe(false);
  expect(attempts).toBe(3);
});

test("portable launch does not elevate, installation is explicit and cache clearing requires confirmation", async () => {
  const local = {
    ...connected, mode: "fallback", serviceInstalled: false, serviceConnected: false,
    serviceUpdateAvailable: false, usnWatching: false,
  };
  let snap = local;
  let repairs = 0;
  let cleared = 0;
  let starts = 0;
  let probes = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => { probes++; return snap; },
        "QuickSearch.startIndex": () => { starts++; return local; },
        "QuickSearch.indexCacheBytes": (clear: boolean) => {
          if (clear) cleared++;
          return clear ? 0 : 123;
        },
        "QuickSearch.installService": () => {
          repairs++;
          if (repairs === 1) throw new Error("Index service operation cancelled.");
          snap = { ...connected, serviceUpdateAvailable: false };
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  expect(repairs).toBe(0);
  expect(app.shows("label:Install background NTFS index service")).toBe(false);
  await app.waitFor("Index cache · 123 B");
  await app.waitFor("Not installed");
  await app.waitFor("label:Install service");
  await app.press("id:index-clear");
  await app.waitFor("id:index-confirm");
  expect(cleared).toBe(0);
  await app.press("id:index-confirm");
  await app.waitFor("Index cache · 0 B");
  expect(cleared).toBe(1);
  await app.press("id:index-service-action");
  await app.waitFor("Index service operation cancelled.");
  await app.waitFor("label:Install service");
  await app.press("id:index-service-action");
  await app.waitFor("Service Active");
  expect(probes > 0).toBe(true);
  expect(repairs).toBe(2);
  expect(app.shows("id:index-service-action")).toBe(false);
  expect(starts).toBe(0);
});

test("offline service offers repair and hides it once the service responds during warm-up", async () => {
  let snap: IndexStatus = {
    ...connected, serviceConnected: false, serviceUpdateAvailable: false, mode: "fallback",
  };
  let repairs = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => snap,
        "QuickSearch.indexCacheBytes": () => 0,
        "QuickSearch.installService": () => {
          repairs++;
          // Local files are still searchable until the service finishes indexing.
          snap = { ...snap, serviceConnected: true };
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("label:Repair service");
  await app.waitFor("Disconnected");
  expect(app.shows("label:Install service")).toBe(false);
  await app.press("label:Repair service");
  await app.waitFor("Background index service repaired and running.");
  await app.waitFor("Service connected. Using the local index until the full-disk index is ready.");
  await app.waitFor("Indexing");
  expect(app.shows("Disconnected")).toBe(false);
  snap = { ...snap, mode: "service" };
  await app.waitFor("Service Active");
  await app.waitFor("id:index-service-action", { state: "gone" });
  expect(app.shows("id:index-rebuild")).toBe(true);
  expect(app.shows("id:index-clear")).toBe(true);
  expect(repairs).toBe(1);
});

test("Ctrl+K searches files without enabling a launcher or global shortcut", async () => {
  const modes: string[] = [];
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "built-in-" + Date.now());
  const name = "vf-built-in-result.txt";
  const path = root + "\\" + name;
  try {
    FileSystem.writeTextFile(path, "result");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "quick-search": {
          "QuickSearch.configureIndex": (search: boolean, sizes: boolean) => {
            modes.push(String(search) + "/" + String(sizes));
          },
          "QuickSearch.statusAsync": () => connected,
          "QuickSearch.beginSearch": () => 1,
          "QuickSearch.cancelSearch": () => {},
          "QuickSearch.searchAsync": (query: string, scope: string) => ({
            items: query === "vf-built-in" && scope === "files"
              ? [{ id: path, name, path, parentDir: root, kind: "file", extension: "txt", score: 1 }]
              : [],
            totalIndexed: 1, elapsedMs: 1, queueMs: 0,
          }),
        },
      },
    });
    await app.waitFor("App.tsx");
    await app.keyboard.press("mod+k");
    await app.waitFor("label:Search all disks…");
    await app.type("id:search-input", "vf-built-in");
    await app.waitFor("label:" + name);
    expect(modes.join()).toBe("true/false");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("built-in search retries a failed first probe and recovers without setup", async () => {
  let probes = 0;
  let starts = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "quick-search": {
        "QuickSearch.statusAsync": () => {
          if (++probes === 1) throw new Error("offline");
          return probes === 2 ? { ...connected, state: "idle" } : { ...connected, serviceUpdateAvailable: false };
        },
        "QuickSearch.startIndex": () => { starts++; return connected; },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("Service Active", { timeout: 6000 });
  expect(starts).toBe(1);
  expect(probes >= 3).toBe(true);
});

test("legacy opt-out never starts search before hydration and can be retired once", async () => {
  const modes: boolean[] = [];
  const key = "explorer.prefs.v1";
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { [key]: JSON.stringify({ quickSearchEnabled: false }) },
    modules: {
      "quick-search": {
        "QuickSearch.configureIndex": (search: boolean) => { modes.push(search); },
        "QuickSearch.statusAsync": () => connected,
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Settings");
  await app.press("id:settings-nav-launcher");
  await app.waitFor("id:index-enable-built-in");
  expect(modes.join()).toBe("false");
  expect(JSON.parse(app.storage()[key] ?? "{}").quickSearchEnabled).toBe(false);
  await app.press("id:index-enable-built-in");
  await app.waitFor("label:Enable Quick Launcher");
  expect(app.shows("id:index-enable-built-in")).toBe(false);
  expect(modes.join()).toBe("false,true");
  await app.waitUntil(() => JSON.parse(app.storage()[key] ?? "{}").quickSearchEnabled === undefined);
  expect(JSON.parse(app.storage()[key]).launcherEnabled).toBe(false);
});

test("automatic folder sizes work independently when global search is disabled", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "sizes-local-" + Date.now());
  let reads = 0;
  const modes: string[] = [];
  let indexedBytes = 211;
  let newSessions = 0;
  try {
    const dir = FileSystem.createDir(root, "local-child");
    FileSystem.writeTextFile(FileSystem.createDir(dir, "deep") + "\\example.txt", "12345678901");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: { "explorer.prefs.v1": JSON.stringify({ quickSearchEnabled: false }) },
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
          "QuickSearch.configureIndex": (search: boolean, sizes: boolean) => { modes.push(String(search) + "/" + String(sizes)); },
          "QuickSearch.folderSizeChanges": (_drive: string, from: string) => {
            reads++;
            if (!from) newSessions++;
            return { cursor: "sizes", reset: !from, keys: [], subtrees: [], mftReady: true };
          },
          "QuickSearch.folderSizeBatch": (_drive: string, paths: string[]) => ({
            totals: paths.filter(p => p === dir).map(path => ({ path, bytes: indexedBytes, fileCount: 1 })),
            deferred: [], checks: 1, rechecked: 0, denied: 0, unavailable: 0, checkMs: 1,
          }),
        },
      },
    });
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.press("id:settings-nav-launcher");
    await app.waitFor("id:index-enable-built-in");
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });
    await enterFolder(app, root);
    await app.waitFor("label:local-child");
    await app.wait(100);
    expect(app.shows("11 B")).toBe(false);
    expect(reads).toBe(0);

    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.type("id:settings-search-input", "folder size");
    await app.waitFor("Show folder sizes");
    await app.press("label:Show folder sizes");
    await enterFolder(app, root);
    await app.waitFor("211 B");
    expect(reads > 0).toBe(true);

    const toggleSizes = async () => {
      await app.keyboard.press("mod+,");
      await app.waitFor("id:settings-view");
      await app.press("id:settings-nav-files");
      await app.press("label:Show folder sizes");
      await app.press("label:Close Settings tab");
      await app.waitFor("label:local-child");
    };
    await toggleSizes();
    await app.waitFor("—");
    expect(app.shows("211 B")).toBe(false);
    expect(modes[modes.length - 1]).toBe("false/false");
    const before = newSessions;
    // The directory mtime and journal ID stay the same across the switch.
    indexedBytes = 317;
    await toggleSizes();
    await app.waitFor("317 B");
    expect(newSessions > before).toBe(true);
    expect(app.shows("211 B")).toBe(false);
    expect(modes.some((mode) => mode.startsWith("true/"))).toBe(false);
    expect(modes.includes("false/false")).toBe(true);
    expect(modes[modes.length - 1]).toBe("false/true");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("ready MFT totals retry deferred paths and scan only missing subtrees", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "mft-sizes-" + Date.now());
  const hit = FileSystem.createDir(root, "layout-hit");
  const miss = FileSystem.createDir(root, "scan-fallback");
  let queries = 0;
  let requests = 0;
  const visited = new Set<string>();
  const extra = new Set<string>();
  let largestBatch = 0;
  const hints: boolean[] = [];
  const summaries: string[] = [];
  try {
    for (let i = 0; i < 260; i++) {
      extra.add(FileSystem.createDir(root, "zz-extra-" + i));
    }
    // A deliberately different sentinel makes a hidden recursive rescan observable.
    FileSystem.writeTextFile(hit + "\\small.txt", "abc");
    FileSystem.writeTextFile(miss + "\\local.txt", "1234567");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.writeLog": (_level: string, scope: string, message: string) => {
            if (scope === "folderSizes") summaries.push(message);
          },
        },
        "quick-search": {
          "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
          "QuickSearch.configureIndex": (_search: boolean, enabled: boolean) => { hints.push(enabled); },
          "QuickSearch.folderSizeChanges": (_drive: string, cursor: string) => ({
            cursor: "layout", reset: !cursor, keys: [], subtrees: [], mftReady: true,
          }),
          "QuickSearch.folderSizeBatch": (_drive: string, paths: string[], extended: boolean) => {
            requests++;
            largestBatch = Math.max(largestBatch, paths.length);
            const hits = paths.filter((path) => extra.has(path));
            for (const path of hits) visited.add(path);
            const totals = hits.map((path) => ({ path, bytes: 0, fileCount: 0 }));
            if (extended && paths.includes(hit)) {
              queries++;
              totals.push({ path: hit, bytes: 123, fileCount: 2 });
            }
            return { totals, deferred: !extended && paths.includes(hit) ? [hit] : [],
              checks: paths.length, rechecked: 0, denied: 0, unavailable: 0, checkMs: 1 };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:layout-hit");
    expect(requests).toBe(0);
    expect(hints[hints.length - 1]).toBe(false);
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.type("id:settings-search-input", "folder size");
    await app.waitFor("Show folder sizes");
    await app.press("label:Show folder sizes");
    await enterFolder(app, root);
    await app.waitFor("123 B");
    await app.waitFor("7 B");
    expect(queries > 0).toBe(true);
    expect(hints[hints.length - 1]).toBe(true);
    expect(visited.size).toBe(260);
    expect(largestBatch).toBe(256);
    const summary = summaries.map(line => JSON.parse(line)).find(row => row.requested === 262);
    expect(summary?.hits).toBe(261);
    expect(summary?.scans).toBe(1);
    expect(summary?.hitPercent).toBe(99.6);
    expect(summaries.some(line => line.includes("layout-hit") || line.includes("mft-sizes-"))).toBe(false);
    await app.press("label:Sort by Size");
    await app.press("label:layout-hit");
    await app.waitFor("1 selected (123 B)");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

for (const search of [false, true]) {
  test((search ? "combined" : "sizes only") + " directory notifications let a ready index take over pending work", async () => {
    const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "size-handoff-" + Date.now());
    const finished = FileSystem.createDir(root, "completed-child");
    const pending = FileSystem.createDir(root, "pending-child");
    let ready = false;
    let released = false;
    let requestedCompleted = false;
    let sent = false;
    let id = -1;
    try {
      const app = await open(APP_ENTRY, {
        ...DESKTOP,
        storage: { "explorer.prefs.v1": JSON.stringify({ quickSearchEnabled: search }) },
        modules: {
          "quick-search": {
            "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
            "QuickSearch.folderSizeChanges": (_drive: string, cursor: string) => ({
              cursor: "handoff", reset: !cursor, keys: [], subtrees: [], mftReady: ready,
            }),
            "QuickSearch.folderSizeBatch": (_drive: string, paths: string[]) => {
              if (paths.includes(finished)) requestedCompleted = true;
              return {
                totals: paths.includes(pending) ? [{ path: pending, bytes: 417, fileCount: 2 }] : [],
                deferred: [], checks: 1, denied: 0, rechecked: 0, unavailable: 0, checkMs: 1,
              };
            },
          },
          "explorer-fs": {
            "FileSystem.startIndexedFolderSizeJob": (paths: string[]) => {
              const handle = FileSystem.startIndexedFolderSizeJob(paths);
              if (paths.includes(pending)) {
                id = handle;
              }
              return handle;
            },
            "FileSystem.pollFolderSizeJob": (job: number) => {
              const first = job === id && !sent;
              if (first) sent = true;
              return {
                jobId: job, totalFolders: 2, completedFolders: 1,
                newlyCompleted: first ? [{ path: finished, bytes: 213, fileCount: 1 }] : [],
                cancelled: false, done: job !== id,
              };
            },
            "FileSystem.releaseFolderSizeJob": (job: number) => {
              if (job === id) released = true;
              FileSystem.releaseFolderSizeJob(job);
            },
          },
        },
      });
      await app.waitFor("App.tsx");

      await app.keyboard.press("mod+,");
      await app.waitFor("id:settings-view");
      await app.type("id:settings-search-input", "folder size");
      await app.press("label:Show folder sizes");
      await enterFolder(app, root);
      await app.waitFor("213 B");
      ready = true;
      FileSystem.writeTextFile(root + "\\pulse.txt", "changed");
      await app.waitFor("417 B", { timeout: 2400 });
      await app.waitFor("213 B");
      expect(released).toBe(true);
      expect(requestedCompleted).toBe(false);
    } finally {
      FileSystem.deleteEntries([root]);
    }
  });
}

for (const launcher of [false, true]) {
  test((launcher ? "Quick Launcher" : "Ctrl+K") + " repeats the active query after drive recovery", async () => {
    let recovered = false;
    let runs = 0;
    const query = "vf-recovery-check";
    const hit = (drive: string) => ({
      kind: "file", name: query + "-" + drive + ".txt",
      path: drive + ":\\" + query + "-" + drive + ".txt", extension: "txt", score: 100,
    });
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: { "explorer.prefs.v1": JSON.stringify({ launcherEnabled: true }) },
      modules: {
        "quick-search": {
          "QuickSearch.configureIndex": () => {},
          "QuickSearch.statusAsync": () => ({
            ...connected, serviceUpdateAvailable: false, recoveryRevision: recovered ? 1 : 0,
            indexedVolumes: recovered ? ["C:\\", "F:\\"] : ["C:\\"],
            resyncingVolumes: recovered ? null : ["F:\\"],
          }),
          "QuickSearch.beginSearch": () => 1,
          "QuickSearch.cancelSearch": () => {},
          "QuickSearch.searchAsync": (raw: string) => {
            if (raw === query) runs++;
            const items = launcher ? [hit("C")] : [];
            if (recovered) items.push(hit("F"));
            return { items, totalIndexed: 412, elapsedMs: 1, queueMs: 0 };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await app.keyboard.press(launcher ? "alt+space" : "mod+k");
    const input = launcher ? "id:launcher-search-input" : "id:search-input";
    await app.waitFor(launcher ? input : "label:Search all disks…");
    await app.type(input, query);
    await app.waitUntil(() => runs > 0);
    if (launcher) await app.waitFor(hit("C").name);
    const before = runs;
    recovered = true;
    await app.waitFor(hit("F").name, { timeout: 4000 });
    expect(runs > before).toBe(true);
    expect(app.value(input)).toBe(query);
  });
}

test("incomplete scans stay retryable and unopened volumes are not warmed", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "partial-" + Date.now());
  try {
    const partial = FileSystem.createDir(root, "some-readable");
    const denied = FileSystem.createDir(root, "none-readable");
    const empty = FileSystem.createDir(root, "empty-folder");
    const drive = root.slice(0, 3).toLowerCase();
    const unused = drive === "z:\\" ? "y:\\" : "z:\\";
    const reads = new Set<string>();
    const jobs = new Map<number, string[]>();
    let accessible = false;
    const start = (paths: string[]) => {
      const id = FileSystem.startFolderSizeJob(paths);
      jobs.set(id, paths);
      return id;
    };
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: { "explorer.prefs.v1": JSON.stringify({ autoCalculateFolderSizes: true }) },
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({
            ...connected, serviceUpdateAvailable: false, indexedVolumes: [unused, drive],
          }),
          "QuickSearch.folderSizeChanges": (volume: string, cursor: string) => {
            reads.add(volume.toLowerCase());
            return { cursor: "scan", reset: !cursor, keys: [], subtrees: [], mftReady: false };
          },
        },
        "explorer-fs": {
          "FileSystem.startFolderSizeJob": start,
          "FileSystem.startIndexedFolderSizeJob": start,
          "FileSystem.pollFolderSizeJob": (id: number) => {
            const paths = jobs.get(id) ?? [];
            const newlyCompleted = paths.map(path => ({
              path, bytes: path === partial ? (accessible ? 49 : 17) : 0,
              fileCount: path === partial ? 1 : 0,
              incomplete: !accessible && (path === partial || path === denied),
            }));
            return { jobId: id, totalFolders: paths.length, completedFolders: paths.length,
              newlyCompleted, cancelled: false, done: true };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:some-readable");
    await app.waitFor("0 B");
    await app.waitUntil(() => app.texts().filter(text => text === "—").length === 2);
    expect(app.texts().some(text => text.includes("17 B"))).toBe(false);
    await app.press("label:some-readable");
    await app.waitFor("1 selected (—)");
    await app.waitUntil(() => reads.has(drive));
    expect(reads.has(unused)).toBe(false);
    accessible = true;
    await enterFolder(app, empty);
    await app.waitFor("label:some-readable", { state: "gone" });
    await enterFolder(app, root);
    await app.waitFor("49 B");
    await app.waitFor("—", { state: "gone" });
    expect(reads.has(unused)).toBe(false);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("unrelated cursor advances keep indexed queries and avoid repeated incomplete rescans", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "cursor-rescan-" + Date.now());
  try {
    const alpha = FileSystem.createDir(root, "alpha");
    const beta = FileSystem.createDir(root, "beta");
    const denied = FileSystem.createDir(root, "denied-dir");
    const drive = root.slice(0, 3).toLowerCase();
    let cursorSeq = 1;
    let invalidateAlpha = false;
    let betaDeferredOnce = false;
    let batchCalls = 0;
    const scannedCounts = new Map<string, number>();
    const jobs = new Map<number, string[]>();
    const recordScan = (paths: string[]) => {
      for (const p of paths) scannedCounts.set(p, (scannedCounts.get(p) ?? 0) + 1);
      const id = FileSystem.startFolderSizeJob(paths);
      jobs.set(id, paths);
      return id;
    };
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: { "explorer.prefs.v1": JSON.stringify({ autoCalculateFolderSizes: true }) },
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({
            ...connected, serviceUpdateAvailable: false, indexedVolumes: [drive],
          }),
          "QuickSearch.folderSizeChanges": (_volume: string, cursor: string) => {
            if (invalidateAlpha) {
              invalidateAlpha = false;
              cursorSeq++;
              return { cursor: "c" + cursorSeq, reset: true, keys: [], subtrees: [], mftReady: true };
            }
            // Advance cursor on every poll to simulate unrelated volume writes.
            cursorSeq++;
            return { cursor: "c" + cursorSeq, reset: !cursor, keys: [], subtrees: [], mftReady: true };
          },
          "QuickSearch.folderSizeBatch": (_volume: string, paths: string[], extended: boolean) => {
            batchCalls++;
            const totals: { path: string; bytes: number; fileCount: number }[] = [];
            const deferred: string[] = [];
            for (const path of paths) {
              if (path === alpha) {
                totals.push({ path, bytes: 321, fileCount: 2 });
              } else if (path === beta) {
                if (!extended && !betaDeferredOnce) {
                  betaDeferredOnce = true;
                  deferred.push(path);
                } else {
                  totals.push({ path, bytes: 654, fileCount: 3 });
                }
              }
            }
            return {
              totals,
              deferred,
              checks: paths.length,
              rechecked: 0,
              denied: paths.includes(denied) ? 1 : 0,
              unavailable: 0,
              checkMs: 1,
            };
          },
        },
        "explorer-fs": {
          "FileSystem.startFolderSizeJob": recordScan,
          "FileSystem.startIndexedFolderSizeJob": recordScan,
          "FileSystem.pollFolderSizeJob": (id: number) => {
            const paths = jobs.get(id) ?? [];
            const newlyCompleted = paths.map((path) => ({
              path,
              bytes: 0,
              fileCount: 0,
              incomplete: path === denied,
            }));
            return {
              jobId: id,
              totalFolders: paths.length,
              completedFolders: paths.length,
              newlyCompleted,
              cancelled: false,
              done: true,
            };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("321 B");
    await app.waitFor("654 B");
    await app.waitFor("—");
    // Unrelated cursor advance must not cause indexed folders to fall back to disk scanning.
    expect(batchCalls >= 2).toBe(true);
    expect(scannedCounts.get(alpha) ?? 0).toBe(0);
    expect(scannedCounts.get(beta) ?? 0).toBe(0);
    const deniedBefore = scannedCounts.get(denied) ?? 0;
    expect(deniedBefore).toBe(1);

    // Trigger an unrelated file write in alpha so the directory watcher/poll fires while staying in root.
    FileSystem.writeTextFile(alpha + "\\touch.txt", "x");
    await app.waitFor("321 B");
    // Wait briefly for any reactive effect tick; denied-dir must not be rescanned while staying in root.
    await new Promise((r) => setTimeout(r, 300));
    expect(scannedCounts.get(denied) ?? 0).toBe(deniedBefore);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});
