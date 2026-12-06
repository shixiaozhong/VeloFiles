import { View } from "nsh";
import { Toolbar, ToolbarGroup, ToolbarSeparator } from "nsh/base";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import {
  calculateCurrentFolderSizes,
  canRedo,
  canUndo,
  clearTagsOnPaths,
  compactView,
  confirmDelete,
  copySelected,
  currentPath,
  cutSelected,
  detailsOpen,
  diskTreeEnabled,
  extractCurrentArchiveAll,
  extractSelectedArchiveItems,
  fileTagsEnabled,
  gridSize,
  groupBy,
  hasPasteableFiles,
  hasTag,
  is3mfPath,
  isArchiveView,
  isFavorite,
  isTagView,
  navigate,
  openDiskTree,
  openNewFileDialog,
  openNewFolderDialog,
  openRenameDialog,
  parseArchiveViewPath,
  pasteHere,
  redoLabel,
  redoLastAction,
  selectedPaths,
  setGridSize,
  setGroupBy,
  setSort,
  setSortDirection,
  setViewMode,
  showFileExtensions,
  showHidden,
  sortDir,
  sortKey,
  TAG_COLORS,
  toggleCompactView,
  toggleDetailsPane,
  toggleFavorite,
  toggleShowFileExtensions,
  toggleShowHidden,
  toggleTagOnPaths,
  undoLabel,
  undoLastAction,
  viewMode,
} from "../store";
import {
  Button,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuSub,
} from "../ui";

/** Compact Command Bar inside the main canvas when browsing a folder. */
export function CommandBar() {
  const hasSelection = () => selectedPaths().length > 0;
  const inArchive = () => isArchiveView(currentPath());
  const archiveInfo = () => parseArchiveViewPath(currentPath());
  const hasClipboard = () => hasPasteableFiles() && !isTagView(currentPath()) && !inArchive();
  const inTagView = () => isTagView(currentPath());

  return (
    <Toolbar
      accessibilityLabel="File actions"
      class="h-9 flex-row items-center justify-between gap-2 border-b border-border bg-card px-2.5"
    >
      <View class="flex-row items-center gap-1">
        <If
          when={inArchive()}
          else={
            <>
              <If when={!inTagView()}>
          <Menu
            trigger={
              <Button
                label="New"
                icon="plus"
                iconTone="primary"
                trailingIcon="chevron-down"
                variant="outline"
                size="xs"
                testID="new-menu-trigger"
              />
            }
          >
            <MenuItem
              label="Folder…"
              icon="folder-plus"
              shortcut="Ctrl+Shift+N"
              onSelect={openNewFolderDialog}
            />
            <MenuItem
              label="Text file…"
              icon="file-plus"
              onSelect={openNewFileDialog}
            />
          </Menu>

          <ToolbarSeparator class="mx-1 h-4 w-px bg-border" />
        </If>

        <ToolbarGroup accessibilityLabel="Clipboard" class="flex-row items-center gap-0.5">
          <IconButton
            icon="scissors"
            size="xs"
            accessibilityLabel="Cut"
            shortcut="Ctrl+X"
            disabled={!hasSelection()}
            onPress={() => cutSelected()}
          />
          <IconButton
            icon="copy"
            size="xs"
            accessibilityLabel="Copy"
            shortcut="Ctrl+C"
            disabled={!hasSelection()}
            onPress={() => copySelected()}
          />
          <IconButton
            icon="clipboard-paste"
            size="xs"
            accessibilityLabel="Paste"
            shortcut="Ctrl+V"
            disabled={!hasClipboard()}
            onPress={() => void pasteHere()}
          />
          <IconButton
            icon="pencil"
            size="xs"
            accessibilityLabel="Rename"
            tooltip={selectedPaths().length > 1 ? "Batch rename" : "Rename"}
            shortcut="F2"
            disabled={!hasSelection()}
            onPress={() => openRenameDialog()}
          />
          <IconButton
            icon="trash-2"
            size="xs"
            accessibilityLabel="Move to Recycle Bin"
            tooltip="Move to Recycle Bin"
            shortcut="Del"
            iconTone={hasSelection() ? "destructive" : "muted"}
            disabled={!hasSelection()}
            onPress={() => void confirmDelete(undefined, false)}
          />
          <If when={fileTagsEnabled()}>
            <Menu
              trigger={
                <IconButton
                  icon="tag"
                  size="xs"
                  accessibilityLabel="Assign tags"
                  tooltip="Assign tags"
                  disabled={!hasSelection()}
                />
              }
            >
              <Each of={TAG_COLORS} key={(t) => t.id}>
                {(tag) => (
                  <MenuItem
                    label={tag().label}
                    dotColor={tag().hex}
                    checked={
                      hasSelection() && selectedPaths().every((p) => hasTag(p, tag().id))
                    }
                    onSelect={() => toggleTagOnPaths(selectedPaths(), tag().id)}
                  />
                )}
              </Each>
              <MenuSeparator />
              <MenuItem
                label="Clear tags"
                icon="x"
                onSelect={() => clearTagsOnPaths(selectedPaths())}
              />
            </Menu>
          </If>
        </ToolbarGroup>

        <ToolbarSeparator class="mx-1 h-4 w-px bg-border" />

        <ToolbarGroup accessibilityLabel="History" class="flex-row items-center gap-0.5">
          <IconButton
            icon="undo-2"
            size="xs"
            accessibilityLabel="Undo"
            tooltip={canUndo() ? `Undo ${undoLabel()}` : "Undo"}
            shortcut="Ctrl+Z"
            disabled={!canUndo()}
            onPress={() => undoLastAction()}
          />
          <IconButton
            icon="redo-2"
            size="xs"
            accessibilityLabel="Redo"
            tooltip={canRedo() ? `Redo ${redoLabel()}` : "Redo"}
            shortcut="Ctrl+Y"
            disabled={!canRedo()}
            onPress={() => redoLastAction()}
          />
        </ToolbarGroup>
            </>
          }
        >
          <View class="flex-row items-center gap-1.5">
            <Button
              label="Exit archive"
              icon="arrow-up"
              variant="outline"
              size="xs"
              testID="archive-exit-btn"
              onPress={() => {
                const info = archiveInfo();
                const parent = info ? FileSystem.parentDir(info.archivePath) : null;
                if (parent) navigate(parent);
              }}
            />
            <Button
              label="Extract selected"
              icon="folder-plus"
              variant="outline"
              size="xs"
              disabled={!hasSelection()}
              testID="archive-extract-selected-btn"
              onPress={() => void extractSelectedArchiveItems()}
            />
            <Button
              label="Extract all"
              icon="file-archive"
              variant="outline"
              size="xs"
              testID="archive-extract-all-btn"
              onPress={() => void extractCurrentArchiveAll()}
            />
            <If when={(() => { const info = archiveInfo(); return Boolean(info && is3mfPath(info.archivePath)); })()}>
              <Button
                label="Open in app"
                icon="external-link"
                variant="outline"
                size="xs"
                testID="archive-open-external-btn"
                onPress={() => {
                  const info = archiveInfo();
                  if (info) OsShell.openExternal(info.archivePath);
                }}
              />
            </If>
          </View>
        </If>

        <ToolbarSeparator class="mx-1 h-4 w-px bg-border" />

        <Menu
          trigger={
            <Button
              label="Sort"
              icon="arrow-up-down"
              trailingIcon="chevron-down"
              variant="ghost"
              size="xs"
              testID="sort-menu-trigger"
            />
          }
        >
          <MenuItem
            label="Name"
            checked={sortKey() === "name"}
            onSelect={() => setSort("name")}
          />
          <MenuItem
            label="Date modified"
            checked={sortKey() === "modified"}
            onSelect={() => setSort("modified")}
          />
          <MenuItem
            label="Type"
            checked={sortKey() === "kind"}
            onSelect={() => setSort("kind")}
          />
          <MenuItem
            label="Size"
            checked={sortKey() === "size"}
            onSelect={() => setSort("size")}
          />
          <MenuSeparator />
          <MenuItem
            label="Ascending"
            checked={sortDir() === "asc"}
            onSelect={() => setSortDirection("asc")}
          />
          <MenuItem
            label="Descending"
            checked={sortDir() === "desc"}
            onSelect={() => setSortDirection("desc")}
          />
          <MenuSeparator />
          <MenuSub label="Group by">
            <MenuItem
              label="(None)"
              checked={groupBy() === "none"}
              onSelect={() => setGroupBy("none")}
            />
            <MenuItem
              label="Name"
              checked={groupBy() === "name"}
              onSelect={() => setGroupBy("name")}
            />
            <MenuItem
              label="Date modified"
              checked={groupBy() === "modified"}
              onSelect={() => setGroupBy("modified")}
            />
            <MenuItem
              label="Type"
              checked={groupBy() === "kind"}
              onSelect={() => setGroupBy("kind")}
            />
            <MenuItem
              label="Size"
              checked={groupBy() === "size"}
              onSelect={() => setGroupBy("size")}
            />
          </MenuSub>
          <If when={!inArchive()}>
            <>
              <MenuSeparator />
              <MenuItem
                label="Calculate folder sizes"
                icon="calculator"
                onSelect={() => calculateCurrentFolderSizes(undefined, true)}
              />
            </>
          </If>
        </Menu>

        <Menu
          trigger={
            <Button
              label="View"
              icon="monitor"
              trailingIcon="chevron-down"
              variant="ghost"
              size="xs"
              testID="view-menu-trigger"
            />
          }
        >
          <MenuItem
            label="Extra large icons"
            checked={viewMode() === "grid" && gridSize() === "xl"}
            onSelect={() => setGridSize("xl")}
          />
          <MenuItem
            label="Large icons"
            checked={viewMode() === "grid" && gridSize() === "lg"}
            onSelect={() => setGridSize("lg")}
          />
          <MenuItem
            label="Medium icons"
            checked={viewMode() === "grid" && gridSize() === "md"}
            onSelect={() => setGridSize("md")}
          />
          <MenuItem
            label="Small icons"
            checked={viewMode() === "grid" && gridSize() === "sm"}
            onSelect={() => setGridSize("sm")}
          />
          <MenuSeparator />
          <MenuItem
            label="Details"
            checked={viewMode() === "details"}
            onSelect={() => setViewMode("details")}
          />
          <If when={!inArchive()}>
            <MenuItem
              label="Columns"
              checked={viewMode() === "columns"}
              onSelect={() => setViewMode("columns")}
            />
          </If>
          <MenuSeparator />
          <MenuItem
            label="Compact view"
            checked={compactView()}
            onSelect={toggleCompactView}
          />
          <MenuSub label="Show">
            <MenuItem
              label="File name extensions"
              checked={showFileExtensions()}
              onSelect={toggleShowFileExtensions}
            />
            <If when={!inArchive()}>
              <MenuItem
                label="Hidden items"
                checked={showHidden()}
                onSelect={toggleShowHidden}
              />
            </If>
            <MenuItem
              label="Details pane"
              checked={detailsOpen()}
              onSelect={toggleDetailsPane}
            />
          </MenuSub>
        </Menu>
      </View>

      <View class="flex-row items-center gap-1.5">
        <If when={!inArchive()}>
          <>
            <If when={diskTreeEnabled()}>
              <IconButton
                icon="chart-pie"
                size="xs"
                accessibilityLabel="Analyze folder space"
                tooltip="Analyze space (DiskTree)"
                onPress={() => openDiskTree(currentPath())}
              />
            </If>

            <IconButton
              icon={isFavorite(currentPath()) ? "pin-off" : "pin"}
              size="xs"
              iconTone={isFavorite(currentPath()) ? "primary" : "muted"}
              accessibilityLabel={
                isFavorite(currentPath()) ? "Unpin folder from Favorites" : "Pin folder to Favorites"
              }
              tooltip={
                isFavorite(currentPath()) ? "Unpin from Favorites" : "Pin current folder to Favorites"
              }
              selected={isFavorite(currentPath())}
              onPress={() => toggleFavorite(currentPath())}
            />
          </>
        </If>
      </View>
    </Toolbar>
  );
}
