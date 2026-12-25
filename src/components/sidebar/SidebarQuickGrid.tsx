// Draggable 3-column Quick Access icon grid in the Sidebar.
import { batch, computed, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { quickAccessIcon } from "../../format";
import { localizedQuickAccessLabel, t } from "../../i18n";
import {
  currentPath,
  draggingShortcut,
  shortcutDropSlot,
  customFavorites,
  importDroppedFiles,
  moveSidebarShortcut,
  navigate,
  openNewTab,
  quickGridItems,
  resolveShortcutNavigationPath,
  setKeyboardZone,
  type FavoriteFolder,
} from "../../store";
import { MenuItem, MOTION_CLASSES, Text } from "../../ui";
import { FolderShortcutIcon } from "../FileEntryIcon";
import { isMiddleAuxClick } from "../explorerMouseInteractions";
import { SidebarFolderContextMenu } from "./SidebarFolderContextMenu";
import {
  normalizeSidebarPath,
  quickTone,
} from "./sidebarShared";
import { createShortcutDrag } from "./sidebarShortcutDrag";
import { FileDragPreview } from "../FileDragGhost";
import { createFileDropTarget } from "../fileDrag";

export function SidebarQuickGrid(props: {
  isShortcutCursor: (zone: "sidebar-favorites" | "sidebar-grid", path: string) => boolean;
  onFocusShortcut: (path: string) => void;
}) {
  const extDropFolder = signal<string | null>(null);

  // Chunk quickGridItems into rows of 3 so any count (0..N) lays out cleanly
  const gridRows = computed(() => {
    const items = quickGridItems();
    const rows: { rowIndex: number; items: { item: FavoriteFolder; index: number }[] }[] = [];
    for (let i = 0; i < items.length; i += 3) {
      rows.push({
        rowIndex: i / 3,
        items: items.slice(i, i + 3).map((item, offset) => ({ item, index: i + offset })),
      });
    }
    return rows;
  });

  const gridDrop = createFileDropTarget(
    "sidebar:grid",
    () => ({ kind: "shortcut", zone: "grid", index: quickGridItems().length }),
    (source) => source.kind === "sidebar-shortcut",
  );
  const showGridZone = () =>
    quickGridItems().length > 0 || draggingShortcut()?.zone === "favorites";

  return (
    <View style={showGridZone() ? undefined : { display: "none" }}>
      <View
        canDrop={gridDrop.canDrop}
        onDragEnter={gridDrop.enter}
        onDragLeave={gridDrop.leave}
        onDrop={gridDrop.drop}
        testID="sidebar-quick-grid"
        class={`gap-1 rounded-lg p-0.5 ${
          shortcutDropSlot()?.zone === "grid" ? "bg-accent/35" : ""
        }`}
      >
        <If
          when={gridRows().length > 0}
          else={
            <View class="h-12 items-center justify-center rounded-(--radius) border border-dashed border-primary/50">
              <Text class="text-xs text-muted-foreground">{t("sidebar.dropPinIcon")}</Text>
            </View>
          }
        >
          <Each of={gridRows()} key={(row) => String(row.rowIndex)}>
            {(row) => (
              <View class="flex-row gap-1">
                <Each of={row().items} key={(cell) => cell.item.path}>
                  {(cell) => {
                    const active = () =>
                      normalizeSidebarPath(currentPath()) ===
                      normalizeSidebarPath(cell().item.path);
                    const { drop, dragging, value } = createShortcutDrag(
                      "grid", () => cell().item, () => cell().index,
                    );
                    const targeted = () => drop.hovered() || extDropFolder() === cell().item.path;
                    return (
                      <View
                        dragValue={value()}
                        dragPreview={<FileDragPreview zone="grid" path={cell().item.path} />}
                        canDrop={drop.canDrop}
                        onDragEnter={drop.enter}
                        onDragLeave={drop.leave}
                        onDrop={drop.drop}
                        onFileDragEnter={() => extDropFolder.set(cell().item.path)}
                        onFileDragLeave={() => {
                          if (extDropFolder() === cell().item.path) extDropFolder.set(null);
                        }}
                        onFileDrop={(e) => {
                          extDropFolder.set(null);
                          importDroppedFiles(e.uris, cell().item.path);
                        }}
                        onAuxClick={(e) => {
                          if (isMiddleAuxClick(e)) {
                            openNewTab(resolveShortcutNavigationPath(cell().item));
                          }
                        }}
                        class={`flex-1 min-w-0 rounded-(--radius) ${
                          dragging() ? "opacity-40" : ""
                        } ${targeted() ? "border border-primary bg-accent/60" : ""}`}
                      >
                        <SidebarFolderContextMenu
                          path={() => cell().item.path}
                          resolvePath={() => resolveShortcutNavigationPath(cell().item)}
                          label={() =>
                            localizedQuickAccessLabel(cell().item.id, cell().item.label)
                          }
                          trigger={(onContextMenu) => (
                            <View onContextMenu={onContextMenu}>
                              <BaseButton
                                selected={active()}
                                accessibilityLabel={localizedQuickAccessLabel(
                                  cell().item.id,
                                  cell().item.label,
                                )}
                                onPress={() => {
                                  const targetPath = resolveShortcutNavigationPath(cell().item);
                                  batch(() => {
                                    props.onFocusShortcut(targetPath);
                                    setKeyboardZone("sidebar-grid");
                                    navigate(targetPath, undefined, { keepZone: true });
                                  });
                                }}
                                class={`w-full items-center justify-center gap-1 rounded-(--radius) border py-2 focus-visible:outline-none ${
                                  active()
                                    ? props.isShortcutCursor("sidebar-grid", cell().item.path)
                                      ? "border-primary/70 bg-accent"
                                      : "border-transparent bg-accent"
                                    : props.isShortcutCursor("sidebar-grid", cell().item.path)
                                      ? "border-primary/70 bg-sidebar-accent"
                                      : "border-transparent hover:bg-sidebar-accent active:bg-accent"
                                } ${MOTION_CLASSES.hoverWash}`}
                              >
                                <FolderShortcutIcon
                                  path={cell().item.path}
                                  size={18}
                                  systemSize={16}
                                  fallbackIcon={quickAccessIcon(cell().item.id ?? "folder")}
                                  fallbackTone={quickTone(cell().item.id)}
                                />
                                <Text class="truncate text-xs text-sidebar-foreground">
                                  {localizedQuickAccessLabel(cell().item.id, cell().item.label)}
                                </Text>
                              </BaseButton>
                            </View>
                          )}
                          extraItems={
                            <MenuItem
                              label={t("sidebar.moveToFavorites")}
                              icon="pin"
                              onSelect={() =>
                                moveSidebarShortcut(
                                  "grid",
                                  cell().item.path,
                                  "favorites",
                                  customFavorites().length,
                                )
                              }
                            />
                          }
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}
