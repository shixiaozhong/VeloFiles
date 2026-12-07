// Per-window Explorer tabs, dual-pane state, directory listings, selection, and navigation store.
import { batch, computed, LayoutAnimation, reduceMotion, resource, signal, Storage } from "nsh";
import { FileSystem, type FileEntry, type PathSegment } from "explorer-fs";
import { DiskTree } from "disk-tree";
import { QuickSearch } from "quick-search";
import { invalidateFolderSizesForDir } from "./folderSizes";
import {
  diskTreeEnabled,
  gridSizeForPath,
  groupByForPath,
  prefsHydrated,
  quickSearchEnabled,
  restoreTabsOnStartup,
  setFolderGridSize,
  setFolderGroupBy,
  setFolderSort,
  setFolderSortDirection,
  setFolderViewMode,
  showHidden,
  sortDirForPath,
  sortKeyForPath,
  viewModeForPath,
  type GridIconSize,
  type GroupByKey,
  type ViewMode,
} from "./prefs";
import type { SortDir, SortKey } from "../format";
import { isTagView, tagsVersion } from "./tags";
import {
  bumpTrashVersion,
  canTabAcceptSplit,
  canTabMergeIntoDualPane,
  diskTreeTargetFromPath,
  diskTreeViewPath,
  HOME_VIEW_PATH,
  isArchiveView,
  isDiskTreeView,
  isNonDirectoryPath,
  isSettingsView,
  isTransientPath,
  isVirtualView,
  loadPaneListing,
  makePane,
  makeTab,
  MAX_CLOSED_TABS,
  nextTabId,
  orderPaneEntries,
  parentArchiveViewPath,
  parseArchiveViewPath,
  pathSegmentsForPath,
  refreshGlobalDrives,
  resolveDefaultOpenPath,
  SETTINGS_VIEW_PATH,
  snapshotTab,
  TAB_SESSION_KEY,
  TRASH_VIEW_PATH,
  type ClosedTabEntry,
  type DiskTreeTabSession,
  type ExplorerTab,
  type GlobalSearchMeta,
  type KeyboardZone,
  type PaneId,
  type PaneSearchScope,
  type PaneState,
  type SavedTabSession,
  type SavedTabSnapshot,
} from "./tabsHelpers";

interface GlobalSearchResultPayload {
  query: string;
  entries: FileEntry[];
  elapsedMs: number;
  totalIndexed: number;
}

export interface CreateTabsStoreOptions {
  windowId: string;
  initialPath?: string;
  selectPath?: string;
  initialTab?: ExplorerTab;
  isPrimary?: boolean;
}

export function createTabsStore(options: CreateTabsStoreOptions) {
  const windowId = options.windowId;
  const isPrimary = Boolean(options.isPrimary);

  const _diskTreeSessions = new Map<string, DiskTreeTabSession>();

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

  function pruneDiskTreeSessions(tabList: ExplorerTab[]) {
    if (_diskTreeSessions.size === 0) return;
    for (const [tabId, session] of Array.from(_diskTreeSessions.entries())) {
      const tab = tabList.find((t) => t.id === tabId);
      if (!tab || !tabStillHasDiskTreeRoot(tab, session.rootPath)) {
        _diskTreeSessions.delete(tabId);
        DiskTree.releaseScan(session.scanId);
      }
    }
  }

  function getDiskTreeSession(tabId: string): DiskTreeTabSession | undefined {
    return _diskTreeSessions.get(tabId);
  }

  function setDiskTreeSession(tabId: string, session: DiskTreeTabSession): void {
    const prev = _diskTreeSessions.get(tabId);
    if (prev && prev.scanId !== session.scanId) {
      DiskTree.releaseScan(prev.scanId);
    }
    _diskTreeSessions.set(tabId, session);
  }

  function updateDiskTreeSession(
    tabId: string,
    patch: Partial<
      Pick<DiskTreeTabSession, "focusedPath" | "listTab" | "filterQuery" | "selectedCategory">
    >,
  ): void {
    const cur = _diskTreeSessions.get(tabId);
    if (!cur) return;
    _diskTreeSessions.set(tabId, { ...cur, ...patch });
  }

  function releaseDiskTreeSession(tabId: string): void {
    const cur = _diskTreeSessions.get(tabId);
    if (!cur) return;
    _diskTreeSessions.delete(tabId);
    DiskTree.releaseScan(cur.scanId);
  }

  function clearOwnDiskTreeSessions(): void {
    for (const session of _diskTreeSessions.values()) {
      DiskTree.releaseScan(session.scanId);
    }
    _diskTreeSessions.clear();
  }

  const _leftGridColumnCount = signal(6);
  const _rightGridColumnCount = signal(6);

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

  let userMutatedTabs = Boolean(options.initialPath || options.initialTab);
  let sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function buildSavedSessionPayload(): SavedTabSession | null {
    const list = _tabs();
    const curId = _activeTabId();
    const kept: SavedTabSnapshot[] = [];
    let activeIndex = 0;

    for (const tab of list) {
      const activePath = tab.dualPane ? tab[tab.activePane].path : tab.left.path;
      if (isTransientPath(activePath)) continue;
      if (tab.id === curId) activeIndex = kept.length;
      const snap = snapshotTab(tab);
      kept.push({
        ...snap,
        leftPath: isTransientPath(snap.leftPath) ? HOME_VIEW_PATH : snap.leftPath,
        rightPath: isTransientPath(snap.rightPath) ? HOME_VIEW_PATH : snap.rightPath,
      });
    }

    if (kept.length === 0) return null;
    return { activeIndex, tabs: kept };
  }

  function writeTabSessionNow() {
    if (!isPrimary) return;
    if (!restoreTabsOnStartup()) {
      void Storage.removeItem(TAB_SESSION_KEY).catch(() => {});
      return;
    }
    const payload = buildSavedSessionPayload();
    if (!payload) return;
    void Storage.setItem(TAB_SESSION_KEY, JSON.stringify(payload)).catch(() => {});
  }

  function schedulePersistTabSession() {
    userMutatedTabs = true;
    if (!isPrimary || disposed) return;
    if (sessionPersistTimer !== null) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = null;
    }
    if (!restoreTabsOnStartup()) {
      void Storage.removeItem(TAB_SESSION_KEY).catch(() => {});
      return;
    }
    sessionPersistTimer = setTimeout(() => {
      sessionPersistTimer = null;
      if (!disposed) writeTabSessionNow();
    }, 150);
  }

  function stopTabSessionTimer() {
    if (sessionPersistTimer !== null) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = null;
    }
  }

  function flushTabSession() {
    stopTabSessionTimer();
    if (!isPrimary) return;
    if (userMutatedTabs || !restoreTabsOnStartup()) {
      writeTabSessionNow();
    }
  }

  async function hydrateTabSession(): Promise<void> {
    if (!isPrimary || options.initialPath || options.initialTab) return;
    try {
      const [, raw] = await Promise.all([prefsHydrated, Storage.getItem(TAB_SESSION_KEY)]);
      if (disposed || !raw || !restoreTabsOnStartup() || userMutatedTabs) return;
      const parsed = JSON.parse(raw) as Partial<SavedTabSession>;
      if (!Array.isArray(parsed?.tabs) || parsed.tabs.length === 0) return;

      const realPathSet = new Set<string>();
      for (const snap of parsed.tabs) {
        if (
          typeof snap?.leftPath === "string" &&
          snap.leftPath.trim() &&
          !isNonDirectoryPath(snap.leftPath)
        ) {
          realPathSet.add(snap.leftPath);
        }
        if (
          snap?.dualPane &&
          typeof snap.rightPath === "string" &&
          snap.rightPath.trim() &&
          !isNonDirectoryPath(snap.rightPath)
        ) {
          realPathSet.add(snap.rightPath);
        }
      }

      const validDirs = new Set<string>();
      if (realPathSet.size > 0) {
        const existing = await FileSystem.statEntries(Array.from(realPathSet));
        for (const entry of existing) {
          if (entry.isDir) validDirs.add(entry.path.toLowerCase());
        }
      }

      if (disposed || userMutatedTabs || !restoreTabsOnStartup()) return;

      const resolveValidPath = (rawPath: unknown): string => {
        if (typeof rawPath !== "string" || !rawPath.trim()) return HOME_VIEW_PATH;
        if (isTransientPath(rawPath)) return HOME_VIEW_PATH;
        if (isNonDirectoryPath(rawPath)) return rawPath;
        return validDirs.has(rawPath.toLowerCase()) ? rawPath : HOME_VIEW_PATH;
      };

      const restored: ExplorerTab[] = parsed.tabs.slice(0, 24).map((snap) => {
        const leftPath = resolveValidPath(snap?.leftPath);
        const dualPane = Boolean(snap?.dualPane);
        const rightPath = dualPane ? resolveValidPath(snap?.rightPath) : FileSystem.homeDir();
        return {
          id: nextTabId(),
          pinned: Boolean(snap?.pinned),
          dualPane,
          activePane: dualPane && snap?.activePane === "right" ? "right" : "left",
          left: makePane(leftPath),
          right: makePane(rightPath),
        };
      });

      if (restored.length === 0) return;
      const idx =
        typeof parsed.activeIndex === "number"
          ? Math.max(0, Math.min(restored.length - 1, Math.floor(parsed.activeIndex)))
          : 0;

      batch(() => {
        _tabs.set(restored);
        _activeTabId.set(restored[idx].id);
        _editingPath.set(false);
      });
    } catch {
      // Ignore corrupt or unavailable saved session data.
    }
  }

  void hydrateTabSession();

  const _selectionScrollSeq = signal(0);
  const _focusPaneSeq = signal(0);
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

  const paneGridColumnCount = (pane: PaneId) =>
    pane === "left" ? _leftGridColumnCount() : _rightGridColumnCount();
  const gridColumnCount = () => paneGridColumnCount(activePane());
  function setPaneGridColumnCount(pane: PaneId, cols: number) {
    const clamped = Math.max(2, Math.min(14, Math.floor(cols)));
    if (pane === "left") _leftGridColumnCount.set(clamped);
    else _rightGridColumnCount.set(clamped);
  }
  function setGridColumnCount(cols: number) {
    setPaneGridColumnCount(activePane(), cols);
  }

  const currentPath = () => currentPaneState().path;
  const searchQuery = () => currentPaneState().searchQuery;
  const paneSearchScope = (pane: PaneId): PaneSearchScope =>
    quickSearchEnabled() ? paneState(pane).searchScope : "folder";
  const searchScope = (): PaneSearchScope => paneSearchScope(activePane());
  const paneIsGlobalSearch = (pane: PaneId): boolean =>
    paneSearchScope(pane) === "global" && paneState(pane).searchQuery.trim().length > 0;
  const selectedPaths = () => currentPaneState().selectedPaths;
  const paneCanGoBack = (pane: PaneId) => paneState(pane).historyIndex > 0;
  const paneCanGoForward = (pane: PaneId) =>
    paneState(pane).historyIndex < paneState(pane).history.length - 1;
  const paneCanGoUp = (pane: PaneId) => {
    const cur = paneState(pane).path;
    if (isArchiveView(cur)) return true;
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

  const _leftListing = resource(
    () =>
      isVirtualView(activeTab().left.path)
        ? undefined
        : {
            path: activeTab().left.path,
            hidden: showHidden(),
            tick: _leftRefreshTick(),
            tagVer: isTagView(activeTab().left.path) ? tagsVersion() : 0,
          },
    async (req) => loadPaneListing(req.path, req.hidden),
  );

  const _rightListing = resource(
    () =>
      activeTab().dualPane && !isVirtualView(activeTab().right.path)
        ? {
            path: activeTab().right.path,
            hidden: showHidden(),
            tick: _rightRefreshTick(),
            tagVer: isTagView(activeTab().right.path) ? tagsVersion() : 0,
          }
        : undefined,
    async (req) => loadPaneListing(req.path, req.hidden),
  );

  const _leftGlobalRetryTick = signal(0);
  const _rightGlobalRetryTick = signal(0);
  let leftGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let rightGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;

  async function runPaneGlobalSearch(
    pane: PaneId,
    rawQuery: string,
    dirHint: string,
  ): Promise<GlobalSearchResultPayload> {
    const q = rawQuery.trim();
    if (!q) {
      return { query: "", entries: [], elapsedMs: 0, totalIndexed: 0 };
    }
    const st = await QuickSearch.statusAsync();
    if (st.state === "idle" || st.state === "standby") {
      QuickSearch.startIndex([]);
    }
    const dirArg = isNonDirectoryPath(dirHint) ? "" : dirHint;
    let res = await QuickSearch.searchAsync(q, "files", dirArg, 200);
    let fileHits = res.items.filter((h) => h.kind === "file" || h.kind === "folder");

    if (fileHits.length === 0 && !disposed) {
      const latestSt = await QuickSearch.statusAsync();
      if (
        res.totalIndexed === 0 &&
        latestSt.state === "ready" &&
        latestSt.indexedFiles > 0 &&
        !disposed
      ) {
        res = await QuickSearch.searchAsync(q, "files", dirArg, 200);
        fileHits = res.items.filter((h) => h.kind === "file" || h.kind === "folder");
      }
      if (
        fileHits.length === 0 &&
        (latestSt.state === "indexing" ||
          latestSt.state === "standby" ||
          latestSt.state === "idle") &&
        !disposed
      ) {
        if (latestSt.state === "idle" || latestSt.state === "standby") {
          QuickSearch.startIndex([]);
        }
        if (pane === "left") {
          if (leftGlobalRetryTimer) clearTimeout(leftGlobalRetryTimer);
          leftGlobalRetryTimer = setTimeout(() => {
            leftGlobalRetryTimer = null;
            if (!disposed) _leftGlobalRetryTick.update((n) => n + 1);
          }, 450);
        } else {
          if (rightGlobalRetryTimer) clearTimeout(rightGlobalRetryTimer);
          rightGlobalRetryTimer = setTimeout(() => {
            rightGlobalRetryTimer = null;
            if (!disposed) _rightGlobalRetryTick.update((n) => n + 1);
          }, 450);
        }
      }
    }

    if (fileHits.length === 0) {
      return {
        query: q,
        entries: [],
        elapsedMs: res.elapsedMs,
        totalIndexed: res.totalIndexed,
      };
    }

    const stats = await FileSystem.statEntries(fileHits.map((h) => h.path));
    const statMap = new Map<string, FileEntry>();
    for (const entry of stats) {
      statMap.set(entry.path.toLowerCase(), entry);
    }

    const entries: FileEntry[] = fileHits.map((h) => {
      const found = statMap.get(h.path.toLowerCase());
      if (found) return found;
      return {
        name: h.name,
        path: h.path,
        isDir: h.kind === "folder",
        size: 0,
        modifiedMs: 0,
        extension: h.extension,
        isHidden: false,
        kind: h.kind === "folder" ? "folder" : "file",
      };
    });

    return {
      query: q,
      entries,
      elapsedMs: res.elapsedMs,
      totalIndexed: res.totalIndexed,
    };
  }

  const _leftGlobalSearch = resource(
    () => {
      const left = activeTab().left;
      const q = left.searchQuery.trim();
      if (!quickSearchEnabled() || left.searchScope !== "global" || !q) return undefined;
      return {
        query: q,
        dir: left.path,
        tick: _leftRefreshTick(),
        retry: _leftGlobalRetryTick(),
      };
    },
    async (req) => runPaneGlobalSearch("left", req.query, req.dir),
  );

  const _rightGlobalSearch = resource(
    () => {
      const tab = activeTab();
      const right = tab.right;
      const q = right.searchQuery.trim();
      if (!tab.dualPane || !quickSearchEnabled() || right.searchScope !== "global" || !q) {
        return undefined;
      }
      return {
        query: q,
        dir: right.path,
        tick: _rightRefreshTick(),
        retry: _rightGlobalRetryTick(),
      };
    },
    async (req) => runPaneGlobalSearch("right", req.query, req.dir),
  );

  function paneGlobalSearchMeta(pane: PaneId): GlobalSearchMeta {
    const res = pane === "left" ? _leftGlobalSearch : _rightGlobalSearch;
    const val = res();
    return {
      loading: res.state() === "pending",
      query: paneState(pane).searchQuery.trim(),
      elapsedMs: val?.elapsedMs ?? 0,
      totalIndexed: val?.totalIndexed ?? 0,
      hitCount: val?.entries.length ?? 0,
    };
  }

  function paneListingState(pane: PaneId) {
    if (paneIsGlobalSearch(pane)) {
      return pane === "left" ? _leftGlobalSearch.state() : _rightGlobalSearch.state();
    }
    return pane === "left" ? _leftListing.state() : _rightListing.state();
  }

  function paneListingError(pane: PaneId): string | null {
    const err = pane === "left" ? _leftListing.error() : _rightListing.error();
    if (!err) return null;
    return err instanceof Error ? err.message : String(err);
  }

  const _leftRawEntries = computed<FileEntry[]>(() => _leftListing()?.entries ?? []);
  const _rightRawEntries = computed<FileEntry[]>(() => _rightListing()?.entries ?? []);

  const paneViewMode = (pane: PaneId): ViewMode =>
    paneIsGlobalSearch(pane) ? "details" : viewModeForPath(paneState(pane).path);
  const paneGridSize = (pane: PaneId): GridIconSize => gridSizeForPath(paneState(pane).path);
  const paneSortKey = (pane: PaneId): SortKey => sortKeyForPath(paneState(pane).path);
  const paneSortDir = (pane: PaneId): SortDir => sortDirForPath(paneState(pane).path);
  const paneGroupBy = (pane: PaneId): GroupByKey => groupByForPath(paneState(pane).path);

  const viewMode = (): ViewMode => paneViewMode(activePane());
  const gridSize = (): GridIconSize => gridSizeForPath(currentPath());
  const sortKey = (): SortKey => sortKeyForPath(currentPath());
  const sortDir = (): SortDir => sortDirForPath(currentPath());
  const groupBy = (): GroupByKey => groupByForPath(currentPath());

  function setViewMode(mode: ViewMode, pane?: PaneId) {
    setFolderViewMode(pane ? paneState(pane).path : currentPath(), mode);
  }
  function setGridSize(size: GridIconSize, pane?: PaneId) {
    setFolderGridSize(pane ? paneState(pane).path : currentPath(), size);
  }
  function setSort(key: SortKey, pane?: PaneId) {
    setFolderSort(pane ? paneState(pane).path : currentPath(), key);
  }
  function setSortDirection(dir: SortDir, pane?: PaneId) {
    setFolderSortDirection(pane ? paneState(pane).path : currentPath(), dir);
  }
  function setGroupBy(key: GroupByKey, pane?: PaneId) {
    setFolderGroupBy(pane ? paneState(pane).path : currentPath(), key);
  }

  const _leftVisibleEntries = computed<FileEntry[]>(() => {
    if (paneIsGlobalSearch("left")) {
      return _leftGlobalSearch()?.entries ?? [];
    }
    const left = activeTab().left;
    return orderPaneEntries(left.path, _leftRawEntries(), left.searchQuery);
  });

  const _rightVisibleEntries = computed<FileEntry[]>(() => {
    if (paneIsGlobalSearch("right")) {
      return _rightGlobalSearch()?.entries ?? [];
    }
    const right = activeTab().right;
    return orderPaneEntries(right.path, _rightRawEntries(), right.searchQuery);
  });

  function paneVisibleEntries(pane: PaneId): FileEntry[] {
    return pane === "left" ? _leftVisibleEntries() : _rightVisibleEntries();
  }

  const listingState = () => paneListingState(activePane());
  const listingError = () => paneListingError(activePane());
  const rawEntries = () => (activePane() === "left" ? _leftRawEntries() : _rightRawEntries());
  const visibleEntries = () => paneVisibleEntries(activePane());

  const selectedEntries = computed<FileEntry[]>(() => {
    const set = new Set(selectedPaths());
    if (set.size === 0) return [];
    return visibleEntries().filter((e) => set.has(e.path));
  });

  const primarySelectedEntry = computed<FileEntry | null>(() => {
    const sel = selectedEntries();
    if (sel.length === 0) return null;
    const focus = paneState(activePane()).selectionFocus;
    if (focus) {
      const focused = sel.find((e) => e.path === focus);
      if (focused) return focused;
    }
    return sel[0];
  });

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
    const id = activeTab().id;
    _tabs.update((list) => list.map((t) => (t.id === id ? updater(t) : t)));
    pruneDiskTreeSessions(_tabs());
  }

  function updatePane(pane: PaneId, updater: (state: PaneState) => PaneState) {
    updateActiveTab((tab) => ({
      ...tab,
      [pane]: updater(tab[pane]),
    }));
  }

  function bumpRefreshTick(pane?: PaneId) {
    const tab = activeTab();
    batch(() => {
      if (pane !== "right") {
        if (!isNonDirectoryPath(tab.left.path)) invalidateFolderSizesForDir(tab.left.path);
        _leftRefreshTick.update((n) => n + 1);
      }
      if (pane !== "left") {
        if (!isNonDirectoryPath(tab.right.path)) invalidateFolderSizesForDir(tab.right.path);
        _rightRefreshTick.update((n) => n + 1);
      }
    });
  }

  function setActivePane(pane: PaneId) {
    _keyboardZone.set("files");
    if (!activeTab().dualPane || activeTab().activePane === pane) return;
    batch(() => {
      _editingPath.set(false);
      updateActiveTab((tab) => ({ ...tab, activePane: pane }));
    });
    schedulePersistTabSession();
  }

  function switchActivePane() {
    if (!activeTab().dualPane) return;
    const next: PaneId = activeTab().activePane === "left" ? "right" : "left";
    batch(() => {
      setActivePane(next);
      _focusPaneSeq.update((n) => n + 1);
    });
  }

  function swapDualPanes() {
    if (!activeTab().dualPane) return;
    batch(() => {
      _editingPath.set(false);
      updateActiveTab((tab) => ({
        ...tab,
        left: tab.right,
        right: tab.left,
      }));
    });
    schedulePersistTabSession();
  }

  function syncPaneToOther(sourcePane: PaneId) {
    if (!activeTab().dualPane) return;
    const targetPane: PaneId = sourcePane === "left" ? "right" : "left";
    const srcPath = paneState(sourcePane).path;
    if (!srcPath) return;
    navigate(srcPath, targetPane);
  }

  function mergeTabIntoDualPane(
    sourceTabId: string,
    targetTabId: string,
    side: PaneId = "right",
  ): boolean {
    if (sourceTabId === targetTabId) return false;
    const list = _tabs();
    const sourceTab = list.find((t) => t.id === sourceTabId);
    const targetTab = list.find((t) => t.id === targetTabId);
    if (!sourceTab || !targetTab) return false;
    if (!canTabMergeIntoDualPane(sourceTab) || !canTabAcceptSplit(targetTab)) return false;

    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }

    const incomingPane: PaneState = {
      ...sourceTab.left,
      history: [...sourceTab.left.history],
      selectedPaths: [],
      selectionAnchor: null,
      selectionFocus: null,
    };

    batch(() => {
      _editingPath.set(false);
      _tabs.update((curList) =>
        curList
          .filter((t) => t.id !== sourceTabId)
          .map((t) => {
            if (t.id !== targetTabId) return t;
            if (t.dualPane) {
              return { ...t, activePane: side, [side]: incomingPane };
            }
            return side === "left"
              ? { ...t, dualPane: true, activePane: "left", left: incomingPane, right: t.left }
              : { ...t, dualPane: true, activePane: "right", left: t.left, right: incomingPane };
          }),
      );
      _activeTabId.set(targetTabId);
      pruneDiskTreeSessions(_tabs());
      _keyboardZone.set("files");
      _focusPaneSeq.update((n) => n + 1);
    });
    schedulePersistTabSession();
    return true;
  }

  function splitPaneToNewTab(pane: PaneId = "right", targetTabId?: string): boolean {
    const id = targetTabId ?? activeTab().id;
    const list = _tabs();
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const tab = list[idx];
    if (!tab.dualPane) return false;

    const detachedPane: PaneState = {
      ...tab[pane],
      history: [...tab[pane].history],
      selectedPaths: [],
      selectionAnchor: null,
      selectionFocus: null,
    };
    const remainingPane: PaneState = tab[pane === "right" ? "left" : "right"];
    const newTab: ExplorerTab = {
      id: nextTabId(),
      pinned: false,
      dualPane: false,
      activePane: "left",
      left: detachedPane,
      right: makePane(FileSystem.homeDir()),
    };

    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }

    batch(() => {
      _editingPath.set(false);
      _tabs.update((curList) => {
        const nextList: ExplorerTab[] = [];
        for (const t of curList) {
          if (t.id === id) {
            nextList.push({ ...t, dualPane: false, activePane: "left", left: remainingPane });
            nextList.push(newTab);
          } else {
            nextList.push(t);
          }
        }
        return nextList;
      });
      _activeTabId.set(newTab.id);
      pruneDiskTreeSessions(_tabs());
      _keyboardZone.set("files");
      _focusPaneSeq.update((n) => n + 1);
    });
    schedulePersistTabSession();
    return true;
  }

  function toggleDualPane() {
    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    updateActiveTab((tab) => {
      const nextDual = !tab.dualPane;
      return {
        ...tab,
        dualPane: nextDual,
        activePane: nextDual ? tab.activePane : "left",
        right: nextDual ? makePane(tab.left.path) : tab.right,
      };
    });
    schedulePersistTabSession();
  }

  function navigate(
    nextPath: string,
    targetPane?: PaneId,
    navOptions?: { keepZone?: boolean },
  ) {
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
    const parent = FileSystem.parentDir(cur);
    if (parent) navigate(parent, pane);
  }

  function refresh() {
    batch(() => {
      refreshGlobalDrives();
      bumpRefreshTick();
      bumpTrashVersion();
    });
  }

  function openTrash() {
    navigate(TRASH_VIEW_PATH);
  }

  function openNewTab(path?: string) {
    const tab = makeTab(path ?? resolveDefaultOpenPath());
    batch(() => {
      _tabs.update((list) => [...list, tab]);
      _activeTabId.set(tab.id);
      _editingPath.set(false);
      _keyboardZone.set("files");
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
    const root =
      candidate && !isNonDirectoryPath(candidate) ? candidate : FileSystem.currentDir();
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

  function closeTab(id: string) {
    const list = _tabs();
    if (list.length <= 1) return;
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const closed = list[idx];
    const nextList = list.filter((t) => t.id !== id);
    batch(() => {
      if (closed.dualPane || !isSettingsView(closed.left.path)) {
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

  /** Removes `id` from this window (only when 2+ tabs exist) and returns a detached copy for a new window. */
  function detachTab(id: string): ExplorerTab | null {
    const list = _tabs();
    if (list.length <= 1) return null;
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    const target = list[idx];
    const nextList = list.filter((t) => t.id !== id);
    batch(() => {
      _tabs.set(nextList);
      if (_activeTabId() === id) {
        const fallback = nextList[Math.min(idx, nextList.length - 1)];
        _activeTabId.set(fallback.id);
      }
    });
    pruneDiskTreeSessions(nextList);
    schedulePersistTabSession();
    return {
      ...target,
      id: nextTabId(),
      pinned: false,
      left: { ...target.left, history: [...target.left.history], selectedPaths: [] },
      right: { ...target.right, history: [...target.right.history], selectedPaths: [] },
    };
  }

  function reopenClosedTab() {
    const stack = _closedTabs();
    if (stack.length === 0) return;
    const entry = stack[stack.length - 1];
    const resolvePath = (p: string): string => {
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
    const insertAt = Math.max(0, Math.min(entry.index, currentList.length));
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
    _tabs.update((list) => list.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)));
    schedulePersistTabSession();
  }

  function duplicateTab(id: string) {
    const src = _tabs().find((t) => t.id === id);
    if (!src) return;
    const copy: ExplorerTab = {
      id: nextTabId(),
      pinned: false,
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

  function setSearchQuery(query: string) {
    updatePane(activePane(), (p) => ({ ...p, searchQuery: query }));
  }

  function setSearchScope(scope: PaneSearchScope, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const resolved: PaneSearchScope =
      scope === "global" && quickSearchEnabled() ? "global" : "folder";
    updatePane(pane, (p) => (p.searchScope === resolved ? p : { ...p, searchScope: resolved }));
  }

  function toggleSearchScope(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    setSearchScope(paneSearchScope(pane) === "global" ? "folder" : "global", pane);
  }

  function clearSearch(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    updatePane(pane, (p) => ({ ...p, searchQuery: "", searchScope: "folder" }));
  }

  function selectOnly(path: string, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => ({
        ...tab,
        activePane: tab.dualPane ? pane : "left",
        [pane]: {
          ...tab[pane],
          selectedPaths: [path],
          selectionAnchor: path,
          selectionFocus: path,
        },
      }));
    });
  }

  function toggleSelect(path: string, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => {
        const p = tab[pane];
        const exists = p.selectedPaths.includes(path);
        const nextPaths = exists
          ? p.selectedPaths.filter((item) => item !== path)
          : [...p.selectedPaths, path];
        const nextFocus = exists ? (nextPaths[nextPaths.length - 1] ?? null) : path;
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            selectedPaths: nextPaths,
            selectionAnchor: exists
              ? p.selectionAnchor === path
                ? nextFocus
                : p.selectionAnchor
              : path,
            selectionFocus: nextFocus,
          },
        };
      });
    });
  }

  function selectRange(targetPath: string, targetPane?: PaneId, additive = false) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    const p = paneState(pane);
    const targetIdx = list.findIndex((e) => e.path === targetPath);
    if (targetIdx === -1) {
      selectOnly(targetPath, pane);
      return;
    }

    const anchorPath = p.selectionAnchor ?? p.selectedPaths[0] ?? null;
    const anchorIdx = anchorPath ? list.findIndex((e) => e.path === anchorPath) : -1;
    if (anchorIdx === -1) {
      selectOnly(targetPath, pane);
      return;
    }

    const lo = Math.min(anchorIdx, targetIdx);
    const hi = Math.max(anchorIdx, targetIdx);
    const rangePaths = list.slice(lo, hi + 1).map((e) => e.path);

    let nextPaths = rangePaths;
    if (additive && p.selectedPaths.length > 0) {
      const merged = new Set(p.selectedPaths);
      for (const item of rangePaths) merged.add(item);
      nextPaths = Array.from(merged);
    }

    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => ({
        ...tab,
        activePane: tab.dualPane ? pane : "left",
        [pane]: {
          ...tab[pane],
          selectedPaths: nextPaths,
          selectionAnchor: anchorPath,
          selectionFocus: targetPath,
        },
      }));
    });
  }

  function moveSelection(delta: number, extend = false, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    if (list.length === 0) return;

    const p = paneState(pane);
    const focusPath = p.selectionFocus ?? p.selectedPaths[p.selectedPaths.length - 1] ?? null;
    const curIdx = focusPath ? list.findIndex((e) => e.path === focusPath) : -1;

    let nextIdx: number;
    if (curIdx === -1) {
      nextIdx = delta >= 0 ? 0 : list.length - 1;
    } else {
      nextIdx = Math.max(0, Math.min(list.length - 1, curIdx + delta));
    }

    const target = list[nextIdx];
    if (!target) return;

    batch(() => {
      if (extend) selectRange(target.path, pane, false);
      else selectOnly(target.path, pane);
      _selectionScrollSeq.update((n) => n + 1);
    });
  }

  function selectEdge(edge: "first" | "last", extend = false, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    if (list.length === 0) return;
    const target = edge === "first" ? list[0] : list[list.length - 1];
    batch(() => {
      if (extend) selectRange(target.path, pane, false);
      else selectOnly(target.path, pane);
      _selectionScrollSeq.update((n) => n + 1);
    });
  }

  function removePathsFromSelection(paths: string[]) {
    const moved = new Set(paths.map((path) => path.toLowerCase()));
    const retained = (path: string) => !moved.has(path.toLowerCase());
    function prune(pane: PaneState): PaneState {
      const selectedPaths = pane.selectedPaths.filter(retained);
      if (selectedPaths.length === pane.selectedPaths.length) return pane;
      const fallback = selectedPaths[0] ?? null;
      return {
        ...pane,
        selectedPaths,
        selectionFocus:
          pane.selectionFocus && retained(pane.selectionFocus) ? pane.selectionFocus : fallback,
        selectionAnchor:
          pane.selectionAnchor && retained(pane.selectionAnchor) ? pane.selectionAnchor : fallback,
      };
    }
    _tabs.update((list) =>
      list.map((tab) => {
        const left = prune(tab.left);
        const right = prune(tab.right);
        return left === tab.left && right === tab.right ? tab : { ...tab, left, right };
      }),
    );
  }

  function clearSelection(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    updatePane(pane, (p) =>
      p.selectedPaths.length === 0 && !p.selectionAnchor && !p.selectionFocus
        ? p
        : { ...p, selectedPaths: [], selectionAnchor: null, selectionFocus: null },
    );
  }

  function selectAll() {
    const pane = activePane();
    const all = paneVisibleEntries(pane).map((e) => e.path);
    updatePane(pane, (p) => ({
      ...p,
      selectedPaths: all,
      selectionAnchor: all[0] ?? null,
      selectionFocus: all[all.length - 1] ?? null,
    }));
  }

  function setEditingPath(editing: boolean) {
    _editingPath.set(editing);
  }

  function dispose() {
    disposed = true;
    stopTabSessionTimer();
    if (leftGlobalRetryTimer !== null) {
      clearTimeout(leftGlobalRetryTimer);
      leftGlobalRetryTimer = null;
    }
    if (rightGlobalRetryTimer !== null) {
      clearTimeout(rightGlobalRetryTimer);
      rightGlobalRetryTimer = null;
    }
    clearOwnDiskTreeSessions();
  }

  return {
    windowId,
    isPrimary,
    getDiskTreeSession,
    setDiskTreeSession,
    updateDiskTreeSession,
    releaseDiskTreeSession,
    clearOwnDiskTreeSessions,
    paneGridColumnCount,
    gridColumnCount,
    setPaneGridColumnCount,
    setGridColumnCount,
    canReopenClosedTab,
    closedTabCount,
    stopTabSessionTimer,
    flushTabSession,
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
    paneGlobalSearchMeta,
    paneListingState,
    paneListingError,
    paneViewMode,
    paneGridSize,
    paneSortKey,
    paneSortDir,
    paneGroupBy,
    viewMode,
    gridSize,
    sortKey,
    sortDir,
    groupBy,
    setViewMode,
    setGridSize,
    setSort,
    setSortDirection,
    setGroupBy,
    paneVisibleEntries,
    listingState,
    listingError,
    rawEntries,
    visibleEntries,
    selectedEntries,
    primarySelectedEntry,
    selectionScrollSeq,
    focusPaneSeq,
    keyboardZone,
    setKeyboardZone,
    requestPaneFocus,
    updateActiveTab,
    updatePane,
    bumpRefreshTick,
    setActivePane,
    switchActivePane,
    swapDualPanes,
    syncPaneToOther,
    mergeTabIntoDualPane,
    splitPaneToNewTab,
    toggleDualPane,
    navigate,
    navigateAndSelect,
    goBack,
    goForward,
    goUp,
    refresh,
    openTrash,
    openNewTab,
    openSettings,
    closeSettings,
    openDiskTree,
    closeDiskTree,
    closeOwnDiskTreeTabs,
    closeTab,
    detachTab,
    reopenClosedTab,
    selectTab,
    togglePinTab,
    duplicateTab,
    setSearchQuery,
    setSearchScope,
    toggleSearchScope,
    clearSearch,
    selectOnly,
    toggleSelect,
    selectRange,
    moveSelection,
    selectEdge,
    removePathsFromSelection,
    clearSelection,
    selectAll,
    setEditingPath,
    dispose,
  };
}

export type TabsStore = ReturnType<typeof createTabsStore>;
