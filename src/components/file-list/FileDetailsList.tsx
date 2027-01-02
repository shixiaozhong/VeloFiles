import { rowShape } from "../../ui/chrome";
// Virtualized Details view for FileListView with resizable columns, grouping, global search columns, and drag/drop.
import type { ListRef } from "nsh";
import { View } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import { displayEntryName, formatBytes, formatDate, kindLabel } from "../../format";
import { t } from "../../i18n";
import {
  autoCalculateFolderSizes,
  clearSelection,
  clearTypeAhead,
  dualPaneEnabled,
  folderSizeFor,
  isArchiveView,
  isFolderSizeCalculating,
  isProviderPath,
  isInlineRenaming,
  isPathBeingDragged,
  navigateAndSelect,
  openQuickLook,
  paneFlatView,
  paneIsGlobalSearch,
  paneState,
  requestPaneFocus,
  selectOnly,
  setActivePane,
  showFileExtensions,
  type PaneId,
} from "../../store";
import { IconButton, Text, TruncatedText } from "../../ui";
import { createFolderDropTarget, entryDragValue } from "../fileDrag";
import { FileEntryIcon } from "../FileEntryIcon";
import { InlineRenameInput } from "../InlineRenameInput";
import { ShellContextMenuHost } from "../ShellContextMenu";
import { ColumnHeader, GroupSectionHeader, type DetailsListRow } from "./FileListChrome";
import type { IndexedDetailsListSource } from "./listSources";
import { ArchiveEntryContextMenuItems, EntryContextMenuItems } from "./FileListContextMenus";
import { allocateDropSlotId, type ExternalDrop, handleItemAuxClick, handleItemPress, TagDots } from "./fileListInteractions";
import { relativeParentPath } from "./flatView";
import type { ViewabilityListener } from "./listVisibility";
import { createDetailsLayout, DetailsCells, DetailsList, detailsRowClass } from "./DetailsList";
import { collectEntriesInRange, prefetchListEntryIcons } from "./listPrefetch";

function sizeLabel(entry: FileEntry) {
  if (!entry.isDir) return formatBytes(entry.size);
  if (!autoCalculateFolderSizes()) return "—";
  const cached = folderSizeFor(entry.path, entry.modifiedMs);
  if (cached) return formatBytes(cached.bytes);
  return isFolderSizeCalculating(entry.path) ? "…" : "—";
}

export function FileDetailsList(props: {
  pane: PaneId;
  rows: IndexedDetailsListSource;
  isSelected: (path: string) => boolean;
  isFocusCursor: (path: string) => boolean;
  isCut: (path: string) => boolean;
  canDragEntries: () => boolean;
  entryDropDest: (entry: FileEntry) => string;
  externalDrop: ExternalDrop;
  entryMenuPaths: (entry: FileEntry) => string[];
  ensureEntrySelectedForMenu: (entry: FileEntry) => void;
  onListRef: (ref: ListRef | undefined) => void;
  onScrollOffset: (offset: number) => void;
  onViewableItemsChange: ViewabilityListener;
  onToggleGroup: (groupId: string) => void;
  onCollapseAllGroups: () => void;
  onExpandAllGroups: () => void;
}) {
  const pane = () => props.pane;
  const state = () => paneState(pane());
  const flatMode = () => paneFlatView(pane());
  const showFlatLocation = () =>
    flatMode() === "mixed" || flatMode() === "mixed-no-folders";
  const showLocationCols = () =>
    paneIsGlobalSearch(pane()) || isProviderPath(state().path) || showFlatLocation();
  const isSearchOrProvider = () => paneIsGlobalSearch(pane()) || isProviderPath(state().path);
  const layout = createDetailsLayout(() => showLocationCols() ? "search" : dualPaneEnabled() ? "dual" : "directory");
  const cols = layout.cols;

  return (
    <DetailsList<DetailsListRow>
      layout={layout}
      target={{ pane }}
      rows={props.rows}
      groupCount={props.rows.groupCount}
      onListRef={props.onListRef}
      onViewableItemsChange={props.onViewableItemsChange}
      onScrollOffset={props.onScrollOffset}
      onBlankPress={() => {
        clearTypeAhead();
        setActivePane(pane());
        clearSelection(pane());
        requestPaneFocus();
      }}
      onPrefetch={({ first, last }) => {
        const upcoming = collectEntriesInRange(props.rows, first, last, (row) =>
          row.kind === "entry" ? row.entry : null,
        );
        prefetchListEntryIcons(upcoming, 16);
      }}
      header={
        <>
          <ColumnHeader
            pane={pane()}
            label={t("common.name")}
            sortBy="name"
            col="name"
            width={() => cols().name}
          />
          <If when={showLocationCols()}>
            <View
              style={{ width: cols().location }}
              class="h-7 shrink-0 flex-row items-center px-2"
            >
              <Text variant="detail" class="truncate text-muted-foreground">
                {t("fileList.locationColumn")}
              </Text>
            </View>
          </If>
          <ColumnHeader
            pane={pane()}
            label={t("common.dateModified")}
            sortBy="modified"
            col="modified"
            width={() => cols().date}
          />
          <If when={!dualPaneEnabled() && !showLocationCols()}>
            <ColumnHeader
              pane={pane()}
              label={t("common.type")}
              sortBy="kind"
              col="kind"
              width={() => cols().kind}
            />
          </If>
          <ColumnHeader
            pane={pane()}
            label={t("common.size")}
            sortBy="size"
            col="size"
            width={() => cols().size}
            alignEnd
          />
          <If when={showLocationCols()}>
            <View
              style={{ width: cols().actions }}
              class="h-7 shrink-0 flex-row items-center justify-end pe-1"
            >
              <Text variant="detail" class="text-muted-foreground">
                {t("fileList.actionsColumn")}
              </Text>
            </View>
          </If>
        </>
      }
    >
          {(row, marquee) => (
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
                  ? (row() as Extract<DetailsListRow, { kind: "entry" }>)
                  : undefined
              }
            >
              {(entryRow) => {
                const entry = () => entryRow().entry;
                const indentPx = () =>
                  flatMode() === "grouped" ? Math.max(0, entryRow().depth ?? 0) * 16 : 0;
                const drop = createFolderDropTarget(
                  allocateDropSlotId(pane(), "list"),
                  () => props.entryDropDest(entry()),
                  () => entry().name,
                );
                const dragged = () => isPathBeingDragged(entry().path);
                const renaming = () => isInlineRenaming(pane(), entry().path);
                return (
                  <ShellContextMenuHost
                    pane={pane()}
                    class="shrink-0"
                    style={{ width: cols().rowWidth }}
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
                        onFileDragEnter={() => props.externalDrop.enter(entry())}
                        onFileDragOver={props.externalDrop.over}
                        onFileDragLeave={props.externalDrop.leave}
                        onFileDrop={(e) => props.externalDrop.drop(e.uris, entry())}
                        onContextMenu={onContextMenu}
                        dragValue={!renaming() && props.canDragEntries() ? entryDragValue(pane(), entry()) : undefined}
                        canDrop={drop.canDrop}
                        onDragEnter={drop.enter}
                        onDragLeave={drop.leave}
                        onDrop={drop.drop}
                        accessible={!renaming()}
                        focusable={!renaming()}
                        role="option"
                        accessibilityLabel={entry().name}
                        accessibilityState={{ selected: props.isSelected(entry().path) }}
                        onTouchStart={() => {
                          if (renaming() || props.canDragEntries()) {
                            marquee.markEntryTouchStart();
                          }
                        }}
                        onPress={(e) => {
                          if (!renaming()) handleItemPress(pane(), entry(), e);
                        }}
                        onAuxClick={(e) => {
                          if (!renaming()) handleItemAuxClick(entry(), e);
                        }}
                        style={rowShape()}
                        class={`${detailsRowClass(
                          props.isSelected(entry().path), props.isFocusCursor(entry().path),
                          drop.hovered() || props.externalDrop.hovered(entry()),
                        )} ${props.isCut(entry().path) || dragged() ? "opacity-45" : ""}`}
                      >
                        <DetailsCells
                          layout={layout}
                          location={
                            showLocationCols()
                              ? isSearchOrProvider()
                                ? (FileSystem.parentDir(entry().path) ?? "")
                                : (relativeParentPath(state().path, entry().path) || ".")
                              : undefined
                          }
                          date={formatDate(entry().modifiedMs)}
                          kind={!dualPaneEnabled() && !showLocationCols() ? kindLabel(entry()) : undefined}
                          size={sizeLabel(entry())}
                        >
                          <View
                            style={indentPx() > 0 ? { paddingLeft: indentPx() } : undefined}
                            class="w-4 shrink-0 flex-row items-center justify-center"
                          >
                            <FileEntryIcon entry={entry()} size={16} />
                          </View>
                          <If
                            when={renaming()}
                            else={
                              <TruncatedText
                                text={displayEntryName(entry(), showFileExtensions())}
                                tooltipText={entry().name}
                                class="min-w-0 flex-1 overflow-hidden truncate text-foreground"
                              />
                            }
                          >
                            <InlineRenameInput entry={entry()} variant="list" />
                          </If>
                          <TagDots path={entry().path} />
                        </DetailsCells>
                        <If when={showLocationCols()}>
                          <View
                            style={{ width: cols().actions }}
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
                );
              }}
            </If>
          }
        >
          {(grp) => (
            <GroupSectionHeader
              groupId={grp().groupId}
              label={grp().label}
              count={grp().count}
              collapsed={grp().collapsed}
              onToggle={() => props.onToggleGroup(grp().groupId)}
              onCollapseAll={props.onCollapseAllGroups}
              onExpandAll={props.onExpandAllGroups}
            />
          )}
        </If>
      )}
    </DetailsList>
  );
}
