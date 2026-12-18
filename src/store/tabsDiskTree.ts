// Per-window DiskTree scan session lifecycle.
import { DiskTree } from "disk-tree";
import { logWarn } from "../logger";
import { type BackgroundTask, registerTask } from "./backgroundTasks";
import { diskTreeTargetFromPath, type DiskTreeTabSession, type ExplorerTab } from "./tabsHelpers";

// Preserve the previous import path for consumers outside the tab factory.
export { executeGlobalSearchQuery, type GlobalSearchResultPayload } from "./tabs/globalSearch";

type ScanKind = "diskScan" | "dedupeScan";
const scans = new Map<string, { task: BackgroundTask; lastPoll: number }>();

// A mounted panel supplies live progress. Also check completion independently
// so switching tabs cannot leave a finished native scan occupying a slot.
export function queueScan(options: {
  kind: ScanKind;
  label: string;
  start: () => number;
  started: (id: number) => void;
  stopped: (error?: unknown) => void;
}): BackgroundTask {
  const { kind } = options;
  let id: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const task: BackgroundTask = registerTask(kind, {
    priority: "scan",
    label: options.label,
    cancel() {
      if (id === undefined) task.finish("cancelled");
      else if (kind === "diskScan") DiskTree.cancelScan(id);
      else DiskTree.cancelDedupeScan(id);
    },
    release() {
      if (timer !== undefined) clearInterval(timer);
      if (id !== undefined) scans.delete(kind + ":" + id);
    },
  });
  void task.ready.then((ready) => {
    if (!ready || task.disposed) {
      options.stopped();
      return;
    }
    try {
      const nativeId = options.start();
      id = nativeId;
      const monitor = { task, lastPoll: 0 };
      scans.set(kind + ":" + id, monitor);
      timer = setInterval(() => {
        if (task.disposed || Date.now() - monitor.lastPoll < 500) return;
        try {
          if (kind === "diskScan") {
            reportScanStatus(kind, nativeId, DiskTree.pollStatus(nativeId).state);
          } else {
            const snap = DiskTree.pollDedupeStatus(nativeId);
            reportScanStatus(kind, nativeId, snap.stage, snap.hashedFiles, snap.totalToHash);
          }
        } catch (err) {
          logWarn("tasks", "Failed to poll disk scan", err);
          try {
            task.cancel?.();
          } catch (cancelError) {
            logWarn("tasks", "Failed to cancel disk scan", cancelError);
          } finally {
            task.finish("failed");
          }
        }
      }, 750);
      options.started(nativeId);
    } catch (err) {
      try {
        if (id !== undefined) {
          if (kind === "diskScan") DiskTree.releaseScan(id);
          else DiskTree.releaseDedupeScan(id);
        }
      } catch (releaseError) {
        logWarn("tasks", "Failed to release disk scan", releaseError);
      } finally {
        task.finish("failed");
        options.stopped(err);
      }
    }
  });
  return task;
}

export function cancelScanTask(kind: ScanKind, id: number) {
  scans.get(kind + ":" + id)?.task.cancel?.();
}

export function reportScanStatus(kind: ScanKind, id: number, state: string, done = 0, total = 0) {
  const monitor = scans.get(kind + ":" + id);
  if (!monitor) return;
  monitor.lastPoll = Date.now();
  const { task } = monitor;
  if (state === "done") task.finish("completed");
  else if (state === "error") task.finish("failed");
  else if (state === "cancelled") task.finish("cancelled");
  else task.report(done, total);
}

// A completed scan still owns a browsable arena. Only closing or replacing its
// tab session may release it (including its native duplicate scans and watcher).
function releaseSession(session: DiskTreeTabSession) {
  reportScanStatus("diskScan", session.scanId, "cancelled");
  if (session.dedupeJobId != null) reportScanStatus("dedupeScan", session.dedupeJobId, "cancelled");
  DiskTree.releaseScan(session.scanId);
}

function tabStillHasDiskTreeRoot(tab: ExplorerTab, rootPath: string): boolean {
  const expected = rootPath.toLowerCase();
  const leftRoot = diskTreeTargetFromPath(tab.left.path);
  if (leftRoot !== null && leftRoot.toLowerCase() === expected) return true;
  if (tab.dualPane) {
    const rightRoot = diskTreeTargetFromPath(tab.right.path);
    if (rightRoot !== null && rightRoot.toLowerCase() === expected) return true;
  }
  return false;
}

export function createDiskTreeSessionRegistry() {
  const sessions = new Map<string, DiskTreeTabSession>();

  function pruneDiskTreeSessions(tabList: ExplorerTab[]) {
    if (sessions.size === 0) return;
    for (const [tabId, session] of Array.from(sessions.entries())) {
      const tab = tabList.find((t) => t.id === tabId);
      if (!tab || !tabStillHasDiskTreeRoot(tab, session.rootPath)) {
        releaseDiskTreeSession(tabId);
      }
    }
  }

  function getDiskTreeSession(tabId: string): DiskTreeTabSession | undefined {
    return sessions.get(tabId);
  }

  function setDiskTreeSession(tabId: string, session: DiskTreeTabSession): void {
    const prev = sessions.get(tabId);
    if (prev && prev.scanId !== session.scanId) {
      releaseSession(prev);
    }
    sessions.set(tabId, session);
  }

  function updateDiskTreeSession(
    tabId: string,
    patch: Partial<
      Pick<
        DiskTreeTabSession,
        | "focusedPath"
        | "listTab"
        | "filterQuery"
        | "selectedCategory"
        | "viewMode"
        | "dedupeJobId"
        | "dedupeScopePath"
        | "dedupeMinSizeBytes"
      >
    >,
  ): void {
    const cur = sessions.get(tabId);
    if (!cur) return;
    if (
      patch.dedupeJobId !== undefined &&
      cur.dedupeJobId != null &&
      cur.dedupeJobId !== patch.dedupeJobId
    ) {
      reportScanStatus("dedupeScan", cur.dedupeJobId, "cancelled");
      DiskTree.releaseDedupeScan(cur.dedupeJobId);
    }
    sessions.set(tabId, { ...cur, ...patch });
  }

  function releaseDiskTreeSession(tabId: string): void {
    const cur = sessions.get(tabId);
    if (!cur) return;
    sessions.delete(tabId);
    releaseSession(cur);
  }

  function clearOwnDiskTreeSessions(): void {
    for (const session of sessions.values()) {
      releaseSession(session);
    }
    sessions.clear();
  }

  return {
    pruneDiskTreeSessions,
    getDiskTreeSession,
    setDiskTreeSession,
    updateDiskTreeSession,
    releaseDiskTreeSession,
    clearOwnDiskTreeSessions,
  };
}
