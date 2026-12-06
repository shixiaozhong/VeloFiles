import type { InputRef, ListRef, PressEvent, ViewRef } from "nsh";
import { cleanup, computed, effect, Image, keymap, List, resource, signal, View } from "nsh";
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
import { localizedTagLabel, t } from "../i18n";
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
  clearSearch,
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
  navigateAndSelect,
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
  paneGlobalSearchMeta,
  paneGridColumnCount,
  paneGridSize,
  paneGroupBy,
  paneIsGlobalSearch,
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
  requestPaneFocus,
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
  setSearchScope,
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
    return n > 1 ? t("fileList.countSuffix", { count: n }) : "";
  };
  const singleFile = () => !props.entry().isDir && multiPaths().length === 1;
  return (
    <>
      {/* Windows 11 / Files-style compact top quick-action icon bar */}
      <MenuQuickBar>
        <MenuQuickAction
          label={isCut() ? t("fileList.cutInClipboard") : `${t("common.cut")}${countSuffix()}`}
          icon="scissors"
          shortcut="Ctrl+X"
          active={isCut()}
          onSelect={() => cutSelected(multiPaths())}
        />
        <MenuQuickAction
          label={`${t("common.copy")}${countSuffix()}`}
          icon="copy"
          shortcut="Ctrl+C"
          onSelect={() => copySelected(multiPaths())}
        />
        <MenuQuickAction
          label={t("common.pasteHere")}
          icon="clipboard-paste"
          shortcut="Ctrl+V"
          disabled={!hasPasteableFiles()}
          onSelect={() => void pasteHere(props.pane)}
        />
        <MenuQuickAction
          label={
            multiEntries().length > 1
              ? `${t("common.batchRenameEllipsis")}${countSuffix()}`
              : t("common.rename")
          }
          icon="pencil"
          shortcut="F2"
          onSelect={() =>
            multiEntries().length > 1
              ? openBatchRenameDialog(multiEntries())
              : openRenameDialog(props.entry(), props.pane)
          }
        />
        <MenuQuickAction
          label={`${t("common.moveToRecycleBinEllipsis")}${countSuffix()}`}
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
            label={props.entry().isDir ? t("common.open") : t("common.openWithDefaultApp")}
            icon={props.entry().isDir ? "folder" : "external-link"}
            onSelect={() => openEntry(props.entry(), props.pane)}
          />
        }
      >
        <MenuItem
          label={is3mfPath(props.entry().path) ? t("fileList.browse3mf") : t("fileList.browseArchive")}
          icon="folder-open"
          onSelect={() => openArchiveInExplorer(props.entry().path, false, props.pane)}
        />
        <MenuItem
          label={t("fileList.browseInNewTab")}
          icon="plus"
          onSelect={() => openArchiveInExplorer(props.entry().path, true, props.pane)}
        />
        <MenuItem
          label={t("common.openWithDefaultApp")}
          icon="external-link"
          onSelect={() => OsShell.openExternal(props.entry().path)}
        />
      </If>
      <If when={!props.entry().isDir}>
        <MenuItem
          label={t("common.openWith")}
          icon="settings"
          onSelect={() => OsShell.openWithDialog(props.entry().path)}
        />
      </If>
      <If when={props.entry().isDir || !isBrowsableArchivePath(props.entry().path)}>
        <MenuItem
          label={t("common.quickLook")}
          icon="eye"
          shortcut="Space"
          onSelect={() => openQuickLook(props.entry())}
        />
      </If>
      <If when={singleFile() && isShortcutExt(props.entry().extension)}>
        <MenuItem
          label={t("fileList.openFileLocation")}
          icon="folder-symlink"
          onSelect={() => openFileLocation(props.entry().path, props.pane)}
        />
      </If>
      <If when={paneIsGlobalSearch(props.pane) && !isShortcutExt(props.entry().extension)}>
        <MenuItem
          label={t("fileList.openFileLocation")}
          icon="folder-open"
          onSelect={() => {
            const parent = FileSystem.parentDir(props.entry().path);
            if (parent) {
              setActivePane(props.pane);
              navigateAndSelect(parent, props.entry().path);
            }
          }}
        />
      </If>
      <If when={singleFile() && isAdminRunnableExt(props.entry().extension)}>
        <MenuItem
          label={t("fileList.runAsAdmin")}
          icon="shield"
          onSelect={() => runAsAdministrator(props.entry().path)}
        />
      </If>
      <If when={singleFile() && isWallpaperImageExt(props.entry().extension)}>
        <MenuItem
          label={t("fileList.setDesktopWallpaper")}
          icon="image"
          onSelect={() => setAsDesktopWallpaper(props.entry().path)}
        />
      </If>
      <MenuSeparator />
      {/* 3. Path, Organize & Archive */}
      <MenuItem
        label={`${t("common.copyPath")}${countSuffix()}`}
        icon="link-2"
        shortcut="Ctrl+Shift+C"
        onSelect={() => void copyPathsToClipboard(multiPaths())}
      />
      <If when={fileTagsEnabled()}>
        <MenuSub label={`${t("common.tags")}${countSuffix()}`} icon="tag">
          <Each of={TAG_COLORS} key={(t) => t.id}>
            {(tag) => (
              <MenuItem
                label={localizedTagLabel(tag().id)}
                dotColor={tag().hex}
                checked={hasTag(props.entry().path, tag().id)}
                onSelect={() => toggleTagOnPaths(multiPaths(), tag().id)}
              />
            )}
          </Each>
          <MenuSeparator />
          <MenuItem
            label={t("tags.clearTags")}
            icon="x"
            disabled={tagsForPath(props.entry().path).length === 0 && multiPaths().length === 1}
            onSelect={() => clearTagsOnPaths(multiPaths())}
          />
        </MenuSub>
      </If>
      <If when={props.entry().isDir}>
        <MenuItem
          label={
            isFavorite(props.entry().path)
              ? t("commandBar.unpinFromFavorites")
              : t("commandBar.pinToFavorites")
          }
          icon={isFavorite(props.entry().path) ? "pin-off" : "pin"}
          onSelect={() => toggleFavorite(props.entry().path, props.entry().name)}
        />
        <If when={diskTreeEnabled()}>
          <MenuItem
            label={t("commandBar.analyzeSpaceTooltip")}
            icon="chart-pie"
            onSelect={() => openDiskTree(props.entry().path)}
          />
        </If>
      </If>
      <If when={dualPaneEnabled()}>
        <MenuItem
          label={`${t("fileList.copyToOtherPane")}${countSuffix()}`}
          icon="copy"
          onSelect={() => copyToOtherPane(props.pane, multiPaths())}
        />
        <MenuItem
          label={`${t("fileList.moveToOtherPane")}${countSuffix()}`}
          icon="arrow-right"
          onSelect={() => moveToOtherPane(props.pane, multiPaths())}
        />
      </If>
      <If
        when={singleFile() && FileSystem.isSupportedArchive(props.entry().path)}
        else={
          <>
            <MenuItem
              label={`${t("fileList.compressToZip")}${countSuffix()}`}
              icon="file-archive"
              onSelect={() => void compressToZip(multiPaths(), props.pane)}
            />
            <MenuItem
              label={`${t("fileList.compressAs")}${countSuffix()}`}
              icon="file-archive"
              onSelect={() => openCompressDialog(multiPaths(), props.pane)}
            />
          </>
        }
      >
        <MenuItem
          label={t("fileList.extractToFolder")}
          icon="folder-plus"
          onSelect={() => void extractArchiveEntry(props.entry(), true, props.pane)}
        />
        <MenuItem
          label={t("fileList.extractHere")}
          icon="folder"
          onSelect={() => void extractArchiveEntry(props.entry(), false, props.pane)}
        />
      </If>
      <MenuItem
        label={t("common.properties")}
        icon="info"
        shortcut="Alt+Enter"
        onSelect={() => openProperties(props.entry())}
      />
      <MenuSeparator />
      {/* 4. Third-Party Extensions: Pinned items + More options at bottom */}
      <PinnedShellMenuItems shell={props.shell} />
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
          label={t("common.pasteHere")}
          icon="clipboard-paste"
          shortcut="Ctrl+V"
          disabled={!hasPasteableFiles()}
          onSelect={() => void pasteHere(props.pane)}
        />
        <MenuQuickAction
          label={canUndo() ? t("commandBar.undoAction", { action: undoLabel() }) : t("common.undo")}
          icon="undo-2"
          shortcut="Ctrl+Z"
          disabled={!canUndo()}
          onSelect={() => undoLastAction()}
        />
        <MenuQuickAction
          label={canRedo() ? t("commandBar.redoAction", { action: redoLabel() }) : t("common.redo")}
          icon="redo-2"
          shortcut="Ctrl+Y"
          disabled={!canRedo()}
          onSelect={() => redoLastAction()}
        />
        <MenuQuickAction
          label={t("common.refresh")}
          icon="refresh-cw"
          shortcut="F5"
          onSelect={refresh}
        />
      </MenuQuickBar>
      <MenuSeparator />
      <MenuSub label={t("commandBar.view")} icon="monitor">
        <MenuItem
          label={t("commandBar.extraLargeIcons")}
          checked={viewMode() === "grid" && gridSize() === "xl"}
          onSelect={() => setGridSize("xl", props.pane)}
        />
        <MenuItem
          label={t("commandBar.largeIcons")}
          checked={viewMode() === "grid" && gridSize() === "lg"}
          onSelect={() => setGridSize("lg", props.pane)}
        />
        <MenuItem
          label={t("commandBar.mediumIcons")}
          checked={viewMode() === "grid" && gridSize() === "md"}
          onSelect={() => setGridSize("md", props.pane)}
        />
        <MenuItem
          label={t("commandBar.smallIcons")}
          checked={viewMode() === "grid" && gridSize() === "sm"}
          onSelect={() => setGridSize("sm", props.pane)}
        />
        <MenuSeparator />
        <MenuItem
          label={t("commandBar.details")}
          checked={viewMode() === "details"}
          onSelect={() => setViewMode("details", props.pane)}
        />
        <If when={!dualPaneEnabled()}>
          <MenuItem
            label={t("commandBar.columns")}
            checked={viewMode() === "columns"}
            onSelect={() => setViewMode("columns", props.pane)}
          />
        </If>
        <MenuSeparator />
        <MenuItem
          label={t("commandBar.compactView")}
          checked={compactView()}
          onSelect={toggleCompactView}
        />
      </MenuSub>
      <MenuSub label={t("commandBar.sortBy")} icon="arrow-up-down">
        <MenuItem
          label={t("common.name")}
          checked={sortKey() === "name"}
          onSelect={() => setSort("name", props.pane)}
        />
        <MenuItem
          label={t("common.dateModified")}
          checked={sortKey() === "modified"}
          onSelect={() => setSort("modified", props.pane)}
        />
        <MenuItem
          label={t("common.type")}
          checked={sortKey() === "kind"}
          onSelect={() => setSort("kind", props.pane)}
        />
        <MenuItem
          label={t("common.size")}
          checked={sortKey() === "size"}
          onSelect={() => setSort("size", props.pane)}
        />
        <MenuSeparator />
        <MenuItem
          label={t("commandBar.ascending")}
          checked={sortDir() === "asc"}
          onSelect={() => setSortDirection("asc", props.pane)}
        />
        <MenuItem
          label={t("commandBar.descending")}
          checked={sortDir() === "desc"}
          onSelect={() => setSortDirection("desc", props.pane)}
        />
      </MenuSub>
      <MenuSub label={t("commandBar.groupBy")} icon="list">
        <MenuItem
          label={t("commandBar.groupNone")}
          checked={groupBy() === "none"}
          onSelect={() => setGroupBy("none", props.pane)}
        />
        <MenuItem
          label={t("common.name")}
          checked={groupBy() === "name"}
          onSelect={() => setGroupBy("name", props.pane)}
        />
        <MenuItem
          label={t("common.dateModified")}
          checked={groupBy() === "modified"}
          onSelect={() => setGroupBy("modified", props.pane)}
        />
        <MenuItem
          label={t("common.type")}
          checked={groupBy() === "kind"}
          onSelect={() => setGroupBy("kind", props.pane)}
        />
        <MenuItem
          label={t("common.size")}
          checked={groupBy() === "size"}
          onSelect={() => setGroupBy("size", props.pane)}
        />
      </MenuSub>
      <MenuSeparator />
      <MenuSub label={t("commandBar.new")} icon="plus">
        <MenuItem
          label={t("fileList.newFolderEllipsis")}
          icon="folder-plus"
          shortcut="Ctrl+Shift+N"
          onSelect={() => {
            setActivePane(props.pane);
            openNewFolderDialog();
          }}
        />
        <MenuItem
          label={t("fileList.newTextFileEllipsis")}
          icon="file-plus"
          onSelect={() => {
            setActivePane(props.pane);
            openNewFileDialog();
          }}
        />
      </MenuSub>
      <MenuItem
        label={t("common.copyFolderPath")}
        icon="link-2"
        shortcut="Ctrl+Shift+C"
        onSelect={() => void copyPathsToClipboard([folderPath()])}
      />
      <If when={diskTreeEnabled()}>
        <MenuSeparator />
        <MenuItem
          label={t("fileList.analyzeFolderSpaceMenu")}
          icon="chart-pie"
          onSelect={() => openDiskTree(folderPath())}
        />
      </If>
      <MenuItem
        label={t("common.properties")}
        icon="info"
        shortcut="Alt+Enter"
        onSelect={() => void openFolderProperties(folderPath())}
      />
      <MenuSeparator />
      {/* Third-Party Extensions: Pinned items + More options at bottom */}
      <PinnedShellMenuItems shell={props.shell} />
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
    return n > 1 ? t("fileList.countSuffix", { count: n }) : "";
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
              label={t("common.quickLook")}
              icon="eye"
              shortcut="Space"
              onSelect={() => openQuickLook(props.entry())}
            />
            <MenuItem
              label={t("common.openExternally")}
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
          label={t("common.open")}
          icon="folder"
          onSelect={() => openEntry(props.entry(), props.pane)}
        />
      </If>
      <MenuSeparator />
      <MenuItem
        label={`${t("fileList.extractToHostFolder")}${countSuffix()}`}
        icon="folder-plus"
        onSelect={() => void extractSelectedArchiveItems(multiPaths(), undefined, props.pane)}
      />
      <If when={otherRealPaneDir()}>
        {(dest) => (
          <MenuItem
            label={`${t("fileList.extractToOtherPane")}${countSuffix()}`}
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
        label={t("commandBar.extractAll")}
        icon="file-archive"
        onSelect={() => void extractCurrentArchiveAll(props.pane)}
      />
      <MenuSeparator />
      <MenuItem label={t("common.refresh")} icon="refresh-cw" shortcut="F5" onSelect={refresh} />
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
  const archiveTitle = () => folderTitleFromPath(archivePath());
  const archiveSubline = () =>
    innerPath()
      ? t("fileList.archiveInnerReadOnly", { path: innerPath() })
      : t("fileList.archiveRootReadOnly");
  const threeMfTitle = () => threeMfRes()?.title || archiveTitle();
  const threeMfApp = () => threeMfRes()?.application || t("fileList.threeMfPackage");
  const threeMfSummaryText = () =>
    threeMfRes()
      ? t("fileList.threeMfSummary", {
          models: threeMfRes()!.modelCount,
          gcode: threeMfRes()!.gcodeCount,
          images: threeMfRes()!.imageCount,
          size: formatBytes(threeMfRes()!.totalUncompressedBytes),
        })
      : t("fileList.inspecting3mf");

  return (
    <If when={info()}>
      <If
        when={isThreeMf()}
        else={
          <View
            testID="archive-view-banner"
            class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background/60 px-3 py-2"
          >
            <View class="flex-1 min-w-52 overflow-hidden flex-row items-center gap-2">
              <Icon name="file-archive" size={16} tone="archive" />
              <View class="flex-1 min-w-0 overflow-hidden">
                <TruncatedText
                  text={archiveTitle()}
                  class="truncate text-xs font-semibold text-foreground"
                />
                <TruncatedText
                  text={archiveSubline()}
                  class="truncate text-xs text-muted-foreground"
                />
              </View>
            </View>
            <View class="shrink-0 flex-row items-center gap-1.5">
              <Button
                label={t("commandBar.extractAll")}
                icon="folder-plus"
                variant="outline"
                size="xs"
                onPress={() => void extractCurrentArchiveAll(props.pane)}
              />
              <Button
                label={t("common.exit")}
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
          class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background/70 px-3 py-2.5"
        >
          <View
            testID="threemf-banner-info"
            style={{ minWidth: 320 }}
            class="flex-1 overflow-hidden flex-row items-center gap-3"
          >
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
            <View class="flex-1 min-w-0 overflow-hidden gap-1">
              <View class="min-w-0 overflow-hidden flex-row items-center gap-2">
                <TruncatedText
                  text={threeMfTitle()}
                  class="min-w-0 shrink truncate text-sm font-semibold text-foreground"
                />
                <Badge label={threeMfApp()} class="shrink-0" />
              </View>
              <View class="min-w-0 overflow-hidden flex-row items-center gap-1.5">
                <If when={threeMfRes()?.designer}>
                  {(designer) => (
                    <TruncatedText
                      text={`${t("fileList.threeMfBy", { designer: designer() })} ·`}
                      tooltipText={t("fileList.threeMfBy", { designer: designer() })}
                      class="max-w-44 shrink truncate text-xs text-muted-foreground"
                    />
                  )}
                </If>
                <TruncatedText
                  text={threeMfSummaryText()}
                  class="min-w-0 flex-1 truncate text-xs text-muted-foreground tabular-nums"
                />
              </View>
            </View>
          </View>

          <View
            testID="threemf-banner-actions"
            class="shrink-0 flex-row flex-wrap items-center gap-1.5"
          >
            <If when={innerPath().length > 0}>
              <Button
                label={t("fileList.root")}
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
                label={t("fileList.metadata")}
                icon="folder"
                variant={innerPath().toLowerCase() === "metadata" ? "secondary" : "outline"}
                size="xs"
                testID="threemf-jump-metadata"
                onPress={() => navigate(archiveViewPath(archivePath(), "Metadata"), props.pane)}
              />
            </If>
            <Button
              label={t("common.openInApp")}
              icon="external-link"
              variant="outline"
              size="xs"
              onPress={() => OsShell.openExternal(archivePath())}
            />
            <Button
              label={t("common.openWith")}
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
      accessibilityLabel={t("fileList.resizeColumn", { label: props.label })}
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
        accessibilityLabel={t("fileList.sortByColumn", { label: props.label })}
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
        const title = isHomeView(path()) ? t("common.home") : folderTitleFromPath(path());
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
          accessibilityLabel={t("fileList.paneBack", { pane: pane() })}
          tooltip={t("addressBar.back")}
          disabled={!paneCanGoBack(pane())}
          onPress={() => goBack(pane())}
          class="size-6"
        />
        <IconButton
          icon="arrow-up"
          size="xs"
          accessibilityLabel={t("fileList.paneUp", { pane: pane() })}
          tooltip={t("addressBar.upToParent")}
          disabled={!paneCanGoUp(pane())}
          onPress={() => goUp(pane())}
          class="size-6"
        />
        <IconButton
          icon="home"
          size="xs"
          iconTone={isHomeView(path()) ? "primary" : "muted"}
          accessibilityLabel={t("fileList.paneHome", { pane: pane() })}
          tooltip={t("common.home")}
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
                    {isHomeView(path()) ? t("common.home") : folderTitleFromPath(path())}
                  </Text>
                }
              >
                <View class="min-w-0 shrink flex-row items-center overflow-hidden">
                  <If when={hiddenParentPath()}>
                    {(parentPath) => (
                      <View class="flex-row items-center shrink-0">
                        <BaseButton
                          accessibilityLabel={t("fileList.navigatePaneUp", { pane: pane() })}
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
                          accessibilityLabel={t("fileList.paneSegment", {
                            pane: pane(),
                            label: seg().label,
                          })}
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
                accessibilityLabel={t("fileList.editPanePath", { pane: pane() })}
                tooltip={t("fileList.clickToEditPath")}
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
            placeholder={t("addressBar.enterFolderPath")}
            accessibilityLabel={t("fileList.panePathInput", { pane: pane() })}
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
            accessibilityLabel={t("fileList.togglePaneView", { pane: pane() })}
            tooltip={isGrid() ? t("fileList.switchPaneDetails") : t("fileList.switchPaneGrid")}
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
            pane() === "left" ? t("fileList.syncLeftToRight") : t("fileList.syncRightToLeft")
          }
          tooltip={
            pane() === "left" ? t("fileList.openInRightPane") : t("fileList.openInLeftPane")
          }
          onPress={() => syncPaneToOther(pane())}
          class="size-6"
        />
        <If when={pane() === "right"}>
          <IconButton
            icon="arrow-left-right"
            size="xs"
            accessibilityLabel={t("fileList.swapPanes")}
            tooltip={t("fileList.swapPanesTooltip")}
            onPress={swapDualPanes}
            class="size-6"
          />
          <IconButton
            icon="external-link"
            size="xs"
            accessibilityLabel={t("fileList.detachRightPane")}
            tooltip={t("fileList.detachRightPaneTooltip")}
            onPress={() => splitPaneToNewTab("right")}
            class="size-6"
          />
          <IconButton
            icon="x"
            size="xs"
            accessibilityLabel={t("fileList.closeSecondPane")}
            tooltip={t("fileList.closeSecondPane")}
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
                                              <TruncatedText
                                                text={displayEntryName(entry(), showFileExtensions())}
                                                tooltipText={entry().name}
                                                knownWidth={Math.max(40, detailsCols().name - 32)}
                                                class="flex-1 truncate text-sm text-foreground"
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
                                            class="shrink-0 flex-row items-center px-2"
                                          >
                                            <BaseButton
                                              accessibilityLabel={t("fileList.jumpToFolderNamed", {
                                                path: FileSystem.parentDir(entry().path) ?? entry().path,
                                              })}
                                              onPress={() => {
                                                const parent = FileSystem.parentDir(entry().path);
                                                if (parent) {
                                                  setActivePane(pane());
                                                  navigateAndSelect(parent, entry().path);
                                                }
                                              }}
                                              class="flex-1 min-w-0 flex-row items-center rounded-sm px-1 py-0.5 hover:bg-muted/80 focus-visible:outline-none"
                                            >
                                              <TruncatedText
                                                text={FileSystem.parentDir(entry().path) ?? ""}
                                                knownWidth={Math.max(40, detailsCols().location - 24)}
                                                class="flex-1 truncate text-xs text-muted-foreground hover:text-primary"
                                              />
                                            </BaseButton>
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
