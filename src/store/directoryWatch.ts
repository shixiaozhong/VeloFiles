import { autoCalculateFolderSizes, quickSearchEnabled } from "./prefs";
import { refreshIndexedFolderSizes } from "./folderSizes";
import { logWarn } from "../logger";
import { emit } from "./plugins/extensions/registry";
import { features, folderInfo, isProviderPath } from "./plugins/extensions/kernel";
import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import { getAllTabsStores, getTabsStore, isNonDirectoryPath, type PaneId, type TabsStore } from "./tabs";

const PROVIDER_LIVE_REFRESH_DEBOUNCE_MS = 450;

function normalizeWatchKey(path: string): string {
  const trimmed = path.trim().replace(/\//g, "\\").toLowerCase();
  if (trimmed.length <= 3) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

let dirWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastWatchedKeySignature = "";
let registered = { immediate: [] as string[], recursive: [] as string[] };
const providerRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
let pendingRefreshes = new Map<TabsStore, Partial<Record<PaneId, string>>>();

function clearPaneRefreshes() {
  for (const timer of providerRefreshTimers.values()) {
    clearTimeout(timer);
  }
  providerRefreshTimers.clear();
  pendingRefreshes.clear();
}

// Revisit pending listings on the next watcher poll, even if no more changes arrive.
// Only carry forward the same mounted store, visible pane and directory.
export function refreshWatchedPanes(dirty: ReadonlySet<string>) {
  const previous = pendingRefreshes;
  pendingRefreshes = new Map();
  batch(() => {
    for (const store of getAllTabsStores()) {
      const tab = store.activeTab();
      const refresh = (pane: PaneId) => {
        const path = tab[pane].path;
        if (isProviderPath(path)) {
          const col = folderInfo(path);
          if (col?.roots.some((root) => dirty.has(normalizeWatchKey(root)))) {
            scheduleProviderPaneRefresh(store, pane, path);
          }
          return;
        }
        if (isNonDirectoryPath(path)) return;
        const key = normalizeWatchKey(path);
        if (!dirty.has(key) && previous.get(store)?.[pane] !== key) return;
        if (store.paneListingLoading(pane)) {
          const pending = pendingRefreshes.get(store) ?? {};
          pending[pane] = key;
          pendingRefreshes.set(store, pending);
        } else {
          store.bumpRefreshTick(pane);
        }
      };
      refresh("left");
      if (tab.dualPane) refresh("right");
    }
  });
}

function scheduleProviderPaneRefresh(
  store: TabsStore,
  pane: PaneId,
  expectedPath: string,
) {
  const timerKey = `${store.windowId}:${pane}`;
  const existing = providerRefreshTimers.get(timerKey);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    providerRefreshTimers.delete(timerKey);
    if (getTabsStore(store.windowId) !== store) return;
    const cur = store.activeTab();
    if (pane === "right" && !cur.dualPane) return;
    const curPath = pane === "left" ? cur.left.path : cur.right.path;
    if (curPath === expectedPath) {
      store.bumpRefreshTick(pane);
    }
  }, PROVIDER_LIVE_REFRESH_DEBOUNCE_MS);
  providerRefreshTimers.set(timerKey, timer);
}

/** Stops all active OS directory watchers and clears the poll interval. */
export function stopDirWatchers() {
  if (dirWatchTimer !== null) {
    clearInterval(dirWatchTimer);
    dirWatchTimer = null;
  }
  lastWatchedKeySignature = "";
  registered = { immediate: [], recursive: [] };
  clearPaneRefreshes();
  FileSystem.stopAllWatchers();
}

/**
 * Syncs OS directory watchers (`ReadDirectoryChangesW`) with active panes, foreground
 * virtual folder roots and opt-in extension watches.
 */
export function syncDirWatchers(paused = false) {
  const targets = features().flatMap((f) => {
    try {
      return f.watches?.() ?? [];
    } catch (err) {
      logWarn("extensions", "Extension watches hook failed", err);
      return [];
    }
  });

  if (paused && targets.length === 0) {
    if (lastWatchedKeySignature !== "" || dirWatchTimer !== null) {
      stopDirWatchers();
    }
    return;
  }

  const seenImmediate = new Set<string>();
  const seenRecursive = new Set<string>();
  const immediatePaths: string[] = [];
  const recursivePaths: string[] = [];

  const addImmediate = (dir: string) => {
    const k = normalizeWatchKey(dir);
    if (!k || seenImmediate.has(k) || seenRecursive.has(k)) return;
    seenImmediate.add(k);
    immediatePaths.push(dir);
  };

  const addRecursive = (dir: string) => {
    const k = normalizeWatchKey(dir);
    if (!k || seenRecursive.has(k)) return;
    seenRecursive.add(k);
    recursivePaths.push(dir);
  };

  const registerPaneWatch = (panePath: string) => {
    if (isProviderPath(panePath)) {
      const col = folderInfo(panePath);
      if (!col) return;
      for (const root of col.roots) {
        if (col.recursive) addRecursive(root);
        else addImmediate(root);
      }
      return;
    }
    if (!isNonDirectoryPath(panePath)) {
      addImmediate(panePath);
    }
  };

  if (!paused) {
    const stores = getAllTabsStores();
    for (const store of stores) {
      const tab = store.activeTab();
      registerPaneWatch(tab.left.path);
      if (tab.dualPane) {
        registerPaneWatch(tab.right.path);
      }
    }
  } else {
    clearPaneRefreshes();
  }

  for (const target of targets) {
    if (target.recursive) addRecursive(target.path);
    else addImmediate(target.path);
  }

  const filteredImmediate = immediatePaths.filter((p) => !seenRecursive.has(normalizeWatchKey(p)));
  const sig =
    filteredImmediate.map(normalizeWatchKey).sort().join("|") +
    "##" +
    recursivePaths.map(normalizeWatchKey).sort().join("|");

  if (sig !== lastWatchedKeySignature) {
    lastWatchedKeySignature = sig;
    registered = { immediate: filteredImmediate, recursive: recursivePaths };
    FileSystem.setWatchedDirsEx(filteredImmediate, recursivePaths);
  }

  if (filteredImmediate.length === 0 && recursivePaths.length === 0) {
    clearPaneRefreshes();
    if (dirWatchTimer !== null) {
      clearInterval(dirWatchTimer);
      dirWatchTimer = null;
    }
    return;
  }

  if (dirWatchTimer === null) {
    dirWatchTimer = setInterval(() => {
      const changed = FileSystem.takeDirChanges();
      const rebound = FileSystem.takeReboundDirs();
      if (rebound.length) {
        // Explicit deletion releases handles synchronously. Re-register any
        // missing subscriptions even if the list of desired paths is unchanged.
        FileSystem.setWatchedDirsEx(registered.immediate, registered.recursive);
        for (const f of features()) {
          try { f.rebound?.(rebound); }
          catch (err) { logWarn("extensions", "Extension rebound hook failed", err); }
        }
      }
      if (!changed.length && !rebound.length && !pendingRefreshes.size) return;
      const dirty = new Set([...changed, ...rebound]);
      // Coalesce watcher notifications per volume through the shared cursor.
      // Keep the periodic poll for deep writes and lost notifications.
      if (dirty.size && autoCalculateFolderSizes() && quickSearchEnabled()) {
        for (const path of dirty) refreshIndexedFolderSizes(path);
      }
      if (dirty.size) emit("workspace.directoriesDirty", [...dirty]);
      refreshWatchedPanes(dirty);
      if (!dirty.size) return;
      for (const key of rebound) dirty.delete(key);
      for (const f of features()) {
        try { f.changed?.(dirty); }
        catch (err) { logWarn("extensions", "Extension changed hook failed", err); }
      }
    }, 250);
  }
}
