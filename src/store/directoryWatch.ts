import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import { tidyAutoWatchEnabled } from "./tidySettings";
import { tidyEnabled, smartCollectionsEnabled } from "./plugins";
import {
  isSmartView,
  smartCollectionForPath,
  smartCollectionsVersion,
} from "./smartCollections";
import { getAllTabsStores, getTabsStore, isNonDirectoryPath, type PaneId, type TabsStore } from "./tabs";
import { autoWatchTargets, tidyRulesVersion } from "./tidyRules";
import { resetTidyWatchBaselines, notifyTidyWatchedDirChanges, stopTidyAutoWatch, syncTidyAutoWatch } from "./tidyWatch";

const SMART_LIVE_REFRESH_DEBOUNCE_MS = 450;

function normalizeWatchKey(path: string): string {
  const trimmed = path.trim().replace(/\//g, "\\").toLowerCase();
  if (trimmed.length <= 3) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

let dirWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastWatchedKeySignature = "";
let registered = { immediate: [] as string[], recursive: [] as string[] };
const smartRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
let pendingRefreshes = new Map<TabsStore, Partial<Record<PaneId, string>>>();

function clearPaneRefreshes() {
  for (const timer of smartRefreshTimers.values()) {
    clearTimeout(timer);
  }
  smartRefreshTimers.clear();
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
        if (isSmartView(path)) {
          const col = smartCollectionForPath(path);
          if (col?.roots.some((root) => dirty.has(normalizeWatchKey(root)))) {
            scheduleSmartPaneRefresh(store, pane, path);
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

function scheduleSmartPaneRefresh(
  store: TabsStore,
  pane: PaneId,
  expectedPath: string,
) {
  const timerKey = `${store.windowId}:${pane}`;
  const existing = smartRefreshTimers.get(timerKey);
  if (existing !== undefined) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    smartRefreshTimers.delete(timerKey);
    if (getTabsStore(store.windowId) !== store) return;
    const cur = store.activeTab();
    if (pane === "right" && !cur.dualPane) return;
    const curPath = pane === "left" ? cur.left.path : cur.right.path;
    if (curPath === expectedPath) {
      store.bumpRefreshTick(pane);
    }
  }, SMART_LIVE_REFRESH_DEBOUNCE_MS);
  smartRefreshTimers.set(timerKey, timer);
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
  stopTidyAutoWatch();
  FileSystem.stopAllWatchers();
}

/**
 * Syncs OS directory watchers (`ReadDirectoryChangesW`) with active panes, foreground
 * `smart://` collection roots (with subtree watch when recursive), and opt-in Auto-Tidy folders.
 */
export function syncDirWatchers(paused = false) {
  const autoWatchActive = tidyEnabled() && tidyAutoWatchEnabled();
  void tidyRulesVersion();
  void smartCollectionsVersion();
  const tidyTargets = autoWatchActive ? autoWatchTargets() : [];
  syncTidyAutoWatch();

  if (paused && tidyTargets.length === 0) {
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
    if (isSmartView(panePath)) {
      if (!smartCollectionsEnabled()) return;
      const col = smartCollectionForPath(panePath);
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

  for (const target of tidyTargets) {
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
        resetTidyWatchBaselines(rebound);
      }
      if (!changed.length && !rebound.length && !pendingRefreshes.size) return;
      const dirty = new Set([...changed, ...rebound]);
      refreshWatchedPanes(dirty);
      if (!dirty.size) return;
      for (const key of rebound) dirty.delete(key);
      notifyTidyWatchedDirChanges(dirty);
    }, 250);
  }
}
