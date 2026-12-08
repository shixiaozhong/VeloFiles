// Virtualized Grid view for FileListView with responsive icon size presets, grouping, and drag/drop.
import type { ListRef } from "nsh";
import { cleanup, Image, List, View } from "nsh";
import type { FileEntry } from "explorer-fs";
import { displayEntryName, isPreviewableImage, pathToFileUrl } from "../../format";
import {
  cancelFileDrag,
  clearSelection,
  compactView,
  finishFileDrag,
  isArchiveView,
  isDropTargetHovered,
  isInlineRenaming,
  isPathBeingDragged,
  paneGridColumnCount,
  paneGridSize,
  paneState,
  registerDropTarget,
  setActivePane,
  showFileExtensions,
  unregisterDropTarget,
  updateFileDrag,
  type PaneId,
} from "../../store";
import { MOTION_CLASSES, TruncatedText } from "../../ui";
import { FileEntryIcon } from "../FileEntryIcon";
import { GitStatusBadgeOverlay } from "../GitStatusBadge";
import { InlineRenameInput } from "../InlineRenameInput";
import { ShellContextMenuHost } from "../ShellContextMenu";
import { GRID_SIZE_METRICS, GroupSectionHeader, type GridListRow } from "./FileListChrome";
import { ArchiveEntryContextMenuItems, EntryContextMenuItems } from "./FileListContextMenus";
import {
  allocateDropSlotId,
  failedThumbnails,
  handleItemPress,
  markThumbnailFailed,
  TagDots,
} from "./fileListInteractions";

export function FileGridList(props: {
  pane: PaneId;
  rows: GridListRow[];
  isSelected: (path: string) => boolean;
  isFocusCursor: (path: string) => boolean;
  isCut: (path: string) => boolean;
  canDragEntries: () => boolean;
  entryDropDest: (entry: FileEntry) => string;
  entryMenuPaths: (entry: FileEntry) => string[];
  ensureEntrySelectedForMenu: (entry: FileEntry) => void;
  beginEntryDrag: (entry: FileEntry, pageX: number, pageY: number, copyMode: boolean) => void;
  onListRef: (ref: ListRef | undefined) => void;
  onViewportWidth: (w: number) => void;
  onScrollMetrics: (scrollTop: number, viewportHeight: number) => void;
}) {
  const pane = () => props.pane;
  const state = () => paneState(pane());
  const gridMetrics = () => GRID_SIZE_METRICS[paneGridSize(pane())];

  return (
    <List
      ref={(r) => props.onListRef(r)}
      testID={`pane-${pane()}-grid`}
      each={props.rows}
      keyExtractor={(row) => row.id}
      estimatedItemSize={
        compactView()
          ? gridMetrics().compactRowHeight
          : gridMetrics().rowHeight
      }
      onLayout={(e) => {
        const w = e.bounds.size.width;
        if (w > 0) {
          props.onViewportWidth(w);
        }
      }}
      onPress={() => {
        setActivePane(pane());
        clearSelection(pane());
      }}
      onScroll={(e) => {
        props.onScrollMetrics(e.offset.y, e.size.height);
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
                                    paths: props.entryMenuPaths(entry()),
                                    background: false,
                                    context: entry().isDir ? "dir" : "file",
                                  }
                                : null
                            }
                            onBeforeOpen={() => props.ensureEntrySelectedForMenu(entry())}
                            renameEntry={() => entry()}
                            trigger={(onContextMenu) => (
                              <View
                                onContextMenu={onContextMenu}
                                ref={(r) => {
                                  if (!canAcceptDrop()) return;
                                  if (!dropSlotId) {
                                    dropSlotId = allocateDropSlotId(pane(), "grid");
                                  }
                                  registerDropTarget({
                                    id: dropSlotId,
                                    kind: "folder",
                                    priority: 30,
                                    ref: r,
                                    getDestPath: () => props.entryDropDest(entry()),
                                    getLabel: () => entry().name,
                                  });
                                }}
                                accessible={!renaming()}
                                focusable={!renaming()}
                                role="option"
                                accessibilityLabel={entry().name}
                                accessibilityState={{ selected: props.isSelected(entry().path) }}
                                onPress={(e) => {
                                  if (!renaming()) handleItemPress(pane(), entry(), e);
                                }}
                                onMoveShouldSetResponder={(_e, g) =>
                                  !renaming() &&
                                  props.canDragEntries() &&
                                  Math.hypot(g.dx, g.dy) > 6
                                }
                                onResponderGrant={(e) => {
                                  props.beginEntryDrag(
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
                                    : props.isSelected(entry().path)
                                      ? props.isFocusCursor(entry().path)
                                        ? "border-primary bg-accent"
                                        : "border-primary/40 bg-accent"
                                      : "border-transparent hover:bg-muted active:bg-accent"
                                } ${
                                  props.isCut(entry().path) || dragged() ? "opacity-45" : ""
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
                                    class={`relative ${gridMetrics().thumbClass} items-center justify-end`}
                                  >
                                    <Image
                                      src={pathToFileUrl(entry().path)}
                                      onError={() => markThumbnailFailed(entry().path)}
                                      style={{ objectPosition: "center bottom" }}
                                      class="size-full object-contain"
                                    />
                                    <GitStatusBadgeOverlay
                                      path={entry().path}
                                      iconSize={gridMetrics().iconSize}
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
  );
}
