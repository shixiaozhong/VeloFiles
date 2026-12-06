// Tabs, dual-pane state, directory listing resources, selection, and navigation.
import { batch, computed, LayoutAnimation, reduceMotion, resource, signal, Storage } from "nsh";
import {
  FileSystem,
  type DirListing,
  type FileEntry,
  type PathSegment,
  type QuickAccessItem,
} from "explorer-fs";
import { OsShell, type DriveInfo } from "os-shell";
import { DiskTree } from "disk-tree";
import { QuickSearch } from "quick-search";
import { localizedTagLabel, t } from "../i18n";
import { folderTitleFromPath, groupEntries, sortEntries } from "../format";
import {
  ARCHIVE_VIEW_PREFIX,
  archiveViewPath,
  buildArchiveBreadcrumbs,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  parentArchiveViewPath,
  parseArchiveViewPath,
} from "../archivePath";
import { folderSizeFor, folderSizesVersion, invalidateFolderSizesForDir } from "./folderSizes";
import {
  defaultOpenLocation,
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
  type DefaultOpenLocation,
  type GridIconSize,
  type GroupByKey,
  type ViewMode,
} from "./prefs";
import type { SortDir, SortKey } from "../format";
import { isTagView, tagColorFromPath, tagDef, taggedPathsForColor, tagsVersion } from "./tags";

export type PaneId = "left" | "right";
export type KeyboardZone = "files" | "sidebar-grid" | "sidebar-favorites" | "sidebar-tree";

/** Virtual path representing the Home overview page. */
export const HOME_VIEW_PATH = "home://";
/** Virtual path representing the full-page Arke-style Settings tab. */
export const SETTINGS_VIEW_PATH = "settings://";
/** Virtual path representing the in-app Recycle Bin / Trash view. */
export const TRASH_VIEW_PATH = "trash://";
/** Virtual path prefix representing a DiskTree space analyzer tab. */
export const DISK_TREE_PREFIX = "disktree://";
export const diskTreeViewPath = (rootPath: string) => `${DISK_TREE_PREFIX}${rootPath}`;
export const isDiskTreeView = (path: string) => path.startsWith(DISK_TREE_PREFIX);
export const diskTreeTargetFromPath = (path: string): string | null =>
  isDiskTreeView(path) ? path.slice(DISK_TREE_PREFIX.length) : null;

export const isHomeView = (path: string) => path === HOME_VIEW_PATH;
export const isSettingsView = (path: string) => path === SETTINGS_VIEW_PATH;
export const isTrashView = (path: string) => path === TRASH_VIEW_PATH;
export const isVirtualView = (path: string) =>
  isHomeView(path) || isSettingsView(path) || isTrashView(path) || isDiskTreeView(path);
export const isNonDirectoryPath = (path: string) =>
  isVirtualView(path) || isTagView(path) || isArchiveView(path);
export {
  ARCHIVE_VIEW_PREFIX,
  archiveViewPath,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  parseArchiveViewPath,
};

export interface DiskTreeTabSession {
  scanId: number;
  rootPath: string;
  includeHidden: boolean;
  apparentSize: boolean;
  focusedPath: string;
  listTab: "items" | "largest";
  filterQuery: string;
  selectedCategory: string | null;
}

const _diskTreeSessions = new Map<string, DiskTreeTabSession>();

function tabStillHasDiskTreeRoot(tab: ExplorerTab, rootPath: string): boolean {
  const expected = rootPath.toLowerCase();
  const leftRoot = diskTreeTargetFromPath(tab.left.path);
  if (leftRoot !== null && leftRoot.toLowerCase() === expected) {
    return true;
  }
  if (tab.dualPane) {
    const rightRoot = diskTreeTargetFromPath(tab.right.path);
    if (rightRoot !== null && rightRoot.toLowerCase() === expected) {
      return true;
    }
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

export function getDiskTreeSession(tabId: string): DiskTreeTabSession | undefined {
  return _diskTreeSessions.get(tabId);
}

const _leftGridColumnCount = signal(6);
const _rightGridColumnCount = signal(6);
export const paneGridColumnCount = (pane: PaneId) =>
  pane === "left" ? _leftGridColumnCount() : _rightGridColumnCount();
export const gridColumnCount = () => paneGridColumnCount(activePane());
export function setPaneGridColumnCount(pane: PaneId, cols: number) {
  const clamped = Math.max(2, Math.min(14, Math.floor(cols)));
  if (pane === "left") {
    _leftGridColumnCount.set(clamped);
  } else {
    _rightGridColumnCount.set(clamped);
  }
}
export function setGridColumnCount(cols: number) {
  setPaneGridColumnCount(activePane(), cols);
}

export function setDiskTreeSession(tabId: string, session: DiskTreeTabSession): void {
  const prev = _diskTreeSessions.get(tabId);
  if (prev && prev.scanId !== session.scanId) {
    DiskTree.releaseScan(prev.scanId);
  }
  _diskTreeSessions.set(tabId, session);
}

export function updateDiskTreeSession(
  tabId: string,
  patch: Partial<
    Pick<DiskTreeTabSession, "focusedPath" | "listTab" | "filterQuery" | "selectedCategory">
  >,
): void {
  const cur = _diskTreeSessions.get(tabId);
  if (!cur) return;
  _diskTreeSessions.set(tabId, { ...cur, ...patch });
}

export function releaseDiskTreeSession(tabId: string): void {
  const cur = _diskTreeSessions.get(tabId);
  if (!cur) return;
  _diskTreeSessions.delete(tabId);
  DiskTree.releaseScan(cur.scanId);
}

export function clearAllDiskTreeSessions(): void {
  _diskTreeSessions.clear();
  DiskTree.cancelAll();
}

export type PaneSearchScope = "folder" | "global";

export interface GlobalSearchMeta {
  loading: boolean;
  query: string;
  elapsedMs: number;
  totalIndexed: number;
  hitCount: number;
}

export interface PaneState {
  path: string;
  history: string[];
  historyIndex: number;
  selectedPaths: string[];
  selectionAnchor: string | null;
  selectionFocus: string | null;
  searchQuery: string;
  searchScope: PaneSearchScope;
}

export interface ExplorerTab {
  id: string;
  pinned: boolean;
  dualPane: boolean;
  activePane: PaneId;
  left: PaneState;
  right: PaneState;
}

function makePane(initialPath: string): PaneState {
  return {
    path: initialPath,
    history: [initialPath],
    historyIndex: 0,
    selectedPaths: [],
    selectionAnchor: null,
    selectionFocus: null,
    searchQuery: "",
    searchScope: "folder",
  };
}

let nextTabNumber = 1;
function makeTab(initialPath: string): ExplorerTab {
  return {
    id: `tab-${nextTabNumber++}`,
    pinned: false,
    dualPane: false,
    activePane: "left",
    left: makePane(initialPath),
    right: makePane(FileSystem.homeDir()),
  };
}

const initialDir = FileSystem.currentDir();
const _tabs = signal<ExplorerTab[]>([makeTab(initialDir)]);
const _activeTabId = signal<string>(_tabs()[0].id);

const TAB_SESSION_KEY = "explorer.session.v1";
const MAX_CLOSED_TABS = 20;

interface SavedTabSnapshot {
  pinned: boolean;
  dualPane: boolean;
  activePane: PaneId;
  leftPath: string;
  rightPath: string;
}

interface SavedTabSession {
  activeIndex: number;
  tabs: SavedTabSnapshot[];
}

interface ClosedTabEntry extends SavedTabSnapshot {
  index: number;
}

const _closedTabs = signal<ClosedTabEntry[]>([]);
export const canReopenClosedTab = () => _closedTabs().length > 0;
export const closedTabCount = () => _closedTabs().length;

let userMutatedTabs = false;
let sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;

function snapshotTab(tab: ExplorerTab): SavedTabSnapshot {
  return {
    pinned: tab.pinned,
    dualPane: tab.dualPane,
    activePane: tab.activePane,
    leftPath: tab.left.path,
    rightPath: tab.right.path,
  };
}

function isTransientPath(path: string): boolean {
  return isSettingsView(path) || isDiskTreeView(path) || isArchiveView(path);
}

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
    writeTabSessionNow();
  }, 150);
}

export function stopTabSessionTimer() {
  if (sessionPersistTimer !== null) {
    clearTimeout(sessionPersistTimer);
    sessionPersistTimer = null;
  }
}

export function flushTabSession() {
  stopTabSessionTimer();
  if (userMutatedTabs || !restoreTabsOnStartup()) {
    writeTabSessionNow();
  }
}

async function hydrateTabSession(): Promise<void> {
  try {
    const [, raw] = await Promise.all([prefsHydrated, Storage.getItem(TAB_SESSION_KEY)]);
    if (!raw || !restoreTabsOnStartup() || userMutatedTabs) return;
    const parsed = JSON.parse(raw) as Partial<SavedTabSession>;
    if (!Array.isArray(parsed?.tabs) || parsed.tabs.length === 0) return;

    const realPathSet = new Set<string>();
    for (const snap of parsed.tabs) {
      if (typeof snap?.leftPath === "string" && snap.leftPath.trim() && !isNonDirectoryPath(snap.leftPath)) {
        realPathSet.add(snap.leftPath);
      }
      if (snap?.dualPane && typeof snap.rightPath === "string" && snap.rightPath.trim() && !isNonDirectoryPath(snap.rightPath)) {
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

    if (userMutatedTabs || !restoreTabsOnStartup()) return;

    const resolveRestoredPath = (p: unknown): string | null => {
      if (typeof p !== "string" || !p.trim()) return null;
      if (isTransientPath(p)) return null;
      if (isHomeView(p) || isTagView(p) || isTrashView(p)) return p;
      return validDirs.has(p.toLowerCase()) ? p : null;
    };

    const targetIdx = typeof parsed.activeIndex === "number" ? parsed.activeIndex : 0;
    const restored: ExplorerTab[] = [];
    let restoredActiveIdx = 0;

    parsed.tabs.forEach((s, idx) => {
      const leftPath = resolveRestoredPath(s?.leftPath);
      const rightPath = s?.dualPane ? resolveRestoredPath(s.rightPath) : null;
      const primaryLeft = leftPath ?? rightPath;
      if (!primaryLeft) return;

      const hasRight = Boolean(s?.dualPane && leftPath && rightPath);
      const tab: ExplorerTab = {
        id: `tab-${nextTabNumber++}`,
        pinned: Boolean(s?.pinned),
        dualPane: hasRight,
        activePane: hasRight && s?.activePane === "right" ? "right" : "left",
        left: makePane(primaryLeft),
        right: makePane(hasRight && rightPath ? rightPath : FileSystem.homeDir()),
      };
      if (idx === targetIdx) restoredActiveIdx = restored.length;
      restored.push(tab);
    });

    if (restored.length > 0) {
      batch(() => {
        _tabs.set(restored);
        _activeTabId.set(restored[restoredActiveIdx].id);
      });
    }
  } catch {
    // Ignore corrupt or unavailable saved session data.
  }
}

void hydrateTabSession();
const _selectionScrollSeq = signal(0);
const _focusPaneSeq = signal(0);
const _keyboardZone = signal<KeyboardZone>("files");
const _recentPaths = signal<string[]>([initialDir]);
const _editingPath = signal(false);
const _leftRefreshTick = signal(0);
const _rightRefreshTick = signal(0);
const _quickAccess = signal<QuickAccessItem[]>(FileSystem.quickAccess());
const _drives = signal<DriveInfo[]>(OsShell.drives());

export const tabs = () => _tabs();
export const activeTabId = () => _activeTabId();
export const activeTab = computed<ExplorerTab>(() => {
  const id = _activeTabId();
  const list = _tabs();
  return list.find((t) => t.id === id) ?? list[0];
});

export const dualPaneEnabled = () => activeTab().dualPane;
export const activePane = (): PaneId => (activeTab().dualPane ? activeTab().activePane : "left");
export const paneState = (pane: PaneId): PaneState => activeTab()[pane];
export const currentPaneState = (): PaneState => activeTab()[activePane()];

export const currentPath = () => currentPaneState().path;
export const searchQuery = () => currentPaneState().searchQuery;
export const paneSearchScope = (pane: PaneId): PaneSearchScope =>
  quickSearchEnabled() ? paneState(pane).searchScope : "folder";
export const searchScope = (): PaneSearchScope => paneSearchScope(activePane());
export const paneIsGlobalSearch = (pane: PaneId): boolean =>
  paneSearchScope(pane) === "global" && paneState(pane).searchQuery.trim().length > 0;
export const selectedPaths = () => currentPaneState().selectedPaths;
export const paneCanGoBack = (pane: PaneId) => paneState(pane).historyIndex > 0;
export const paneCanGoForward = (pane: PaneId) =>
  paneState(pane).historyIndex < paneState(pane).history.length - 1;
export const paneCanGoUp = (pane: PaneId) => {
  const cur = paneState(pane).path;
  if (isArchiveView(cur)) return true;
  return !isNonDirectoryPath(cur) && FileSystem.parentDir(cur) !== null;
};
export const canGoBack = () => paneCanGoBack(activePane());
export const canGoForward = () => paneCanGoForward(activePane());
export const canGoUp = () => paneCanGoUp(activePane());
export const settingsOpen = () => isSettingsView(currentPath());

export const recentPaths = () => _recentPaths();
export const editingPath = () => _editingPath();
export const quickAccessItems = () => _quickAccess();
export const drives = () => _drives();

export function pathSegmentsForPath(cur: string): PathSegment[] {
  const archive = parseArchiveViewPath(cur);
  if (archive) {
    const parent = FileSystem.parentDir(archive.archivePath);
    const hostSegs = parent ? FileSystem.pathSegments(parent) : [];
    return buildArchiveBreadcrumbs(archive.archivePath, archive.innerPath, hostSegs);
  }
  return isNonDirectoryPath(cur) ? [] : FileSystem.pathSegments(cur);
}

export const panePathSegments = (pane: PaneId): PathSegment[] =>
  pathSegmentsForPath(paneState(pane).path);

export const pathSegments = computed<PathSegment[]>(() => pathSegmentsForPath(currentPath()));

async function loadPaneListing(path: string, hidden: boolean): Promise<DirListing> {
  const archive = parseArchiveViewPath(path);
  if (archive) {
    return FileSystem.listArchiveDir(archive.archivePath, archive.innerPath);
  }
  const tagColor = tagColorFromPath(path);
  if (tagColor) {
    const entries = await FileSystem.statEntries(taggedPathsForColor(tagColor));
    return { path, entries };
  }
  return FileSystem.listDir(path, hidden);
}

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

interface GlobalSearchResultPayload {
  query: string;
  entries: FileEntry[];
  elapsedMs: number;
  totalIndexed: number;
}

const _leftGlobalRetryTick = signal(0);
const _rightGlobalRetryTick = signal(0);
let leftGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;
let rightGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;

async function runPaneGlobalSearch(
  pane: PaneId,
  rawQuery: string,
  currentDir: string,
): Promise<GlobalSearchResultPayload> {
  const q = rawQuery.trim();
  if (!q) {
    return { query: "", entries: [], elapsedMs: 0, totalIndexed: 0 };
  }
  const st = QuickSearch.status();
  if (st.state === "idle") {
    QuickSearch.startIndex([]);
  }
  const dirArg = isNonDirectoryPath(currentDir) ? "" : currentDir;
  const res = QuickSearch.search(q, "files", dirArg, 200);
  const fileHits = res.items.filter((h) => h.kind === "file" || h.kind === "folder");

  if (fileHits.length === 0 && res.totalIndexed === 0 && QuickSearch.status().state === "indexing") {
    if (pane === "left") {
      if (leftGlobalRetryTimer !== null) clearTimeout(leftGlobalRetryTimer);
      leftGlobalRetryTimer = setTimeout(() => {
        leftGlobalRetryTimer = null;
        _leftGlobalRetryTick.update((n) => n + 1);
      }, 350);
    } else {
      if (rightGlobalRetryTimer !== null) clearTimeout(rightGlobalRetryTimer);
      rightGlobalRetryTimer = setTimeout(() => {
        rightGlobalRetryTimer = null;
        _rightGlobalRetryTick.update((n) => n + 1);
      }, 350);
    }
  }

  const statList =
    fileHits.length > 0 ? await FileSystem.statEntries(fileHits.map((h) => h.path)) : [];
  const statByPath = new Map<string, FileEntry>();
  for (const e of statList) {
    statByPath.set(e.path.toLowerCase(), e);
  }

  const entries: FileEntry[] = fileHits.map((h) => {
    const existing = statByPath.get(h.path.toLowerCase());
    if (existing) return existing;
    return {
      name: h.name,
      path: h.path,
      isDir: h.kind === "folder",
      kind: h.kind === "folder" ? "folder" : "file",
      size: 0,
      modifiedMs: 0,
      extension: h.extension,
      isHidden: false,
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

export function paneGlobalSearchMeta(pane: PaneId): GlobalSearchMeta {
  const res = pane === "left" ? _leftGlobalSearch : _rightGlobalSearch;
  const val = res();
  return {
    loading: res.state() === "pending",
    query: paneState(pane).searchQuery.trim(),
    elapsedMs: val?.elapsedMs ?? 0,
    totalIndexed: val?.totalIndexed ?? QuickSearch.status().indexedFiles,
    hitCount: val?.entries.length ?? 0,
  };
}

export function paneListingState(pane: PaneId) {
  if (paneIsGlobalSearch(pane)) {
    return pane === "left" ? _leftGlobalSearch.state() : _rightGlobalSearch.state();
  }
  return pane === "left" ? _leftListing.state() : _rightListing.state();
}

export function paneListingError(pane: PaneId): string | null {
  const err = pane === "left" ? _leftListing.error() : _rightListing.error();
  if (!err) return null;
  return err instanceof Error ? err.message : String(err);
}

const _leftRawEntries = computed<FileEntry[]>(() => _leftListing()?.entries ?? []);
const _rightRawEntries = computed<FileEntry[]>(() => _rightListing()?.entries ?? []);

export const paneViewMode = (pane: PaneId): ViewMode => viewModeForPath(paneState(pane).path);
export const paneGridSize = (pane: PaneId): GridIconSize => gridSizeForPath(paneState(pane).path);
export const paneSortKey = (pane: PaneId): SortKey => sortKeyForPath(paneState(pane).path);
export const paneSortDir = (pane: PaneId): SortDir => sortDirForPath(paneState(pane).path);
export const paneGroupBy = (pane: PaneId): GroupByKey => groupByForPath(paneState(pane).path);

export const viewMode = (): ViewMode => viewModeForPath(currentPath());
export const gridSize = (): GridIconSize => gridSizeForPath(currentPath());
export const sortKey = (): SortKey => sortKeyForPath(currentPath());
export const sortDir = (): SortDir => sortDirForPath(currentPath());
export const groupBy = (): GroupByKey => groupByForPath(currentPath());

export function setViewMode(mode: ViewMode, pane?: PaneId) {
  setFolderViewMode(pane ? paneState(pane).path : currentPath(), mode);
}

export function setGridSize(size: GridIconSize, pane?: PaneId) {
  setFolderGridSize(pane ? paneState(pane).path : currentPath(), size);
}

export function setSort(key: SortKey, pane?: PaneId) {
  setFolderSort(pane ? paneState(pane).path : currentPath(), key);
}

export function setSortDirection(dir: SortDir, pane?: PaneId) {
  setFolderSortDirection(pane ? paneState(pane).path : currentPath(), dir);
}

export function setGroupBy(key: GroupByKey, pane?: PaneId) {
  setFolderGroupBy(pane ? paneState(pane).path : currentPath(), key);
}

function orderPaneEntries(path: string, list: FileEntry[], searchQuery: string): FileEntry[] {
  const q = searchQuery.trim().toLowerCase();
  const filtered = q ? list.filter((e) => e.name.toLowerCase().includes(q)) : list;
  const key = sortKeyForPath(path);
  const dir = sortDirForPath(path);
  const group = groupByForPath(path);
  const needsFolderSizes = key === "size" || group === "size";
  let sizeLookup: ((entry: FileEntry) => number | null) | undefined;
  if (needsFolderSizes) {
    void folderSizesVersion();
    sizeLookup = (e) => folderSizeFor(e.path, e.modifiedMs)?.bytes ?? null;
  }
  const sorted = sortEntries(filtered, key, dir, sizeLookup);
  if (group === "none") return sorted;
  return groupEntries(sorted, group, sizeLookup).flatMap((g) => g.items);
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

export function paneVisibleEntries(pane: PaneId): FileEntry[] {
  return pane === "left" ? _leftVisibleEntries() : _rightVisibleEntries();
}

export const listingState = () => paneListingState(activePane());
export const listingError = () => paneListingError(activePane());
export const rawEntries = () => (activePane() === "left" ? _leftRawEntries() : _rightRawEntries());
export const visibleEntries = () => paneVisibleEntries(activePane());

export const selectedEntries = computed<FileEntry[]>(() => {
  const set = new Set(selectedPaths());
  if (set.size === 0) return [];
  return visibleEntries().filter((e) => set.has(e.path));
});

export const primarySelectedEntry = computed<FileEntry | null>(() => {
  const sel = selectedEntries();
  if (sel.length === 0) return null;
  const focus = paneState(activePane()).selectionFocus;
  if (focus) {
    const focused = sel.find((e) => e.path === focus);
    if (focused) return focused;
  }
  return sel[0];
});

export const selectionScrollSeq = () => _selectionScrollSeq();
export const focusPaneSeq = () => _focusPaneSeq();
export const keyboardZone = () => _keyboardZone();
export function setKeyboardZone(zone: KeyboardZone) {
  _keyboardZone.set(zone);
}
export function requestPaneFocus() {
  _keyboardZone.set("files");
  _focusPaneSeq.update((n) => n + 1);
}

// Internal mutators shared with actions.ts
export function updateActiveTab(updater: (tab: ExplorerTab) => ExplorerTab) {
  const id = activeTab().id;
  _tabs.update((list) => list.map((t) => (t.id === id ? updater(t) : t)));
  pruneDiskTreeSessions(_tabs());
}

export function updatePane(pane: PaneId, updater: (state: PaneState) => PaneState) {
  updateActiveTab((tab) => ({
    ...tab,
    [pane]: updater(tab[pane]),
  }));
}

export function bumpRefreshTick(pane?: PaneId) {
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

export function setActivePane(pane: PaneId) {
  _keyboardZone.set("files");
  if (!activeTab().dualPane || activeTab().activePane === pane) return;
  batch(() => {
    _editingPath.set(false);
    updateActiveTab((tab) => ({ ...tab, activePane: pane }));
  });
  schedulePersistTabSession();
}

export function switchActivePane() {
  if (!activeTab().dualPane) return;
  const next: PaneId = activeTab().activePane === "left" ? "right" : "left";
  batch(() => {
    setActivePane(next);
    _focusPaneSeq.update((n) => n + 1);
  });
}

export function swapDualPanes() {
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

export function syncPaneToOther(sourcePane: PaneId) {
  if (!activeTab().dualPane) return;
  const targetPane: PaneId = sourcePane === "left" ? "right" : "left";
  const srcPath = paneState(sourcePane).path;
  if (!srcPath) return;
  navigate(srcPath, targetPane);
}

/** True when a path can live inside a Dual Pane split (excludes full-page virtual views). */
export function isSplitEligiblePath(path: string): boolean {
  return !isSettingsView(path) && !isTrashView(path) && !isDiskTreeView(path);
}

/** True when a tab can be dragged/merged into another tab as a Dual Pane side. */
export function canTabMergeIntoDualPane(tab: ExplorerTab): boolean {
  return !tab.dualPane && isSplitEligiblePath(tab.left.path);
}

/** True when a tab can accept another tab merged into it as a Dual Pane side. */
export function canTabAcceptSplit(tab: ExplorerTab): boolean {
  const curPath = tab.dualPane ? tab[tab.activePane].path : tab.left.path;
  return isSplitEligiblePath(curPath);
}

/**
 * Merges `sourceTabId` into `targetTabId` as a Dual Pane side (`"left"` or `"right"`),
 * preserving the dragged tab's path and history and removing the source tab from the tab bar.
 */
export function mergeTabIntoDualPane(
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
            return {
              ...t,
              activePane: side,
              [side]: incomingPane,
            };
          }
          return side === "left"
            ? {
                ...t,
                dualPane: true,
                activePane: "left",
                left: incomingPane,
                right: t.left,
              }
            : {
                ...t,
                dualPane: true,
                activePane: "right",
                left: t.left,
                right: incomingPane,
              };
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

/** Detaches one side of a Dual Pane tab into its own standalone tab right next to the current tab. */
export function splitPaneToNewTab(pane: PaneId = "right", targetTabId?: string): boolean {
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
    id: `tab-${nextTabNumber++}`,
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
          nextList.push({
            ...t,
            dualPane: false,
            activePane: "left",
            left: remainingPane,
          });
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

export function toggleDualPane() {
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

export function navigate(
  nextPath: string,
  targetPane?: PaneId,
  options?: { keepZone?: boolean },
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
    if (!options?.keepZone) {
      _keyboardZone.set("files");
      if (!isVirtualView(target)) {
        _focusPaneSeq.update((n) => n + 1);
      }
    }
  });
  schedulePersistTabSession();
}

/** Navigates to `parentDir` and selects `targetPath` inside the active pane. */
export function navigateAndSelect(parentDir: string, targetPath: string) {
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

export function goBack(targetPane?: PaneId) {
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

export function goForward(targetPane?: PaneId) {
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

export function goUp(targetPane?: PaneId) {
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

const _trashVersion = signal(0);
export const trashVersion = () => _trashVersion();
export function bumpTrashVersion() {
  _trashVersion.update((n) => n + 1);
}

export function refresh() {
  batch(() => {
    _drives.set(OsShell.drives());
    bumpRefreshTick();
    bumpTrashVersion();
  });
}

export function openTrash() {
  navigate(TRASH_VIEW_PATH);
}

export function resolveDefaultOpenPath(loc: DefaultOpenLocation = defaultOpenLocation()): string {
  if (loc === "home") return HOME_VIEW_PATH;
  if (loc === "user") return FileSystem.homeDir();
  const match = FileSystem.quickAccess().find((item) => item.id === loc);
  return match?.path || HOME_VIEW_PATH;
}

export function openNewTab(path?: string) {
  const tab = makeTab(path ?? resolveDefaultOpenPath());
  batch(() => {
    _tabs.update((list) => [...list, tab]);
    _activeTabId.set(tab.id);
    _editingPath.set(false);
    _keyboardZone.set("files");
  });
  schedulePersistTabSession();
}

/** Focuses an existing Settings tab if open, otherwise opens a new Settings tab. */
export function openSettings() {
  const existing = _tabs().find((t) =>
    isSettingsView(t.dualPane ? t[t.activePane].path : t.left.path),
  );
  if (existing) {
    selectTab(existing.id);
    return;
  }
  openNewTab(SETTINGS_VIEW_PATH);
}

/** Closes the Settings tab when open (or navigates back to Home if it is the sole tab). */
export function closeSettings() {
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

/** Focuses an existing DiskTree tab for `targetPath` or opens one in a new tab. */
export function openDiskTree(targetPath?: string) {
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

/** Closes the active DiskTree tab (or navigates back/Home if it is the sole tab). */
export function closeDiskTree() {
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

/** Cancels active DiskTree scans and closes any open DiskTree tabs (e.g. when disabled in Settings). */
export function closeAllDiskTreeTabs() {
  clearAllDiskTreeSessions();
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

export function closeTab(id: string) {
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

export function reopenClosedTab() {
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
    id: `tab-${nextTabNumber++}`,
    pinned: entry.pinned,
    dualPane: entry.dualPane,
    activePane: entry.activePane,
    left: makePane(leftPath),
    right: makePane(rightPath),
  };
  const currentList = _tabs();
  const insertAt = Math.max(0, Math.min(entry.index, currentList.length));
  const nextList = [...currentList.slice(0, insertAt), restoredTab, ...currentList.slice(insertAt)];
  batch(() => {
    _closedTabs.set(stack.slice(0, -1));
    _tabs.set(nextList);
    _activeTabId.set(restoredTab.id);
    _editingPath.set(false);
  });
  schedulePersistTabSession();
}

export function selectTab(id: string) {
  batch(() => {
    _activeTabId.set(id);
    _editingPath.set(false);
    _keyboardZone.set("files");
  });
  schedulePersistTabSession();
}

export function togglePinTab(id: string) {
  _tabs.update((list) =>
    list.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)),
  );
  schedulePersistTabSession();
}

export function duplicateTab(id: string) {
  const src = _tabs().find((t) => t.id === id);
  if (!src) return;
  const copy: ExplorerTab = {
    id: `tab-${nextTabNumber++}`,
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

function paneTitle(path: string): string {
  if (isSettingsView(path)) return t("common.settings");
  if (isTrashView(path)) return t("common.recycleBin");
  const dtTarget = diskTreeTargetFromPath(path);
  if (dtTarget !== null) return t("tabs.diskTreePrefix", { name: folderTitleFromPath(dtTarget) });
  const archive = parseArchiveViewPath(path);
  if (archive) {
    return archive.innerPath
      ? folderTitleFromPath(archive.innerPath)
      : folderTitleFromPath(archive.archivePath);
  }
  const tagColor = tagColorFromPath(path);
  if (tagColor) return t("tags.tagTitle", { label: localizedTagLabel(tagDef(tagColor).id) });
  return isHomeView(path) ? t("common.home") : folderTitleFromPath(path);
}

export function tabTitle(tab: ExplorerTab): string {
  if (tab.dualPane) {
    const leftTitle = paneTitle(tab.left.path);
    const rightTitle = paneTitle(tab.right.path);
    return leftTitle === rightTitle ? leftTitle : `${leftTitle} | ${rightTitle}`;
  }
  return paneTitle(tab.left.path);
}

export function setSearchQuery(query: string) {
  updatePane(activePane(), (p) => ({ ...p, searchQuery: query }));
}

export function setSearchScope(scope: PaneSearchScope, targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  const resolved: PaneSearchScope = scope === "global" && quickSearchEnabled() ? "global" : "folder";
  updatePane(pane, (p) => (p.searchScope === resolved ? p : { ...p, searchScope: resolved }));
}

export function toggleSearchScope(targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  setSearchScope(paneSearchScope(pane) === "global" ? "folder" : "global", pane);
}

export function clearSearch(targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  updatePane(pane, (p) => ({ ...p, searchQuery: "", searchScope: "folder" }));
}

export function selectOnly(path: string, targetPane?: PaneId) {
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

export function toggleSelect(path: string, targetPane?: PaneId) {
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
          selectionAnchor: exists ? (p.selectionAnchor === path ? nextFocus : p.selectionAnchor) : path,
          selectionFocus: nextFocus,
        },
      };
    });
  });
}

/** Selects a contiguous range from the anchor item to `targetPath` (Shift+Click / Shift+Arrow). */
export function selectRange(targetPath: string, targetPane?: PaneId, additive = false) {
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

/** Moves the active selection cursor by `delta` entries (Arrow keys), optionally extending range. */
export function moveSelection(delta: number, extend = false, targetPane?: PaneId) {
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
    if (extend) {
      selectRange(target.path, pane, false);
    } else {
      selectOnly(target.path, pane);
    }
    _selectionScrollSeq.update((n) => n + 1);
  });
}

/** Jumps selection to the first or last visible entry (Home / End). */
export function selectEdge(edge: "first" | "last", extend = false, targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  const list = paneVisibleEntries(pane);
  if (list.length === 0) return;
  const target = edge === "first" ? list[0] : list[list.length - 1];
  batch(() => {
    if (extend) {
      selectRange(target.path, pane, false);
    } else {
      selectOnly(target.path, pane);
    }
    _selectionScrollSeq.update((n) => n + 1);
  });
}

/** Drop only entries actually moved from a pane, retaining selections that can be retried. */
export function removePathsFromSelection(paths: string[]) {
  const moved = new Set(paths.map((path) => path.toLowerCase()));
  const retained = (path: string) => !moved.has(path.toLowerCase());
  function prune(pane: PaneState): PaneState {
    const selectedPaths = pane.selectedPaths.filter(retained);
    if (selectedPaths.length === pane.selectedPaths.length) return pane;
    const fallback = selectedPaths[0] ?? null;
    return {
      ...pane,
      selectedPaths,
      selectionFocus: pane.selectionFocus && retained(pane.selectionFocus) ? pane.selectionFocus : fallback,
      selectionAnchor: pane.selectionAnchor && retained(pane.selectionAnchor) ? pane.selectionAnchor : fallback,
    };
  }
  _tabs.update((tabs) => tabs.map((tab) => {
    const left = prune(tab.left);
    const right = prune(tab.right);
    return left === tab.left && right === tab.right ? tab : { ...tab, left, right };
  }));
}

export function clearSelection(targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  updatePane(pane, (p) =>
    p.selectedPaths.length === 0 && !p.selectionAnchor && !p.selectionFocus
      ? p
      : { ...p, selectedPaths: [], selectionAnchor: null, selectionFocus: null },
  );
}

export function selectAll() {
  const pane = activePane();
  const all = paneVisibleEntries(pane).map((e) => e.path);
  updatePane(pane, (p) => ({
    ...p,
    selectedPaths: all,
    selectionAnchor: all[0] ?? null,
    selectionFocus: all[all.length - 1] ?? null,
  }));
}

export function setEditingPath(editing: boolean) {
  _editingPath.set(editing);
}
