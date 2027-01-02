import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import {
  bumpTrashVersion,
  isNonDirectoryPath,
  isVirtualView,
  isWslDistroRoot,
  LINUX_VIEW_PATH,
  pathsEqual,
  parentArchiveViewPath,
  parseArchiveViewPath,
  refreshGlobalDrives,
  TRASH_VIEW_PATH,
  type PaneId,
} from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createTabSession } from "./session";

export function createNavigation(
  stateStore: ReturnType<typeof createTabState>,
  sessionStore: ReturnType<typeof createTabSession>,
) {
  const {
    _tabs,
    _activeTabId,
    _selectionScrollSeq,
    _focusPaneSeq,
    _keyboardZone,
    _recentPaths,
    _editingPath,
    activeTab,
    activePane,
    paneState,
    paneCanGoBack,
    paneCanGoForward,
    updateActiveTab,
    bumpRefreshTick,
  } = stateStore;
  const { schedulePersistTabSession } = sessionStore;

  function navigate(nextPath: string, targetPane?: PaneId, navOptions?: { keepZone?: boolean }) {
    const target = nextPath.trim();
    if (!target) return;
    const pane = targetPane ?? activePane();
    batch(() => {
      _editingPath.set(false);
      if (!isNonDirectoryPath(target)) {
        _recentPaths.update((list) => [target, ...list.filter((p) => p !== target)].slice(0, 8));
      }
      updateActiveTab((tab) => {
        const p = tab[pane];
        if (p.path === target) {
          const clearingSearch = p.searchQuery.length > 0 || p.searchScope !== "folder";
          if (!clearingSearch && !tab.dualPane) return tab;
          return {
            ...tab,
            activePane: tab.dualPane ? pane : "left",
            [pane]: clearingSearch ? { ...p, searchQuery: "", searchScope: "folder" as const } : p,
          };
        }
        const truncated = p.history.slice(0, p.historyIndex + 1);
        truncated.push(target);
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            path: target,
            history: truncated,
            historyIndex: truncated.length - 1,
            selectedPaths: [],
            selectionAnchor: null,
            selectionFocus: null,
            searchQuery: "",
            searchScope: "folder",
            flatView: "off",
          },
        };
      });
      if (!navOptions?.keepZone) {
        _keyboardZone.set("files");
        if (!isVirtualView(target)) {
          _focusPaneSeq.update((n) => n + 1);
        }
      }
    });
    schedulePersistTabSession();
  }

  function navigateAndSelect(parentDir: string, targetPath: string) {
    const dir = parentDir.trim();
    if (!dir) return;
    const pane = activePane();
    batch(() => {
      _editingPath.set(false);
      if (!isVirtualView(dir)) {
        _recentPaths.update((list) => [dir, ...list.filter((p) => p !== dir)].slice(0, 8));
      }
      updateActiveTab((tab) => {
        const p = tab[pane];
        const sameDir = p.path.toLowerCase() === dir.toLowerCase();
        const history = sameDir ? p.history : [...p.history.slice(0, p.historyIndex + 1), dir];
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            path: dir,
            history,
            historyIndex: sameDir ? p.historyIndex : history.length - 1,
            selectedPaths: [targetPath],
            selectionAnchor: targetPath,
            selectionFocus: targetPath,
            searchQuery: "",
            searchScope: "folder",
            flatView: sameDir ? p.flatView : "off",
          },
        };
      });
      _selectionScrollSeq.update((n) => n + 1);
      if (!isVirtualView(dir)) {
        _focusPaneSeq.update((n) => n + 1);
      }
    });
    schedulePersistTabSession();
  }

  function selectItemsInFolder(folderPath: string, targetPaths: string[]) {
    const clean = targetPaths.map((p) => p.trim()).filter(Boolean);
    if (!folderPath.trim() || clean.length === 0) return false;
    const list = _tabs();
    const cur = activeTab();
    const matchTab =
      (pathsEqual(cur[cur.dualPane ? cur.activePane : "left"].path, folderPath)
        ? cur
        : list.find((t) => pathsEqual(t[t.dualPane ? t.activePane : "left"].path, folderPath))) ??
      null;
    if (!matchTab) return false;
    const targetPane: PaneId = matchTab.dualPane ? matchTab.activePane : "left";
    batch(() => {
      _activeTabId.set(matchTab.id);
      _tabs.update((tabsList) =>
        tabsList.map((tab) =>
          tab.id !== matchTab.id
            ? tab
            : {
                ...tab,
                activePane: tab.dualPane ? targetPane : "left",
                [targetPane]: {
                  ...tab[targetPane],
                  selectedPaths: clean,
                  selectionAnchor: clean[0],
                  selectionFocus: clean[0],
                },
              },
        ),
      );
      _selectionScrollSeq.update((n) => n + 1);
      if (!isVirtualView(folderPath)) {
        _focusPaneSeq.update((n) => n + 1);
      }
    });
    return true;
  }

  function goBack(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    if (!paneCanGoBack(pane)) return;
    batch(() => {
      _editingPath.set(false);
      let nextPath = "";
      updateActiveTab((tab) => {
        const p = tab[pane];
        const idx = p.historyIndex - 1;
        nextPath = p.history[idx];
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            path: nextPath,
            historyIndex: idx,
            selectedPaths: [],
            selectionAnchor: null,
            selectionFocus: null,
            searchQuery: "",
            searchScope: "folder",
            flatView: "off",
          },
        };
      });
      _keyboardZone.set("files");
      if (!isVirtualView(nextPath)) {
        _focusPaneSeq.update((n) => n + 1);
      }
    });
    schedulePersistTabSession();
  }

  function goForward(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    if (!paneCanGoForward(pane)) return;
    batch(() => {
      _editingPath.set(false);
      let nextPath = "";
      updateActiveTab((tab) => {
        const p = tab[pane];
        const idx = p.historyIndex + 1;
        nextPath = p.history[idx];
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            path: nextPath,
            historyIndex: idx,
            selectedPaths: [],
            selectionAnchor: null,
            selectionFocus: null,
            searchQuery: "",
            searchScope: "folder",
            flatView: "off",
          },
        };
      });
      _keyboardZone.set("files");
      if (!isVirtualView(nextPath)) {
        _focusPaneSeq.update((n) => n + 1);
      }
    });
    schedulePersistTabSession();
  }

  function goUp(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const cur = paneState(pane).path;
    const archive = parseArchiveViewPath(cur);
    if (archive) {
      const target = parentArchiveViewPath(cur, FileSystem.parentDir(archive.archivePath));
      if (target) navigate(target, pane);
      return;
    }
    if (isWslDistroRoot(cur)) {
      navigate(LINUX_VIEW_PATH, pane);
      return;
    }
    if (isNonDirectoryPath(cur)) return;
    const parent = FileSystem.parentDir(cur);
    if (parent) navigate(parent, pane);
  }

  function refresh() {
    batch(() => {
      refreshGlobalDrives();
      bumpRefreshTick(undefined, { invalidateFolderSizes: true });
      bumpTrashVersion();
    });
  }

  function openTrash() {
    navigate(TRASH_VIEW_PATH);
  }

  return {
    navigate,
    navigateAndSelect,
    selectItemsInFolder,
    goBack,
    goForward,
    goUp,
    refresh,
    openTrash,
  };
}
