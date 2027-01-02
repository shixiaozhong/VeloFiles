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
    await app.press("label:Auto-calculate folder sizes");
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

test("automatic folder sizes work independently when global search is disabled", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "sizes-local-" + Date.now());
  let reads = 0;
  try {
    const dir = FileSystem.createDir(root, "local-child");
    FileSystem.writeTextFile(FileSystem.createDir(dir, "deep") + "\\example.txt", "12345678901");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
          "QuickSearch.stopIndex": null,
          "QuickSearch.folderSizeChanges": () => {
            reads++;
            return { cursor: "", reset: false, keys: [], subtrees: [] };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await app.press("label:Settings");
    await app.press("id:settings-nav-launcher");
    await app.press("label:Enable Quick Launcher and Search");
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
    await app.waitFor("Auto-calculate folder sizes");
    await app.press("label:Auto-calculate folder sizes");
    await enterFolder(app, root);
    await app.waitFor("11 B");
    expect(reads).toBe(0);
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
        "quick-search": {
          "QuickSearch.statusAsync": () => ({ ...connected, serviceUpdateAvailable: false }),
          "QuickSearch.setFolderSizeHint": (enabled: boolean) => { hints.push(enabled); },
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
    await app.waitFor("Auto-calculate folder sizes");
    await app.press("label:Auto-calculate folder sizes");
    await enterFolder(app, root);
    await app.waitFor("123 B");
    await app.waitFor("7 B");
    expect(queries > 0).toBe(true);
    expect(hints[hints.length - 1]).toBe(true);
    expect(visited.size).toBe(260);
    expect(largestBatch).toBe(256);
    await app.press("label:Sort by Size");
    await app.press("label:layout-hit");
    await app.waitFor("1 selected (123 B)");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("a directory notification lets a ready index take over pending automatic work", async () => {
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
    await app.press("label:Auto-calculate folder sizes");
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
