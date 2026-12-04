import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import { activeTab, bumpRefreshTick, isNonDirectoryPath } from "./tabs";

function normalizeWatchKey(path: string): string {
  const trimmed = path.trim().replace(/\//g, "\\").toLowerCase();
  if (trimmed.length <= 3) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

let dirWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastWatchedKeySignature = "";

/** Stops all active OS directory watchers and clears the poll interval. */
export function stopDirWatchers() {
  if (dirWatchTimer !== null) {
    clearInterval(dirWatchTimer);
    dirWatchTimer = null;
  }
  lastWatchedKeySignature = "";
  FileSystem.stopAllWatchers();
}

/** Syncs OS directory watchers (`ReadDirectoryChangesW`) with the active tab's visible pane(s). */
export function syncDirWatchers(paused = false) {
  if (paused) {
    if (lastWatchedKeySignature !== "" || dirWatchTimer !== null) {
      stopDirWatchers();
    }
    return;
  }

  const tab = activeTab();
  const paths: string[] = [];
  if (!isNonDirectoryPath(tab.left.path)) {
    paths.push(tab.left.path);
  }
  if (tab.dualPane && !isNonDirectoryPath(tab.right.path)) {
    paths.push(tab.right.path);
  }

  const sig = paths.map(normalizeWatchKey).join("|");
  if (sig !== lastWatchedKeySignature) {
    lastWatchedKeySignature = sig;
    FileSystem.setWatchedDirs(paths);
  }

  if (paths.length === 0) {
    if (dirWatchTimer !== null) {
      clearInterval(dirWatchTimer);
      dirWatchTimer = null;
    }
    return;
  }

  if (dirWatchTimer === null) {
    dirWatchTimer = setInterval(() => {
      const changed = FileSystem.takeDirChanges();
      if (changed.length === 0) return;
      const dirty = new Set(changed);
      const cur = activeTab();
      const leftDirty =
        !isNonDirectoryPath(cur.left.path) && dirty.has(normalizeWatchKey(cur.left.path));
      const rightDirty =
        cur.dualPane &&
        !isNonDirectoryPath(cur.right.path) &&
        dirty.has(normalizeWatchKey(cur.right.path));
      if (!leftDirty && !rightDirty) return;
      batch(() => {
        if (leftDirty) bumpRefreshTick("left");
        if (rightDirty) bumpRefreshTick("right");
      });
    }, 250);
  }
}
