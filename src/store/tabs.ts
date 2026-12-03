// Tabs, dual-pane state, directory listing resources, selection, and navigation.
import { batch, computed, LayoutAnimation, reduceMotion, resource, signal } from "nsh";
import {
  FileSystem,
  type DirListing,
  type FileEntry,
  type PathSegment,
  type QuickAccessItem,
} from "explorer-fs";
import { FilePreview } from "file-preview";
import { OsShell, type DriveInfo } from "os-shell";
import { folderTitleFromPath, sortEntries } from "../format";
import { detailsOpen, showHidden, sortDir, sortKey } from "./prefs";
import { isTagView, tagColorFromPath, tagDef, taggedPathsForColor, tagsVersion } from "./tags";

export type PaneId = "left" | "right";
export type KeyboardZone = "files" | "sidebar-grid" | "sidebar-favorites" | "sidebar-tree";

/** Virtual path representing the Home overview page. */
export const HOME_VIEW_PATH = "home://";
/** Virtual path representing the full-page Arke-style Settings tab. */
export const SETTINGS_VIEW_PATH = "settings://";
export const isHomeView = (path: string) => path === HOME_VIEW_PATH;
export const isSettingsView = (path: string) => path === SETTINGS_VIEW_PATH;
export const isVirtualView = (path: string) => isHomeView(path) || isSettingsView(path);
export const isNonDirectoryPath = (path: string) => isVirtualView(path) || isTagView(path);

export interface PaneState {
  path: string;
  history: string[];
  historyIndex: number;
  selectedPaths: string[];
  selectionAnchor: string | null;
  selectionFocus: string | null;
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

function makePane(initialPath: string): PaneState {
  return {
    path: initialPath,
    history: [initialPath],
    historyIndex: 0,
    selectedPaths: [],
    selectionAnchor: null,
    selectionFocus: null,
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
export const selectedPaths = () => currentPaneState().selectedPaths;
export const canGoBack = () => currentPaneState().historyIndex > 0;
export const canGoForward = () =>
  currentPaneState().historyIndex < currentPaneState().history.length - 1;
export const canGoUp = () =>
  !isNonDirectoryPath(currentPath()) && FileSystem.parentDir(currentPath()) !== null;
export const settingsOpen = () => isSettingsView(currentPath());

export const recentPaths = () => _recentPaths();
export const editingPath = () => _editingPath();
export const quickAccessItems = () => _quickAccess();
export const drives = () => _drives();

export const pathSegments = computed<PathSegment[]>(() =>
  isNonDirectoryPath(currentPath()) ? [] : FileSystem.pathSegments(currentPath()),
);

async function loadPaneListing(path: string, hidden: boolean): Promise<DirListing> {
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
  return sortEntries(filtered, sortKey(), sortDir());
});

const _rightVisibleEntries = computed<FileEntry[]>(() => {
  const q = activeTab().right.searchQuery.trim().toLowerCase();
  const list = _rightRawEntries();
  const filtered = q ? list.filter((e) => e.name.toLowerCase().includes(q)) : list;
  return sortEntries(filtered, sortKey(), sortDir());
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

const _preview = resource(
  () => {
    if (!detailsOpen()) return undefined;
    const entry = primarySelectedEntry();
    if (!entry || entry.isDir || entry.size === 0) return undefined;
    const ext = entry.extension.toLowerCase();
    if (
      entry.kind === "image" ||
      entry.kind === "audio" ||
      entry.kind === "video" ||
      entry.kind === "archive" ||
      entry.kind === "executable" ||
      ext === "3mf" ||
      ext === "stl" ||
      ext === "obj" ||
      ext === "glb" ||
      ext === "gltf" ||
      ext === "pdf"
    ) {
      return undefined;
    }
    return entry.path;
  },
  async (path) => FilePreview.readText(path, 8192),
);

export const textPreview = () => _preview();
export const textPreviewState = () => _preview.state();

// Internal mutators shared with actions.ts
export function updateActiveTab(updater: (tab: ExplorerTab) => ExplorerTab) {
  const id = activeTab().id;
  _tabs.update((list) => list.map((t) => (t.id === id ? updater(t) : t)));
}

export function updatePane(pane: PaneId, updater: (state: PaneState) => PaneState) {
  updateActiveTab((tab) => ({
    ...tab,
    [pane]: updater(tab[pane]),
  }));
}

export function bumpRefreshTick() {
  batch(() => {
    _leftRefreshTick.update((n) => n + 1);
    _rightRefreshTick.update((n) => n + 1);
  });
}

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
        !isVirtualView(cur.left.path) && dirty.has(normalizeWatchKey(cur.left.path));
      const rightDirty =
        cur.dualPane &&
        !isVirtualView(cur.right.path) &&
        dirty.has(normalizeWatchKey(cur.right.path));
      if (!leftDirty && !rightDirty) return;
      batch(() => {
        if (leftDirty) _leftRefreshTick.update((n) => n + 1);
        if (rightDirty) _rightRefreshTick.update((n) => n + 1);
      });
    }, 250);
  }
}

export function setActivePane(pane: PaneId) {
  _keyboardZone.set("files");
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
          selectionAnchor: null,
          selectionFocus: null,
          searchQuery: "",
        },
      };
    });
    if (!options?.keepZone && !isVirtualView(target)) {
      _keyboardZone.set("files");
      _focusPaneSeq.update((n) => n + 1);
    }
  });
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
        },
      };
    });
    _selectionScrollSeq.update((n) => n + 1);
    if (!isVirtualView(dir)) {
      _focusPaneSeq.update((n) => n + 1);
    }
  });
}

export function goBack() {
  if (!canGoBack()) return;
  batch(() => {
    let nextPath = "";
    updatePane(activePane(), (p) => {
      const idx = p.historyIndex - 1;
      nextPath = p.history[idx];
      return {
        ...p,
        path: nextPath,
        historyIndex: idx,
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
        searchQuery: "",
      };
    });
    if (!isVirtualView(nextPath)) {
      _focusPaneSeq.update((n) => n + 1);
    }
  });
}

export function goForward() {
  if (!canGoForward()) return;
  batch(() => {
    let nextPath = "";
    updatePane(activePane(), (p) => {
      const idx = p.historyIndex + 1;
      nextPath = p.history[idx];
      return {
        ...p,
        path: nextPath,
        historyIndex: idx,
        selectedPaths: [],
        selectionAnchor: null,
        selectionFocus: null,
        searchQuery: "",
      };
    });
    if (!isVirtualView(nextPath)) {
      _focusPaneSeq.update((n) => n + 1);
    }
  });
}

export function goUp() {
  const parent = FileSystem.parentDir(currentPath());
  if (parent) navigate(parent);
}

export function refresh() {
  batch(() => {
    _drives.set(OsShell.drives());
    _leftRefreshTick.update((n) => n + 1);
    _rightRefreshTick.update((n) => n + 1);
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
  if (isSettingsView(active.path)) return "Settings";
  const tagColor = tagColorFromPath(active.path);
  if (tagColor) return `${tagDef(tagColor).label} Tag`;
  return isHomeView(active.path) ? "Home" : folderTitleFromPath(active.path);
}

export function setSearchQuery(query: string) {
  updatePane(activePane(), (p) => ({ ...p, searchQuery: query }));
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
