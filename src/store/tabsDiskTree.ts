// Per-window DiskTree scan session lifecycle.
import { DiskTree } from "disk-tree";
import { diskTreeTargetFromPath, type DiskTreeTabSession, type ExplorerTab } from "./tabsHelpers";

// Preserve the previous import path for consumers outside the tab factory.
export { executeGlobalSearchQuery, type GlobalSearchResultPayload } from "./tabs/globalSearch";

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
        sessions.delete(tabId);
        DiskTree.releaseScan(session.scanId);
      }
    }
  }

  function getDiskTreeSession(tabId: string): DiskTreeTabSession | undefined {
    return sessions.get(tabId);
  }

  function setDiskTreeSession(tabId: string, session: DiskTreeTabSession): void {
    const prev = sessions.get(tabId);
    if (prev && prev.scanId !== session.scanId) {
      DiskTree.releaseScan(prev.scanId);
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
      DiskTree.releaseDedupeScan(cur.dedupeJobId);
    }
    sessions.set(tabId, { ...cur, ...patch });
  }

  function releaseDiskTreeSession(tabId: string): void {
    const cur = sessions.get(tabId);
    if (!cur) return;
    sessions.delete(tabId);
    DiskTree.releaseScan(cur.scanId);
  }

  function clearOwnDiskTreeSessions(): void {
    for (const session of sessions.values()) {
      DiskTree.releaseScan(session.scanId);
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
