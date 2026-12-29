import { batch } from "nsh";
import type { ReleaseNotesEntry } from "../../releaseNotes";
import { FileSystem } from "explorer-fs";
import { diskTreeEnabled } from "../prefs";
import {
  diskTreeTargetFromPath,
  diskTreeViewPath,
  HOME_VIEW_PATH,
  isAppPage,
  isDiskTreeView,
  isNonDirectoryPath,
  isReleaseNotesView,
  isSettingsView,
  isVirtualView,
  makePane,
  makeTab,
  MAX_CLOSED_TABS,
  nextTabId,
  RELEASE_NOTES_VIEW_PATH,
  resolveDefaultOpenPath,
  SETTINGS_VIEW_PATH,
  snapshotTab,
  type ClosedTabEntry,
  type ExplorerTab,
} from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createTabSession } from "./session";
import type { createNavigation } from "./navigation";

export function createTabActions(
  stateStore: ReturnType<typeof createTabState>,
  sessionStore: ReturnType<typeof createTabSession>,
  navigationStore: ReturnType<typeof createNavigation>,
) {
  const {
    _tabs,
    _activeTabId,
    _closedTabs,
    _selectionScrollSeq,
    _focusPaneSeq,
    _keyboardZone,
    _editingPath,
    activeTab,
    currentPath,
    canGoBack,
    pruneDiskTreeSessions,
    clearOwnDiskTreeSessions,
  } = stateStore;
  const { schedulePersistTabSession } = sessionStore;
  const { navigate, goBack } = navigationStore;

  function openNewTab(path?: string, selectPath?: string) {
    const tab = makeTab(path ?? resolveDefaultOpenPath(), selectPath);
    batch(() => {
      _tabs.update((list) => [...list, tab]);
      _activeTabId.set(tab.id);
      _editingPath.set(false);
      _keyboardZone.set("files");
      if (selectPath) {
        _selectionScrollSeq.update((n) => n + 1);
        if (!isVirtualView(tab.left.path)) {
          _focusPaneSeq.update((n) => n + 1);
        }
      }
    });
    schedulePersistTabSession();
  }

  function openSettings() {
    const existing = _tabs().find((t) =>
      isSettingsView(t.dualPane ? t[t.activePane].path : t.left.path),
    );
    if (existing) {
      selectTab(existing.id);
      return;
    }
    openNewTab(SETTINGS_VIEW_PATH);
  }

  function openReleaseNotesTab(entry: ReleaseNotesEntry) {
    const existing = _tabs().find((tab) => isReleaseNotesView(tab.left.path));
    const tab = existing ?? makeTab(RELEASE_NOTES_VIEW_PATH);
    batch(() => {
      const next = { ...tab, releaseNotes: entry };
      _tabs.update((list) => existing
        ? list.map((item) => item.id === tab.id ? next : item)
        : [...list, next]);
      selectTab(tab.id);
    });
  }

  function closeSettings() {
    const cur = activeTab();
    const active = cur.dualPane ? cur[cur.activePane] : cur.left;
    if (!isSettingsView(active.path)) return;
    if (_tabs().length > 1) {
      closeTab(cur.id);
    } else if (canGoBack()) {
      goBack();
    } else {
      navigate(HOME_VIEW_PATH);
    }
  }

  function openDiskTree(targetPath?: string) {
    if (!diskTreeEnabled()) return;
    const candidate = (targetPath ?? currentPath()).trim();
    const root = candidate && !isNonDirectoryPath(candidate) ? candidate : FileSystem.currentDir();
    const viewPath = diskTreeViewPath(root);
    const existing = _tabs().find((t) => {
      const active = t.dualPane ? t[t.activePane] : t.left;
      return active.path.toLowerCase() === viewPath.toLowerCase();
    });
    if (existing) {
      selectTab(existing.id);
      return;
    }
    openNewTab(viewPath);
  }

  function closeDiskTree() {
    const cur = activeTab();
    const active = cur.dualPane ? cur[cur.activePane] : cur.left;
    if (!isDiskTreeView(active.path)) return;
    if (_tabs().length > 1) {
      closeTab(cur.id);
    } else if (canGoBack()) {
      goBack();
    } else {
      navigate(HOME_VIEW_PATH);
    }
  }

  function closeOwnDiskTreeTabs() {
    clearOwnDiskTreeSessions();
    const list = _tabs();
    const hasAny = list.some((t) => {
      const active = t.dualPane ? t[t.activePane] : t.left;
      return isDiskTreeView(active.path);
    });
    if (!hasAny) return;
    const remaining = list.filter((t) => {
      const active = t.dualPane ? t[t.activePane] : t.left;
      return !isDiskTreeView(active.path);
    });
    batch(() => {
      if (remaining.length === 0) {
        const first = list[0];
        const resetTab: ExplorerTab = {
          ...first,
          [first.activePane]: makePane(HOME_VIEW_PATH),
        };
        _tabs.set([resetTab]);
        _activeTabId.set(resetTab.id);
      } else {
        _tabs.set(remaining);
        if (!remaining.some((t) => t.id === _activeTabId())) {
          _activeTabId.set(remaining[0].id);
        }
      }
    });
    schedulePersistTabSession();
  }

  function closeProviderTabs(prefix: string) {
    const belongs = (path: string) => path.startsWith(prefix);
    const list = _tabs();
    const cleanPane = (pane: ExplorerTab["left"]) => {
      if (belongs(pane.path)) return makePane(HOME_VIEW_PATH);
      if (!pane.history.some(belongs)) return pane;
      const history = pane.history.filter((path) => !belongs(path));
      const removed = pane.history.slice(0, pane.historyIndex).filter(belongs).length;
      return { ...pane, history, historyIndex: pane.historyIndex - removed };
    };
    const nextList: ExplorerTab[] = [];
    for (const tab of list) {
      if (!tab.dualPane && belongs(tab.left.path)) continue;
      const left = cleanPane(tab.left);
      const right = cleanPane(tab.right);
      nextList.push(left === tab.left && right === tab.right ? tab : { ...tab, left, right });
    }
    if (nextList.length === list.length && nextList.every((tab, i) => tab === list[i])) return;
    batch(() => {
      if (nextList.length === 0) {
        const first = list[0];
        const resetTab: ExplorerTab = {
          ...first,
          left: makePane(HOME_VIEW_PATH),
          dualPane: false,
          activePane: "left",
        };
        _tabs.set([resetTab]);
        _activeTabId.set(resetTab.id);
      } else {
        _tabs.set(nextList);
        if (!nextList.some((t) => t.id === _activeTabId())) {
          _activeTabId.set(nextList[0].id);
        }
      }
    });
    schedulePersistTabSession();
  }

  function closeTab(id: string) {
    const list = _tabs();
    if (list.length <= 1) return;
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const closed = list[idx];
    const nextList = list.filter((t) => t.id !== id);
    batch(() => {
      if (closed.dualPane || !isAppPage(closed.left.path)) {
        _closedTabs.update((stack) =>
          [...stack, { ...snapshotTab(closed), index: idx }].slice(-MAX_CLOSED_TABS),
        );
      }
      _tabs.set(nextList);
      if (_activeTabId() === id) {
        const fallback = nextList[Math.min(idx, nextList.length - 1)];
        _activeTabId.set(fallback.id);
      }
    });
    pruneDiskTreeSessions(nextList);
    schedulePersistTabSession();
  }

  function closeTabsByPredicate(
    shouldClose: (tab: ExplorerTab, idx: number) => boolean,
    preferredActiveId?: string,
  ) {
    const list = _tabs();
    const closedEntries: ClosedTabEntry[] = [];
    const remaining: ExplorerTab[] = [];
    for (let i = 0; i < list.length; i++) {
      const tab = list[i];
      if (shouldClose(tab, i)) {
        if (tab.dualPane || !isAppPage(tab.left.path)) {
          closedEntries.push({ ...snapshotTab(tab), index: i });
        }
      } else {
        remaining.push(tab);
      }
    }
    if (closedEntries.length === 0 && remaining.length === list.length) return;
    const nextList = remaining.length > 0 ? remaining : [makeTab(resolveDefaultOpenPath())];
    const curActive = _activeTabId();
    const nextActiveId = nextList.some((t) => t.id === curActive)
      ? curActive
      : preferredActiveId && nextList.some((t) => t.id === preferredActiveId)
        ? preferredActiveId
        : nextList[0].id;
    batch(() => {
      if (closedEntries.length > 0) {
        _closedTabs.update((stack) => [...stack, ...closedEntries].slice(-MAX_CLOSED_TABS));
      }
      _tabs.set(nextList);
      _activeTabId.set(nextActiveId);
      _editingPath.set(false);
    });
    pruneDiskTreeSessions(nextList);
    schedulePersistTabSession();
  }

  function closeOtherTabs(id: string) {
    if (!_tabs().some((t) => t.id === id)) return;
    closeTabsByPredicate((t) => t.id !== id && !t.pinned, id);
  }

  function closeTabsToRight(id: string) {
    const idx = _tabs().findIndex((t) => t.id === id);
    if (idx === -1) return;
    closeTabsByPredicate((t, i) => i > idx && !t.pinned, id);
  }

  function closeTabsToLeft(id: string) {
    const idx = _tabs().findIndex((t) => t.id === id);
    if (idx <= 0) return;
    closeTabsByPredicate((t, i) => i < idx && !t.pinned, id);
  }

  function closeAllTabs() {
    closeTabsByPredicate((t) => !t.pinned);
  }

  /** Removes `id` from this window and returns a detached copy for another/new window. */
  function detachTab(
    id: string,
    options?: { allowLast?: boolean; preservePinned?: boolean },
  ): ExplorerTab | null {
    const list = _tabs();
    if (!options?.allowLast && list.length <= 1) return null;
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const target = list[idx];
    const nextList = list.filter((t) => t.id !== id);
    if (nextList.length > 0) {
      batch(() => {
        _tabs.set(nextList);
        if (_activeTabId() === id) {
          const fallback = nextList[Math.min(idx, nextList.length - 1)];
          _activeTabId.set(fallback.id);
        }
      });
      pruneDiskTreeSessions(nextList);
      schedulePersistTabSession();
    }
    return {
      ...target,
      id: nextTabId(),
      pinned: options?.preservePinned ? target.pinned : false,
      left: {
        ...target.left,
        history: [...target.left.history],
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
      },
      right: {
        ...target.right,
        history: [...target.right.history],
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
      },
    };
  }

  /** Adopts a detached tab from another Explorer window into this window and activates it. */
  function adoptTab(tab: ExplorerTab, insertIndex?: number): string {
    const adopted: ExplorerTab = {
      ...tab,
      id: nextTabId(),
      left: {
        ...tab.left,
        history: [...tab.left.history],
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
      },
      right: {
        ...tab.right,
        history: [...tab.right.history],
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
      },
    };
    const currentList = _tabs();
    const pos =
      insertIndex === undefined
        ? currentList.length
        : Math.max(0, Math.min(insertIndex, currentList.length));
    const nextList = [...currentList.slice(0, pos), adopted, ...currentList.slice(pos)];
    batch(() => {
      _tabs.set(nextList);
      _activeTabId.set(adopted.id);
      _editingPath.set(false);
      _keyboardZone.set("files");
    });
    schedulePersistTabSession();
    return adopted.id;
  }

  function reopenClosedTab() {
    const stack = _closedTabs();
    if (stack.length === 0) return;
    const entry = stack[stack.length - 1];
    const resolvePath = (p: string): string => {
      if (/^[a-z][\w+-]+:\/\//i.test(p) && !isNonDirectoryPath(p)) return HOME_VIEW_PATH;
      if (isDiskTreeView(p) && !diskTreeEnabled()) {
        return diskTreeTargetFromPath(p) ?? HOME_VIEW_PATH;
      }
      return p;
    };
    const leftPath = resolvePath(entry.leftPath);
    const rightPath = resolvePath(entry.rightPath);
    const restoredTab: ExplorerTab = {
      id: nextTabId(),
      pinned: entry.pinned,
      dualPane: entry.dualPane,
      activePane: entry.activePane,
      left: makePane(leftPath),
      right: makePane(rightPath),
    };
    const currentList = _tabs();
    const pinnedCount = currentList.filter((t) => t.pinned).length;
    const minInsert = restoredTab.pinned ? 0 : pinnedCount;
    const maxInsert = restoredTab.pinned ? pinnedCount : currentList.length;
    const insertAt = Math.max(minInsert, Math.min(entry.index, maxInsert));
    const nextList = [
      ...currentList.slice(0, insertAt),
      restoredTab,
      ...currentList.slice(insertAt),
    ];
    batch(() => {
      _closedTabs.set(stack.slice(0, -1));
      _tabs.set(nextList);
      _activeTabId.set(restoredTab.id);
      _editingPath.set(false);
    });
    schedulePersistTabSession();
  }

  function selectTab(id: string) {
    batch(() => {
      _activeTabId.set(id);
      _editingPath.set(false);
      _keyboardZone.set("files");
    });
    schedulePersistTabSession();
  }

  function togglePinTab(id: string) {
    _tabs.update((list) => {
      const idx = list.findIndex((t) => t.id === id);
      if (idx === -1) return list;
      const target = list[idx];
      const updated: ExplorerTab = { ...target, pinned: !target.pinned };
      const without = list.filter((t) => t.id !== id);
      // Keep pinned tabs grouped on the left: newly pinned tabs append to the end of the
      // pinned group, and unpinned tabs move right after the pinned group.
      const pinned = without.filter((t) => t.pinned);
      const unpinned = without.filter((t) => !t.pinned);
      return [...pinned, updated, ...unpinned];
    });
    schedulePersistTabSession();
  }

  /** Moves tab `id` to insertion slot `insertIndex` (0..tabs.length) within its pinned/unpinned zone. */
  function reorderTab(id: string, insertIndex: number) {
    const list = _tabs();
    const fromIdx = list.findIndex((t) => t.id === id);
    if (fromIdx === -1) return;
    const pinnedCount = list.filter((t) => t.pinned).length;
    const clampedSlot = Math.max(0, Math.min(list.length, insertIndex));
    const rawDestIdx = clampedSlot > fromIdx ? clampedSlot - 1 : clampedSlot;
    const destIdx = list[fromIdx].pinned
      ? Math.max(0, Math.min(Math.max(0, pinnedCount - 1), rawDestIdx))
      : Math.max(pinnedCount, Math.min(list.length - 1, rawDestIdx));
    if (destIdx === fromIdx) return;
    const next = [...list];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(destIdx, 0, moved);
    _tabs.set(next);
    schedulePersistTabSession();
  }

  function duplicateTab(id: string) {
    const src = _tabs().find((t) => t.id === id);
    if (!src) return;
    const copy: ExplorerTab = {
      id: nextTabId(),
      pinned: false,
      releaseNotes: src.releaseNotes,
      dualPane: src.dualPane,
      activePane: src.activePane,
      left: makePane(src.left.path),
      right: makePane(src.right.path),
    };
    batch(() => {
      _tabs.update((list) => [...list, copy]);
      _activeTabId.set(copy.id);
      _editingPath.set(false);
    });
    schedulePersistTabSession();
  }

  return {
    openNewTab,
    openSettings,
    openReleaseNotesTab,
    closeSettings,
    openDiskTree,
    closeDiskTree,
    closeOwnDiskTreeTabs,
    closeProviderTabs,
    closeTab,
    closeOtherTabs,
    closeTabsToLeft,
    closeTabsToRight,
    closeAllTabs,
    detachTab,
    adoptTab,
    reopenClosedTab,
    selectTab,
    togglePinTab,
    reorderTab,
    duplicateTab,
  };
}
