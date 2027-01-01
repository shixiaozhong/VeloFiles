import { SearchField } from "../ui/SearchField";
import { focusRing, rowFeedback, rowShape } from "../ui/chrome";
import { listRange, nextListIndex, toggleListItem } from "../store/listSelection";
import { pathConflict, withPaths } from "../store/pathConflicts";
import type { TrashCommands } from "../app/ExplorerKeymaps";
import type { InputRef, ListRef, PressEvent } from "nsh";
import { batch, cleanup, Clipboard, computed, effect, resource, signal, View } from "nsh";
import { AlertDialog, Button as BaseButton } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { OsShell, type TrashItem } from "os-shell";
import { splitEntryName } from "../batchRename";
import { FileEntryIcon } from "./FileEntryIcon";
import { createDetailsLayout, DetailsCells, DetailsList, detailsRowClass } from "./file-list/DetailsList";
import { SortableColumnHeader } from "./file-list/FileListChrome";
import { createListVisibility } from "./file-list/listVisibility";
import { SelectionSummary, statusBarClass } from "./StatusBar";
import { compareNatural, formatBytes, formatDate } from "../format";
import { t } from "../i18n";
import {
  activeTabId,
  bumpTrashVersion,
  currentWindowId,
  invalidateFolderSizesForPaths,
  refreshChangedPaths,
  refreshDriveCapacities,
  setKeyboardZone,
  trashVersion,
} from "../store";
import {
  Button,
  ContextMenu,
  EmptyState,
  IconButton,
  MenuItem,
  MenuSeparator,
  Text,
  TruncatedText,
} from "../ui";

type TrashSortKey = "deleted" | "name" | "size" | "location";

// Use the original name for type associations and the stored file for embedded icons.
function trashIconEntry(item: TrashItem): FileEntry {
  const extension = splitEntryName(item.name, item.isDir).ext.slice(1).toLowerCase();
  return {
    name: item.name,
    path: item.storedPath,
    isDir: item.isDir,
    isHidden: false,
    size: item.size,
    modifiedMs: 0,
    extension,
    kind: FileSystem.classifyKind(item.isDir, extension),
  };
}

const TRASH_COLUMNS = [
  { id: "name", label: () => t("common.name") },
  { id: "location", label: () => t("trash.originalLocation") },
  { id: "deleted", label: () => t("trash.dateDeleted") },
  { id: "size", label: () => t("common.size") },
] as const;

interface TrashTabUiState {
  filterQuery: string;
  sortBy: TrashSortKey;
  sortAsc: boolean;
}

const _trashTabStates = new Map<string, TrashTabUiState>();

function saveTrashTabState(key: string, state: TrashTabUiState) {
  _trashTabStates.delete(key);
  _trashTabStates.set(key, state);
  if (_trashTabStates.size > 32) {
    const oldest = _trashTabStates.keys().next().value;
    if (oldest !== undefined) _trashTabStates.delete(oldest);
  }
}

/** Full-page in-app Recycle Bin browser (`trash://`) with restore, permanent delete, and empty actions. */
export function TrashView(props: { onCommands?: (commands: TrashCommands | undefined) => void }) {
  let filterInput: InputRef | undefined;
  const initialKey = `${currentWindowId()}:${activeTabId()}`;
  const saved = _trashTabStates.get(initialKey);
  const filterQuery = signal(saved?.filterQuery ?? "");
  const sortBy = signal<TrashSortKey>(saved?.sortBy ?? "deleted");
  const sortAsc = signal(saved?.sortAsc ?? false);
  const selectedIds = signal<string[]>([]);
  const anchorId = signal<string | null>(null);
  const reloadTick = signal(0);
  const busy = signal(false);
  const statusBanner = signal<{ message: string; isError?: boolean } | null>(null);

  effect(() => {
    saveTrashTabState(`${currentWindowId()}:${activeTabId()}`, {
      filterQuery: filterQuery(),
      sortBy: sortBy(),
      sortAsc: sortAsc(),
    });
  });

  const trashResource = resource(
    () => `${trashVersion()}:${reloadTick()}`,
    async () => OsShell.listTrash(),
  );

  const rawItems = computed<TrashItem[]>(() => trashResource() ?? []);

  const visibleItems = computed<TrashItem[]>(() => {
    const q = filterQuery().trim().toLowerCase();
    const list = q
      ? rawItems().filter(
          (it) =>
            it.name.toLowerCase().includes(q) ||
            it.originalPath.toLowerCase().includes(q),
        )
      : rawItems().slice();

    const dir = sortAsc() ? 1 : -1;
    const key = sortBy();
    list.sort((a, b) => {
      switch (key) {
        case "deleted":
          return (a.deletedMs - b.deletedMs) * dir;
        case "name":
          return compareNatural(a.name, b.name) * dir;
        case "size":
          return (a.size - b.size) * dir;
        case "location":
          return compareNatural(a.originalDir, b.originalDir) * dir;
      }
    });
    return list;
  });

  const totalBytes = computed(() =>
    rawItems().reduce((sum, it) => sum + (it.size > 0 ? it.size : 0), 0),
  );

  const selectedSet = computed(() => new Set(selectedIds()));
  const byId = computed(() => new Map(visibleItems().map((item) => [item.id, item])));
  const activeSelectedIds = computed(() => {
    const visible = byId();
    return selectedIds().filter((id) => visible.has(id));
  });
  const selectedBytes = computed(() =>
    activeSelectedIds().reduce((sum, id) => sum + Math.max(0, byId().get(id)?.size ?? 0), 0),
  );

  const layout = createDetailsLayout(() => "trash");
  const cols = layout.cols;
  const visibility = createListVisibility();
  let listRef: ListRef | undefined;
  const focusId = signal<string | null>(null);
  function select(ids: string[], anchor: string | null = ids[0] ?? null, focus: string | null = ids[ids.length - 1] ?? null) {
    batch(() => {
      setKeyboardZone("files");
      selectedIds.set(ids);
      anchorId.set(anchor);
      focusId.set(focus);
    });
  }
  const selection = { read: activeSelectedIds, write: (ids: string[]) => select(ids) };

  const reloadNow = () => {
    reloadTick.update((n) => n + 1);
  };

  const toggleSort = (next: TrashSortKey) => {
    if (sortBy() === next) {
      sortAsc.update((v) => !v);
    } else {
      sortBy.set(next);
      sortAsc.set(next === "name" || next === "location");
    }
  };

  const selectItem = (id: string, extend: boolean, toggle: boolean) => {
    if (!extend && !toggle) {
      select([id]);
      return;
    }
    const current = activeSelectedIds();
    const next = extend
      ? listRange(visibleItems(), (item) => item.id, current, anchorId(), id, toggle)
      : toggleListItem(current, anchorId(), id);
    select(next.ids, next.anchor, next.focus);
  };

  const handleRowPress = (item: TrashItem, e: PressEvent) => {
    selectItem(item.id, e.modifiers.shift, e.modifiers.control || e.modifiers.platform);
  };

  const restoreIds = async (ids: string[]) => {
    if (busy() || ids.length === 0) return;
    busy.set(true);
    statusBanner.set(null);
    try {
      const idSet = new Set(ids);
      const restoredPaths = rawItems()
        .filter((it) => idSet.has(it.id) && it.originalPath)
        .map((it) => it.originalPath);
      const restored = await withPaths({ trash: "manage", write: restoredPaths }, () =>
        OsShell.restoreTrashItems(ids),
      );
      if (restoredPaths.length > 0) {
        invalidateFolderSizesForPaths(restoredPaths);
      }
      select([]);
      bumpTrashVersion();
      if (restoredPaths.length) refreshChangedPaths(restoredPaths);
      else void refreshDriveCapacities();
      statusBanner.set({
        message:
          restored === 1
            ? t("trash.restoredOne")
            : t("trash.restoredMany", { count: restored }),
      });
    } catch (err) {
      statusBanner.set({
        message: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      busy.set(false);
    }
  };

  const trashBusy = () => {
    const message = pathConflict({ trash: "manage" });
    if (message) statusBanner.set({ message, isError: true });
    return !!message;
  };

  const deleteIdsPermanently = async (ids: string[]) => {
    if (busy() || ids.length === 0 || trashBusy()) return;
    busy.set(true);
    try {
      const { action } = await AlertDialog.show({
        title:
          ids.length === 1
            ? t("trash.confirmDeleteOne")
            : t("trash.confirmDeleteMany", { count: ids.length }),
        description: t("trash.confirmDeleteDesc"),
        actions: [
          { id: "cancel", label: t("common.cancel"), role: "cancel" },
          { id: "delete", label: t("common.deletePermanently"), role: "destructive" },
        ],
      });
      if (action !== "delete") return;
      statusBanner.set(null);
      const deleted = await withPaths({ trash: "manage" }, () => OsShell.deleteTrashItems(ids));
      select([]);
      bumpTrashVersion();
      void refreshDriveCapacities();
      statusBanner.set({
        message:
          deleted === 1
            ? t("trash.deletedOne")
            : t("trash.deletedMany", { count: deleted }),
      });
    } catch (err) {
      statusBanner.set({
        message: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      busy.set(false);
    }
  };

  props.onCommands?.({
    navigate(target, extend) {
      const items = visibleItems();
      if (busy() || !items.length) return;
      const index = target === "first" ? 0 : target === "last" ? items.length - 1
        : nextListIndex(items.findIndex((item) => item.id === focusId()), items.length, target);
      selectItem(items[index].id, extend, false);
      if (listRef) visibility.reveal(listRef, index);
    },
    selectAll: () => select(visibleItems().map((item) => item.id)),
    clearSelection: () => select([]),
    confirmDelete: () => void deleteIdsPermanently(activeSelectedIds()),
    focusFilter: () => filterInput?.focus(),
  });
  cleanup(() => props.onCommands?.(undefined));

  const emptyRecycleBin = async () => {
    if (busy() || rawItems().length === 0 || trashBusy()) return;
    busy.set(true);
    try {
      const { action } = await AlertDialog.show({
        title: t("trash.confirmEmptyTitle", { count: rawItems().length }),
        description: t("trash.confirmEmptyDesc"),
        actions: [
          { id: "cancel", label: t("common.cancel"), role: "cancel" },
          { id: "empty", label: t("trash.emptyAction"), role: "destructive" },
        ],
      });
      if (action !== "empty") return;
      statusBanner.set(null);
      await withPaths({ trash: "manage" }, () => OsShell.emptyTrash());
      select([]);
      bumpTrashVersion();
      void refreshDriveCapacities();
      statusBanner.set({ message: t("trash.emptied") });
    } catch (err) {
      statusBanner.set({
        message: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      busy.set(false);
    }
  };

  const copyOriginalPath = async (originalPath: string) => {
    try {
      await Clipboard.writeText(originalPath);
      statusBanner.set({ message: t("trash.copiedOriginalPath", { path: originalPath }) });
    } catch (err) {
      statusBanner.set({
        message: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    }
  };

  return (
    <View testID="trash-view" class="flex-1 min-h-0 bg-transparent">
      <View class="flex-row items-center gap-2 border-b border-border/70 px-3 py-1.5">
        <Button
          label={
            activeSelectedIds().length > 0
              ? t("trash.restoreCount", { count: activeSelectedIds().length })
              : t("trash.restore")
          }
          icon="rotate-ccw"
          variant="primary"
          size="xs"
          disabled={busy() || activeSelectedIds().length === 0}
          testID="trash-restore-btn"
          onPress={() => void restoreIds(activeSelectedIds())}
        />
        <Button
          label={t("common.delete")}
          icon="trash-2"
          variant="outline"
          size="xs"
          disabled={busy() || activeSelectedIds().length === 0}
          testID="trash-delete-btn"
          onPress={() => void deleteIdsPermanently(activeSelectedIds())}
        />
        <Button
          label={t("trash.empty")}
          variant="danger"
          size="xs"
          disabled={busy() || rawItems().length === 0}
          testID="trash-empty-btn"
          onPress={() => void emptyRecycleBin()}
        />
        <IconButton
          icon="refresh-cw"
          size="xs"
          accessibilityLabel={t("trash.refreshA11y")}
          tooltip={t("trash.refreshA11y")}
          onPress={reloadNow}
        />
        <View class="flex-1 min-w-0" />
        <View class="w-56 min-w-24 shrink">
          <SearchField
            compact
            testID="trash-filter-input"
            inputRef={(input) => { filterInput = input; }}
            value={filterQuery()}
            onChange={filterQuery.set}
            onClear={() => filterQuery.set("")}
            placeholder={t("trash.filterPlaceholder")}
            accessibilityLabel={t("trash.filterA11y")}
            clearLabel={t("trash.clearFilterA11y")}
          />
        </View>
      </View>

      {/* Main Content */}
      <If
        when={trashResource.state() === "pending" && rawItems().length === 0}
        else={
          <If
            when={visibleItems().length > 0}
            else={
              <EmptyState
                icon="trash-2"
                title={
                  rawItems().length === 0
                    ? t("trash.emptyTitle")
                    : t("trash.noMatchTitle")
                }
                description={
                  rawItems().length === 0
                    ? t("trash.emptyDesc")
                    : t("trash.noMatchDesc")
                }
              />
            }
          >
            <DetailsList<TrashItem>
              layout={layout}
              rows={visibleItems()}
              target={{ selection }}
              onListRef={(ref) => { listRef = ref; }}
              onViewableItemsChange={visibility.update}
              onBlankPress={() => select([])}
              header={
                <Each of={TRASH_COLUMNS} key={(col) => col.id}>
                  {(col) => (
                    <SortableColumnHeader
                      col={col().id}
                      label={col().label()}
                      width={() => {
                        const key = col().id;
                        return cols()[key === "deleted" ? "date" : key];
                      }}
                      direction={sortBy() === col().id ? (sortAsc() ? "asc" : "desc") : undefined}
                      alignEnd={col().id === "size"}
                      onSort={() => toggleSort(col().id)}
                    />
                  )}
                </Each>
              }
            >
              {(item, marquee) => {
                const iconEntry = computed(() => trashIconEntry(item()));
                const isSelected = () => selectedSet().has(item().id);
                const contextIds = () => isSelected() ? activeSelectedIds() : [item().id];
                return (
                  <ContextMenu
                    class="shrink-0"
                    style={{ width: cols().rowWidth }}
                    onOpenChange={(open) => {
                      if (open && !isSelected()) select([item().id]);
                    }}
                    trigger={
                      <View
                        accessible
                        focusable
                        role="option"
                        accessibilityLabel={item().name}
                        accessibilityState={{ selected: isSelected() }}
                        onPress={(e) => {
                          if (!marquee.wasJustEnded()) handleRowPress(item(), e);
                        }}
                        style={rowShape()}
                        class={detailsRowClass(isSelected(), focusId() === item().id)}
                      >
                        <DetailsCells
                          layout={layout}
                          location={item().originalDir || "—"}
                          date={item().deletedMs > 0 ? formatDate(item().deletedMs) : "—"}
                          size={formatBytes(item().size)}
                        >
                          <View class="w-4 shrink-0 items-center justify-center">
                            <FileEntryIcon entry={iconEntry()} size={16} showOverlays={false} />
                          </View>
                          <TruncatedText text={item().name}
                            class="min-w-0 flex-1 overflow-hidden truncate text-foreground" />
                        </DetailsCells>
                      </View>
                    }
                  >
                    <MenuItem
                      label={
                        contextIds().length > 1
                          ? t("trash.restoreCount", { count: contextIds().length })
                          : t("trash.restore")
                      }
                      icon="rotate-ccw"
                      onSelect={() => void restoreIds(contextIds())}
                    />
                    <MenuItem
                      label={t("trash.copyOriginalPath")}
                      icon="copy"
                      onSelect={() => void copyOriginalPath(item().originalPath)}
                    />
                    <MenuSeparator />
                    <MenuItem
                      label={
                        contextIds().length > 1
                          ? t("trash.deleteCountEllipsis", { count: contextIds().length })
                          : t("common.deletePermanentlyEllipsis")
                      }
                      icon="trash-2"
                      destructive
                      onSelect={() => void deleteIdsPermanently(contextIds())}
                    />
                  </ContextMenu>
                );
              }}
            </DetailsList>
          </If>
        }
      >
        <View class="flex-1 items-center justify-center">
          <Text variant="detail" class="text-muted-foreground">{t("trash.loading")}</Text>
        </View>
      </If>
      <View class={statusBarClass()}>
        <View class="flex-1 min-w-0 flex-row items-center gap-2 pe-2">
          <SelectionSummary
            total={rawItems().length}
            shown={visibleItems().length}
            selected={activeSelectedIds().length}
            selectedBytes={selectedBytes()}
            totalBytes={totalBytes()}
          />
          <If when={statusBanner()}>
            {(banner) => (
              <TruncatedText text={banner().message} variant="detail"
                class={`min-w-0 flex-1 truncate ${banner().isError ? "text-destructive" : "text-primary"}`} />
            )}
          </If>
        </View>
        <If when={visibleItems().length > 0}>
          <BaseButton
            accessibilityLabel={t("trash.selectAllA11y")}
            onPress={() => {
              const all = visibleItems().map((it) => it.id);
              select(activeSelectedIds().length === all.length ? [] : all);
            }}
            style={rowShape()}
            focusVisibleStyle={focusRing()}
            class={`px-1.5 py-0.5 ${rowFeedback()}`}
          >
            <Text variant="detail" class="text-muted-foreground">
              {activeSelectedIds().length === visibleItems().length &&
              visibleItems().length > 0
                ? t("trash.deselectAll")
                : t("trash.selectAll")}
            </Text>
          </BaseButton>
        </If>
      </View>
    </View>
  );
}
