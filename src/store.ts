// Central state store for NSH File Explorer.
// Signals stay private; components read accessors and call named actions.
import { batch, computed, LayoutAnimation, reduceMotion, resource, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  FileSystem,
  type DriveInfo,
  type FileEntry,
  type PathSegment,
  type QuickAccessItem,
} from "nsh-file-explorer-native";
import { folderTitleFromPath, sortEntries, type SortDir, type SortKey } from "./format";

export type ViewMode = "details" | "grid";
export type PaneId = "left" | "right";
export type IconStyle = "lucide" | "system";

/** Virtual path representing the Arke-style Home overview page. */
export const HOME_VIEW_PATH = "home://";
export const isHomeView = (path: string) => path === HOME_VIEW_PATH;

export interface PaneState {
  path: string;
  history: string[];
  historyIndex: number;
  selectedPaths: string[];
  searchQuery: string;
}

export interface ExplorerTab {
  id: string;
  pinned: boolean;
  dualPane: boolean;
  activePane: PaneId;
  left: PaneState;
  right: PaneState;
}

export interface ClipboardState {
  mode: "copy" | "cut";
  paths: string[];
}

export type ExplorerDialog =
  | { kind: "newFolder" }
  | { kind: "newFile" }
  | { kind: "rename"; entry: FileEntry };

export interface Notice {
  message: string;
  isError?: boolean;
}

function makePane(initialPath: string): PaneState {
  return {
    path: initialPath,
    history: [initialPath],
    historyIndex: 0,
    selectedPaths: [],
    searchQuery: "",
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
const _viewMode = signal<ViewMode>("details");
const _sortKey = signal<SortKey>("name");
const _sortDir = signal<SortDir>("asc");
const _showHidden = signal(false);
const _iconStyle = signal<IconStyle>("lucide");
const _settingsOpen = signal(false);
const _sidebarOpen = signal(true);
const _detailsOpen = signal(false);
const _sidebarWidth = signal(224);
const _detailsWidth = signal(268);
const _recentPaths = signal<string[]>([initialDir]);
const _clipboard = signal<ClipboardState | null>(null);
const _dialog = signal<ExplorerDialog | null>(null);
const _notice = signal<Notice | null>(null);
const _editingPath = signal(false);
const _refreshTick = signal(0);

const _quickAccess = signal<QuickAccessItem[]>(FileSystem.quickAccess());
const _drives = signal<DriveInfo[]>(FileSystem.drives());

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
function showNotice(message: string, isError = false) {
  if (noticeTimer) clearTimeout(noticeTimer);
  _notice.set({ message, isError });
  noticeTimer = setTimeout(() => {
    _notice.set(null);
    noticeTimer = null;
  }, 4000);
}

// Public read-only accessors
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
export const selectedPaths = () => currentPaneState().selectedPaths;
export const canGoBack = () => currentPaneState().historyIndex > 0;
export const canGoForward = () =>
  currentPaneState().historyIndex < currentPaneState().history.length - 1;
export const canGoUp = () => !isHomeView(currentPath()) && FileSystem.parentDir(currentPath()) !== null;

export const viewMode = () => _viewMode();
export const sortKey = () => _sortKey();
export const sortDir = () => _sortDir();
export const showHidden = () => _showHidden();
export const iconStyle = () => _iconStyle();
export const settingsOpen = () => _settingsOpen();
export const sidebarOpen = () => _sidebarOpen();
export const detailsOpen = () => _detailsOpen();
export const sidebarWidth = () => _sidebarWidth();
export const detailsWidth = () => _detailsWidth();
export const recentPaths = () => _recentPaths();
export const clipboard = () => _clipboard();
export const activeDialog = () => _dialog();
export const notice = () => _notice();
export const editingPath = () => _editingPath();
export const quickAccessItems = () => _quickAccess();
export const drives = () => _drives();

export const pathSegments = computed<PathSegment[]>(() =>
  isHomeView(currentPath()) ? [] : FileSystem.pathSegments(currentPath()),
);

// Left pane directory listing resource (skipped when on the Home overview page)
const _leftListing = resource(
  () =>
    isHomeView(activeTab().left.path)
      ? undefined
      : {
          path: activeTab().left.path,
          hidden: _showHidden(),
          tick: _refreshTick(),
        },
  async (req) => FileSystem.listDir(req.path, req.hidden),
);

// Right pane directory listing resource (only active while dualPane is enabled and not on Home)
const _rightListing = resource(
  () =>
    activeTab().dualPane && !isHomeView(activeTab().right.path)
      ? {
          path: activeTab().right.path,
          hidden: _showHidden(),
          tick: _refreshTick(),
        }
      : undefined,
  async (req) => FileSystem.listDir(req.path, req.hidden),
);

export function paneListingState(pane: PaneId) {
  return pane === "left" ? _leftListing.state() : _rightListing.state();
}

export function paneListingError(pane: PaneId): string | null {
  const err = pane === "left" ? _leftListing.error() : _rightListing.error();
  if (!err) return null;
  return err instanceof Error ? err.message : String(err);
}

const _leftRawEntries = computed<FileEntry[]>(() => _leftListing()?.entries ?? []);
const _rightRawEntries = computed<FileEntry[]>(() => _rightListing()?.entries ?? []);

const _leftVisibleEntries = computed<FileEntry[]>(() => {
  const q = activeTab().left.searchQuery.trim().toLowerCase();
  const list = _leftRawEntries();
  const filtered = q ? list.filter((e) => e.name.toLowerCase().includes(q)) : list;
  return sortEntries(filtered, _sortKey(), _sortDir());
});

const _rightVisibleEntries = computed<FileEntry[]>(() => {
  const q = activeTab().right.searchQuery.trim().toLowerCase();
  const list = _rightRawEntries();
  const filtered = q ? list.filter((e) => e.name.toLowerCase().includes(q)) : list;
  return sortEntries(filtered, _sortKey(), _sortDir());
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
  return sel.length > 0 ? sel[0] : null;
});

// Preview resource for the currently selected file when the Details pane is open.
const _preview = resource(
  () => {
    if (!_detailsOpen()) return undefined;
    const entry = primarySelectedEntry();
    if (!entry || entry.isDir || entry.size === 0) return undefined;
    if (
      entry.kind === "image" ||
      entry.kind === "audio" ||
      entry.kind === "video" ||
      entry.kind === "archive" ||
      entry.kind === "executable"
    ) {
      return undefined;
    }
    return entry.path;
  },
  async (path) => FileSystem.readTextPreview(path, 8192),
);

export const textPreview = () => _preview();
export const textPreviewState = () => _preview.state();

// Tab & pane update helpers
function updateActiveTab(updater: (tab: ExplorerTab) => ExplorerTab) {
  const id = activeTab().id;
  _tabs.update((list) => list.map((t) => (t.id === id ? updater(t) : t)));
}

function updatePane(pane: PaneId, updater: (state: PaneState) => PaneState) {
  updateActiveTab((tab) => ({
    ...tab,
    [pane]: updater(tab[pane]),
  }));
}

export function setActivePane(pane: PaneId) {
  if (!activeTab().dualPane || activeTab().activePane === pane) return;
  batch(() => {
    _editingPath.set(false);
    updateActiveTab((tab) => ({ ...tab, activePane: pane }));
  });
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
}

// Navigation & tab actions
export function navigate(nextPath: string, targetPane?: PaneId) {
  const target = nextPath.trim();
  if (!target) return;
  const pane = targetPane ?? activePane();
  batch(() => {
    _editingPath.set(false);
    if (!isHomeView(target)) {
      _recentPaths.update((list) => [target, ...list.filter((p) => p !== target)].slice(0, 8));
    }
    updateActiveTab((tab) => {
      const p = tab[pane];
      if (p.path === target) {
        return tab.dualPane ? { ...tab, activePane: pane } : tab;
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
          searchQuery: "",
        },
      };
    });
  });
}

export function goBack() {
  if (!canGoBack()) return;
  updatePane(activePane(), (p) => {
    const idx = p.historyIndex - 1;
    return {
      ...p,
      path: p.history[idx],
      historyIndex: idx,
      selectedPaths: [],
      searchQuery: "",
    };
  });
}

export function goForward() {
  if (!canGoForward()) return;
  updatePane(activePane(), (p) => {
    const idx = p.historyIndex + 1;
    return {
      ...p,
      path: p.history[idx],
      historyIndex: idx,
      selectedPaths: [],
      searchQuery: "",
    };
  });
}

export function goUp() {
  const parent = FileSystem.parentDir(currentPath());
  if (parent) navigate(parent);
}

export function refresh() {
  batch(() => {
    _drives.set(FileSystem.drives());
    _refreshTick.update((n) => n + 1);
  });
}

export function openNewTab(path?: string) {
  const tab = makeTab(path ?? HOME_VIEW_PATH);
  batch(() => {
    _tabs.update((list) => [...list, tab]);
    _activeTabId.set(tab.id);
    _editingPath.set(false);
  });
}

export function closeTab(id: string) {
  const list = _tabs();
  if (list.length <= 1) return;
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const nextList = list.filter((t) => t.id !== id);
  batch(() => {
    _tabs.set(nextList);
    if (_activeTabId() === id) {
      const fallback = nextList[Math.min(idx, nextList.length - 1)];
      _activeTabId.set(fallback.id);
    }
  });
}

export function selectTab(id: string) {
  batch(() => {
    _activeTabId.set(id);
    _editingPath.set(false);
  });
}

export function togglePinTab(id: string) {
  _tabs.update((list) =>
    list.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)),
  );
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
}

export function tabTitle(tab: ExplorerTab): string {
  const active = tab.dualPane ? tab[tab.activePane] : tab.left;
  return isHomeView(active.path) ? "Home" : folderTitleFromPath(active.path);
}

// Selection & search
export function setSearchQuery(query: string) {
  updatePane(activePane(), (p) => ({ ...p, searchQuery: query }));
}

export function selectOnly(path: string, targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  updateActiveTab((tab) => ({
    ...tab,
    activePane: tab.dualPane ? pane : "left",
    [pane]: { ...tab[pane], selectedPaths: [path] },
  }));
}

export function toggleSelect(path: string, targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  updatePane(pane, (p) => {
    const exists = p.selectedPaths.includes(path);
    return {
      ...p,
      selectedPaths: exists
        ? p.selectedPaths.filter((item) => item !== path)
        : [...p.selectedPaths, path],
    };
  });
}

export function clearSelection(targetPane?: PaneId) {
  const pane = targetPane ?? activePane();
  updatePane(pane, (p) => (p.selectedPaths.length === 0 ? p : { ...p, selectedPaths: [] }));
}

export function selectAll() {
  const pane = activePane();
  const all = paneVisibleEntries(pane).map((e) => e.path);
  updatePane(pane, (p) => ({ ...p, selectedPaths: all }));
}

// View & layout actions
export function setViewMode(mode: ViewMode) {
  _viewMode.set(mode);
}

export function setSort(key: SortKey) {
  batch(() => {
    if (_sortKey() === key) {
      _sortDir.update((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      _sortKey.set(key);
      _sortDir.set("asc");
    }
  });
}

export function setSortDirection(dir: SortDir) {
  _sortDir.set(dir);
}

export function toggleShowHidden() {
  _showHidden.update((v) => !v);
}

export function setIconStyle(style: IconStyle) {
  _iconStyle.set(style);
}

export function openSettings() {
  _settingsOpen.set(true);
}

export function closeSettings() {
  _settingsOpen.set(false);
}

export function toggleSidebar() {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }
  _sidebarOpen.update((v) => !v);
}

export function toggleDetailsPane() {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }
  _detailsOpen.update((v) => !v);
}

export function setSidebarWidth(w: number) {
  _sidebarWidth.set(w);
}

export function setDetailsWidth(w: number) {
  _detailsWidth.set(w);
}

export function setEditingPath(editing: boolean) {
  _editingPath.set(editing);
}

export function dismissNotice() {
  _notice.set(null);
}

// Dialog triggers
export function openNewFolderDialog() {
  _dialog.set({ kind: "newFolder" });
}

export function openNewFileDialog() {
  _dialog.set({ kind: "newFile" });
}

export function openRenameDialog(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  _dialog.set({ kind: "rename", entry: target });
}

export function closeDialog() {
  _dialog.set(null);
}

// File operations
export function openEntry(entry: FileEntry, targetPane?: PaneId) {
  if (entry.isDir) {
    navigate(entry.path, targetPane);
  } else {
    try {
      FileSystem.openExternal(entry.path);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  }
}

export function createFolder(name: string): string | null {
  try {
    const pane = activePane();
    const created = FileSystem.createDir(paneState(pane).path, name);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [created] }));
      _refreshTick.update((n) => n + 1);
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function createFile(name: string): string | null {
  try {
    const pane = activePane();
    const created = FileSystem.createFile(paneState(pane).path, name);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [created] }));
      _refreshTick.update((n) => n + 1);
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function renameEntry(entry: FileEntry, newName: string): string | null {
  try {
    const pane = activePane();
    const renamed = FileSystem.renameEntry(entry.path, newName);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [renamed] }));
      _refreshTick.update((n) => n + 1);
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function copySelected(overridePaths?: string[]) {
  const paths = overridePaths ?? selectedPaths();
  if (paths.length === 0) return;
  _clipboard.set({ mode: "copy", paths });
  showNotice(paths.length === 1 ? "1 item copied" : `${paths.length} items copied`);
}

export function cutSelected(overridePaths?: string[]) {
  const paths = overridePaths ?? selectedPaths();
  if (paths.length === 0) return;
  _clipboard.set({ mode: "cut", paths });
  showNotice(paths.length === 1 ? "1 item cut" : `${paths.length} items cut`);
}

export function pasteHere(targetPane?: PaneId) {
  const clip = _clipboard();
  if (!clip || clip.paths.length === 0) return;
  const dest = paneState(targetPane ?? activePane()).path;
  try {
    if (clip.mode === "copy") {
      FileSystem.copyEntries(clip.paths, dest);
    } else {
      FileSystem.moveEntries(clip.paths, dest);
      _clipboard.set(null);
    }
    refresh();
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function copyToOtherPane(sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled() || paths.length === 0) return;
  const other: PaneId = sourcePane === "left" ? "right" : "left";
  const dest = paneState(other).path;
  try {
    FileSystem.copyEntries(paths, dest);
    refresh();
    showNotice(`Copied ${paths.length} ${paths.length === 1 ? "item" : "items"} to ${folderTitleFromPath(dest)}`);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function moveToOtherPane(sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled() || paths.length === 0) return;
  const other: PaneId = sourcePane === "left" ? "right" : "left";
  const dest = paneState(other).path;
  try {
    FileSystem.moveEntries(paths, dest);
    batch(() => {
      clearSelection(sourcePane);
      refresh();
    });
    showNotice(`Moved ${paths.length} ${paths.length === 1 ? "item" : "items"} to ${folderTitleFromPath(dest)}`);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export async function confirmDelete(overrideEntries?: FileEntry[], permanent = false) {
  const targets = overrideEntries ?? selectedEntries();
  if (targets.length === 0) return;

  const isSingle = targets.length === 1;
  const title = permanent
    ? isSingle
      ? `Delete “${targets[0].name}” permanently?`
      : `Delete ${targets.length} items permanently?`
    : isSingle
      ? `Move “${targets[0].name}” to Recycle Bin?`
      : `Move ${targets.length} items to Recycle Bin?`;

  const description = permanent
    ? "This permanently removes the selected items from disk and cannot be undone."
    : "You can restore these items later from the Recycle Bin.";

  const confirmLabel = permanent ? "Delete permanently" : "Move to Recycle Bin";

  const { action } = await AlertDialog.show({
    title,
    description,
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      { id: "delete", label: confirmLabel, role: "destructive" },
    ],
  });
  if (action !== "delete") return;
  try {
    const paths = targets.map((e) => e.path);
    if (permanent) {
      FileSystem.deleteEntries(paths);
    } else {
      FileSystem.trashEntries(paths);
    }
    batch(() => {
      clearSelection();
      refresh();
    });
    showNotice(
      permanent
        ? `${targets.length} ${targets.length === 1 ? "item" : "items"} permanently deleted`
        : `${targets.length} ${targets.length === 1 ? "item" : "items"} moved to Recycle Bin`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}
