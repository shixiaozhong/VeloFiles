import { computed, Image, List, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { FileEntry } from "nsh-file-explorer-native";
import {
  fileIconFor,
  formatBytes,
  formatDate,
  isPreviewableImage,
  kindLabel,
  pathToFileUrl,
  type SortKey,
} from "../format";
import {
  clipboard,
  confirmDelete,
  copySelected,
  cutSelected,
  listingError,
  listingState,
  navigate,
  openEntry,
  openNewFolderDialog,
  openRenameDialog,
  pasteHere,
  refresh,
  searchQuery,
  selectedPaths,
  selectOnly,
  setSearchQuery,
  setSort,
  sortDir,
  sortKey,
  viewMode,
  visibleEntries,
} from "../store";
import {
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
} from "../ui";
import { FileSystem } from "nsh-file-explorer-native";

// Lightweight double-press tracker (module-scoped, never per-row signal).
let lastPress = { path: "", at: 0 };

// Tracks image paths that failed thumbnail decode, keyed by path so recycled List cells stay accurate.
const failedThumbnails = signal<Record<string, boolean>>({});
function markThumbnailFailed(path: string) {
  if (failedThumbnails()[path]) return;
  failedThumbnails.update((m) => ({ ...m, [path]: true }));
}

function handleItemPress(entry: FileEntry) {
  const now = Date.now();
  if (lastPress.path === entry.path && now - lastPress.at < 420) {
    lastPress = { path: "", at: 0 };
    openEntry(entry);
  } else {
    lastPress = { path: entry.path, at: now };
    selectOnly(entry.path);
  }
}

function EntryContextMenuItems(props: { entry: () => FileEntry }) {
  const isCut = () => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(props.entry().path);
  };
  return (
    <>
      <MenuItem
        label={props.entry().isDir ? "Open" : "Open with default app"}
        icon={props.entry().isDir ? "folder" : "external-link"}
        onSelect={() => openEntry(props.entry())}
      />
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
        disabled={!clipboard()}
        onSelect={pasteHere}
      />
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

export function FileListView() {
  const gridChunks = computed<GridRowChunk[]>(() => {
    const entries = visibleEntries();
    const rows: GridRowChunk[] = [];
    for (let i = 0; i < entries.length; i += GRID_COLUMNS) {
      const slice = entries.slice(i, i + GRID_COLUMNS);
      rows.push({
        id: slice.map((e) => e.path).join("|"),
        items: slice,
      });
    }
    return rows;
  });

  const isSelected = (path: string) => selectedPaths().includes(path);
  const isCut = (path: string) => {
    const clip = clipboard();
    return clip?.mode === "cut" && clip.paths.includes(path);
  };

  return (
    <View class="flex-1 min-w-0 bg-card">
      <If
        when={listingError()}
        else={
          <If
            when={listingState() === "pending" && visibleEntries().length === 0}
            else={
              <If
                when={visibleEntries().length === 0}
                else={
                  <If
                    when={viewMode() === "details"}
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
                              {(entry) => {
                                const icon = () => fileIconFor(entry().kind);
                                return (
                                  <View class="flex-1 min-w-0">
                                    <ContextMenu
                                      trigger={
                                        <BaseButton
                                          selected={isSelected(entry().path)}
                                          accessibilityLabel={entry().name}
                                          onPress={() => handleItemPress(entry())}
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
                                                <Icon
                                                  name={icon().name}
                                                  size={34}
                                                  tone={icon().tone}
                                                />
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
                                      <EntryContextMenuItems entry={entry} />
                                    </ContextMenu>
                                  </View>
                                );
                              }}
                            </Each>
                            {/* Fill remaining columns on the last row so cards stay equal width */}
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
                        <ColumnHeader label="Type" sortBy="kind" class="w-24" />
                        <ColumnHeader label="Size" sortBy="size" alignEnd class="w-20" />
                      </View>
                      <List
                        each={visibleEntries()}
                        keyExtractor={(entry) => entry.path}
                        estimatedItemSize={34}
                        class="flex-1"
                        contentClass="px-2 py-1 gap-0.5"
                      >
                        {(entry) => {
                          const icon = () => fileIconFor(entry().kind);
                          return (
                            <ContextMenu
                              trigger={
                                <BaseButton
                                  selected={isSelected(entry().path)}
                                  accessibilityLabel={entry().name}
                                  onPress={() => handleItemPress(entry())}
                                  class={`h-8 flex-row items-center rounded-(--radius) px-2 hover:bg-muted active:bg-accent selected:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${
                                    isCut(entry().path) ? "opacity-50" : ""
                                  } ${MOTION_CLASSES.hoverWash}`}
                                >
                                  <View class="flex-1 min-w-40 flex-row items-center gap-2.5 pe-2">
                                    <View class="w-4 items-center justify-center">
                                      <Icon
                                        name={icon().name}
                                        size={16}
                                        tone={icon().tone}
                                      />
                                    </View>
                                    <Text
                                      class="flex-1 truncate text-sm text-foreground"
                                    >
                                      {entry().name}
                                    </Text>
                                  </View>
                                  <Text
                                    class="w-32 truncate px-2 text-xs text-muted-foreground tabular-nums"
                                  >
                                    {formatDate(entry().modifiedMs)}
                                  </Text>
                                  <Text
                                    class="w-24 truncate px-2 text-xs text-muted-foreground"
                                  >
                                    {kindLabel(entry())}
                                  </Text>
                                  <Text
                                    class="w-20 truncate px-2 text-right text-xs text-muted-foreground tabular-nums"
                                  >
                                    {entry().isDir ? "—" : formatBytes(entry().size)}
                                  </Text>
                                </BaseButton>
                              }
                            >
                              <EntryContextMenuItems entry={entry} />
                            </ContextMenu>
                          );
                        }}
                      </List>
                    </View>
                  </If>
                }
              >
                <If
                  when={searchQuery().trim().length > 0}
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
                          onPress={openNewFolderDialog}
                        />
                      }
                    />
                  }
                >
                  <EmptyState
                    icon="search"
                    title={`No items matching “${searchQuery().trim()}”`}
                    description="Try a different filter or clear the search box."
                    action={
                      <Button
                        label="Clear filter"
                        variant="outline"
                        size="sm"
                        onPress={() => setSearchQuery("")}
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
                  onPress={() => navigate(FileSystem.homeDir())}
                />
              </View>
            }
          />
        )}
      </If>
    </View>
  );
}
