import { computed, Image, List, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import {
  folderTitleFromPath,
  formatBytes,
  formatDate,
  isPreviewableImage,
  kindLabel,
  pathToFileUrl,
  type SortKey,
} from "../format";
import {
  activePane,
  clipboard,
  compressToZip,
  confirmDelete,
  copySelected,
  copyToOtherPane,
  cutSelected,
  dualPaneEnabled,
  extractArchiveEntry,
  hasPasteableFiles,
  importDroppedFiles,
  isFavorite,
  isHomeView,
  isVirtualView,
  moveToOtherPane,
  navigate,
  openEntry,
  openCompressDialog,
  openNewFolderDialog,
  openProperties,
  openQuickLook,
  openRenameDialog,
  paneListingError,
  paneListingState,
  paneState,
  paneVisibleEntries,
  pasteHere,
  refresh,
  selectOnly,
  setActivePane,
  setSearchQuery,
  setSort,
  sortDir,
  sortKey,
  toggleDualPane,
  toggleFavorite,
  viewMode,
  type PaneId,
} from "../store";
import { FileColumnsView } from "./FileColumnsView";
import { FileEntryIcon } from "./FileEntryIcon";
import { HomeView } from "./HomeView";
import {
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
} from "../ui";

// Lightweight double-press tracker (module-scoped, never per-row signal).
let lastPress = { pane: "" as string, path: "", at: 0 };

// Tracks image paths that failed thumbnail decode, keyed by path so recycled List cells stay accurate.
const failedThumbnails = signal<Record<string, boolean>>({});
function markThumbnailFailed(path: string) {
  if (failedThumbnails()[path]) return;
  failedThumbnails.update((m) => ({ ...m, [path]: true }));
}

function handleItemPress(pane: PaneId, entry: FileEntry) {
  const now = Date.now();
  if (lastPress.pane === pane && lastPress.path === entry.path && now - lastPress.at < 420) {
    lastPress = { pane: "", path: "", at: 0 };
    openEntry(entry, pane);
  } else {
    lastPress = { pane, path: entry.path, at: now };
    selectOnly(entry.path, pane);
  }
}

function EntryContextMenuItems(props: { pane: PaneId; entry: () => FileEntry }) {
  const isCut = () => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(props.entry().path);
  };
  return (
    <>
      <MenuItem
        label={props.entry().isDir ? "Open" : "Open with default app"}
        icon={props.entry().isDir ? "folder" : "external-link"}
        onSelect={() => openEntry(props.entry(), props.pane)}
      />
      <If when={!props.entry().isDir}>
        <MenuItem
          label="Open with…"
          icon="settings"
          onSelect={() => OsShell.openWithDialog(props.entry().path)}
        />
      </If>
      <MenuItem
        label="Quick Look"
        icon="eye"
        shortcut="Space"
        onSelect={() => openQuickLook(props.entry())}
      />
      <If when={props.entry().isDir}>
        <MenuItem
          label={
            isFavorite(props.entry().path) ? "Unpin from Favorites" : "Pin to Favorites"
          }
          icon={isFavorite(props.entry().path) ? "pin-off" : "pin"}
          onSelect={() => toggleFavorite(props.entry().path, props.entry().name)}
        />
      </If>
      <MenuSeparator />
      <MenuItem
        label={isCut() ? "Cut (in clipboard)" : "Cut"}
        icon="scissors"
        shortcut="Ctrl+X"
        onSelect={() => cutSelected([props.entry().path])}
      />
      <MenuItem
        label="Copy"
        icon="copy"
        shortcut="Ctrl+C"
        onSelect={() => copySelected([props.entry().path])}
      />
      <MenuItem
        label="Paste here"
        icon="clipboard-paste"
        shortcut="Ctrl+V"
        disabled={!hasPasteableFiles()}
        onSelect={() => void pasteHere(props.pane)}
      />
      <If when={dualPaneEnabled()}>
        <MenuSeparator />
        <MenuItem
          label="Copy to other pane"
          icon="copy"
          onSelect={() => copyToOtherPane(props.pane, [props.entry().path])}
        />
        <MenuItem
          label="Move to other pane"
          icon="arrow-right"
          onSelect={() => moveToOtherPane(props.pane, [props.entry().path])}
        />
      </If>
      <MenuSeparator />
      <MenuItem
        label="Compress to ZIP"
        icon="file-archive"
        onSelect={() => void compressToZip([props.entry().path], props.pane)}
      />
      <MenuItem
        label="Compress as…"
        icon="file-archive"
        onSelect={() => openCompressDialog([props.entry().path], props.pane)}
      />
      <If when={!props.entry().isDir && FileSystem.isSupportedArchive(props.entry().path)}>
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
      <MenuSeparator />
      <MenuItem
        label="Rename…"
        icon="pencil"
        shortcut="F2"
        onSelect={() => openRenameDialog(props.entry())}
      />
      <MenuItem
        label="Move to Recycle Bin…"
        icon="trash-2"
        shortcut="Del"
        destructive
        onSelect={() => void confirmDelete([props.entry()], false)}
      />
      <MenuItem
        label="Delete permanently…"
        icon="trash-2"
        shortcut="Shift+Del"
        destructive
        onSelect={() => void confirmDelete([props.entry()], true)}
      />
      <MenuSeparator />
      <MenuItem
        label="Properties"
        icon="info"
        shortcut="Alt+Enter"
        onSelect={() => openProperties(props.entry())}
      />
    </>
  );
}

function ColumnHeader(props: {
  label: string;
  sortBy: SortKey;
  alignEnd?: boolean;
  class?: string;
}) {
  const active = () => sortKey() === props.sortBy;
  return (
    <BaseButton
      accessibilityLabel={`Sort by ${props.label}`}
      onPress={() => setSort(props.sortBy)}
      class={`h-8 flex-row items-center gap-1 px-2 hover:bg-muted/70 focus-visible:outline-2 focus-visible:outline-ring ${
        props.alignEnd ? "justify-end" : "justify-start"
      } ${MOTION_CLASSES.hoverWash} ${props.class ?? ""}`}
    >
      <Text class="text-xs font-medium text-muted-foreground">{props.label}</Text>
      <If when={active()}>
        <Icon
          name={sortDir() === "asc" ? "chevron-up" : "chevron-down"}
          size={12}
          tone="muted"
        />
      </If>
    </BaseButton>
  );
}

const GRID_COLUMNS = 4;

interface GridRowChunk {
  id: string;
  items: FileEntry[];
}

export function FileListView(props: { pane?: PaneId }) {
  const pane = (): PaneId => props.pane ?? "left";
  const state = () => paneState(pane());
  const entries = () => paneVisibleEntries(pane());
  const isActive = () => activePane() === pane();

  const gridChunks = computed<GridRowChunk[]>(() => {
    const list = entries();
    const rows: GridRowChunk[] = [];
    for (let i = 0; i < list.length; i += GRID_COLUMNS) {
      const slice = list.slice(i, i + GRID_COLUMNS);
      rows.push({
        id: slice.map((e) => e.path).join("|"),
        items: slice,
      });
    }
    return rows;
  });

  const externalDropActive = signal(false);

  const isSelected = (path: string) => state().selectedPaths.includes(path);
  const isCut = (path: string) => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(path);
  };

  return (
    <View
      testID={`pane-${pane()}`}
      onPress={() => setActivePane(pane())}
      onFileDragEnter={() => {
        if (!isVirtualView(state().path)) externalDropActive.set(true);
      }}
      onFileDragLeave={() => externalDropActive.set(false)}
      onFileDrop={(e) => {
        externalDropActive.set(false);
        if (!isVirtualView(state().path)) {
          importDroppedFiles(e.uris, state().path);
        }
      }}
      class="relative flex-1 min-w-0 bg-card"
    >
      {/* Dual-pane header strip showing pane identity & active focus */}
      <If when={dualPaneEnabled()}>
        <View
          class={`h-8 flex-row items-center justify-between gap-2 border-b border-border px-2.5 ${
            isActive() ? "bg-accent/60" : "bg-background"
          } ${MOTION_CLASSES.hoverWash}`}
        >
          <BaseButton
            accessibilityLabel={`Focus ${pane()} pane: ${folderTitleFromPath(state().path)}`}
            onPress={() => setActivePane(pane())}
            class="flex-1 min-w-0 flex-row items-center gap-2 py-1"
          >
            <Icon
              name="folder"
              size={14}
              tone={isActive() ? "primary" : "muted"}
            />
            <Text
              class={`truncate text-xs ${
                isActive() ? "font-semibold text-foreground" : "text-muted-foreground"
              }`}
            >
              {folderTitleFromPath(state().path)}
            </Text>
          </BaseButton>
          <If when={pane() === "right"}>
            <IconButton
              icon="x"
              size="xs"
              accessibilityLabel="Close second pane"
              tooltip="Close second pane"
              onPress={toggleDualPane}
              class="size-5"
            />
          </If>
        </View>
      </If>

      <If
        when={isHomeView(state().path)}
        else={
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
                  when={viewMode() === "columns" && !dualPaneEnabled()}
                  else={
                    <If
                      when={viewMode() === "details" || dualPaneEnabled()}
                      else={
                        /* Grid View (virtualized rows of 4 cards) */
                      <List
                        each={gridChunks()}
                        keyExtractor={(chunk) => chunk.id}
                        estimatedItemSize={116}
                        class="flex-1"
                        contentClass="p-3 gap-2"
                      >
                        {(chunk) => (
                          <View class="flex-row gap-2">
                            <Each of={chunk().items} key={(e) => e.path}>
                              {(entry) => (
                                <View class="flex-1 min-w-0">
                                  <ContextMenu
                                    trigger={
                                      <BaseButton
                                        selected={isSelected(entry().path)}
                                        accessibilityLabel={entry().name}
                                        onPress={() => handleItemPress(pane(), entry())}
                                        class={`items-center justify-center gap-2 rounded-(--radius) border border-transparent px-2 py-3 hover:bg-muted active:bg-accent selected:border-primary/40 selected:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${
                                          isCut(entry().path) ? "opacity-50" : ""
                                        } ${MOTION_CLASSES.hoverWash}`}
                                      >
                                        <If
                                          when={
                                            isPreviewableImage(entry()) &&
                                            !failedThumbnails()[entry().path]
                                          }
                                          else={
                                            <View class="h-14 w-20 items-center justify-center">
                                              <FileEntryIcon entry={entry()} size={34} />
                                            </View>
                                          }
                                        >
                                          <View class="h-14 w-20 items-center justify-center overflow-hidden rounded-(--radius) border border-border bg-background">
                                            <Image
                                              src={pathToFileUrl(entry().path)}
                                              onError={() => markThumbnailFailed(entry().path)}
                                              class="size-full object-contain"
                                            />
                                          </View>
                                        </If>
                                        <Text
                                          class="line-clamp-2 text-center text-xs text-foreground"
                                        >
                                          {entry().name}
                                        </Text>
                                      </BaseButton>
                                    }
                                  >
                                    <EntryContextMenuItems pane={pane()} entry={entry} />
                                  </ContextMenu>
                                </View>
                              )}
                            </Each>
                            <If when={chunk().items.length < GRID_COLUMNS}>
                              <Each
                                of={Array.from({
                                  length: GRID_COLUMNS - chunk().items.length,
                                })}
                                key={(_, i) => `pad-${i}`}
                              >
                                {() => <View class="flex-1 min-w-0" />}
                              </Each>
                            </If>
                          </View>
                        )}
                      </List>
                    }
                  >
                    {/* Details View: Sortable Header + Virtualized List */}
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center border-b border-border bg-card px-3">
                        <ColumnHeader label="Name" sortBy="name" class="flex-1 min-w-40" />
                        <ColumnHeader label="Date modified" sortBy="modified" class="w-32" />
                        <If when={!dualPaneEnabled()}>
                          <ColumnHeader label="Type" sortBy="kind" class="w-24" />
                        </If>
                        <ColumnHeader label="Size" sortBy="size" alignEnd class="w-20" />
                      </View>
                      <List
                        each={entries()}
                        keyExtractor={(entry) => entry.path}
                        estimatedItemSize={34}
                        class="flex-1"
                        contentClass="px-2 py-1 gap-0.5"
                      >
                        {(entry) => (
                          <ContextMenu
                            trigger={
                              <BaseButton
                                selected={isSelected(entry().path)}
                                accessibilityLabel={entry().name}
                                onPress={() => handleItemPress(pane(), entry())}
                                class={`h-8 flex-row items-center rounded-(--radius) px-2 hover:bg-muted active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${
                                  isCut(entry().path) ? "opacity-50" : ""
                                } ${MOTION_CLASSES.hoverWash}`}
                              >
                                <View class="flex-1 min-w-40 flex-row items-center gap-2.5 pe-2">
                                  <View class="w-4 items-center justify-center">
                                    <FileEntryIcon entry={entry()} size={16} />
                                  </View>
                                  <Text class="flex-1 truncate text-sm text-foreground">
                                    {entry().name}
                                  </Text>
                                </View>
                                <Text class="w-32 truncate px-2 text-xs text-muted-foreground tabular-nums">
                                  {formatDate(entry().modifiedMs)}
                                </Text>
                                <If when={!dualPaneEnabled()}>
                                  <Text class="w-24 truncate px-2 text-xs text-muted-foreground">
                                    {kindLabel(entry())}
                                  </Text>
                                </If>
                                <Text class="w-20 truncate px-2 text-right text-xs text-muted-foreground tabular-nums">
                                  {entry().isDir ? "—" : formatBytes(entry().size)}
                                </Text>
                              </BaseButton>
                            }
                          >
                            <EntryContextMenuItems pane={pane()} entry={entry} />
                          </ContextMenu>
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
        }
      >
        <HomeView pane={pane()} />
      </If>

      {/* External OS file drop target highlight */}
      <If when={externalDropActive() && !isVirtualView(state().path)}>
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
  );
}
