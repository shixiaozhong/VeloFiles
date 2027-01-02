import { batch, computed, signal } from "nsh";
import { FileSystem, type PathSegment } from "explorer-fs";
import { logWarn } from "../../logger";
import { invalidateFolderSizesForDir } from "../folderSizes";
import { features } from "../plugins/extensions/kernel";
import { quickSearchEnabled } from "../prefs";
import { createDiskTreeSessionRegistry } from "../tabsDiskTree";
import {
  isArchiveView,
  isNonDirectoryPath,
  isSettingsView,
  isWslDistroRoot,
  makeTab,
  nextTabId,
  pathSegmentsForPath,
  resolveDefaultOpenPath,
  supportsFlatViewForPath,
  type ClosedTabEntry,
  type ExplorerTab,
  type FlatViewMode,
  type KeyboardZone,
  type PaneId,
  type PaneSearchScope,
  type PaneState,
} from "../tabsHelpers";

export interface CreateTabsStoreOptions {
  windowId: string;
  initialPath?: string;
  selectPath?: string;
  initialTab?: ExplorerTab;
  isPrimary?: boolean;
  skipSessionRestore?: boolean;
}

export function createTabState(options: CreateTabsStoreOptions) {
  const windowId = options.windowId;
  const isPrimary = Boolean(options.isPrimary);

  const {
    pruneDiskTreeSessions,
    getDiskTreeSession,
    setDiskTreeSession,
    updateDiskTreeSession,
    releaseDiskTreeSession,
    clearOwnDiskTreeSessions,
  } = createDiskTreeSessionRegistry();

  const initialDir =
    options.initialTab?.left.path ??
    options.initialPath ??
    (isPrimary ? FileSystem.currentDir() : resolveDefaultOpenPath());
  const firstTab = options.initialTab
    ? { ...options.initialTab, id: nextTabId() }
    : makeTab(initialDir, options.selectPath);

  const _tabs = signal<ExplorerTab[]>([firstTab]);
  const _activeTabId = signal<string>(firstTab.id);
  const _closedTabs = signal<ClosedTabEntry[]>([]);

  const _selectionScrollSeq = signal(options.selectPath ? 1 : 0);
  const _focusPaneSeq = signal(0);
  const paneTextFocus = signal<{ pane: PaneId; composing: boolean } | null>(null);
  const _keyboardZone = signal<KeyboardZone>("files");
  const _recentPaths = signal<string[]>(isNonDirectoryPath(initialDir) ? [] : [initialDir]);
  const _editingPath = signal(false);
  const _leftRefreshTick = signal(0);
  const _rightRefreshTick = signal(0);

  const tabs = () => _tabs();
  const activeTabId = () => _activeTabId();
  const activeTab = computed<ExplorerTab>(() => {
    const id = _activeTabId();
    const list = _tabs();
    return list.find((t) => t.id === id) ?? list[0];
  });

  const canReopenClosedTab = () => _closedTabs().length > 0;
  const closedTabCount = () => _closedTabs().length;
  const dualPaneEnabled = () => activeTab().dualPane;
  const activePane = (): PaneId => (activeTab().dualPane ? activeTab().activePane : "left");
  const paneState = (pane: PaneId): PaneState => activeTab()[pane];
  const currentPaneState = (): PaneState => activeTab()[activePane()];

  const currentPath = () => currentPaneState().path;
  const searchQuery = () => currentPaneState().searchQuery;
  const paneSearchScope = (pane: PaneId): PaneSearchScope =>
    quickSearchEnabled() ? paneState(pane).searchScope : "folder";
  const searchScope = (): PaneSearchScope => paneSearchScope(activePane());
  const paneIsGlobalSearch = (pane: PaneId): boolean =>
    paneSearchScope(pane) === "global" && paneState(pane).searchQuery.trim().length > 0;
  const paneFlatView = (pane: PaneId): FlatViewMode => {
    if (paneIsGlobalSearch(pane) || !supportsFlatViewForPath(paneState(pane).path)) {
      return "off";
    }
    return paneState(pane).flatView;
  };
  const flatView = (): FlatViewMode => paneFlatView(activePane());
  const selectedPaths = () => currentPaneState().selectedPaths;
  const paneCanGoBack = (pane: PaneId) => paneState(pane).historyIndex > 0;
  const paneCanGoForward = (pane: PaneId) =>
    paneState(pane).historyIndex < paneState(pane).history.length - 1;
  const paneCanGoUp = (pane: PaneId) => {
    const cur = paneState(pane).path;
    if (isArchiveView(cur)) return true;
    if (isWslDistroRoot(cur)) return true;
    return !isNonDirectoryPath(cur) && FileSystem.parentDir(cur) !== null;
  };
  const canGoBack = () => paneCanGoBack(activePane());
  const canGoForward = () => paneCanGoForward(activePane());
  const canGoUp = () => paneCanGoUp(activePane());
  const settingsOpen = () => isSettingsView(currentPath());

  const recentPaths = () => _recentPaths();
  const editingPath = () => _editingPath();
  const panePathSegments = (pane: PaneId): PathSegment[] =>
    pathSegmentsForPath(paneState(pane).path);
  const pathSegments = computed<PathSegment[]>(() => pathSegmentsForPath(currentPath()));

  const selectionScrollSeq = () => _selectionScrollSeq();
  const focusPaneSeq = () => _focusPaneSeq();
  const keyboardZone = () => _keyboardZone();
  function setKeyboardZone(zone: KeyboardZone) {
    _keyboardZone.set(zone);
  }
  function requestPaneFocus() {
    _keyboardZone.set("files");
    _focusPaneSeq.update((n) => n + 1);
  }

  function updateActiveTab(updater: (tab: ExplorerTab) => ExplorerTab) {
    const cur = activeTab();
    const next = updater(cur);
    if (next === cur) return;
    const id = cur.id;
    _tabs.update((list) => list.map((t) => (t.id === id ? next : t)));
    pruneDiskTreeSessions(_tabs());
  }

  function updatePane(pane: PaneId, updater: (state: PaneState) => PaneState) {
    updateActiveTab((tab) => {
      const prevPane = tab[pane];
      const nextPane = updater(prevPane);
      return nextPane === prevPane ? tab : { ...tab, [pane]: nextPane };
    });
  }

  function bumpRefreshTick(pane?: PaneId, options?: { invalidateFolderSizes?: boolean }) {
    const tab = activeTab();
    function refreshPane(side: PaneId) {
      const path = tab[side].path;
      if (!isNonDirectoryPath(path)) {
        if (options?.invalidateFolderSizes) invalidateFolderSizesForDir(path);
        for (const f of features()) {
          try { f.invalidate?.(path); }
          catch (err) { logWarn("extensions", "Extension invalidate hook failed", err); }
        }
      }
      const tick = side === "left" ? _leftRefreshTick : _rightRefreshTick;
      tick.update((n) => n + 1);
    }
    batch(() => {
      if (pane !== "right") refreshPane("left");
      if (tab.dualPane && pane !== "left") refreshPane("right");
    });
  }

  function setEditingPath(editing: boolean) {
    _editingPath.set(editing);
  }

  function setFlatView(mode: FlatViewMode, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const cur = paneState(pane);
    if (mode !== "off" && !supportsFlatViewForPath(cur.path)) return;
    if (cur.flatView === mode) return;
    updatePane(pane, (prev) => ({
      ...prev,
      flatView: mode,
      selectedPaths: [],
      selectionAnchor: null,
      selectionFocus: null,
    }));
  }

  return {
    windowId,
    isPrimary,
    getDiskTreeSession,
    setDiskTreeSession,
    updateDiskTreeSession,
    releaseDiskTreeSession,
    clearOwnDiskTreeSessions,
    canReopenClosedTab,
    closedTabCount,
    tabs,
    activeTabId,
    activeTab,
    dualPaneEnabled,
    activePane,
    paneState,
    currentPaneState,
    currentPath,
    searchQuery,
    paneSearchScope,
    searchScope,
    paneIsGlobalSearch,
    paneFlatView,
    flatView,
    setFlatView,
    selectedPaths,
    paneCanGoBack,
    paneCanGoForward,
    paneCanGoUp,
    canGoBack,
    canGoForward,
    canGoUp,
    settingsOpen,
    recentPaths,
    editingPath,
    panePathSegments,
    pathSegments,
    selectionScrollSeq,
    focusPaneSeq,
    keyboardZone,
    paneTextFocus,
    setKeyboardZone,
    requestPaneFocus,
    updateActiveTab,
    updatePane,
    bumpRefreshTick,
    setEditingPath,
    _tabs,
    _activeTabId,
    _closedTabs,
    _selectionScrollSeq,
    _focusPaneSeq,
    _keyboardZone,
    _recentPaths,
    _editingPath,
    _leftRefreshTick,
    _rightRefreshTick,
    pruneDiskTreeSessions,
  };
}
