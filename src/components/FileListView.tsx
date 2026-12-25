import type { ListRef, ViewRef, WheelEvent } from "nsh";
import { cleanup, computed, effect, linkedSignal, signal, View } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import { folderTitleFromPath, groupEntries, type EntryGroup } from "../format";
import { localizedTagLabel, t } from "../i18n";
import {
  activeDialog,
  activePane,
  activeTabId,
  autoCalculateFolderSizes,
  calculateFolderSizes,
  cancelFolderSizeChannel,
  cancelGitStatusChannel,
  classifyArchivePasswordError,
  clearSearch,
  clearSelection,
  clearTypeAhead,
  clipboard,
  compactView,
  conflictPrompt,
  currentWindowId,
  autoFitNameColumn,
  detailsColumnWidths,
  dualPaneEnabled,
  editingPath,
  focusPaneSeq,
  folderSizeFor,
  folderSizesVersion,
  gitLocalDrivesOnly,
  gitMaxChildRepos,
  gitMaxConcurrency,
  gitRefreshSeq,
  gitScanChildRepos,
  gitShowIgnoredBadge,
  gitTimeoutSecs,
  isGitStatusActive,
  HOME_VIEW_PATH,
  inlineRename,
  isArchiveView,
  isDropTargetHovered,
  isFavorite,
  isHomeView,
  isLinuxView,
  isNonDirectoryPath,
  tidyEnabled,
  isSmartView,
  isTagView,
  isVirtualView,
  keyboardZone,
  launcherOpen,
  navigate,
  openEditSmartCollectionDialog,
  openNewFolderDialog,
  smartCollectionForPath,
  smartIdFromPath,
  paneGlobalSearchMeta,
  paneGridColumnCount,
  paneGridSize,
  paneGroupBy,
  paneIsGlobalSearch,
  paneListRowCount,
  paneListingError,
  paneListingLoading,
  paneListingPath,
  paneSortDir,
  paneSortKey,
  paneState,
  paneViewMode,
  paneVisibleEntries,
  parseArchiveViewPath,
  pathsEqual,
  propertiesEntry,
  quickLookEntry,
  refresh,
  registerDropTarget,
  removeFavorite,
  requestGitStatusForDir,
  requestPaneFocus,
  setPaneTextFocus,
  selectionScrollSeq,
  selectOnly,
  setActivePane,
  setGridSize,
  setPaneGridViewportWidth,
  setPaneListViewportSize,
  setSearchQuery,
  setSearchScope,
  setViewMode,
  shortcutRecording,
  startFileDrag,
  supportsColumnsViewForPath,
  tagColorFromPath,
  unlockArchiveAndRefresh,
  tagDef,
  typeAheadChar,
  typeAheadState,
  unregisterDropTarget,
  type PaneId,
} from "../store";
import {
  createViewZoomWheelStepper,
  stepViewZoomPreset,
} from "./explorerMouseInteractions";
import { FileColumnsView } from "./FileColumnsView";
import { HomeView } from "./HomeView";
import { ShellContextMenuHost } from "./ShellContextMenu";
import { ArchiveHeaderBanner } from "./file-list/ArchiveHeaderBanner";
import { TidyFolderBanner } from "./file-list/TidyFolderBanner";
import { SmartCollectionBanner } from "./file-list/SmartCollectionBanner";
import {
  COMPACT_LIST_COL_GAP,
  COMPACT_LIST_COL_WIDTH,
  FileCompactList,
} from "./file-list/FileCompactList";
import { cancelPendingRename, createExternalDrop } from "./file-list/fileListInteractions";
import { FileDetailsList } from "./file-list/FileDetailsList";
import { FileGridList } from "./file-list/FileGridList";
import {
  createCompactListColumnSource,
  createDetailsListSource,
  createGridListSource,
  type IndexedCompactListColumnSource,
  type IndexedDetailsListSource,
  type IndexedGridListSource,
} from "./file-list/listSources";
import { wasMarqueeJustEnded } from "./file-list/marqueeSelection";
import {
  DualPaneHeader,
  GRID_SIZE_METRICS,
} from "./file-list/FileListChrome";
import {
  ArchiveBlankContextMenuItems,
  FolderBlankContextMenuItems,
} from "./file-list/FileListContextMenus";
import { Button, EmptyState, Icon, Text } from "../ui";

// Module-level group collapse memory so collapsing groups (e.g. in Downloads) survives
// switching to Settings, Trash, or DiskTree tabs and returning.
const collapsedGroups = signal<Record<string, boolean>>({});

// Module-level scroll offset memory keyed by `window:tab:pane:dir:viewMode` so switching tabs
// or navigating Back/Forward restores the previous vertical scroll position.
const _paneScrollOffsets = new Map<string, number>();
const MAX_SAVED_SCROLL_OFFSETS = 256;

function savePaneScrollOffset(key: string, offset: number) {
  const clean = Math.max(0, Math.round(offset));
  _paneScrollOffsets.delete(key);
  _paneScrollOffsets.set(key, clean);
  if (_paneScrollOffsets.size > MAX_SAVED_SCROLL_OFFSETS) {
    const oldest = _paneScrollOffsets.keys().next().value;
    if (oldest !== undefined) _paneScrollOffsets.delete(oldest);
  }
}

export function FileListView(props: {
  pane?: PaneId;
  onHoverChange?: (hovered: boolean) => void;
}) {
  const pane = (): PaneId => props.pane ?? "left";
  const viewZoomStepper = createViewZoomWheelStepper();
  const state = () => paneState(pane());
  const entries = () => paneVisibleEntries(pane());
  const isActive = () => activePane() === pane();
  const gridMetrics = () => GRID_SIZE_METRICS[paneGridSize(pane())];

  // Selection and focus live on the active tab, so every click replaces `activeTab()`.
  // View settings that only depend on the pane path are read through computed primitives:
  // they re-evaluate but keep their old value, so the row sources below stay identical and
  // the virtualized <List> is not re-diffed (which shifts the scroll position) on a click.
  const panePath = computed(() => state().path);
  const paneQuery = computed(() => state().searchQuery);
  const paneGroup = computed(() => paneGroupBy(pane()));
  const paneSortKeySig = computed(() => paneSortKey(pane()));
  const paneSortDirSig = computed(() => paneSortDir(pane()));
  const paneGridSizeSig = computed(() => paneGridSize(pane()));
  const paneIsGlobal = computed(() => paneIsGlobalSearch(pane()));
  const paneGridColumns = computed(() => paneGridColumnCount(pane()));
  const paneListRows = computed(() => paneListRowCount(pane()));
  const dualPane = computed(() => dualPaneEnabled());

  const normalizeDirKey = (p: string) =>
    p.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

  const groupCollapsePrefix = () => `${normalizeDirKey(panePath())}::${paneGroup()}::`;

  const entryGroups = computed<EntryGroup[]>(() => {
    const group = paneGroup();
    if (group === "none") return [];
    const list = entries();
    const sKey = paneSortKeySig();
    const sDir = paneSortDirSig();
    const gDir = group === sKey ? sDir : undefined;
    if (group === "size") {
      void folderSizesVersion();
      return groupEntries(
        list,
        group,
        (e) => folderSizeFor(e.path, e.modifiedMs)?.bytes ?? null,
        undefined,
        gDir,
      );
    }
    return groupEntries(list, group, undefined, undefined, gDir);
  });

  const collapsedGroupIds = computed<ReadonlySet<string> | null>(() => {
    if (paneQuery().trim().length > 0) return null;
    const map = collapsedGroups();
    const prefix = groupCollapsePrefix();
    let set: Set<string> | null = null;
    for (const [k, v] of Object.entries(map)) {
      if (v && k.startsWith(prefix)) {
        if (!set) set = new Set();
        set.add(k.slice(prefix.length));
      }
    }
    return set;
  });

  const toggleGroupCollapsed = (groupId: string) => {
    const key = `${groupCollapsePrefix()}${groupId}`;
    const prev = collapsedGroups();
    const next = { ...prev };
    if (next[key]) delete next[key];
    else next[key] = true;
    collapsedGroups.set(next);
  };

  const collapseAllGroups = () => {
    const groups = entryGroups();
    if (groups.length === 0) return;
    const prefix = groupCollapsePrefix();
    const next = { ...collapsedGroups() };
    for (const grp of groups) {
      next[`${prefix}${grp.id}`] = true;
    }
    collapsedGroups.set(next);
  };

  const expandAllGroups = () => {
    const prefix = groupCollapsePrefix();
    const prev = collapsedGroups();
    let changed = false;
    const next: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(prev)) {
      if (k.startsWith(prefix)) {
        changed = true;
      } else if (v) {
        next[k] = true;
      }
    }
    if (changed) collapsedGroups.set(next);
  };

  const detailsRows = computed<IndexedDetailsListSource>(() => {
    const groups = paneIsGlobal() || paneGroup() === "none" ? null : entryGroups();
    return createDetailsListSource(entries(), groups, collapsedGroupIds());
  });

  const isListGrouped = () => !paneIsGlobal() && paneGroup() !== "none" && entryGroups().length > 0;

  const compactListColumns = computed<IndexedCompactListColumnSource>(() =>
    createCompactListColumnSource(entries(), paneListRows()),
  );

  const compactListGroupedRows = computed<IndexedGridListSource>(() => {
    const groups = isListGrouped() ? entryGroups() : null;
    return createGridListSource(
      entries(),
      groups,
      paneGridColumns(),
      "list",
      collapsedGroupIds(),
    );
  });

  const gridRows = computed<IndexedGridListSource>(() => {
    const groups = paneIsGlobal() || paneGroup() === "none" ? null : entryGroups();
    return createGridListSource(
      entries(),
      groups,
      paneGridColumns(),
      paneGridSizeSig(),
      collapsedGroupIds(),
    );
  });

  const externalDrop = createExternalDrop(() => state().path);
  const detailsViewportWidth = signal(0);
  const detailsCols = computed(() => {
    const raw = detailsColumnWidths();
    const isGlobal = paneIsGlobal() || isSmartView(panePath());
    const showKind = !dualPane() && !isGlobal;
    const actionsWidth = isGlobal ? 58 : 0;
    const fixedNonName =
      raw.modified + (showKind ? raw.kind : 0) + raw.size + actionsWidth + 18;
    const avail = detailsViewportWidth();
    const autoFit = autoFitNameColumn();

    if (isGlobal) {
      const usable =
        avail > 0 ? Math.max(520, Math.floor(avail - 16)) : raw.name + fixedNonName + 260;
      const nameWidth = autoFit
        ? Math.min(raw.name, Math.max(160, Math.floor(usable * 0.28)))
        : raw.name;
      const locationWidth = Math.max(140, usable - nameWidth - fixedNonName);
      const rowWidth = nameWidth + locationWidth + fixedNonName;
      return {
        name: nameWidth,
        location: locationWidth,
        modified: raw.modified,
        kind: raw.kind,
        size: raw.size,
        actions: actionsWidth,
        rowWidth,
      };
    }

    const nameWidth =
      autoFit && avail > 0 && raw.name + fixedNonName > avail - 16
        ? Math.max(120, Math.floor(avail - 16 - fixedNonName))
        : raw.name;
    const rowWidth = nameWidth + fixedNonName;
    return {
      name: nameWidth,
      location: 0,
      modified: raw.modified,
      kind: raw.kind,
      size: raw.size,
      actions: 0,
      rowWidth,
    };
  });
  let composing = false;
  let paneFocusRef: ViewRef | undefined;
  let detailsListRefCur: ListRef | undefined;
  let gridListRefCur: ListRef | undefined;
  let compactListRefCur: ListRef | undefined;
  const listRefVersion = signal(0);
  let listRefBumpScheduled = false;
  const bumpListRefVersion = () => {
    if (listRefBumpScheduled) return;
    listRefBumpScheduled = true;
    queueMicrotask(() => {
      listRefBumpScheduled = false;
      listRefVersion.update((n) => n + 1);
    });
  };
  const setModeListRef = (mode: "details" | "grid" | "list", ref: ListRef | undefined) => {
    if (mode === "details") {
      if (detailsListRefCur === ref) return;
      detailsListRefCur = ref;
    } else if (mode === "grid") {
      if (gridListRefCur === ref) return;
      gridListRefCur = ref;
    } else {
      if (compactListRefCur === ref) return;
      compactListRefCur = ref;
    }
    bumpListRefVersion();
  };
  const detailsListRef = () => {
    void listRefVersion();
    return detailsListRefCur;
  };
  const gridListRef = () => {
    void listRefVersion();
    return gridListRefCur;
  };
  const compactListRef = () => {
    void listRefVersion();
    return compactListRefCur;
  };
  let detailsScrollTop = 0;
  let detailsViewportH = 520;
  let gridScrollTop = 0;
  let gridViewportH = 520;
  let compactListScrollOffset = 0;
  let compactListViewportExtent = 880;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let lastHandledScrollSeq = 0;
  let pendingScrollSeq = 0;
  let pendingScrollTarget = "";
  let slowSwitchTimer: ReturnType<typeof setTimeout> | undefined;
  let restoreScrollTimer: ReturnType<typeof setTimeout> | undefined;
  let restoreScrollTimer2: ReturnType<typeof setTimeout> | undefined;
  let lastRestoredScrollKey = "";
  let scrollRestoreLockUntil = 0;
  const slowSwitchingDir = linkedSignal(() => {
    void state().path;
    void paneListingPath(pane());
    void paneListingLoading(pane());
    return false;
  });

  const cancelRestoreScrollTimers = () => {
    if (restoreScrollTimer !== undefined) {
      clearTimeout(restoreScrollTimer);
      restoreScrollTimer = undefined;
    }
    if (restoreScrollTimer2 !== undefined) {
      clearTimeout(restoreScrollTimer2);
      restoreScrollTimer2 = undefined;
    }
  };
  const isInitialListingLoad = () => {
    if (!paneListingLoading(pane()) || entries().length > 0) return false;
    const loadedPath = paneListingPath(pane());
    if (loadedPath === null) return true;
    return normalizeDirKey(loadedPath) !== normalizeDirKey(state().path);
  };

  effect(() => {
    const targetPath = state().path;
    const loadedPath = paneListingPath(pane());
    const loading = paneListingLoading(pane());
    const isDifferentDir =
      !isVirtualView(targetPath) &&
      !paneIsGlobalSearch(pane()) &&
      loadedPath !== null &&
      normalizeDirKey(loadedPath) !== normalizeDirKey(targetPath);

    if (slowSwitchTimer !== undefined) {
      clearTimeout(slowSwitchTimer);
      slowSwitchTimer = undefined;
    }

    if (loading && isDifferentDir) {
      // Avoid flicker for fast local folders while clearly indicating slow/stalled mounts (e.g. WSL/network).
      slowSwitchTimer = setTimeout(() => {
        slowSwitchTimer = undefined;
        if (paneListingLoading(pane())) {
          slowSwitchingDir.set(true);
        }
      }, 180);
    }
  });

  cleanup(() => {
    setPaneTextFocus(pane(), null);
    if (focusTimer !== undefined) {
      clearTimeout(focusTimer);
      focusTimer = undefined;
    }
    if (scrollTimer !== undefined) {
      clearTimeout(scrollTimer);
      scrollTimer = undefined;
    }
    if (slowSwitchTimer !== undefined) {
      clearTimeout(slowSwitchTimer);
      slowSwitchTimer = undefined;
    }
    cancelRestoreScrollTimers();
  });

  const ownerWindowId = currentWindowId();
  const folderSizeChannel = () => `${ownerWindowId}:${pane()}`;
  const gitStatusChannel = () => `git:${ownerWindowId}:${pane()}`;

  const activeScrollKey = (): string => {
    const path = state().path;
    if (!path || isVirtualView(path) || paneIsGlobalSearch(pane())) return "";
    const mode = paneViewMode(pane());
    if (mode !== "details" && mode !== "list" && mode !== "grid") return "";
    return `${ownerWindowId}:${activeTabId()}:${pane()}:${normalizeDirKey(path)}:${mode}`;
  };

  const listRefForMode = (mode: string): ListRef | undefined => {
    if (mode === "grid") return gridListRef();
    if (mode === "list") return compactListRef();
    return detailsListRef();
  };

  const recordScrollOffset = (mode: "details" | "list" | "grid", offset: number) => {
    if (mode === "grid") {
      gridScrollTop = offset;
    } else if (mode === "list") {
      compactListScrollOffset = offset;
    } else {
      detailsScrollTop = offset;
    }
    if (Date.now() < scrollRestoreLockUntil) return;
    const key = activeScrollKey();
    if (!key || key !== lastRestoredScrollKey) return;
    const loadedPath = paneListingPath(pane());
    if (!loadedPath || normalizeDirKey(loadedPath) !== normalizeDirKey(state().path)) return;
    savePaneScrollOffset(key, offset);
  };

  // Restore saved scroll offset when returning to a tab/folder or switching between Details, List & Grid.
  effect(() => {
    const key = activeScrollKey();
    const mode = paneViewMode(pane());
    const ref = listRefForMode(mode);
    const listLen = entries().length;
    const loadedPath = paneListingPath(pane());
    const targetPath = state().path;

    if (!key) {
      lastRestoredScrollKey = "";
      cancelRestoreScrollTimers();
      return;
    }
    if (!ref) {
      lastRestoredScrollKey = "";
      cancelRestoreScrollTimers();
      return;
    }
    if (key === lastRestoredScrollKey) return;
    if (listLen === 0) return;
    if (!loadedPath || normalizeDirKey(loadedPath) !== normalizeDirKey(targetPath)) return;

    lastRestoredScrollKey = key;
    cancelRestoreScrollTimers();

    if (selectionScrollSeq() !== lastHandledScrollSeq) return;

    const saved = _paneScrollOffsets.get(key) ?? 0;
    if (mode === "grid") {
      gridScrollTop = saved;
    } else if (mode === "list") {
      compactListScrollOffset = saved;
    } else {
      detailsScrollTop = saved;
    }
    scrollRestoreLockUntil = Date.now() + 140;
    ref.scrollToOffset({ offset: saved, animated: false });
    if (saved > 0) {
      restoreScrollTimer = setTimeout(() => {
        restoreScrollTimer = undefined;
        if (activeScrollKey() === key) {
          listRefForMode(mode)?.scrollToOffset({ offset: saved, animated: false });
        }
      }, 0);
      restoreScrollTimer2 = setTimeout(() => {
        restoreScrollTimer2 = undefined;
        if (activeScrollKey() === key) {
          listRefForMode(mode)?.scrollToOffset({ offset: saved, animated: false });
        }
      }, 50);
    }
  });

  // Stop stale folder-size / git-status scans only when switching tabs, panes, or directories
  // (never on selection/sort/menu updates within the same folder).
  let paneScanDisposed = false;
  let folderSizeEffectSeq = 0;
  let gitEffectSeq = 0;
  let lastScanChannel = folderSizeChannel();
  let lastScanPath = state().path;
  effect(() => {
    const nextChannel = folderSizeChannel();
    const nextPath = state().path;
    if (nextChannel === lastScanChannel && nextPath === lastScanPath) return;
    const prevChannel = lastScanChannel;
    lastScanChannel = nextChannel;
    lastScanPath = nextPath;
    queueMicrotask(() => {
      cancelFolderSizeChannel(prevChannel);
      cancelGitStatusChannel(prevChannel);
      if (nextChannel !== prevChannel) {
        cancelFolderSizeChannel(nextChannel);
        cancelGitStatusChannel(nextChannel);
      }
    });
  });

  // Optionally auto-calculate uncached folder sizes in the active folder.
  effect(() => {
    const enabled = autoCalculateFolderSizes();
    const path = state().path;
    const list = entries();
    const channel = folderSizeChannel();
    const seq = ++folderSizeEffectSeq;
    if (enabled && !isVirtualView(path)) {
      queueMicrotask(() => {
        if (paneScanDisposed || seq !== folderSizeEffectSeq) return;
        calculateFolderSizes(list, { automatic: true, channel });
      });
    }
  });

  // Scan TortoiseGit-style folder/file Git statuses for the visible filesystem directory.
  effect(() => {
    const enabled = isGitStatusActive();
    void gitShowIgnoredBadge();
    void gitScanChildRepos();
    void gitLocalDrivesOnly();
    void gitTimeoutSecs();
    void gitMaxChildRepos();
    void gitMaxConcurrency();
    void gitRefreshSeq();
    const path = state().path;
    const list = entries();
    const channel = gitStatusChannel();
    const seq = ++gitEffectSeq;
    queueMicrotask(() => {
      if (paneScanDisposed || seq !== gitEffectSeq) return;
      if (enabled && !isNonDirectoryPath(path)) {
        requestGitStatusForDir(path, list, { channel, force: false });
      } else {
        cancelGitStatusChannel(channel);
      }
    });
  });

  cleanup(() => {
    paneScanDisposed = true;
    const fsChan = folderSizeChannel();
    const gitChan = gitStatusChannel();
    queueMicrotask(() => {
      cancelFolderSizeChannel(fsChan);
      cancelGitStatusChannel(gitChan);
    });
  });

  // Move keyboard focus into the active file pane after navigation (e.g. from Home or AddressBar)
  // while keyboardZone is "files", without stealing focus from Sidebar or inline rename.
  let lastFocusSeq = 0;
  effect(() => {
    const seq = focusPaneSeq();
    if (seq === 0 || seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    if (
      !isActive() ||
      keyboardZone() !== "files" ||
      (isVirtualView(state().path) && !paneIsGlobalSearch(pane())) ||
      editingPath() ||
      inlineRename()
    ) {
      return;
    }
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (
        isActive() &&
        keyboardZone() === "files" &&
        (!isVirtualView(state().path) || paneIsGlobalSearch(pane())) &&
        !editingPath() &&
        !inlineRename()
      ) {
        paneFocusRef?.focus();
      }
    }, 0);
  });

  // Keep keyboard-selected or revealed row visible inside the active pane's virtualized list.
  // Consume each `selectionScrollSeq` token once so subsequent mouse clicks (which update
  // `selectionFocus` without bumping `selectionScrollSeq`) never jump the viewport unexpectedly.
  effect(() => {
    const seq = selectionScrollSeq();
    if (seq === 0 || seq === lastHandledScrollSeq || !isActive()) return;
    const focusPath = state().selectionFocus;
    if (!focusPath) {
      lastHandledScrollSeq = seq;
      return;
    }
    const focusKey = normalizeDirKey(focusPath);
    if (pendingScrollSeq !== seq) {
      pendingScrollSeq = seq;
      pendingScrollTarget = focusKey;
    } else if (pendingScrollTarget !== focusKey) {
      // User changed selection manually before the original target finished loading.
      lastHandledScrollSeq = seq;
      return;
    }

    const collapsed = collapsedGroupIds();
    if (collapsed && collapsed.size > 0 && paneGroupBy(pane()) !== "none" && !paneIsGlobalSearch(pane())) {
      const targetGrp = entryGroups().find(
        (grp) =>
          collapsed.has(grp.id) &&
          grp.items.some((item) => pathsEqual(item.path, focusPath)),
      );
      if (targetGrp) {
        const keyToDelete = `${groupCollapsePrefix()}${targetGrp.id}`;
        queueMicrotask(() => {
          const prev = collapsedGroups();
          if (!prev[keyToDelete]) return;
          const next = { ...prev };
          delete next[keyToDelete];
          collapsedGroups.set(next);
        });
      }
    }

    const mode = paneViewMode(pane());
    if (mode === "details") {
      const listRef = detailsListRef();
      if (!listRef) return;
      const rows = detailsRows();
      const idx = rows.findEntryIndex(focusPath);
      if (idx === -1) return;
      lastHandledScrollSeq = seq;
      const rowStep = compactView() ? 24 : 28;
      let top = 0;
      if (idx <= 2000) {
        for (let i = 0; i < idx; i++) {
          top += rows.at(i)?.kind === "group" ? 34 : rowStep;
        }
      } else {
        top = idx * rowStep;
      }
      const bottom = top + rowStep;
      const viewH = detailsViewportH > 0 ? detailsViewportH : 520;
      if (top < detailsScrollTop || bottom > detailsScrollTop + viewH) {
        const viewPosition =
          Math.abs(top - detailsScrollTop) > viewH * 1.5
            ? 0.5
            : top < detailsScrollTop
              ? 0
              : 1;
        const runScroll = () => {
          detailsListRef()?.scrollToIndex({ index: idx, viewPosition, animated: false });
        };
        runScroll();
        if (scrollTimer !== undefined) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(runScroll, 0);
      }
    } else if (mode === "list") {
      const listRef = compactListRef();
      if (!listRef) return;
      if (isListGrouped()) {
        const rowIdx = compactListGroupedRows().findEntryRowIndex(focusPath);
        if (rowIdx === -1) return;
        lastHandledScrollSeq = seq;
        const rowStep = compactView() ? 24 : 28;
        const top = rowIdx * rowStep;
        const bottom = top + rowStep;
        const viewH = compactListViewportExtent > 0 ? compactListViewportExtent : 520;
        if (top < compactListScrollOffset || bottom > compactListScrollOffset + viewH) {
          const viewPosition =
            Math.abs(top - compactListScrollOffset) > viewH * 1.5
              ? 0.5
              : top < compactListScrollOffset
                ? 0
                : 1;
          const runScroll = () => {
            compactListRef()?.scrollToIndex({ index: rowIdx, viewPosition, animated: false });
          };
          runScroll();
          if (scrollTimer !== undefined) clearTimeout(scrollTimer);
          scrollTimer = setTimeout(runScroll, 0);
        }
      } else {
        const colIdx = compactListColumns().findEntryColumnIndex(focusPath);
        if (colIdx === -1) return;
        lastHandledScrollSeq = seq;
        const colStep = COMPACT_LIST_COL_WIDTH + COMPACT_LIST_COL_GAP;
        const left = 8 + colIdx * colStep;
        const right = left + COMPACT_LIST_COL_WIDTH;
        const viewW = compactListViewportExtent > 0 ? compactListViewportExtent : 880;
        if (left < compactListScrollOffset || right > compactListScrollOffset + viewW) {
          const viewPosition =
            Math.abs(left - compactListScrollOffset) > viewW * 1.5
              ? 0.5
              : left < compactListScrollOffset
                ? 0
                : 1;
          const runScroll = () => {
            compactListRef()?.scrollToIndex({ index: colIdx, viewPosition, animated: false });
          };
          runScroll();
          if (scrollTimer !== undefined) clearTimeout(scrollTimer);
          scrollTimer = setTimeout(runScroll, 0);
        }
      }
    } else if (mode === "grid") {
      const listRef = gridListRef();
      if (!listRef) return;
      const rowIdx = gridRows().findEntryRowIndex(focusPath);
      if (rowIdx === -1) return;
      lastHandledScrollSeq = seq;
      const metrics = gridMetrics();
      const rowStep = compactView() ? metrics.compactRowHeight : metrics.rowHeight;
      const top = rowIdx * rowStep;
      const bottom = top + rowStep;
      const viewH = gridViewportH > 0 ? gridViewportH : 520;
      if (top < gridScrollTop || bottom > gridScrollTop + viewH) {
        const viewPosition =
          Math.abs(top - gridScrollTop) > viewH * 1.5
            ? 0.5
            : top < gridScrollTop
              ? 0
              : 1;
        const runScroll = () => {
          gridListRef()?.scrollToIndex({ index: rowIdx, viewPosition, animated: false });
        };
        runScroll();
        if (scrollTimer !== undefined) clearTimeout(scrollTimer);
        scrollTimer = setTimeout(runScroll, 0);
      }
    }
  });

  const selectedPathSet = computed(() => {
    const set = new Set<string>();
    for (const p of state().selectedPaths) {
      set.add(normalizeDirKey(p));
    }
    return set;
  });
  const cutPathSet = computed(() => {
    const clip = clipboard();
    if (!clip || clip.mode !== "cut") return null;
    const set = new Set<string>();
    for (const p of clip.paths) {
      set.add(normalizeDirKey(p));
    }
    return set;
  });
  const isSelected = (path: string) => selectedPathSet().has(normalizeDirKey(path));
  const isFocusCursor = (path: string) =>
    state().selectedPaths.length > 1 && pathsEqual(state().selectionFocus, path);
  const isCut = (path: string) => {
    const set = cutPathSet();
    return set !== null && set.has(normalizeDirKey(path));
  };

  const paneDropId = () => `pane:${pane()}`;
  cleanup(() => unregisterDropTarget(paneDropId()));

  const canAcceptPaneDrop = () => !isNonDirectoryPath(state().path);
  const canDragEntries = () =>
    !isNonDirectoryPath(state().path) || isArchiveView(state().path);
  const entryDropDest = (entry: FileEntry): string =>
    entry.isDir && !isArchiveView(entry.path) ? entry.path : "";

  const beginEntryDrag = (
    entry: FileEntry,
    pageX: number,
    pageY: number,
    copyMode: boolean,
  ) => {
    if (!canDragEntries()) return;
    const selected = state().selectedPaths;
    const dragPaths = selected.includes(entry.path) ? selected : [entry.path];
    if (!selected.includes(entry.path)) {
      selectOnly(entry.path, pane());
    }
    const visibleByPath = new Map(entries().map((item) => [item.path, item]));
    const dirPaths = dragPaths.filter((p) => {
      if (isArchiveView(p)) return false;
      const found = visibleByPath.get(p);
      return found ? found.isDir : p === entry.path && entry.isDir;
    });
    startFileDrag(dragPaths, entry.name, pane(), pageX, pageY, copyMode, dirPaths);
  };

  const entryMenuPaths = (entry: FileEntry) => {
    const selected = state().selectedPaths;
    if (selected.length > 1 && selected.includes(entry.path)) {
      return selected;
    }
    return [entry.path];
  };

  const ensureEntrySelectedForMenu = (entry: FileEntry) => {
    setActivePane(pane());
    if (!state().selectedPaths.includes(entry.path)) {
      selectOnly(entry.path, pane());
    }
  };

  const handlePaneWheel = (e: WheelEvent) => {
    const overlayBlocking =
      shortcutRecording() !== null ||
      activeDialog() !== null ||
      conflictPrompt() !== null ||
      propertiesEntry() !== null ||
      quickLookEntry() !== null ||
      launcherOpen();
    if (overlayBlocking) {
      viewZoomStepper.reset();
      return;
    }
    const dirPath = state().path;
    if (isHomeView(dirPath) || paneIsGlobalSearch(pane())) {
      viewZoomStepper.reset();
      return;
    }
    const delta = viewZoomStepper.step(e);
    if (delta === 0) return;

    const allowColumns =
      supportsColumnsViewForPath(dirPath) && !dualPaneEnabled() && !paneIsGlobalSearch(pane());
    const next = stepViewZoomPreset(paneViewMode(pane()), paneGridSize(pane()), delta, allowColumns);
    if (!next) return;
    if (next.viewMode === "grid") {
      setGridSize(next.gridSize, pane());
    } else {
      setViewMode(next.viewMode, pane());
    }
  };

  return (
    <ShellContextMenuHost
      pane={pane()}
      disabled={!canAcceptPaneDrop() && !isArchiveView(state().path)}
      class="flex-1 min-w-0"
      getTarget={() =>
        !isArchiveView(state().path) && !isNonDirectoryPath(state().path)
          ? { paths: [state().path], background: true, context: "background" }
          : null
      }
      onBeforeOpen={() => setActivePane(pane())}
      trigger={(onContextMenu) => (
        <View
          onContextMenu={onContextMenu}
          onWheel={handlePaneWheel}
          onMouseEnter={() => props.onHoverChange?.(true)}
          onMouseLeave={() => props.onHoverChange?.(false)}
          ref={(r) => {
            paneFocusRef = r;
            registerDropTarget({
              id: paneDropId(),
              kind: "pane",
              priority: 10,
              ref: r,
              getDestPath: () => (canAcceptPaneDrop() ? state().path : ""),
              getLabel: () => {
                const parsed = parseArchiveViewPath(state().path);
                return parsed
                  ? folderTitleFromPath(parsed.innerPath || parsed.archivePath)
                  : folderTitleFromPath(state().path);
              },
            });
          }}
          focusable
          testID={`pane-${pane()}`}
          onFocus={() => setPaneTextFocus(pane(), false)}
          onBlur={() => {
            composing = false;
            setPaneTextFocus(pane(), null);
          }}
          onCompositionChange={(e) => {
            if (composing !== e.composing) setPaneTextFocus(pane(), e.composing);
            composing = e.composing;
            if (composing) cancelPendingRename();
          }}
          onTextInput={({ text }) => {
            // NSH treats this focused view as editing. The notEditing ASCII
            // fallback is therefore inactive and this is the only text source.
            if (
              !text ||
              /[\x00-\x1f\x7f]/.test(text) ||
              (!composing && text === " " && !typeAheadState()) ||
              !isActive() ||
              keyboardZone() !== "files" ||
              editingPath() ||
              inlineRename() ||
              activeDialog() ||
              conflictPrompt() ||
              quickLookEntry() ||
              propertiesEntry() ||
              launcherOpen() ||
              shortcutRecording() !== null ||
              (isVirtualView(state().path) && !paneIsGlobalSearch(pane()))
            ) {
              return;
            }
            cancelPendingRename();
            typeAheadChar(text, pane());
          }}
          onPress={() => {
            if (wasMarqueeJustEnded(pane())) return;
            clearTypeAhead();
            setActivePane(pane());
            clearSelection(pane());
            requestPaneFocus();
          }}
          onFileDragEnter={() => externalDrop.enter()}
          onFileDragLeave={externalDrop.leave}
          onFileDrop={(e) => externalDrop.drop(e.uris)}
          class={`relative flex-1 min-w-0 bg-transparent focus-visible:outline-none ${
            isDropTargetHovered(paneDropId()) ? "ring-2 ring-inset ring-primary/60" : ""
          }`}
        >
      {/* Independent per-pane navigation bar & active focus highlight in Dual Pane mode */}
      <If when={dualPaneEnabled()}>
        <DualPaneHeader pane={pane()} />
      </If>

      <If
        when={isHomeView(state().path) && !paneIsGlobalSearch(pane())}
        else={
          <>
          <If when={paneIsGlobalSearch(pane())}>
            <View
              testID="global-search-banner"
              class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-background/60 px-3 py-1.5"
            >
              <View class="flex-1 min-w-0 flex-row items-center gap-2">
                <Icon name="hard-drive" size={14} tone="primary" />
                <Text class="truncate text-xs text-foreground tabular-nums">
                  {paneGlobalSearchMeta(pane()).loading
                    ? t("fileList.searchingAllDisks", { query: paneGlobalSearchMeta(pane()).query })
                    : t("fileList.globalSearchSummary", {
                        query: paneGlobalSearchMeta(pane()).query,
                        count: paneGlobalSearchMeta(pane()).hitCount,
                        ms: paneGlobalSearchMeta(pane()).elapsedMs.toFixed(1),
                      })}
                </Text>
              </View>
              <View class="shrink-0 flex-row items-center gap-1.5">
                <If when={!isHomeView(state().path)}>
                  <Button
                    label={t("addressBar.scopeFolderShort")}
                    icon="folder"
                    variant="outline"
                    size="xs"
                    onPress={() => setSearchScope("folder", pane())}
                  />
                </If>
                <Button
                  label={t("common.clearFilter")}
                  icon="x"
                  variant="ghost"
                  size="xs"
                  onPress={() => clearSearch(pane())}
                />
              </View>
            </View>
          </If>
          <If when={isArchiveView(state().path) && !paneIsGlobalSearch(pane())}>
            <ArchiveHeaderBanner path={state().path} pane={pane()} />
          </If>
          <If when={isSmartView(state().path) && !paneIsGlobalSearch(pane())}>
            <SmartCollectionBanner path={state().path} pane={pane()} />
          </If>
          <If when={tidyEnabled() && !isNonDirectoryPath(state().path) && !paneIsGlobalSearch(pane())}>
            <TidyFolderBanner
              path={state().path}
              entryKey={entries().map((e) => [e.name, e.modifiedMs, e.size].join("|")).join("\0")}
            />
          </If>
          <If
            when={paneListingError(pane())}
        else={
          <If
            when={isInitialListingLoad() || slowSwitchingDir()}
            else={
              <If
                when={
                  paneViewMode(pane()) === "columns" &&
                  !dualPaneEnabled() &&
                  (entries().length > 0 || state().searchQuery.trim().length === 0)
                }
                else={
                  <If
                    when={entries().length === 0}
                    else={
                      <If
                        when={paneViewMode(pane()) === "grid"}
                        else={
                          <If
                            when={paneViewMode(pane()) === "list"}
                            else={
                              /* Details View: Resizable Left-Packed Columns + Right-Side Folder Empty Gutter */
                              <FileDetailsList
                                pane={pane()}
                                rows={detailsRows()}
                                cols={detailsCols()}
                                isSelected={isSelected}
                                isFocusCursor={isFocusCursor}
                                isCut={isCut}
                                canDragEntries={canDragEntries}
                                entryDropDest={entryDropDest}
                                externalDrop={externalDrop}
                                entryMenuPaths={entryMenuPaths}
                                ensureEntrySelectedForMenu={ensureEntrySelectedForMenu}
                                beginEntryDrag={beginEntryDrag}
                                onListRef={(r) => setModeListRef("details", r)}
                                onViewportWidth={(w) => {
                                  if (Math.abs(w - detailsViewportWidth()) >= 2) {
                                    detailsViewportWidth.set(w);
                                  }
                                }}
                                onScrollMetrics={(top, h) => {
                                  recordScrollOffset("details", top);
                                  if (h > 0) detailsViewportH = h;
                                }}
                                onToggleGroup={toggleGroupCollapsed}
                                onCollapseAllGroups={collapseAllGroups}
                                onExpandAllGroups={expandAllGroups}
                              />
                            }
                          >
                            {/* List View: Windows-Explorer-style column-major compact list */}
                            <FileCompactList
                              pane={pane()}
                              grouped={isListGrouped()}
                              columns={compactListColumns()}
                              groupedRows={compactListGroupedRows()}
                              isSelected={isSelected}
                              isFocusCursor={isFocusCursor}
                              isCut={isCut}
                              canDragEntries={canDragEntries}
                              entryDropDest={entryDropDest}
                              externalDrop={externalDrop}
                              entryMenuPaths={entryMenuPaths}
                              ensureEntrySelectedForMenu={ensureEntrySelectedForMenu}
                              beginEntryDrag={beginEntryDrag}
                              onListRef={(r) => setModeListRef("list", r)}
                              onViewportSize={(w, h) => {
                                setPaneListViewportSize(pane(), w, h);
                              }}
                              onScrollMetrics={(offset, extent) => {
                                recordScrollOffset("list", offset);
                                if (extent > 0) compactListViewportExtent = extent;
                              }}
                              onToggleGroup={toggleGroupCollapsed}
                              onCollapseAllGroups={collapseAllGroups}
                              onExpandAllGroups={expandAllGroups}
                              onWheelZoom={handlePaneWheel}
                            />
                          </If>
                        }
                      >
                        {/* Grid View (responsive virtualized rows with icon size presets & grouping) */}
                        <FileGridList
                          pane={pane()}
                          rows={gridRows()}
                          isSelected={isSelected}
                          isFocusCursor={isFocusCursor}
                          isCut={isCut}
                          canDragEntries={canDragEntries}
                          entryDropDest={entryDropDest}
                          externalDrop={externalDrop}
                          entryMenuPaths={entryMenuPaths}
                          ensureEntrySelectedForMenu={ensureEntrySelectedForMenu}
                          beginEntryDrag={beginEntryDrag}
                          onListRef={(r) => setModeListRef("grid", r)}
                          onViewportWidth={(w) => setPaneGridViewportWidth(pane(), w)}
                          onScrollMetrics={(top, h) => {
                            recordScrollOffset("grid", top);
                            if (h > 0) gridViewportH = h;
                          }}
                          onToggleGroup={toggleGroupCollapsed}
                          onCollapseAllGroups={collapseAllGroups}
                          onExpandAllGroups={expandAllGroups}
                        />
                      </If>
                    }
                  >
                    <If
                      when={state().searchQuery.trim().length > 0}
                      else={
                        <If
                          when={isTagView(state().path)}
                          else={
                            <If
                              when={isArchiveView(state().path)}
                              else={
                                <If
                                  when={isSmartView(state().path)}
                                  else={
                                    <If
                                      when={isLinuxView(state().path)}
                                      else={
                                        <EmptyState
                                          icon="folder"
                                          title={t("fileList.emptyFolder")}
                                          description={t("fileList.emptyFolderDesc")}
                                          action={
                                            <Button
                                              label={t("fileList.newFolderEllipsis")}
                                              icon="folder-plus"
                                              variant="outline"
                                              size="sm"
                                              onPress={() => {
                                                setActivePane(pane());
                                                openNewFolderDialog();
                                              }}
                                            />
                                          }
                                        />
                                      }
                                    >
                                      <EmptyState
                                        icon="linux"
                                        title={t("sidebar.wslEmpty")}
                                        description={t("sidebar.wslEmptyDesc")}
                                      />
                                    </If>
                                  }
                                >
                                  <EmptyState
                                    icon={smartCollectionForPath(state().path)?.icon ?? "sparkles"}
                                    title={
                                      smartCollectionForPath(state().path)
                                        ? t("smartCollections.emptyTitle")
                                        : t("smartCollections.missingTitle")
                                    }
                                    description={
                                      smartCollectionForPath(state().path)
                                        ? t("smartCollections.emptyDesc")
                                        : t("smartCollections.missingDesc")
                                    }
                                    action={
                                      smartIdFromPath(state().path) &&
                                      smartCollectionForPath(state().path) ? (
                                        <Button
                                          label={t("smartCollections.editRules")}
                                          icon="sliders-horizontal"
                                          variant="outline"
                                          size="sm"
                                          onPress={() =>
                                            openEditSmartCollectionDialog(
                                              smartIdFromPath(state().path)!,
                                            )
                                          }
                                        />
                                      ) : undefined
                                    }
                                  />
                                </If>
                              }
                            >
                              <EmptyState
                                icon="file-archive"
                                title={t("fileList.emptyArchiveFolder")}
                                description={t("fileList.emptyArchiveFolderDesc")}
                              />
                            </If>
                          }
                        >
                          <EmptyState
                            icon="tag"
                            title={t("tags.noTaggedItems", {
                              label: localizedTagLabel(tagDef(tagColorFromPath(state().path) ?? "red").id),
                            })}
                            description={t("tags.noTaggedItemsDesc")}
                          />
                        </If>
                      }
                    >
                      <EmptyState
                        icon="search"
                        title={t("fileList.noMatchingItems", { query: state().searchQuery.trim() })}
                        description={t("fileList.noMatchingItemsDesc")}
                        action={
                          <Button
                            label={t("common.clearFilter")}
                            variant="outline"
                            size="sm"
                            onPress={() => {
                              setActivePane(pane());
                              setSearchQuery("");
                            }}
                          />
                        }
                      />
                    </If>
                  </If>
                }
              >
                <FileColumnsView pane={pane()} externalDrop={externalDrop} />
              </If>
            }
          >
            <View class="flex-1 items-center justify-center">
              <Text class="text-sm text-muted-foreground">{t("fileList.loadingFolder")}</Text>
            </View>
          </If>
        }
      >
        {(err) => {
          const pwKind = () => classifyArchivePasswordError(err());
          const archiveInfo = () => parseArchiveViewPath(state().path);
          return (
            <If
              when={pwKind() && archiveInfo()}
              else={
                <EmptyState
                  icon="alert-circle"
                  title={t("fileList.couldNotOpenFolder")}
                  description={err()}
                  action={
                    <View class="flex-row gap-2">
                      <Button label={t("common.retry")} variant="outline" size="sm" onPress={refresh} />
                      <If when={isFavorite(state().path)}>
                        <Button
                          label={t("commandBar.unpinFromFavorites")}
                          icon="pin-off"
                          variant="outline"
                          size="sm"
                          onPress={() => {
                            removeFavorite(state().path);
                            navigate(HOME_VIEW_PATH, pane());
                          }}
                        />
                      </If>
                      <Button
                        label={t("fileList.goHome")}
                        variant="secondary"
                        size="sm"
                        onPress={() => navigate(FileSystem.homeDir(), pane())}
                      />
                    </View>
                  }
                />
              }
            >
              <EmptyState
                icon="lock"
                title={
                  pwKind() === "invalid"
                    ? t("dialogs.wrongPasswordTitle")
                    : t("dialogs.encryptedArchiveTitle")
                }
                description={
                  archiveInfo()
                    ? folderTitleFromPath(archiveInfo()!.archivePath)
                    : t("dialogs.encryptedArchiveDesc")
                }
                action={
                  <View class="flex-row gap-2">
                    <Button
                      label={t("dialogs.enterPasswordAction")}
                      variant="primary"
                      size="sm"
                      testID="archive-unlock-btn"
                      onPress={() => {
                        const info = archiveInfo();
                        if (info) {
                          void unlockArchiveAndRefresh(
                            info.archivePath,
                            pwKind() === "invalid",
                            pane(),
                          );
                        }
                      }}
                    />
                    <Button
                      label={t("fileList.goHome")}
                      variant="secondary"
                      size="sm"
                      onPress={() => navigate(FileSystem.homeDir(), pane())}
                    />
                  </View>
                }
              />
            </If>
          );
        }}
          </If>
          </>
        }
      >
        <HomeView pane={pane()} />
      </If>

      {/* Incremental type-ahead jump pill */}
      <If
        when={
          typeAheadState()?.pane === pane() && typeAheadState()?.path === state().path
            ? typeAheadState()
            : null
        }
      >
        {(ta) => (
          <View
            testID={`pane-${pane()}-typeahead`}
            style={{ pointerEvents: "none" }}
            class={`absolute right-3 bottom-3 z-20 flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1 shadow-md ${
              ta().matched
                ? "border-primary/40 bg-popover"
                : "border-destructive/40 bg-popover"
            }`}
          >
            <Icon name="search" size={12} tone={ta().matched ? "primary" : "muted"} />
            <Text
              class={`text-xs font-medium font-mono ${
                ta().matched ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {ta().query}
            </Text>
          </View>
        )}
      </If>

      {/* External OS file drop target highlight */}
      <If when={Boolean(externalDrop.target())}>
        <View
          style={{ pointerEvents: "none" }}
          class={`absolute inset-2 z-20 items-center justify-center ${
            externalDrop.target() === state().path
              ? "rounded-xl border-2 border-dashed border-primary bg-primary/10"
              : ""
          }`}
        >
          <View class="flex-row items-center gap-2 rounded-lg border border-primary/40 bg-popover px-4 py-2.5 shadow-lg">
            <Icon name="folder-plus" size={16} tone="primary" />
            <Text class="text-xs font-semibold text-foreground">
              {t("fileList.dropToCopyInto", { folder: folderTitleFromPath(externalDrop.target()) })}
            </Text>
          </View>
        </View>
      </If>
        </View>
      )}
    >
      {(shell) => (
        <If
          when={isArchiveView(state().path)}
          else={<FolderBlankContextMenuItems pane={pane()} shell={shell} />}
        >
          <ArchiveBlankContextMenuItems pane={pane()} />
        </If>
      )}
    </ShellContextMenuHost>
  );
}
