import type { InputRef, ListRef, PressEvent, ViewRef } from "nsh";
import { cleanup, computed, effect, Image, keymap, List, resource, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { FilePreview } from "file-preview";
import { OsShell } from "os-shell";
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
  type SortKey,
} from "../format";
import {
  activePane,
  archiveViewPath,
  autoCalculateFolderSizes,
  calculateFolderSizes,
  cancelFileDrag,
  cancelFolderSizeChannel,
  cancelPaneDrag,
  canRedo,
  canUndo,
  clearSelection,
  clearTagsOnPaths,
  clipboard,
  compactView,
  compressToZip,
  confirmDelete,
  copyPathsToClipboard,
  copySelected,
  copyToOtherPane,
  cutSelected,
  detailsColumnWidths,
  diskTreeEnabled,
  dualPaneEnabled,
  editingPath,
  extractArchiveEntry,
  extractCurrentArchiveAll,
  extractSelectedArchiveItems,
  fileTagsEnabled,
  finishFileDrag,
  finishPaneDrag,
  focusPaneSeq,
  folderSizeFor,
  folderSizesVersion,
  goBack,
  goUp,
  hasPasteableFiles,
  hasTag,
  HOME_VIEW_PATH,
  importDroppedFiles,
  inlineRename,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  isDropTargetHovered,
  isFavorite,
  isFolderSizeCalculating,
  isHomeView,
  isInlineRenaming,
  isNonDirectoryPath,
  isPaneBeingDragged,
  isPathBeingDragged,
  isTagView,
  isVirtualView,
  keyboardZone,
  moveToOtherPane,
  navigate,
  openArchiveInExplorer,
  openArchiveInnerEntry,
  openBatchRenameDialog,
  openCompressDialog,
  openDiskTree,
  openEntry,
  openFileLocation,
  openFolderProperties,
  openNewFileDialog,
  openNewFolderDialog,
  openProperties,
  openQuickLook,
  openRenameDialog,
  paneCanGoBack,
  paneCanGoUp,
  paneGridColumnCount,
  paneGridSize,
  paneGroupBy,
  paneListingError,
  paneListingState,
  panePathSegments,
  paneSortDir,
  paneSortKey,
  paneState,
  paneViewMode,
  paneVisibleEntries,
  parseArchiveViewPath,
  pasteHere,
  redoLabel,
  redoLastAction,
  refresh,
  registerDropTarget,
  resetDetailsColumnWidth,
  runAsAdministrator,
  selectionScrollSeq,
  selectOnly,
  selectRange,
  setActivePane,
  setAsDesktopWallpaper,
  setDetailsColumnWidth,
  setGridSize,
  setGroupBy,
  setPaneGridColumnCount,
  setSearchQuery,
  setSort,
  setSortDirection,
  setViewMode,
  showFileExtensions,
  splitPaneToNewTab,
  startFileDrag,
  startPaneDrag,
  swapDualPanes,
  syncPaneToOther,
  TAG_COLORS,
  tagColorFromPath,
  tagDef,
  tagsForPath,
  toggleCompactView,
  toggleDualPane,
  toggleFavorite,
  toggleSelect,
  toggleTagOnPaths,
  undoLabel,
  undoLastAction,
  unregisterDropTarget,
  updateFileDrag,
  updatePaneDrag,
  type DetailsColumnKey,
  type GridIconSize,
  type PaneId,
} from "../store";
import { FileColumnsView } from "./FileColumnsView";
import { FileEntryIcon } from "./FileEntryIcon";
import { HomeView } from "./HomeView";
import { InlineRenameInput } from "./InlineRenameInput";
import {
  isAdminRunnableExt,
  isShortcutExt,
  isWallpaperImageExt,
  MoreOptionsSubmenu,
  PinnedShellMenuItems,
  ShellContextMenuHost,
  type ShellMenuController,
} from "./ShellContextMenu";
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  Input,
  MenuItem,
  MenuQuickAction,
  MenuQuickBar,
  MenuSeparator,
  MenuSub,
  MOTION_CLASSES,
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
    return;
  }

  if (isCtrl) {
    lastPress = { pane: "", path: "", at: 0 };
    toggleSelect(entry.path, pane);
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
  }
}

function EntryContextMenuItems(props: {
  pane: PaneId;
  entry: () => FileEntry;
  shell: ShellMenuController;
}) {
  const isCut = () => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(props.entry().path);
  };
  const multiPaths = () => {
    const selected = paneState(props.pane).selectedPaths;
    if (selected.length > 1 && selected.includes(props.entry().path)) {
      return selected;
    }
    return [props.entry().path];
  };
  const multiEntries = () => {
    const paths = multiPaths();
    if (paths.length <= 1) return [props.entry()];
    const set = new Set(paths);
    return paneVisibleEntries(props.pane).filter((e) => set.has(e.path));
  };
  const countSuffix = () => {
    const n = multiPaths().length;
    return n > 1 ? ` (${n} items)` : "";
  };
  const singleFile = () => !props.entry().isDir && multiPaths().length === 1;
  return (
    <>
      {/* Windows 11 / Files-style compact top quick-action icon bar */}
      <MenuQuickBar>
        <MenuQuickAction
          label={isCut() ? "Cut (in clipboard)" : `Cut${countSuffix()}`}
          icon="scissors"
          shortcut="Ctrl+X"
          active={isCut()}
          onSelect={() => cutSelected(multiPaths())}
        />
        <MenuQuickAction
          label={`Copy${countSuffix()}`}
          icon="copy"
          shortcut="Ctrl+C"
          onSelect={() => copySelected(multiPaths())}
        />
        <MenuQuickAction
          label="Paste here"
          icon="clipboard-paste"
          shortcut="Ctrl+V"
          disabled={!hasPasteableFiles()}
          onSelect={() => void pasteHere(props.pane)}
        />
        <MenuQuickAction
          label={multiEntries().length > 1 ? `Batch rename…${countSuffix()}` : "Rename"}
          icon="pencil"
          shortcut="F2"
          onSelect={() =>
            multiEntries().length > 1
              ? openBatchRenameDialog(multiEntries())
              : openRenameDialog(props.entry(), props.pane)
          }
        />
        <MenuQuickAction
          label={`Copy path${countSuffix()}`}
          icon="link-2"
          shortcut="Ctrl+Shift+C"
          onSelect={() => void copyPathsToClipboard(multiPaths())}
        />
        <MenuQuickAction
          label={`Move to Recycle Bin…${countSuffix()}`}
          icon="trash-2"
          shortcut="Del"
          destructive
          onSelect={() => void confirmDelete(multiEntries(), false)}
        />
      </MenuQuickBar>
      <MenuSeparator />
      {/* 2. Open & Preview (+ type-specific native actions) */}
      <If
        when={!props.entry().isDir && isBrowsableArchivePath(props.entry().path)}
        else={
          <MenuItem
            label={props.entry().isDir ? "Open" : "Open with default app"}
            icon={props.entry().isDir ? "folder" : "external-link"}
            onSelect={() => openEntry(props.entry(), props.pane)}
          />
        }
      >
        <MenuItem
          label={is3mfPath(props.entry().path) ? "Browse 3MF contents" : "Browse archive"}
          icon="folder-open"
          onSelect={() => openArchiveInExplorer(props.entry().path, false, props.pane)}
        />
        <MenuItem
          label="Browse in new tab"
          icon="plus"
          onSelect={() => openArchiveInExplorer(props.entry().path, true, props.pane)}
        />
        <MenuItem
          label="Open with default app"
          icon="external-link"
          onSelect={() => OsShell.openExternal(props.entry().path)}
        />
      </If>
      <If when={!props.entry().isDir}>
        <MenuItem
          label="Open with…"
          icon="settings"
          onSelect={() => OsShell.openWithDialog(props.entry().path)}
        />
      </If>
      <If when={props.entry().isDir || !isBrowsableArchivePath(props.entry().path)}>
        <MenuItem
          label="Quick Look"
          icon="eye"
          shortcut="Space"
          onSelect={() => openQuickLook(props.entry())}
        />
      </If>
      <If when={singleFile() && isShortcutExt(props.entry().extension)}>
        <MenuItem
          label="Open file location"
          icon="folder-symlink"
          onSelect={() => openFileLocation(props.entry().path, props.pane)}
        />
      </If>
      <If when={singleFile() && isAdminRunnableExt(props.entry().extension)}>
        <MenuItem
          label="Run as administrator"
          icon="shield"
          onSelect={() => runAsAdministrator(props.entry().path)}
        />
      </If>
      <If when={singleFile() && isWallpaperImageExt(props.entry().extension)}>
        <MenuItem
          label="Set as desktop background"
          icon="image"
          onSelect={() => setAsDesktopWallpaper(props.entry().path)}
        />
      </If>
      <MenuSeparator />
      {/* 3. Organize, Archive & Permanent Delete */}
      <If when={fileTagsEnabled()}>
        <MenuSub label={`Tags${countSuffix()}`} icon="tag">
          <Each of={TAG_COLORS} key={(t) => t.id}>
            {(tag) => (
              <MenuItem
                label={tag().label}
                dotColor={tag().hex}
                checked={hasTag(props.entry().path, tag().id)}
                onSelect={() => toggleTagOnPaths(multiPaths(), tag().id)}
              />
            )}
          </Each>
          <MenuSeparator />
          <MenuItem
            label="Clear tags"
            icon="x"
            disabled={tagsForPath(props.entry().path).length === 0 && multiPaths().length === 1}
            onSelect={() => clearTagsOnPaths(multiPaths())}
          />
        </MenuSub>
      </If>
      <If when={props.entry().isDir}>
        <MenuItem
          label={
            isFavorite(props.entry().path) ? "Unpin from Favorites" : "Pin to Favorites"
          }
          icon={isFavorite(props.entry().path) ? "pin-off" : "pin"}
          onSelect={() => toggleFavorite(props.entry().path, props.entry().name)}
        />
        <If when={diskTreeEnabled()}>
          <MenuItem
            label="Analyze space (DiskTree)"
            icon="chart-pie"
            onSelect={() => openDiskTree(props.entry().path)}
          />
        </If>
      </If>
      <If when={dualPaneEnabled()}>
        <MenuItem
          label={`Copy to other pane${countSuffix()}`}
          icon="copy"
          onSelect={() => copyToOtherPane(props.pane, multiPaths())}
        />
        <MenuItem
          label={`Move to other pane${countSuffix()}`}
          icon="arrow-right"
          onSelect={() => moveToOtherPane(props.pane, multiPaths())}
        />
      </If>
      <If
        when={singleFile() && FileSystem.isSupportedArchive(props.entry().path)}
        else={
          <>
            <MenuItem
              label={`Compress to ZIP${countSuffix()}`}
              icon="file-archive"
              onSelect={() => void compressToZip(multiPaths(), props.pane)}
            />
            <MenuItem
              label={`Compress as…${countSuffix()}`}
              icon="file-archive"
              onSelect={() => openCompressDialog(multiPaths(), props.pane)}
            />
          </>
        }
      >
        <MenuItem
          label="Extract to folder"
          icon="folder-plus"
          onSelect={() => void extractArchiveEntry(props.entry(), true, props.pane)}
        />
        <MenuItem
          label="Extract here"
          icon="folder"
          onSelect={() => void extractArchiveEntry(props.entry(), false, props.pane)}
        />
      </If>
      {/* 4. Pinned Third-Party Extensions (only shown when pinned) */}
      <PinnedShellMenuItems shell={props.shell} />
      <MenuSeparator />
      {/* 5. Properties & More Options */}
      <MenuItem
        label="Properties"
        icon="info"
        shortcut="Alt+Enter"
        onSelect={() => openProperties(props.entry())}
      />
      <MoreOptionsSubmenu shell={props.shell} />
    </>
  );
}

function FolderBlankContextMenuItems(props: { pane: PaneId; shell: ShellMenuController }) {
  const folderPath = () => paneState(props.pane).path;
  const viewMode = () => paneViewMode(props.pane);
  const gridSize = () => paneGridSize(props.pane);
  const sortKey = () => paneSortKey(props.pane);
  const sortDir = () => paneSortDir(props.pane);
  const groupBy = () => paneGroupBy(props.pane);
  return (
    <>
      <MenuQuickBar>
        <MenuQuickAction
          label="Paste here"
          icon="clipboard-paste"
          shortcut="Ctrl+V"
          disabled={!hasPasteableFiles()}
          onSelect={() => void pasteHere(props.pane)}
        />
        <MenuQuickAction
          label={canUndo() ? `Undo ${undoLabel()}` : "Undo"}
          icon="undo-2"
          shortcut="Ctrl+Z"
          disabled={!canUndo()}
          onSelect={() => undoLastAction()}
        />
        <MenuQuickAction
          label={canRedo() ? `Redo ${redoLabel()}` : "Redo"}
          icon="redo-2"
          shortcut="Ctrl+Y"
          disabled={!canRedo()}
          onSelect={() => redoLastAction()}
        />
        <MenuQuickAction
          label="Copy folder path"
          icon="link-2"
          shortcut="Ctrl+Shift+C"
          onSelect={() => void copyPathsToClipboard([folderPath()])}
        />
        <MenuQuickAction
          label="Refresh"
          icon="refresh-cw"
          shortcut="F5"
          onSelect={refresh}
        />
      </MenuQuickBar>
      <MenuSeparator />
      <MenuSub label="View" icon="monitor">
        <MenuItem
          label="Extra large icons"
          checked={viewMode() === "grid" && gridSize() === "xl"}
          onSelect={() => setGridSize("xl", props.pane)}
        />
        <MenuItem
          label="Large icons"
          checked={viewMode() === "grid" && gridSize() === "lg"}
          onSelect={() => setGridSize("lg", props.pane)}
        />
        <MenuItem
          label="Medium icons"
          checked={viewMode() === "grid" && gridSize() === "md"}
          onSelect={() => setGridSize("md", props.pane)}
        />
        <MenuItem
          label="Small icons"
          checked={viewMode() === "grid" && gridSize() === "sm"}
          onSelect={() => setGridSize("sm", props.pane)}
        />
        <MenuSeparator />
        <MenuItem
          label="Details"
          checked={viewMode() === "details"}
          onSelect={() => setViewMode("details", props.pane)}
        />
        <If when={!dualPaneEnabled()}>
          <MenuItem
            label="Columns"
            checked={viewMode() === "columns"}
            onSelect={() => setViewMode("columns", props.pane)}
          />
        </If>
        <MenuSeparator />
        <MenuItem
          label="Compact view"
          checked={compactView()}
          onSelect={toggleCompactView}
        />
      </MenuSub>
      <MenuSub label="Sort by" icon="arrow-up-down">
        <MenuItem
          label="Name"
          checked={sortKey() === "name"}
          onSelect={() => setSort("name", props.pane)}
        />
        <MenuItem
          label="Date modified"
          checked={sortKey() === "modified"}
          onSelect={() => setSort("modified", props.pane)}
        />
        <MenuItem
          label="Type"
          checked={sortKey() === "kind"}
          onSelect={() => setSort("kind", props.pane)}
        />
        <MenuItem
          label="Size"
          checked={sortKey() === "size"}
          onSelect={() => setSort("size", props.pane)}
        />
        <MenuSeparator />
        <MenuItem
          label="Ascending"
          checked={sortDir() === "asc"}
          onSelect={() => setSortDirection("asc", props.pane)}
        />
        <MenuItem
          label="Descending"
          checked={sortDir() === "desc"}
          onSelect={() => setSortDirection("desc", props.pane)}
        />
      </MenuSub>
      <MenuSub label="Group by" icon="list">
        <MenuItem
          label="(None)"
          checked={groupBy() === "none"}
          onSelect={() => setGroupBy("none", props.pane)}
        />
        <MenuItem
          label="Name"
          checked={groupBy() === "name"}
          onSelect={() => setGroupBy("name", props.pane)}
        />
        <MenuItem
          label="Date modified"
          checked={groupBy() === "modified"}
          onSelect={() => setGroupBy("modified", props.pane)}
        />
        <MenuItem
          label="Type"
          checked={groupBy() === "kind"}
          onSelect={() => setGroupBy("kind", props.pane)}
        />
        <MenuItem
          label="Size"
          checked={groupBy() === "size"}
          onSelect={() => setGroupBy("size", props.pane)}
        />
      </MenuSub>
      <MenuSeparator />
      <MenuSub label="New" icon="plus">
        <MenuItem
          label="New folder…"
          icon="folder-plus"
          shortcut="Ctrl+Shift+N"
          onSelect={() => {
            setActivePane(props.pane);
            openNewFolderDialog();
          }}
        />
        <MenuItem
          label="New text file…"
          icon="file-plus"
          onSelect={() => {
            setActivePane(props.pane);
            openNewFileDialog();
          }}
        />
      </MenuSub>
      <If when={diskTreeEnabled()}>
        <MenuSeparator />
        <MenuItem
          label="Analyze folder space (DiskTree)"
          icon="chart-pie"
          onSelect={() => openDiskTree(folderPath())}
        />
      </If>
      <PinnedShellMenuItems shell={props.shell} />
      <MenuSeparator />
      {/* Properties & More Options */}
      <MenuItem
        label="Properties"
        icon="info"
        shortcut="Alt+Enter"
        onSelect={() => void openFolderProperties(folderPath())}
      />
      <MoreOptionsSubmenu shell={props.shell} />
    </>
  );
}

function ArchiveEntryContextMenuItems(props: { pane: PaneId; entry: () => FileEntry }) {
  const multiPaths = () => {
    const selected = paneState(props.pane).selectedPaths;
    if (selected.length > 1 && selected.includes(props.entry().path)) {
      return selected;
    }
    return [props.entry().path];
  };
  const countSuffix = () => {
    const n = multiPaths().length;
    return n > 1 ? ` (${n} items)` : "";
  };
  const otherRealPaneDir = () => {
    if (!dualPaneEnabled()) return null;
    const other: PaneId = props.pane === "left" ? "right" : "left";
    const p = paneState(other).path;
    return p && !isNonDirectoryPath(p) ? p : null;
  };
  return (
    <>
      <If
        when={props.entry().isDir}
        else={
          <>
            <MenuItem
              label="Quick Look"
              icon="eye"
              shortcut="Space"
              onSelect={() => openQuickLook(props.entry())}
            />
            <MenuItem
              label="Open externally"
              icon="external-link"
              onSelect={() => {
                const parsed = parseArchiveViewPath(props.entry().path);
                if (parsed && parsed.innerPath) {
                  void openArchiveInnerEntry(parsed.archivePath, parsed.innerPath);
                }
              }}
            />
          </>
        }
      >
        <MenuItem
          label="Open"
          icon="folder"
          onSelect={() => openEntry(props.entry(), props.pane)}
        />
      </If>
      <MenuSeparator />
      <MenuItem
        label={`Extract to host folder${countSuffix()}`}
        icon="folder-plus"
        onSelect={() => void extractSelectedArchiveItems(multiPaths(), undefined, props.pane)}
      />
      <If when={otherRealPaneDir()}>
        {(dest) => (
          <MenuItem
            label={`Extract to other pane${countSuffix()}`}
            icon="arrow-right"
            onSelect={() => void extractSelectedArchiveItems(multiPaths(), dest(), props.pane)}
          />
        )}
      </If>
    </>
  );
}

function ArchiveBlankContextMenuItems(props: { pane: PaneId }) {
  return (
    <>
      <MenuItem
        label="Extract all"
        icon="file-archive"
        onSelect={() => void extractCurrentArchiveAll(props.pane)}
      />
      <MenuSeparator />
      <MenuItem label="Refresh" icon="refresh-cw" shortcut="F5" onSelect={refresh} />
    </>
  );
}

function ArchiveHeaderBanner(props: { path: string; pane: PaneId }) {
  const info = () => parseArchiveViewPath(props.path);
  const archivePath = () => info()?.archivePath ?? "";
  const innerPath = () => info()?.innerPath ?? "";
  const isThreeMf = () => is3mfPath(archivePath());

  const threeMfRes = resource(
    () => (isThreeMf() && archivePath() ? archivePath() : undefined),
    async (p) => FilePreview.inspect3mfSummary(p),
  );

  return (
    <If when={info()}>
      <If
        when={isThreeMf()}
        else={
          <View
            testID="archive-view-banner"
            class="flex-row items-center justify-between gap-3 border-b border-border bg-background/60 px-3 py-2"
          >
            <View class="flex-1 min-w-0 flex-row items-center gap-2">
              <Icon name="file-archive" size={16} tone="archive" />
              <View class="flex-1 min-w-0">
                <Text class="truncate text-xs font-semibold text-foreground">
                  {folderTitleFromPath(archivePath())}
                </Text>
                <Text class="truncate text-xs text-muted-foreground">
                  {innerPath()
                    ? `/${innerPath()} (read-only)`
                    : "Archive root (read-only virtual folder)"}
                </Text>
              </View>
            </View>
            <View class="flex-row items-center gap-1.5">
              <Button
                label="Extract all"
                icon="folder-plus"
                variant="outline"
                size="xs"
                onPress={() => void extractCurrentArchiveAll(props.pane)}
              />
              <Button
                label="Exit"
                icon="arrow-up"
                variant="ghost"
                size="xs"
                onPress={() => {
                  const parent = FileSystem.parentDir(archivePath());
                  if (parent) navigate(parent, props.pane);
                }}
              />
            </View>
          </View>
        }
      >
        <View
          testID="threemf-archive-banner"
          class="flex-row items-center justify-between gap-3 border-b border-border bg-background/70 px-3 py-2.5"
        >
          <View class="flex-1 min-w-0 flex-row items-center gap-3">
            <If
              when={threeMfRes()?.thumbnailUrl}
              else={
                <View class="size-12 shrink-0 items-center justify-center rounded-(--radius) border border-border bg-card">
                  <Icon name="file-archive" size={22} tone="archive" />
                </View>
              }
            >
              {(thumbUrl) => (
                <View class="size-12 shrink-0 items-center justify-center overflow-hidden rounded-(--radius) border border-border bg-card p-0.5">
                  <Image src={thumbUrl()} class="size-full object-contain" />
                </View>
              )}
            </If>
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row items-center gap-2">
                <Text class="truncate text-sm font-semibold text-foreground">
                  {threeMfRes()?.title || folderTitleFromPath(archivePath())}
                </Text>
                <Badge label={threeMfRes()?.application || "3MF Package"} />
                <If when={threeMfRes()?.designer}>
                  {(designer) => (
                    <Text class="truncate text-xs text-muted-foreground">
                      by {designer()}
                    </Text>
                  )}
                </If>
              </View>
              <Text class="truncate text-xs text-muted-foreground tabular-nums">
                {threeMfRes()
                  ? `${threeMfRes()!.modelCount} models · ${threeMfRes()!.gcodeCount} gcode · ${threeMfRes()!.imageCount} images · ${formatBytes(threeMfRes()!.totalUncompressedBytes)} uncompressed`
                  : "Inspecting 3MF container…"}
              </Text>
            </View>
          </View>

          <View class="shrink-0 flex-row items-center gap-1.5">
            <If when={innerPath().length > 0}>
              <Button
                label="Root"
                variant="outline"
                size="xs"
                onPress={() => navigate(archiveViewPath(archivePath()), props.pane)}
              />
            </If>
            <If when={threeMfRes()?.hasModelsDir}>
              <Button
                label="3D"
                icon="folder"
                variant={innerPath().toLowerCase() === "3d" ? "secondary" : "outline"}
                size="xs"
                testID="threemf-jump-3d"
                onPress={() => navigate(archiveViewPath(archivePath(), "3D"), props.pane)}
              />
            </If>
            <If when={threeMfRes()?.hasMetadataDir}>
              <Button
                label="Metadata"
                icon="folder"
                variant={innerPath().toLowerCase() === "metadata" ? "secondary" : "outline"}
                size="xs"
                testID="threemf-jump-metadata"
                onPress={() => navigate(archiveViewPath(archivePath(), "Metadata"), props.pane)}
              />
            </If>
            <Button
              label="Open in app"
              icon="external-link"
              variant="outline"
              size="xs"
              onPress={() => OsShell.openExternal(archivePath())}
            />
            <Button
              label="Open with…"
              variant="ghost"
              size="xs"
              onPress={() => OsShell.openWithDialog(archivePath())}
            />
          </View>
        </View>
      </If>
    </If>
  );
}

function ColumnResizeHandle(props: {
  col: DetailsColumnKey;
  label: string;
  getWidth: () => number;
}) {
  const dragging = signal(false);
  let startX = 0;
  let startW = 0;
  let moved = false;
  let lastClickAt = 0;

  return (
    <View
      testID={`col-resize-${props.col}`}
      accessibilityLabel={`Resize ${props.label} column`}
      style={{
        position: "absolute",
        right: -4,
        top: 0,
        bottom: 0,
        width: 9,
        cursor: "col-resize",
        zIndex: 2,
      }}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        startX = e.pageX;
        startW = props.getWidth();
        moved = false;
        dragging.set(true);
        return true;
      }}
      onResponderMove={(e) => {
        const dx = e.pageX - startX;
        if (Math.abs(dx) >= 2) moved = true;
        setDetailsColumnWidth(props.col, startW + dx, false);
      }}
      onResponderRelease={(e) => {
        dragging.set(false);
        const dx = e.pageX - startX;
        if (!moved && Math.abs(dx) < 3) {
          const now = Date.now();
          if (now - lastClickAt < 380) {
            lastClickAt = 0;
            resetDetailsColumnWidth(props.col);
            return;
          }
          lastClickAt = now;
        }
        setDetailsColumnWidth(props.col, startW + dx, true);
      }}
      onResponderTerminate={() => {
        dragging.set(false);
        setDetailsColumnWidth(props.col, props.getWidth(), true);
      }}
      class="group items-center justify-center"
    >
      <View
        class={
          dragging()
            ? "h-full w-0.5 bg-primary"
            : "h-3.5 w-px bg-border/80 group-hover:h-full group-hover:w-0.5 group-hover:bg-primary/70"
        }
      />
    </View>
  );
}

function ColumnHeader(props: {
  pane: PaneId;
  label: string;
  sortBy: SortKey;
  col: DetailsColumnKey;
  width: () => number;
  alignEnd?: boolean;
}) {
  const active = () => paneSortKey(props.pane) === props.sortBy;
  return (
    <View
      style={{ width: props.width() }}
      class="relative shrink-0"
    >
      <BaseButton
        accessibilityLabel={`Sort by ${props.label}`}
        onPress={() => setSort(props.sortBy, props.pane)}
        class={`h-7 w-full flex-row items-center gap-1 px-2 hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-ring ${
          props.alignEnd ? "justify-end" : "justify-start"
        } ${MOTION_CLASSES.hoverWash}`}
      >
        <Text class="truncate text-xs font-medium text-muted-foreground">{props.label}</Text>
        <If when={active()}>
          <Icon
            name={paneSortDir(props.pane) === "asc" ? "chevron-up" : "chevron-down"}
            size={12}
            tone="muted"
          />
        </If>
      </BaseButton>
      <ColumnResizeHandle col={props.col} label={props.label} getWidth={props.width} />
    </View>
  );
}

let nextDropSlot = 1;

interface GridSizeMetrics {
  cellWidth: number;
  iconSize: number;
  thumbClass: string;
  iconBoxClass: string;
  rowHeight: number;
  compactRowHeight: number;
}

const GRID_SIZE_METRICS: Record<GridIconSize, GridSizeMetrics> = {
  xl: {
    cellWidth: 192,
    iconSize: 104,
    thumbClass: "h-40 w-full max-w-40",
    iconBoxClass: "h-40 w-full max-w-40",
    rowHeight: 244,
    compactRowHeight: 232,
  },
  lg: {
    cellWidth: 148,
    iconSize: 72,
    thumbClass: "h-28 w-full max-w-28",
    iconBoxClass: "h-28 w-full max-w-28",
    rowHeight: 196,
    compactRowHeight: 184,
  },
  md: {
    cellWidth: 116,
    iconSize: 48,
    thumbClass: "h-20 w-full max-w-20",
    iconBoxClass: "h-20 w-full max-w-20",
    rowHeight: 164,
    compactRowHeight: 152,
  },
  sm: {
    cellWidth: 92,
    iconSize: 32,
    thumbClass: "h-12 w-full max-w-12",
    iconBoxClass: "h-12 w-full max-w-12",
    rowHeight: 124,
    compactRowHeight: 112,
  },
};

type DetailsListRow =
  | { kind: "group"; id: string; label: string; count: number }
  | { kind: "entry"; id: string; entry: FileEntry };

type GridListRow =
  | { kind: "group"; id: string; label: string; count: number }
  | { kind: "items"; id: string; items: FileEntry[] };

function GroupSectionHeader(props: { label: string; count: number }) {
  return (
    <View
      testID="group-section-header"
      class="flex-row items-center gap-2 px-2 pb-0.5 pt-2"
    >
      <Text class="text-xs font-semibold text-primary">{props.label}</Text>
      <Text class="text-xs text-muted-foreground tabular-nums">({props.count})</Text>
      <View class="h-px flex-1 bg-border" />
    </View>
  );
}

function PanePathEscapeKey(props: { onEscape: () => void }) {
  keymap.bind("escape", () => props.onEscape(), { when: "always", forFocus: true, overFocused: true });
  return null;
}

/** Independent per-pane navigation strip shown in Dual Pane mode. */
function DualPaneHeader(props: { pane: PaneId }) {
  const pane = () => props.pane;
  const isActive = () => activePane() === pane();
  const path = () => paneState(pane()).path;
  const editing = signal(false);
  const draft = signal("");
  let inputRef: InputRef | undefined;
  let selectTimers: ReturnType<typeof setTimeout>[] = [];
  let didSelectInitial = false;
  let userEdited = false;

  const clearSelectTimers = () => {
    for (const id of selectTimers) clearTimeout(id);
    selectTimers = [];
  };
  cleanup(clearSelectTimers);

  const selectAll = () => {
    if (!inputRef || !editing()) return;
    const len = draft().length;
    inputRef.focus();
    if (len > 0) inputRef.setSelection(0, len);
  };

  const scheduleSelectAll = () => {
    clearSelectTimers();
    for (const delay of [0, 32]) {
      const id = setTimeout(() => {
        selectTimers = selectTimers.filter((t) => t !== id);
        if (!userEdited && editing()) selectAll();
      }, delay);
      selectTimers.push(id);
    }
  };

  const startEdit = () => {
    setActivePane(pane());
    const cur = path();
    draft.set(isVirtualView(cur) ? "" : (parseArchiveViewPath(cur)?.archivePath ?? cur));
    didSelectInitial = false;
    userEdited = false;
    editing.set(true);
  };

  const cancelEdit = () => {
    clearSelectTimers();
    editing.set(false);
  };

  const commitEdit = () => {
    clearSelectTimers();
    const raw = draft().trim();
    const picked =
      raw && !isArchiveView(raw) && isBrowsableArchivePath(raw) ? archiveViewPath(raw) : raw;
    editing.set(false);
    if (picked && picked !== path()) {
      navigate(picked, pane());
    }
  };

  const allSegs = () => panePathSegments(pane());
  const visibleSegs = () => {
    const segs = allSegs();
    return segs.length > 2 ? segs.slice(segs.length - 2) : segs;
  };
  const hiddenParentPath = () => {
    const segs = allSegs();
    return segs.length > 2 ? segs[segs.length - 3].path : null;
  };
  const isGrid = () => paneViewMode(pane()) === "grid";

  return (
    <View
      testID={`pane-${pane()}-header`}
      onMoveShouldSetResponder={(_e, g) => !editing() && Math.hypot(g.dx, g.dy) > 8}
      onResponderGrant={(e) => {
        const title = isHomeView(path()) ? "Home" : folderTitleFromPath(path());
        startPaneDrag(pane(), title, e.pageX, e.pageY);
        return true;
      }}
      onResponderMove={(e) => updatePaneDrag(e.pageX, e.pageY)}
      onResponderRelease={finishPaneDrag}
      onResponderTerminate={cancelPaneDrag}
      onResponderTerminationRequest={() => false}
      class={`h-9 flex-row items-center gap-1 border-t-2 border-b border-b-border px-1.5 ${
        isActive()
          ? "border-t-primary bg-accent/55"
          : "border-t-transparent bg-background/80"
      } ${isPaneBeingDragged(pane()) ? "opacity-50" : ""} ${MOTION_CLASSES.hoverWash}`}
    >
      <View class="flex-row items-center gap-0.5 shrink-0">
        <IconButton
          icon="arrow-left"
          size="xs"
          accessibilityLabel={`${pane()} pane back`}
          tooltip="Back"
          disabled={!paneCanGoBack(pane())}
          onPress={() => goBack(pane())}
          class="size-6"
        />
        <IconButton
          icon="arrow-up"
          size="xs"
          accessibilityLabel={`${pane()} pane up`}
          tooltip="Up to parent folder"
          disabled={!paneCanGoUp(pane())}
          onPress={() => goUp(pane())}
          class="size-6"
        />
        <IconButton
          icon="home"
          size="xs"
          iconTone={isHomeView(path()) ? "primary" : "muted"}
          accessibilityLabel={`${pane()} pane home`}
          tooltip="Home"
          onPress={() => navigate(HOME_VIEW_PATH, pane())}
          class="size-6"
        />
      </View>

      <View class="flex-1 min-w-0">
        <If
          when={editing()}
          else={
            <View class="h-6 flex-row items-center overflow-hidden rounded-md border border-border/70 bg-card/80 px-1.5">
              <If
                when={allSegs().length > 0}
                else={
                  <Text
                    class={`truncate text-xs ${
                      isActive() ? "font-semibold text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {isHomeView(path()) ? "Home" : folderTitleFromPath(path())}
                  </Text>
                }
              >
                <View class="min-w-0 shrink flex-row items-center overflow-hidden">
                  <If when={hiddenParentPath()}>
                    {(parentPath) => (
                      <View class="flex-row items-center shrink-0">
                        <BaseButton
                          accessibilityLabel={`Navigate ${pane()} pane up`}
                          onPress={() => navigate(parentPath(), pane())}
                          class="h-5 items-center justify-center rounded px-1 hover:bg-muted"
                        >
                          <Text class="text-xs text-muted-foreground">…</Text>
                        </BaseButton>
                        <Icon name="chevron-right" size={11} tone="muted" />
                      </View>
                    )}
                  </If>
                  <Each of={visibleSegs()} key={(seg) => seg.path}>
                    {(seg, idx) => (
                      <View class="flex-row items-center min-w-0">
                        <If when={idx() > 0}>
                          <Icon name="chevron-right" size={11} tone="muted" />
                        </If>
                        <BaseButton
                          accessibilityLabel={`${pane()} pane: ${seg().label}`}
                          onPress={() => navigate(seg().path, pane())}
                          class="h-5 max-w-28 items-center justify-center rounded px-1 hover:bg-muted active:bg-accent"
                        >
                          <Text
                            class={`truncate text-xs ${
                              idx() === visibleSegs().length - 1 && isActive()
                                ? "font-semibold text-foreground"
                                : "text-muted-foreground"
                            }`}
                          >
                            {seg().label}
                          </Text>
                        </BaseButton>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
              <BaseButton
                accessibilityLabel={`Edit ${pane()} pane path`}
                tooltip="Click to edit path"
                onPress={startEdit}
                class="flex-1 shrink-0 h-full min-w-6"
              />
            </View>
          }
        >
          <Input
            ref={(r) => {
              inputRef = r;
              scheduleSelectAll();
            }}
            value={draft()}
            onChange={(v) => {
              userEdited = true;
              clearSelectTimers();
              draft.set(v);
            }}
            onFocus={() => {
              if (!didSelectInitial && !userEdited) {
                didSelectInitial = true;
                scheduleSelectAll();
              }
            }}
            onSubmit={commitEdit}
            onBlur={cancelEdit}
            autoFocus
            selectTextOnFocus
            placeholder="Enter folder path…"
            accessibilityLabel={`${pane()} pane path input`}
            returnKeyType="done"
            testID={`pane-${pane()}-path-input`}
            class="h-6 rounded-md px-1.5 text-xs"
          />
          <PanePathEscapeKey onEscape={cancelEdit} />
        </If>
      </View>

      <View class="flex-row items-center gap-0.5 shrink-0">
        <If when={!isVirtualView(path())}>
          <IconButton
            icon={isGrid() ? "list" : "layout-grid"}
            size="xs"
            accessibilityLabel={`Toggle ${pane()} pane view`}
            tooltip={isGrid() ? "Switch pane to Details view" : "Switch pane to Grid view"}
            onPress={() => {
              setActivePane(pane());
              setViewMode(isGrid() ? "details" : "grid", pane());
            }}
            class="size-6"
          />
        </If>
        <IconButton
          icon={pane() === "left" ? "arrow-right" : "arrow-left"}
          size="xs"
          accessibilityLabel={
            pane() === "left" ? "Sync left pane to right" : "Sync right pane to left"
          }
          tooltip={
            pane() === "left" ? "Open this folder in right pane" : "Open this folder in left pane"
          }
          onPress={() => syncPaneToOther(pane())}
          class="size-6"
        />
        <If when={pane() === "right"}>
          <IconButton
            icon="arrow-left-right"
            size="xs"
            accessibilityLabel="Swap panes"
            tooltip="Swap left and right panes"
            onPress={swapDualPanes}
            class="size-6"
          />
          <IconButton
            icon="external-link"
            size="xs"
            accessibilityLabel="Open right pane as new tab"
            tooltip="Detach pane to separate tab"
            onPress={() => splitPaneToNewTab("right")}
            class="size-6"
          />
          <IconButton
            icon="x"
            size="xs"
            accessibilityLabel="Close second pane"
            tooltip="Close second pane"
            onPress={toggleDualPane}
            class="size-6"
          />
        </If>
      </View>
    </View>
  );
}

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
    if (paneGroupBy(pane()) === "none") {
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
    if (paneGroupBy(pane()) === "none") {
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
    const showKind = !dualPaneEnabled();
    const nonName = raw.modified + (showKind ? raw.kind : 0) + raw.size + 18;
    const avail = detailsViewportWidth();
    // Shrink Name column gracefully when pane is narrower than total columns so nothing clips;
    // when wider, keep exact user-sized column widths and leave the right-hand empty gutter.
    const nameWidth =
      avail > 0 && raw.name + nonName > avail - 16
        ? Math.max(120, Math.floor(avail - 16 - nonName))
        : raw.name;
    const rowWidth = nameWidth + nonName;
    return {
      name: nameWidth,
      modified: raw.modified,
      kind: raw.kind,
      size: raw.size,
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

  // Reset tracked scroll offsets and stop stale folder-size scans when navigating.
  effect(() => {
    void state().path;
    detailsScrollTop = 0;
    gridScrollTop = 0;
    cancelFolderSizeChannel(pane());
  });

  // Optionally auto-calculate uncached folder sizes in the active folder.
  effect(() => {
    const enabled = autoCalculateFolderSizes();
    const path = state().path;
    const list = entries();
    if (enabled && !isVirtualView(path)) {
      calculateFolderSizes(list, { force: false, channel: pane() });
    }
  });

  cleanup(() => cancelFolderSizeChannel(pane()));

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
      isVirtualView(state().path) ||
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
        !isVirtualView(state().path) &&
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
        when={isHomeView(state().path)}
        else={
          <>
          <If when={isArchiveView(state().path)}>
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
                                        const dropSlotId = `folder:${pane()}:grid:${nextDropSlot++}`;
                                        cleanup(() => unregisterDropTarget(dropSlotId));
                                        const dropHovered = () => isDropTargetHovered(dropSlotId);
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
                                                ref={(r) =>
                                                  registerDropTarget({
                                                    id: dropSlotId,
                                                    kind: "folder",
                                                    priority: 30,
                                                    ref: r,
                                                    getDestPath: () => entryDropDest(entry()),
                                                    getLabel: () => entry().name,
                                                  })
                                                }
                                                accessible={!renaming()}
                                                focusable={!renaming()}
                                                role="option"
                                                tooltip={entry().name}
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
                                                      <Text
                                                        class="min-w-0 flex-1 overflow-hidden line-clamp-4 text-center text-xs leading-4 text-foreground"
                                                      >
                                                        {displayEntryName(entry(), showFileExtensions())}
                                                      </Text>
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
                            label="Name"
                            sortBy="name"
                            col="name"
                            width={() => detailsCols().name}
                          />
                          <ColumnHeader
                            pane={pane()}
                            label="Date modified"
                            sortBy="modified"
                            col="modified"
                            width={() => detailsCols().modified}
                          />
                          <If when={!dualPaneEnabled()}>
                            <ColumnHeader
                              pane={pane()}
                              label="Type"
                              sortBy="kind"
                              col="kind"
                              width={() => detailsCols().kind}
                            />
                          </If>
                          <ColumnHeader
                            pane={pane()}
                            label="Size"
                            sortBy="size"
                            col="size"
                            width={() => detailsCols().size}
                            alignEnd
                          />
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
                                  const dropSlotId = `folder:${pane()}:list:${nextDropSlot++}`;
                                  cleanup(() => unregisterDropTarget(dropSlotId));
                                  const dropHovered = () => isDropTargetHovered(dropSlotId);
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
                                        ref={(r) =>
                                          registerDropTarget({
                                            id: dropSlotId,
                                            kind: "folder",
                                            priority: 30,
                                            ref: r,
                                            getDestPath: () => entryDropDest(entry()),
                                            getLabel: () => entry().name,
                                          })
                                        }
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
                                          class="shrink-0 flex-row items-center gap-2 pe-2"
                                        >
                                          <View class="w-4 items-center justify-center">
                                            <FileEntryIcon
                                              entry={entry()}
                                              size={compactView() ? 14 : 15}
                                            />
                                          </View>
                                          <If
                                            when={renaming()}
                                            else={
                                              <Text class="flex-1 truncate text-sm text-foreground">
                                                {displayEntryName(entry(), showFileExtensions())}
                                              </Text>
                                            }
                                          >
                                            <InlineRenameInput entry={entry()} variant="list" />
                                          </If>
                                          <TagDots path={entry().path} />
                                        </View>
                                        <Text
                                          style={{ width: detailsCols().modified }}
                                          class="shrink-0 truncate px-2 text-xs text-muted-foreground tabular-nums"
                                        >
                                          {formatDate(entry().modifiedMs)}
                                        </Text>
                                        <If when={!dualPaneEnabled()}>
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
                              title="This folder is empty"
                              description="Create a new folder or paste files here."
                              action={
                                <Button
                                  label="New folder…"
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
                            title="This archive folder is empty"
                            description="No files or subfolders in this archive directory."
                          />
                        </If>
                      }
                    >
                      <EmptyState
                        icon="tag"
                        title={`No ${tagDef(tagColorFromPath(state().path) ?? "red").label}-tagged items`}
                        description="Right-click any file or folder and choose Tags to label it."
                      />
                    </If>
                  }
                >
                  <EmptyState
                    icon="search"
                    title={`No items matching “${state().searchQuery.trim()}”`}
                    description="Try a different filter or clear the search box."
                    action={
                      <Button
                        label="Clear filter"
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
              <Text class="text-sm text-muted-foreground">Loading folder…</Text>
            </View>
          </If>
        }
      >
        {(err) => (
          <EmptyState
            icon="alert-circle"
            title="Could not open folder"
            description={err()}
            action={
              <View class="flex-row gap-2">
                <Button label="Retry" variant="outline" size="sm" onPress={refresh} />
                <Button
                  label="Go Home"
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
              Drop to copy into {folderTitleFromPath(state().path)}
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
