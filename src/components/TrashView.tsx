import type { PressEvent } from "nsh";
import { Clipboard, computed, List, resource, signal, Text, View } from "nsh";
import { AlertDialog, Button as BaseButton } from "nsh/base";
import { OsShell, type TrashItem } from "os-shell";
import { formatBytes, formatDate } from "../format";
import { bumpRefreshTick, trashVersion } from "../store";
import {
  Badge,
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
} from "../ui";

type TrashSortKey = "deleted" | "name" | "size" | "location";

const SORT_OPTIONS: { id: TrashSortKey; label: string }[] = [
  { id: "deleted", label: "Deleted" },
  { id: "name", label: "Name" },
  { id: "size", label: "Size" },
  { id: "location", label: "Original path" },
];

/** Full-page in-app Recycle Bin browser (`trash://`) with restore, permanent delete, and empty actions. */
export function TrashView() {
  const filterQuery = signal("");
  const sortBy = signal<TrashSortKey>("deleted");
  const sortAsc = signal(false);
  const selectedIds = signal<string[]>([]);
  const anchorId = signal<string | null>(null);
  const reloadTick = signal(0);
  const busy = signal(false);
  const statusBanner = signal<{ message: string; isError?: boolean } | null>(null);

  const trashResource = resource(
    () => ({ ver: trashVersion(), local: reloadTick() }),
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
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) * dir;
        case "size":
          return (a.size - b.size) * dir;
        case "location":
          return (
            a.originalDir.localeCompare(b.originalDir, undefined, {
              sensitivity: "base",
            }) * dir
          );
      }
    });
    return list;
  });

  const totalBytes = computed(() =>
    rawItems().reduce((sum, it) => sum + (it.size > 0 ? it.size : 0), 0),
  );

  const selectedSet = computed(() => new Set(selectedIds()));
  const activeSelectedIds = computed(() => {
    const visibleMap = new Set(visibleItems().map((it) => it.id));
    return selectedIds().filter((id) => visibleMap.has(id));
  });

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

  const handleRowPress = (item: TrashItem, e?: PressEvent) => {
    const id = item.id;
    const isShift = Boolean(e?.modifiers.shift);
    const isCtrl = Boolean(e?.modifiers.control);
    const list = visibleItems();

    if (isShift && anchorId()) {
      const aIdx = list.findIndex((x) => x.id === anchorId());
      const bIdx = list.findIndex((x) => x.id === id);
      if (aIdx !== -1 && bIdx !== -1) {
        const lo = Math.min(aIdx, bIdx);
        const hi = Math.max(aIdx, bIdx);
        selectedIds.set(list.slice(lo, hi + 1).map((x) => x.id));
        return;
      }
    }

    if (isCtrl) {
      const cur = selectedIds();
      if (cur.includes(id)) {
        selectedIds.set(cur.filter((x) => x !== id));
      } else {
        selectedIds.set([...cur, id]);
        anchorId.set(id);
      }
      return;
    }

    selectedIds.set([id]);
    anchorId.set(id);
  };

  const restoreIds = async (ids: string[]) => {
    if (busy() || ids.length === 0) return;
    busy.set(true);
    statusBanner.set(null);
    try {
      const restored = await OsShell.restoreTrashItems(ids);
      selectedIds.set([]);
      anchorId.set(null);
      reloadNow();
      bumpRefreshTick();
      statusBanner.set({
        message: `Restored ${restored} ${restored === 1 ? "item" : "items"} to original location`,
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

  const deleteIdsPermanently = async (ids: string[]) => {
    if (busy() || ids.length === 0) return;
    const { action } = await AlertDialog.show({
      title:
        ids.length === 1
          ? "Permanently delete this item from Recycle Bin?"
          : `Permanently delete ${ids.length} items from Recycle Bin?`,
      description: "Deleted items cannot be recovered afterwards.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "delete", label: "Delete permanently", role: "destructive" },
      ],
    });
    if (action !== "delete") return;
    busy.set(true);
    statusBanner.set(null);
    try {
      const deleted = await OsShell.deleteTrashItems(ids);
      selectedIds.set([]);
      anchorId.set(null);
      reloadNow();
      statusBanner.set({
        message: `Permanently deleted ${deleted} ${deleted === 1 ? "item" : "items"}`,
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

  const emptyRecycleBin = async () => {
    if (busy() || rawItems().length === 0) return;
    const { action } = await AlertDialog.show({
      title: `Empty Recycle Bin (${rawItems().length} items)?`,
      description:
        "All files and folders currently in the system Recycle Bin will be permanently deleted.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "empty", label: "Empty Recycle Bin", role: "destructive" },
      ],
    });
    if (action !== "empty") return;
    busy.set(true);
    statusBanner.set(null);
    try {
      await OsShell.emptyTrash();
      selectedIds.set([]);
      anchorId.set(null);
      reloadNow();
      statusBanner.set({ message: "Recycle Bin emptied" });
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
      statusBanner.set({ message: `Copied “${originalPath}”` });
    } catch (err) {
      statusBanner.set({
        message: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    }
  };

  return (
    <View testID="trash-view" class="flex-1 min-h-0 bg-card">
      {/* Top Toolbar Header */}
      <View class="flex-row items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5">
        <View class="flex-row items-center gap-2.5 min-w-0">
          <Icon name="trash-2" size={18} tone="primary" />
          <Text class="text-sm font-semibold text-foreground">Recycle Bin</Text>
          <Badge
            label={`${rawItems().length} ${rawItems().length === 1 ? "item" : "items"} · ${formatBytes(totalBytes())}`}
          />
        </View>

        <View class="flex-row items-center gap-2">
          <View class="h-7 w-56 flex-row items-center gap-1.5 rounded-full border border-input bg-background px-2.5">
            <Icon name="search" size={13} tone="muted" />
            <Input
              value={filterQuery()}
              onChange={filterQuery.set}
              placeholder="Filter Recycle Bin…"
              accessibilityLabel="Filter Recycle Bin"
              returnKeyType="search"
              testID="trash-filter-input"
              class="h-6 flex-1 border-0 bg-transparent px-0 text-xs"
            />
            <If when={filterQuery().length > 0}>
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel="Clear Recycle Bin filter"
                onPress={() => filterQuery.set("")}
                class="size-4 rounded-full"
              />
            </If>
          </View>

          <Button
            label={
              activeSelectedIds().length > 0
                ? `Restore (${activeSelectedIds().length})`
                : "Restore"
            }
            icon="rotate-ccw"
            variant="primary"
            size="xs"
            disabled={busy() || activeSelectedIds().length === 0}
            testID="trash-restore-btn"
            onPress={() => void restoreIds(activeSelectedIds())}
          />
          <Button
            label="Delete"
            icon="trash-2"
            variant="outline"
            size="xs"
            disabled={busy() || activeSelectedIds().length === 0}
            testID="trash-delete-btn"
            onPress={() => void deleteIdsPermanently(activeSelectedIds())}
          />
          <Button
            label="Empty"
            variant="danger"
            size="xs"
            disabled={busy() || rawItems().length === 0}
            testID="trash-empty-btn"
            onPress={() => void emptyRecycleBin()}
          />
          <IconButton
            icon="refresh-cw"
            size="xs"
            accessibilityLabel="Refresh Recycle Bin"
            tooltip="Refresh Recycle Bin"
            onPress={reloadNow}
          />
        </View>
      </View>

      {/* Sort & Status Strip */}
      <View class="flex-row items-center justify-between gap-2 border-b border-border bg-background/60 px-4 py-1.5">
        <View class="flex-row items-center gap-1.5">
          <Text class="text-xs text-muted-foreground pe-1">Sort:</Text>
          <Each of={SORT_OPTIONS} key={(opt) => opt.id}>
            {(opt) => {
              const active = () => sortBy() === opt().id;
              return (
                <BaseButton
                  selected={active()}
                  accessibilityLabel={`Sort Recycle Bin by ${opt().label}`}
                  onPress={() => toggleSort(opt().id)}
                  class={`h-6 flex-row items-center gap-1 rounded-(--radius) px-2 text-xs ${
                    active()
                      ? "bg-accent font-medium text-foreground"
                      : "hover:bg-muted text-muted-foreground"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Text
                    class={`text-xs ${
                      active() ? "font-semibold text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {opt().label}
                  </Text>
                  <If when={active()}>
                    <Icon
                      name={sortAsc() ? "chevron-up" : "chevron-down"}
                      size={11}
                      tone="primary"
                    />
                  </If>
                </BaseButton>
              );
            }}
          </Each>
        </View>

        <View class="flex-row items-center gap-3">
          <If when={statusBanner()}>
            {(banner) => (
              <Text
                class={`text-xs ${
                  banner().isError ? "text-destructive" : "text-primary"
                }`}
              >
                {banner().message}
              </Text>
            )}
          </If>
          <If when={visibleItems().length > 0}>
            <BaseButton
              accessibilityLabel="Select all Recycle Bin items"
              onPress={() => {
                const all = visibleItems().map((it) => it.id);
                selectedIds.set(
                  selectedIds().length === all.length ? [] : all,
                );
              }}
              class="px-1.5 py-0.5 rounded-sm hover:bg-muted"
            >
              <Text class="text-xs text-muted-foreground">
                {activeSelectedIds().length === visibleItems().length &&
                visibleItems().length > 0
                  ? "Deselect all"
                  : "Select all"}
              </Text>
            </BaseButton>
          </If>
        </View>
      </View>

      {/* Column Headers */}
      <If when={visibleItems().length > 0}>
        <View class="flex-row items-center border-b border-border bg-card px-4 py-1.5">
          <Text class="flex-1 min-w-44 text-xs font-medium text-muted-foreground">
            Name
          </Text>
          <Text class="flex-1 min-w-48 px-2 text-xs font-medium text-muted-foreground">
            Original location
          </Text>
          <Text class="w-36 px-2 text-xs font-medium text-muted-foreground">
            Date deleted
          </Text>
          <Text class="w-20 text-right text-xs font-medium text-muted-foreground">
            Size
          </Text>
        </View>
      </If>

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
                    ? "Recycle Bin is empty"
                    : "No matching items in Recycle Bin"
                }
                description={
                  rawItems().length === 0
                    ? "Items moved to Recycle Bin with Del appear here for restore or cleanup."
                    : "Try a different filter query."
                }
              />
            }
          >
            <List
              testID="trash-list"
              each={visibleItems()}
              keyExtractor={(item) => item.id}
              estimatedItemSize={40}
              onPress={() => selectedIds.set([])}
              class="flex-1"
              contentClass="px-2 py-1.5 gap-0.5"
            >
              {(item) => {
                const isSelected = () => selectedSet().has(item().id);
                const contextIds = () =>
                  isSelected() && activeSelectedIds().length > 1
                    ? activeSelectedIds()
                    : [item().id];
                return (
                  <ContextMenu
                    trigger={
                      <View
                        accessible
                        focusable
                        role="option"
                        accessibilityLabel={item().name}
                        accessibilityState={{ selected: isSelected() }}
                        onPress={(e) => handleRowPress(item(), e)}
                        class={`h-9 flex-row items-center rounded-(--radius) border px-2 focus-visible:outline-none ${
                          isSelected()
                            ? "border-primary/50 bg-accent"
                            : "border-transparent hover:bg-muted active:bg-accent"
                        } ${MOTION_CLASSES.hoverWash}`}
                      >
                        <View class="flex-1 min-w-44 flex-row items-center gap-2 pe-2">
                          <Icon
                            name={item().isDir ? "folder" : "file"}
                            size={15}
                            tone={item().isDir ? "folder" : "muted"}
                          />
                          <Text class="flex-1 truncate text-xs font-medium text-foreground">
                            {item().name}
                          </Text>
                        </View>
                        <Text class="flex-1 min-w-48 truncate px-2 text-xs text-muted-foreground">
                          {item().originalDir || "—"}
                        </Text>
                        <Text class="w-36 truncate px-2 text-xs text-muted-foreground tabular-nums">
                          {item().deletedMs > 0 ? formatDate(item().deletedMs) : "—"}
                        </Text>
                        <Text class="w-20 truncate text-right text-xs text-muted-foreground tabular-nums">
                          {formatBytes(item().size)}
                        </Text>
                      </View>
                    }
                  >
                    <MenuItem
                      label={
                        contextIds().length > 1
                          ? `Restore (${contextIds().length})`
                          : "Restore"
                      }
                      icon="rotate-ccw"
                      onSelect={() => void restoreIds(contextIds())}
                    />
                    <MenuItem
                      label="Copy original path"
                      icon="copy"
                      onSelect={() => void copyOriginalPath(item().originalPath)}
                    />
                    <MenuSeparator />
                    <MenuItem
                      label={
                        contextIds().length > 1
                          ? `Delete permanently (${contextIds().length})…`
                          : "Delete permanently…"
                      }
                      icon="trash-2"
                      destructive
                      onSelect={() => void deleteIdsPermanently(contextIds())}
                    />
                  </ContextMenu>
                );
              }}
            </List>
          </If>
        }
      >
        <View class="flex-1 items-center justify-center">
          <Text class="text-xs text-muted-foreground">Loading Recycle Bin…</Text>
        </View>
      </If>
    </View>
  );
}
