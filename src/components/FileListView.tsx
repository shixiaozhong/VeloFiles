import type { ListRef, PressEvent, ViewRef } from "nsh";
import { cleanup, computed, effect, Image, List, signal, View } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import {
  displayEntryName,
  folderTitleFromPath,
  formatBytes,
  formatDate,
  groupEntries,
  isPreviewableImage,
  kindLabel,
  pathToFileUrl,
  type EntryGroup,
} from "../format";
import { localizedTagLabel, t } from "../i18n";
import {
  activePane,
  autoCalculateFolderSizes,
  calculateFolderSizes,
  cancelFileDrag,
  cancelFolderSizeChannel,
  clearSearch,
  clearSelection,
  clipboard,
  compactView,
  currentWindowId,
  detailsColumnWidths,
  dualPaneEnabled,
  editingPath,
  fileTagsEnabled,
  finishFileDrag,
  focusPaneSeq,
  folderSizeFor,
  folderSizesVersion,
  importDroppedFiles,
  inlineRename,
  isArchiveView,
  isDropTargetHovered,
  isFolderSizeCalculating,
  isHomeView,
  isInlineRenaming,
  isNonDirectoryPath,
  isPathBeingDragged,
  isTagView,
  isVirtualView,
  keyboardZone,
  navigate,
  navigateAndSelect,
  openEntry,
  openNewFolderDialog,
  openQuickLook,
  paneGlobalSearchMeta,
  paneGridColumnCount,
  paneGridSize,
  paneGroupBy,
  paneIsGlobalSearch,
  paneListingError,
  paneListingState,
  paneState,
  paneViewMode,
  paneVisibleEntries,
  parseArchiveViewPath,
  refresh,
  registerDropTarget,
  requestPaneFocus,
  selectionScrollSeq,
  selectOnly,
  selectRange,
  setActivePane,
  setPaneGridColumnCount,
  setSearchQuery,
  setSearchScope,
  showFileExtensions,
  startFileDrag,
  tagColorFromPath,
  tagDef,
  tagsForPath,
  toggleSelect,
  unregisterDropTarget,
  updateFileDrag,
  type PaneId,
} from "../store";
import { FileColumnsView } from "./FileColumnsView";
import { FileEntryIcon } from "./FileEntryIcon";
import { HomeView } from "./HomeView";
import { InlineRenameInput } from "./InlineRenameInput";
import { ShellContextMenuHost } from "./ShellContextMenu";
import { ArchiveHeaderBanner } from "./file-list/ArchiveHeaderBanner";
import {
  ColumnHeader,
  DualPaneHeader,
  GRID_SIZE_METRICS,
  GroupSectionHeader,
  type DetailsListRow,
  type GridListRow,
} from "./file-list/FileListChrome";
import {
  ArchiveBlankContextMenuItems,
  ArchiveEntryContextMenuItems,
  EntryContextMenuItems,
  FolderBlankContextMenuItems,
} from "./file-list/FileListContextMenus";
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  MOTION_CLASSES,
  Text,
  TruncatedText,
} from "../ui";

function TagDots(props: { path: string }) {
  const colors = () => (fileTagsEnabled() ? tagsForPath(props.path) : []);
  return (
    <If when={colors().length > 0}>
      <View class="shrink-0 flex-row items-center gap-1">
        <Each of={colors()} key={(c) => c}>
          {(color) => (
            <View
              style={{ backgroundColor: tagDef(color()).hex }}
              class="size-2 rounded-full"
            />
          )}
        </Each>
      </View>
    </If>
  );
}

// Lightweight double-press tracker (module-scoped, never per-row signal).
let lastPress = { pane: "" as string, path: "", at: 0 };

// Tracks image paths that failed thumbnail decode, keyed by path so recycled List cells stay accurate.
const failedThumbnails = signal<Record<string, boolean>>({});
function markThumbnailFailed(path: string) {
  if (failedThumbnails()[path]) return;
  failedThumbnails.update((m) => ({ ...m, [path]: true }));
}

function handleItemPress(pane: PaneId, entry: FileEntry, e?: PressEvent) {
  const mods = e?.modifiers;
  const isCtrl = Boolean(mods?.control || mods?.platform);
  const isShift = Boolean(mods?.shift);

  if (isShift) {
    lastPress = { pane: "", path: "", at: 0 };
    selectRange(entry.path, pane, isCtrl);
    requestPaneFocus();
    return;
  }

  if (isCtrl) {
    lastPress = { pane: "", path: "", at: 0 };
    toggleSelect(entry.path, pane);
    requestPaneFocus();
    return;
  }

  const now = Date.now();
  const sameItem = lastPress.pane === pane && lastPress.path === entry.path;
  const isDoubleClick =
    sameItem && ((e?.clickCount ?? 0) >= 2 || now - lastPress.at < 420);

  if (isDoubleClick) {
    lastPress = { pane: "", path: "", at: 0 };
    openEntry(entry, pane);
  } else {
    lastPress = { pane, path: entry.path, at: now };
    selectOnly(entry.path, pane);
    requestPaneFocus();
  }
}

let nextDropSlot = 1;

export function FileListView(props: { pane?: PaneId }) {
  const pane = (): PaneId => props.pane ?? "left";
  const state = () => paneState(pane());
  const entries = () => paneVisibleEntries(pane());
  const isActive = () => activePane() === pane();
  const gridMetrics = () => GRID_SIZE_METRICS[paneGridSize(pane())];
  const gridViewportWidth = signal(880);

  effect(() => {
    if (paneViewMode(pane()) !== "grid") return;
    const w = gridViewportWidth();
    const metrics = gridMetrics();
    if (w > 0) {
      setPaneGridColumnCount(pane(), Math.floor((w - 24) / metrics.cellWidth));
    }
  });

  const entryGroups = computed<EntryGroup[]>(() => {
    const group = paneGroupBy(pane());
    if (group === "none") return [];
    const list = entries();
    if (group === "size") {
      void folderSizesVersion();
      return groupEntries(list, group, (e) => folderSizeFor(e.path, e.modifiedMs)?.bytes ?? null);
    }
    return groupEntries(list, group);
  });

  const detailsRows = computed<DetailsListRow[]>(() => {
    if (paneIsGlobalSearch(pane()) || paneGroupBy(pane()) === "none") {
      return entries().map((entry) => ({ kind: "entry", id: entry.path, entry }));
    }
    const rows: DetailsListRow[] = [];
    for (const grp of entryGroups()) {
      rows.push({ kind: "group", id: `group:${grp.id}`, label: grp.label, count: grp.items.length });
      for (const entry of grp.items) {
        rows.push({ kind: "entry", id: entry.path, entry });
      }
    }
    return rows;
  });

  const gridRows = computed<GridListRow[]>(() => {
    const cols = paneGridColumnCount(pane());
    const sizeKey = paneGridSize(pane());
    const pushChunks = (rows: GridListRow[], list: FileEntry[], prefix: string) => {
      for (let i = 0; i < list.length; i += cols) {
        const slice = list.slice(i, i + cols);
        rows.push({
          kind: "items",
          id: `${prefix}:${sizeKey}:${cols}:${slice.map((e) => e.path).join("|")}`,
          items: slice,
        });
      }
    };
    const rows: GridListRow[] = [];
    if (paneIsGlobalSearch(pane()) || paneGroupBy(pane()) === "none") {
      pushChunks(rows, entries(), "all");
      return rows;
    }
    for (const grp of entryGroups()) {
      rows.push({ kind: "group", id: `group:${grp.id}`, label: grp.label, count: grp.items.length });
      pushChunks(rows, grp.items, grp.id);
    }
    return rows;
  });

  const externalDropActive = signal(false);
  const detailsViewportWidth = signal(0);
  const detailsCols = computed(() => {
    const raw = detailsColumnWidths();
    const isGlobal = paneIsGlobalSearch(pane());
    const showKind = !dualPaneEnabled() && !isGlobal;
    const actionsWidth = isGlobal ? 58 : 0;
    const fixedNonName =
      raw.modified + (showKind ? raw.kind : 0) + raw.size + actionsWidth + 18;
    const avail = detailsViewportWidth();

    if (isGlobal) {
      const usable =
        avail > 0 ? Math.max(520, Math.floor(avail - 16)) : raw.name + fixedNonName + 260;
      const nameWidth = Math.min(raw.name, Math.max(160, Math.floor(usable * 0.28)));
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
      avail > 0 && raw.name + fixedNonName > avail - 16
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
  let paneFocusRef: ViewRef | undefined;
  let detailsListRef: ListRef | undefined;
  let gridListRef: ListRef | undefined;
  let detailsScrollTop = 0;
  let detailsViewportH = 520;
  let gridScrollTop = 0;
  let gridViewportH = 520;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    if (focusTimer !== undefined) {
      clearTimeout(focusTimer);
      focusTimer = undefined;
    }
  });

  const ownerWindowId = currentWindowId();
  const folderSizeChannel = () => `${ownerWindowId}:${pane()}`;

  // Reset tracked scroll offsets and stop stale folder-size scans when navigating.
  effect(() => {
    void state().path;
    detailsScrollTop = 0;
    gridScrollTop = 0;
    cancelFolderSizeChannel(folderSizeChannel());
  });

  // Optionally auto-calculate uncached folder sizes in the active folder.
  effect(() => {
    const enabled = autoCalculateFolderSizes();
    const path = state().path;
    const list = entries();
    if (enabled && !isVirtualView(path)) {
      calculateFolderSizes(list, { force: false, channel: folderSizeChannel() });
    }
  });

  cleanup(() => cancelFolderSizeChannel(folderSizeChannel()));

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

  // Keep keyboard-selected row visible inside the active pane's virtualized list.
  effect(() => {
    const seq = selectionScrollSeq();
    if (seq === 0 || !isActive()) return;
    const focusPath = state().selectionFocus;
    if (!focusPath) return;

    const mode = paneViewMode(pane());
    const isDetails = mode !== "grid";
    if (isDetails && detailsListRef) {
      const idx = detailsRows().findIndex((r) => r.kind === "entry" && r.entry.path === focusPath);
      if (idx === -1) return;
      const rowStep = compactView() ? 26 : 34;
      const top = idx * rowStep;
      const bottom = top + rowStep;
      const viewH = detailsViewportH > 0 ? detailsViewportH : 520;
      if (top < detailsScrollTop) {
        detailsListRef.scrollToIndex({ index: idx, viewPosition: 0, animated: false });
      } else if (bottom > detailsScrollTop + viewH) {
        detailsListRef.scrollToIndex({ index: idx, viewPosition: 1, animated: false });
      }
    } else if (!isDetails && mode === "grid" && gridListRef) {
      const rowIdx = gridRows().findIndex(
        (r) => r.kind === "items" && r.items.some((e) => e.path === focusPath),
      );
      if (rowIdx === -1) return;
      const metrics = gridMetrics();
      const rowStep = compactView() ? metrics.compactRowHeight : metrics.rowHeight;
      const top = rowIdx * rowStep;
      const bottom = top + rowStep;
      const viewH = gridViewportH > 0 ? gridViewportH : 520;
      if (top < gridScrollTop) {
        gridListRef.scrollToIndex({ index: rowIdx, viewPosition: 0, animated: false });
      } else if (bottom > gridScrollTop + viewH) {
        gridListRef.scrollToIndex({ index: rowIdx, viewPosition: 1, animated: false });
      }
    }
  });

  const isSelected = (path: string) => state().selectedPaths.includes(path);
  const isFocusCursor = (path: string) =>
    state().selectedPaths.length > 1 && state().selectionFocus === path;
  const isCut = (path: string) => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(path);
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
    startFileDrag(dragPaths, entry.name, pane(), pageX, pageY, copyMode);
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
          onPress={() => {
            setActivePane(pane());
            clearSelection(pane());
          }}
          onFileDragEnter={() => {
            if (canAcceptPaneDrop()) externalDropActive.set(true);
          }}
          onFileDragLeave={() => externalDropActive.set(false)}
          onFileDrop={(e) => {
            externalDropActive.set(false);
            if (canAcceptPaneDrop()) {
              importDroppedFiles(e.uris, state().path);
            }
          }}
          class={`relative flex-1 min-w-0 bg-card focus-visible:outline-none ${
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
          <If
            when={paneListingError(pane())}
        else={
          <If
            when={paneListingState(pane()) === "pending" && entries().length === 0}
            else={
              <If
                when={entries().length === 0}
                else={
                <If
                  when={paneViewMode(pane()) === "columns" && !dualPaneEnabled()}
                  else={
                    <If
                      when={paneViewMode(pane()) !== "grid"}
                      else={
                        /* Grid View (responsive virtualized rows with icon size presets & grouping) */
                      <List
                        ref={(r) => (gridListRef = r)}
                        testID={`pane-${pane()}-grid`}
                        each={gridRows()}
                        keyExtractor={(row) => row.id}
                        estimatedItemSize={
                          compactView()
                            ? gridMetrics().compactRowHeight
                            : gridMetrics().rowHeight
                        }
                        onLayout={(e) => {
                          const w = e.bounds.size.width;
                          if (w > 0) {
                            gridViewportWidth.set(w);
                          }
                        }}
                        onPress={() => {
                          setActivePane(pane());
                          clearSelection(pane());
                        }}
                        onScroll={(e) => {
                          gridScrollTop = e.offset.y;
                          if (e.size.height > 0) gridViewportH = e.size.height;
                        }}
                        class="flex-1"
                        contentClass={compactView() ? "p-2 gap-1.5" : "p-3 gap-2"}
                      >
                        {(row) => (
                          <If
                            when={
                              row().kind === "group"
                                ? (row() as Extract<GridListRow, { kind: "group" }>)
                                : undefined
                            }
                            else={
                              <If
                                when={
                                  row().kind === "items"
                                    ? (row() as Extract<GridListRow, { kind: "items" }>).items
                                    : undefined
                                }
                              >
                                {(items) => (
                                  <View class="w-full flex-row items-start gap-2">
                                    <Each of={items()} key={(e) => e.path}>
                                      {(entry) => {
                                        const canAcceptDrop = () => entry().isDir && !isArchiveView(entry().path);
                                        let dropSlotId: string | null = null;
                                        cleanup(() => {
                                          if (dropSlotId) unregisterDropTarget(dropSlotId);
                                        });
                                        const dropHovered = () =>
                                          dropSlotId !== null && isDropTargetHovered(dropSlotId);
                                        const dragged = () => isPathBeingDragged(entry().path);
                                        const renaming = () => isInlineRenaming(pane(), entry().path);
                                        return (
                                        <View class="flex-1 min-w-0 overflow-hidden">
                                          <ShellContextMenuHost
                                            pane={pane()}
                                            class="w-full min-w-0 overflow-hidden"
                                            getTarget={() =>
                                              !isArchiveView(state().path)
                                                ? {
                                                    paths: entryMenuPaths(entry()),
                                                    background: false,
                                                    context: entry().isDir ? "dir" : "file",
                                                  }
                                                : null
                                            }
                                            onBeforeOpen={() => ensureEntrySelectedForMenu(entry())}
                                            renameEntry={() => entry()}
                                            trigger={(onContextMenu) => (
                                              <View
                                                onContextMenu={onContextMenu}
                                                ref={(r) => {
                                                  if (!canAcceptDrop()) return;
                                                  if (!dropSlotId) {
                                                    dropSlotId = `folder:${pane()}:grid:${nextDropSlot++}`;
                                                  }
                                                  registerDropTarget({
                                                    id: dropSlotId,
                                                    kind: "folder",
                                                    priority: 30,
                                                    ref: r,
                                                    getDestPath: () => entryDropDest(entry()),
                                                    getLabel: () => entry().name,
                                                  });
                                                }}
                                                accessible={!renaming()}
                                                focusable={!renaming()}
                                                role="option"
                                                accessibilityLabel={entry().name}
                                                accessibilityState={{ selected: isSelected(entry().path) }}
                                                onPress={(e) => {
                                                  if (!renaming()) handleItemPress(pane(), entry(), e);
                                                }}
                                                onMoveShouldSetResponder={(_e, g) =>
                                                  !renaming() &&
                                                  canDragEntries() &&
                                                  Math.hypot(g.dx, g.dy) > 6
                                                }
                                                onResponderGrant={(e) => {
                                                  beginEntryDrag(
                                                    entry(),
                                                    e.pageX,
                                                    e.pageY,
                                                    Boolean(e.modifiers.control),
                                                  );
                                                  return true;
                                                }}
                                                onResponderMove={(e) =>
                                                  updateFileDrag(
                                                    e.pageX,
                                                    e.pageY,
                                                    Boolean(e.modifiers.control),
                                                  )
                                                }
                                                onResponderRelease={finishFileDrag}
                                                onResponderTerminate={cancelFileDrag}
                                                onResponderTerminationRequest={() => false}
                                                class={`w-full min-w-0 overflow-hidden items-center justify-start rounded-(--radius) border focus-visible:outline-none ${
                                                  compactView()
                                                    ? "gap-1 px-1.5 py-1.5"
                                                    : "gap-1.5 px-2 py-2.5"
                                                } ${
                                                  dropHovered()
                                                    ? "border-primary bg-primary/15"
                                                    : isSelected(entry().path)
                                                      ? isFocusCursor(entry().path)
                                                        ? "border-primary bg-accent"
                                                        : "border-primary/40 bg-accent"
                                                      : "border-transparent hover:bg-muted active:bg-accent"
                                                } ${
                                                  isCut(entry().path) || dragged() ? "opacity-45" : ""
                                                } ${MOTION_CLASSES.hoverWash}`}
                                              >
                                                <If
                                                  when={
                                                    isPreviewableImage(entry()) &&
                                                    !isArchiveView(entry().path) &&
                                                    !failedThumbnails()[entry().path]
                                                  }
                                                  else={
                                                    <View
                                                      class={`${gridMetrics().iconBoxClass} items-center justify-end pb-0.5`}
                                                    >
                                                      <FileEntryIcon
                                                        entry={entry()}
                                                        size={gridMetrics().iconSize}
                                                      />
                                                    </View>
                                                  }
                                                >
                                                  <View
                                                    class={`${gridMetrics().thumbClass} items-center justify-end`}
                                                  >
                                                    <Image
                                                      src={pathToFileUrl(entry().path)}
                                                      onError={() => markThumbnailFailed(entry().path)}
                                                      style={{ objectPosition: "center bottom" }}
                                                      class="size-full object-contain"
                                                    />
                                                  </View>
                                                </If>
                                                <If
                                                  when={renaming()}
                                                  else={
                                                    <View class="min-h-8 w-full min-w-0 overflow-hidden flex-row items-start justify-center gap-1">
                                                      <TagDots path={entry().path} />
                                                      <TruncatedText
                                                        text={displayEntryName(entry(), showFileExtensions())}
                                                        tooltipText={entry().name}
                                                        maxLines={4}
                                                        class="min-w-0 flex-1 overflow-hidden line-clamp-4 text-center text-xs leading-4 text-foreground"
                                                      />
                                                    </View>
                                                  }
                                                >
                                                  <View class="w-full min-w-0">
                                                    <InlineRenameInput entry={entry()} variant="grid" />
                                                  </View>
                                                </If>
                                              </View>
                                            )}
                                          >
                                            {(shell) => (
                                              <If
                                                when={isArchiveView(state().path)}
                                                else={
                                                  <EntryContextMenuItems
                                                    pane={pane()}
                                                    entry={entry}
                                                    shell={shell}
                                                  />
                                                }
                                              >
                                                <ArchiveEntryContextMenuItems
                                                  pane={pane()}
                                                  entry={entry}
                                                />
                                              </If>
                                            )}
                                          </ShellContextMenuHost>
                                        </View>
                                        );
                                      }}
                                    </Each>
                                    <If when={items().length < paneGridColumnCount(pane())}>
                                      <Each
                                        of={Array.from({
                                          length: Math.max(0, paneGridColumnCount(pane()) - items().length),
                                        })}
                                        key={(_, i) => `pad-${i}`}
                                      >
                                        {() => <View class="flex-1 min-w-0" />}
                                      </Each>
                                    </If>
                                  </View>
                                )}
                              </If>
                            }
                          >
                            {(grp) => <GroupSectionHeader label={grp().label} count={grp().count} />}
                          </If>
                        )}
                      </List>
                    }
                  >
                    {/* Details View: Resizable Left-Packed Columns + Right-Side Folder Empty Gutter */}
                    <View
                      class="flex-1 min-w-0"
                      onLayout={(e) => {
                        const w = e.bounds.size.width;
                        if (w > 0 && Math.abs(w - detailsViewportWidth()) >= 2) {
                          detailsViewportWidth.set(w);
                        }
                      }}
                    >
                      <View class="flex-row items-center border-b border-border bg-card px-2">
                        <View
                          style={{ width: detailsCols().rowWidth }}
                          class="shrink-0 flex-row items-center px-2"
                        >
                          <ColumnHeader
                            pane={pane()}
                            label={t("common.name")}
                            sortBy="name"
                            col="name"
                            width={() => detailsCols().name}
                          />
                          <If when={paneIsGlobalSearch(pane())}>
                            <View
                              style={{ width: detailsCols().location }}
                              class="h-7 shrink-0 flex-row items-center px-2"
                            >
                              <Text class="truncate text-xs text-muted-foreground">
                                {t("fileList.locationColumn")}
                              </Text>
                            </View>
                          </If>
                          <ColumnHeader
                            pane={pane()}
                            label={t("common.dateModified")}
                            sortBy="modified"
                            col="modified"
                            width={() => detailsCols().modified}
                          />
                          <If when={!dualPaneEnabled() && !paneIsGlobalSearch(pane())}>
                            <ColumnHeader
                              pane={pane()}
                              label={t("common.type")}
                              sortBy="kind"
                              col="kind"
                              width={() => detailsCols().kind}
                            />
                          </If>
                          <ColumnHeader
                            pane={pane()}
                            label={t("common.size")}
                            sortBy="size"
                            col="size"
                            width={() => detailsCols().size}
                            alignEnd
                          />
                          <If when={paneIsGlobalSearch(pane())}>
                            <View
                              style={{ width: detailsCols().actions }}
                              class="h-7 shrink-0 flex-row items-center justify-end pe-1"
                            >
                              <Text class="text-xs text-muted-foreground">
                                {t("fileList.actionsColumn")}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <View class="flex-1 min-w-0" />
                      </View>
                      <List
                        ref={(r) => (detailsListRef = r)}
                        testID={`pane-${pane()}-list`}
                        each={detailsRows()}
                        keyExtractor={(row) => row.id}
                        estimatedItemSize={compactView() ? 24 : 28}
                        onPress={() => {
                          setActivePane(pane());
                          clearSelection(pane());
                        }}
                        onScroll={(e) => {
                          detailsScrollTop = e.offset.y;
                          if (e.size.height > 0) detailsViewportH = e.size.height;
                        }}
                        class="flex-1"
                        contentClass="px-2 py-0.5 gap-0"
                      >
                        {(row) => (
                          <If
                            when={
                              row().kind === "group"
                                ? (row() as Extract<DetailsListRow, { kind: "group" }>)
                                : undefined
                            }
                            else={
                              <If
                                when={
                                  row().kind === "entry"
                                    ? (row() as Extract<DetailsListRow, { kind: "entry" }>).entry
                                    : undefined
                                }
                              >
                                {(entry) => {
                                  const canAcceptDrop = () => entry().isDir && !isArchiveView(entry().path);
                                  let dropSlotId: string | null = null;
                                  cleanup(() => {
                                    if (dropSlotId) unregisterDropTarget(dropSlotId);
                                  });
                                  const dropHovered = () =>
                                    dropSlotId !== null && isDropTargetHovered(dropSlotId);
                                  const dragged = () => isPathBeingDragged(entry().path);
                                  const renaming = () => isInlineRenaming(pane(), entry().path);
                                  return (
                                  <View class="w-full flex-row items-center">
                                  <ShellContextMenuHost
                                    pane={pane()}
                                    class="shrink-0"
                                    style={{ width: detailsCols().rowWidth }}
                                    getTarget={() =>
                                      !isArchiveView(state().path)
                                        ? {
                                            paths: entryMenuPaths(entry()),
                                            background: false,
                                            context: entry().isDir ? "dir" : "file",
                                          }
                                        : null
                                    }
                                    onBeforeOpen={() => ensureEntrySelectedForMenu(entry())}
                                    renameEntry={() => entry()}
                                    trigger={(onContextMenu) => (
                                      <View
                                        onContextMenu={onContextMenu}
                                        ref={(r) => {
                                          if (!canAcceptDrop()) return;
                                          if (!dropSlotId) {
                                            dropSlotId = `folder:${pane()}:list:${nextDropSlot++}`;
                                          }
                                          registerDropTarget({
                                            id: dropSlotId,
                                            kind: "folder",
                                            priority: 30,
                                            ref: r,
                                            getDestPath: () => entryDropDest(entry()),
                                            getLabel: () => entry().name,
                                          });
                                        }}
                                        accessible={!renaming()}
                                        focusable={!renaming()}
                                        role="option"
                                        accessibilityLabel={entry().name}
                                        accessibilityState={{ selected: isSelected(entry().path) }}
                                        onPress={(e) => {
                                          if (!renaming()) handleItemPress(pane(), entry(), e);
                                        }}
                                        onMoveShouldSetResponder={(_e, g) =>
                                          !renaming() && canDragEntries() && Math.hypot(g.dx, g.dy) > 6
                                        }
                                        onResponderGrant={(e) => {
                                          beginEntryDrag(
                                            entry(),
                                            e.pageX,
                                            e.pageY,
                                            Boolean(e.modifiers.control),
                                          );
                                          return true;
                                        }}
                                        onResponderMove={(e) =>
                                          updateFileDrag(e.pageX, e.pageY, Boolean(e.modifiers.control))
                                        }
                                        onResponderRelease={finishFileDrag}
                                        onResponderTerminate={cancelFileDrag}
                                        onResponderTerminationRequest={() => false}
                                        class={`${
                                          compactView() ? "h-6" : "h-7"
                                        } w-full flex-row items-center rounded-(--radius) border px-2 focus-visible:outline-none ${
                                          dropHovered()
                                            ? "border-primary bg-primary/15"
                                            : isSelected(entry().path)
                                              ? isFocusCursor(entry().path)
                                                ? "border-primary/60 bg-accent"
                                                : "border-transparent bg-accent"
                                              : "border-transparent hover:bg-muted active:bg-accent"
                                        } ${
                                          isCut(entry().path) || dragged() ? "opacity-45" : ""
                                        } ${MOTION_CLASSES.hoverWash}`}
                                      >
                                        <View
                                          style={{ width: detailsCols().name }}
                                          class="shrink-0 overflow-hidden flex-row items-center gap-2 pe-2"
                                        >
                                          <View class="w-4 shrink-0 items-center justify-center">
                                            <FileEntryIcon
                                              entry={entry()}
                                              size={compactView() ? 14 : 15}
                                            />
                                          </View>
                                          <If
                                            when={renaming()}
                                            else={
                                              <TruncatedText
                                                text={displayEntryName(entry(), showFileExtensions())}
                                                tooltipText={entry().name}
                                                knownWidth={Math.max(40, detailsCols().name - 32)}
                                                noWrapSingleLine
                                                class="min-w-0 flex-1 overflow-hidden truncate text-sm text-foreground"
                                              />
                                            }
                                          >
                                            <InlineRenameInput entry={entry()} variant="list" />
                                          </If>
                                          <TagDots path={entry().path} />
                                        </View>
                                        <If when={paneIsGlobalSearch(pane())}>
                                          <View
                                            style={{ width: detailsCols().location }}
                                            class="shrink-0 overflow-hidden flex-row items-center px-2"
                                          >
                                            <TruncatedText
                                              text={FileSystem.parentDir(entry().path) ?? ""}
                                              knownWidth={Math.max(40, detailsCols().location - 16)}
                                              noWrapSingleLine
                                              class="min-w-0 flex-1 overflow-hidden truncate text-xs text-muted-foreground"
                                            />
                                          </View>
                                        </If>
                                        <Text
                                          style={{ width: detailsCols().modified }}
                                          class="shrink-0 truncate px-2 text-xs text-muted-foreground tabular-nums"
                                        >
                                          {formatDate(entry().modifiedMs)}
                                        </Text>
                                        <If when={!dualPaneEnabled() && !paneIsGlobalSearch(pane())}>
                                          <Text
                                            style={{ width: detailsCols().kind }}
                                            class="shrink-0 truncate px-2 text-xs text-muted-foreground"
                                          >
                                            {kindLabel(entry())}
                                          </Text>
                                        </If>
                                        <Text
                                          style={{ width: detailsCols().size }}
                                          class="shrink-0 truncate px-2 text-right text-xs text-muted-foreground tabular-nums"
                                        >
                                          {entry().isDir
                                            ? (() => {
                                                const cached = folderSizeFor(
                                                  entry().path,
                                                  entry().modifiedMs,
                                                );
                                                if (cached) return formatBytes(cached.bytes);
                                                return isFolderSizeCalculating(entry().path) ? "…" : "—";
                                              })()
                                            : formatBytes(entry().size)}
                                        </Text>
                                        <If when={paneIsGlobalSearch(pane())}>
                                          <View
                                            style={{ width: detailsCols().actions }}
                                            class="shrink-0 flex-row items-center justify-end gap-0.5"
                                          >
                                            <IconButton
                                              icon="folder-open"
                                              size="xs"
                                              tooltip={t("fileList.openFileLocation")}
                                              accessibilityLabel={t("fileList.openLocationFor", {
                                                name: entry().name,
                                              })}
                                              onPress={() => {
                                                const parent = FileSystem.parentDir(entry().path);
                                                if (parent) {
                                                  setActivePane(pane());
                                                  navigateAndSelect(parent, entry().path);
                                                }
                                              }}
                                            />
                                            <IconButton
                                              icon="eye"
                                              size="xs"
                                              tooltip={t("common.quickLook")}
                                              accessibilityLabel={t("fileList.previewFor", {
                                                name: entry().name,
                                              })}
                                              onPress={() => {
                                                selectOnly(entry().path, pane());
                                                openQuickLook(entry());
                                              }}
                                            />
                                          </View>
                                        </If>
                                      </View>
                                    )}
                                  >
                                    {(shell) => (
                                      <If
                                        when={isArchiveView(state().path)}
                                        else={
                                          <EntryContextMenuItems
                                            pane={pane()}
                                            entry={entry}
                                            shell={shell}
                                          />
                                        }
                                      >
                                        <ArchiveEntryContextMenuItems
                                          pane={pane()}
                                          entry={entry}
                                        />
                                      </If>
                                    )}
                                  </ShellContextMenuHost>
                                  <View
                                    testID={`pane-${pane()}-row-gutter`}
                                    onPress={() => {
                                      setActivePane(pane());
                                      clearSelection(pane());
                                    }}
                                    class="flex-1 min-w-0 self-stretch"
                                  />
                                  </View>
                                  );
                                }}
                              </If>
                            }
                          >
                            {(grp) => <GroupSectionHeader label={grp().label} count={grp().count} />}
                          </If>
                        )}
                      </List>
                    </View>
                  </If>
                  }
                >
                  <FileColumnsView pane={pane()} />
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
            <View class="flex-1 items-center justify-center">
              <Text class="text-sm text-muted-foreground">{t("fileList.loadingFolder")}</Text>
            </View>
          </If>
        }
      >
        {(err) => (
          <EmptyState
            icon="alert-circle"
            title={t("fileList.couldNotOpenFolder")}
            description={err()}
            action={
              <View class="flex-row gap-2">
                <Button label={t("common.retry")} variant="outline" size="sm" onPress={refresh} />
                <Button
                  label={t("fileList.goHome")}
                  variant="secondary"
                  size="sm"
                  onPress={() => navigate(FileSystem.homeDir(), pane())}
                />
              </View>
            }
          />
        )}
          </If>
          </>
        }
      >
        <HomeView pane={pane()} />
      </If>

      {/* External OS file drop target highlight */}
      <If when={externalDropActive() && canAcceptPaneDrop()}>
        <View
          style={{ pointerEvents: "none" }}
          class="absolute inset-2 z-20 items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10"
        >
          <View class="flex-row items-center gap-2 rounded-lg border border-primary/40 bg-popover px-4 py-2.5 shadow-lg">
            <Icon name="folder-plus" size={16} tone="primary" />
            <Text class="text-xs font-semibold text-foreground">
              {t("fileList.dropToCopyInto", { folder: folderTitleFromPath(state().path) })}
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
