// Draggable Favorites and File Tags tabbed section in the Sidebar.
import { batch, cleanup, effect, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { quickAccessIcon } from "../../format";
import { localizedQuickAccessLabel, localizedTagLabel, t } from "../../i18n";
import {
  currentPath,
  draggingShortcut,
  shortcutDropSlot,
  customFavorites,
  fileTagsEnabled,
  importDroppedFiles,
  isDraggingFolders,
  isSmartView,
  moveSidebarShortcut,
  navigate,
  openCreateSmartCollectionDialog,
  openNewTab,
  pinDroppedFolders,
  quickGridItems,
  removeFavorite,
  resolveShortcutNavigationPath,
  setKeyboardZone,
  smartCollectionsEnabled,
  TAG_COLORS,
  tagCounts,
  tagDroppedUrisWithColor,
  tagViewPath,
  type TagColor,
  type FileDragSource,
  type FileDropAction,
} from "../../store";
import {
  Icon,
  IconButton,
  MenuItem,
  MOTION_CLASSES,
  Separator,
  Text,
  TruncatedText,
} from "../../ui";
import { FolderShortcutIcon } from "../FileEntryIcon";
import { isMiddleAuxClick } from "../explorerMouseInteractions";
import { SidebarFolderContextMenu } from "./SidebarFolderContextMenu";
import { SidebarSmartList } from "./SidebarSmartSection";
import {
  normalizeSidebarPath,
  quickTone,
  SectionHeader,
} from "./sidebarShared";
import { createShortcutDrag } from "./sidebarShortcutDrag";
import { FileDragPreview } from "../FileDragGhost";
import { createFileDropTarget } from "../fileDrag";

const FAVORITES_DROP_ID = "sidebar:favorites";
const FAV_TAB_DROP_ID = "sidebar:fav-tab";
const TAGS_TAB_DROP_ID = "sidebar:tags-tab";

export function SidebarFavoritesSection(props: {
  favoritesOpen: () => boolean;
  setFavoritesOpen: (open: boolean) => void;
  toggleFavoritesOpen: () => void;
  isExternalDragOver: () => boolean;
  isShortcutCursor: (zone: "sidebar-favorites" | "sidebar-grid", path: string) => boolean;
  onFocusShortcut: (path: string) => void;
}) {
  const favTab = signal<"favorites" | "tags" | "smart">("favorites");
  const extDropFolder = signal<string | null>(null);
  const extDropFavorites = signal(false);
  const extDropTag = signal<TagColor | null>(null);

  const draggingFolders = () => !draggingShortcut() && isDraggingFolders();
  const internalFavDropHovered = () =>
    favoritesDrop.hovered() || favTabDrop.hovered();
  const hasTabs = () => fileTagsEnabled() || smartCollectionsEnabled();
  const activeFavTab = (): "favorites" | "tags" | "smart" => {
    const cur = favTab();
    if (cur === "tags" && !fileTagsEnabled()) return "favorites";
    if (cur === "smart" && !smartCollectionsEnabled()) return "favorites";
    return cur;
  };
  // display:none hides NSH's preview. Collapse the dragged row's own bounds so
  // it stays mounted without covering a color target in the other panel.
  const keepFavoriteSource = () =>
    activeFavTab() !== "favorites" && draggingShortcut()?.zone === "favorites";
  const totalTaggedCount = () => {
    const counts = tagCounts();
    return TAG_COLORS.reduce((sum, tag) => sum + counts[tag.id], 0);
  };
  const showFavZone = () =>
    customFavorites().length > 0 ||
    fileTagsEnabled() ||
    smartCollectionsEnabled() ||
    draggingShortcut()?.zone === "grid" ||
    extDropFavorites() ||
    props.isExternalDragOver() ||
    draggingFolders();

  let prevWasSmartPath = false;
  effect(() => {
    const isSmart = isSmartView(currentPath());
    if (isSmart && !prevWasSmartPath && smartCollectionsEnabled()) {
      favTab.set("smart");
      props.setFavoritesOpen(true);
    }
    prevWasSmartPath = isSmart;
  });

  const favoritesAction = (source: FileDragSource): FileDropAction =>
    source.kind === "sidebar-shortcut"
      ? { kind: "shortcut", zone: "favorites", index: customFavorites().length }
      : { kind: "favorites" };
  const favoritesDrop = createFileDropTarget(FAVORITES_DROP_ID, (source) =>
    activeFavTab() === "favorites" ? favoritesAction(source) : null,
  );
  const favTabDrop = createFileDropTarget(FAV_TAB_DROP_ID, favoritesAction);
  const tagsTabDrop = createFileDropTarget(TAGS_TAB_DROP_ID, () => ({ kind: "tags-tab" }));

  let tabSwitchTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTabSwitchTimer = () => {
    if (tabSwitchTimer !== null) {
      clearTimeout(tabSwitchTimer);
      tabSwitchTimer = null;
    }
  };

  effect(() => {
    const overFavTab = favTabDrop.hovered();
    const overTagsTab = tagsTabDrop.hovered();
    clearTabSwitchTimer();
    if (overFavTab && (favTab() !== "favorites" || !props.favoritesOpen())) {
      tabSwitchTimer = setTimeout(() => {
        tabSwitchTimer = null;
        if (favTabDrop.hovered()) {
          favTab.set("favorites");
          props.setFavoritesOpen(true);
        }
      }, 320);
    } else if (overTagsTab && (favTab() !== "tags" || !props.favoritesOpen())) {
      tabSwitchTimer = setTimeout(() => {
        tabSwitchTimer = null;
        if (tagsTabDrop.hovered()) {
          favTab.set("tags");
          props.setFavoritesOpen(true);
        }
      }, 320);
    }
  });

  cleanup(clearTabSwitchTimer);

  return (
    <View style={showFavZone() ? undefined : { display: "none" }}>
      <View
        testID="sidebar-favorites-drop"
        canDrop={favoritesDrop.canDrop}
        onDragEnter={favoritesDrop.enter}
        onDragLeave={favoritesDrop.leave}
        onDrop={favoritesDrop.drop}
        onFileDragEnter={() => {
          if (activeFavTab() === "favorites") extDropFavorites.set(true);
        }}
        onFileDragLeave={() => extDropFavorites.set(false)}
        onFileDrop={(e) => {
          extDropFavorites.set(false);
          if (activeFavTab() === "favorites") {
            void pinDroppedFolders(e.uris);
          }
        }}
        class={`gap-0.5 rounded-lg p-0.5 ${
          shortcutDropSlot()?.zone === "favorites" ||
          extDropFavorites() ||
          internalFavDropHovered()
            ? "border border-dashed border-primary/70 bg-accent/45"
            : ""
        }`}
      >
        <If
          when={hasTabs()}
          else={
            <View class="flex-row items-center">
              <SectionHeader
                title={t("common.favorites")}
                expanded={props.favoritesOpen()}
                onToggle={props.toggleFavoritesOpen}
              />
            </View>
          }
        >
          <View class="min-h-8 flex-row items-center gap-1 px-1">
            <BaseButton
              accessibilityLabel={t("sidebar.toggleFavTags")}
              onPress={props.toggleFavoritesOpen}
              class={`size-5 items-center justify-center rounded-sm hover:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon
                name={props.favoritesOpen() ? "chevron-down" : "chevron-right"}
                size={12}
                tone="muted"
              />
            </BaseButton>
            <View class="flex-1 flex-row items-center gap-0.5 rounded-(--radius) bg-muted/50 p-0.5">
              <View
                canDrop={favTabDrop.canDrop}
                onDragEnter={favTabDrop.enter}
                onDragLeave={favTabDrop.leave}
                onDrop={favTabDrop.drop}
                onFileDragEnter={() => {
                  favTab.set("favorites");
                  props.setFavoritesOpen(true);
                  extDropFavorites.set(true);
                }}
                class={smartCollectionsEnabled() && fileTagsEnabled() ? "flex-1 min-w-14" : "flex-1"}
              >
                <BaseButton
                  testID="sidebar-favorites-tab-btn"
                  selected={activeFavTab() === "favorites"}
                  accessibilityLabel={t("sidebar.favoritesTab")}
                  onPress={() => {
                    favTab.set("favorites");
                    props.setFavoritesOpen(true);
                  }}
                  class={`min-h-6 w-full items-center justify-center rounded-sm px-0.5 py-0.5 focus-visible:outline-2 focus-visible:outline-ring active:bg-accent ${
                    favTabDrop.hovered()
                      ? "bg-primary/20"
                      : activeFavTab() === "favorites"
                        ? "bg-card shadow-2xs"
                        : "hover:bg-sidebar-accent"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Text
                    class={`truncate text-xs ${
                      activeFavTab() === "favorites"
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground"
                    }`}
                  >
                    {t("common.favorites")}
                  </Text>
                </BaseButton>
              </View>
              <If when={fileTagsEnabled()}>
                <View
                  canDrop={tagsTabDrop.canDrop}
                  onDragEnter={tagsTabDrop.enter}
                  onDragLeave={tagsTabDrop.leave}
                  onDrop={tagsTabDrop.drop}
                  onFileDragEnter={() => {
                    favTab.set("tags");
                    props.setFavoritesOpen(true);
                  }}
                  class="flex-1"
                >
                  <BaseButton
                    testID="sidebar-tags-tab-btn"
                    selected={activeFavTab() === "tags"}
                    accessibilityLabel={t("sidebar.tagsTab")}
                    onPress={() => {
                      favTab.set("tags");
                      props.setFavoritesOpen(true);
                    }}
                    class={`min-h-6 w-full flex-row items-center justify-center gap-1 rounded-sm px-0.5 py-0.5 focus-visible:outline-2 focus-visible:outline-ring active:bg-accent ${
                      tagsTabDrop.hovered()
                        ? "bg-primary/20"
                        : activeFavTab() === "tags"
                          ? "bg-card shadow-2xs"
                          : "hover:bg-sidebar-accent"
                    } ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Text
                      class={`truncate text-xs ${
                        activeFavTab() === "tags"
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      {t("common.tags")}
                    </Text>
                    <If when={totalTaggedCount() > 0}>
                      <Text class="text-[10px] text-muted-foreground tabular-nums">
                        {totalTaggedCount()}
                      </Text>
                    </If>
                  </BaseButton>
                </View>
              </If>
              <If when={smartCollectionsEnabled()}>
                <View class="flex-1">
                  <BaseButton
                    testID="sidebar-smart-tab-btn"
                    selected={activeFavTab() === "smart"}
                    accessibilityLabel={t("sidebar.smartTab")}
                    onPress={() => {
                      favTab.set("smart");
                      props.setFavoritesOpen(true);
                    }}
                    class={`min-h-6 w-full flex-row items-center justify-center gap-1 rounded-sm px-0.5 py-0.5 focus-visible:outline-2 focus-visible:outline-ring active:bg-accent ${
                      activeFavTab() === "smart"
                        ? "bg-card shadow-2xs"
                        : "hover:bg-sidebar-accent"
                    } ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Text
                      class={`truncate text-xs ${
                        activeFavTab() === "smart"
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      {t("sidebar.smartTabLabel")}
                    </Text>
                  </BaseButton>
                </View>
              </If>
            </View>
            <If when={activeFavTab() === "smart"}>
              <IconButton
                testID="sidebar-smart-add-btn"
                icon="plus"
                size="xs"
                tooltip={t("smartCollections.newCollection")}
                accessibilityLabel={t("smartCollections.newCollection")}
                onPress={() => openCreateSmartCollectionDialog()}
                class="size-6 shrink-0"
              />
            </If>
          </View>
        </If>
        {/* Keep the source and color targets mounted when a hover switches tabs. */}
        <View style={props.favoritesOpen() ? undefined : { display: "none" }}>
          <Scroll class="max-h-[240px]">
            <If when={activeFavTab() === "smart"}>
              <SidebarSmartList />
            </If>
            <View
              style={activeFavTab() === "favorites" || keepFavoriteSource() ? undefined : { display: "none" }}
              class={keepFavoriteSource() ? "h-0 overflow-hidden" : ""}
            >
              <If
                when={customFavorites().length > 0}
                else={
                  <If
                    when={draggingShortcut() !== null || extDropFavorites() || draggingFolders()}
                    else={
                      <View class="h-7 flex-row items-center px-2">
                        <Text class="text-xs text-muted-foreground">
                          {t("sidebar.noPinnedFolders")}
                        </Text>
                      </View>
                    }
                  >
                    <View
                      testID="sidebar-favorites-drop-hint"
                      class={`h-9 items-center justify-center rounded-(--radius) border border-dashed mt-0.5 ${
                        internalFavDropHovered() || extDropFavorites()
                          ? "border-primary bg-primary/10"
                          : "border-primary/50"
                      }`}
                    >
                      <Text class="text-xs text-muted-foreground">
                        {t("sidebar.dropForFavorites")}
                      </Text>
                    </View>
                  </If>
                }
              >
                <View testID="sidebar-favorites" class="gap-0.5 pt-0.5">
                  <Each
                    of={customFavorites().map((item, index) => ({ item, index }))}
                    key={(entry) => entry.item.path}
                  >
                    {(entry) => {
                      const active = () =>
                        normalizeSidebarPath(currentPath()) ===
                        normalizeSidebarPath(entry().item.path);
                      const { drop, dragging, value } = createShortcutDrag(
                        "favorites", () => entry().item, () => entry().index,
                      );
                      const targeted = () => drop.hovered() || extDropFolder() === entry().item.path;
                      return (
                        <View
                          style={keepFavoriteSource() ? { height: 0 } : undefined}
                          dragValue={value()}
                          dragPreview={<FileDragPreview zone="favorites" path={entry().item.path} />}
                          canDrop={drop.canDrop}
                          onDragEnter={drop.enter}
                          onDragLeave={drop.leave}
                          onDrop={drop.drop}
                          onFileDragEnter={() => extDropFolder.set(entry().item.path)}
                          onFileDragLeave={() => {
                            if (extDropFolder() === entry().item.path) extDropFolder.set(null);
                          }}
                          onFileDrop={(e) => {
                            extDropFolder.set(null);
                            importDroppedFiles(e.uris, entry().item.path);
                          }}
                          onAuxClick={(e) => {
                            if (isMiddleAuxClick(e)) {
                              openNewTab(resolveShortcutNavigationPath(entry().item));
                            }
                          }}
                          class={`rounded-(--radius) ${
                            dragging() ? "opacity-40" : ""
                          } ${targeted() ? "border border-primary bg-accent/60" : ""}`}
                        >
                          <SidebarFolderContextMenu
                            path={() => entry().item.path}
                            resolvePath={() => resolveShortcutNavigationPath(entry().item)}
                            label={() =>
                              localizedQuickAccessLabel(entry().item.id, entry().item.label)
                            }
                            trigger={(onContextMenu) => (
                              <View onContextMenu={onContextMenu}>
                                <BaseButton
                                  selected={active()}
                                  accessibilityLabel={t("sidebar.favoriteItem", {
                                    label: localizedQuickAccessLabel(
                                      entry().item.id,
                                      entry().item.label,
                                    ),
                                  })}
                                  onPress={() => {
                                    const targetPath = resolveShortcutNavigationPath(entry().item);
                                    batch(() => {
                                      props.onFocusShortcut(targetPath);
                                      setKeyboardZone("sidebar-favorites");
                                      navigate(targetPath, undefined, { keepZone: true });
                                    });
                                  }}
                                  class={`h-7 flex-row items-center gap-2 rounded-(--radius) border px-2 focus-visible:outline-none ${
                                    active()
                                      ? props.isShortcutCursor("sidebar-favorites", entry().item.path)
                                        ? "border-primary/70 bg-accent"
                                        : "border-transparent bg-accent"
                                      : props.isShortcutCursor("sidebar-favorites", entry().item.path)
                                        ? "border-primary/70 bg-sidebar-accent"
                                        : "border-transparent hover:bg-sidebar-accent active:bg-accent"
                                  } ${MOTION_CLASSES.hoverWash}`}
                                >
                                  <FolderShortcutIcon
                                    path={entry().item.path}
                                    size={14}
                                    systemSize={16}
                                    fallbackIcon={quickAccessIcon(entry().item.id ?? "folder")}
                                    fallbackTone={quickTone(entry().item.id)}
                                  />
                                  <TruncatedText
                                    text={localizedQuickAccessLabel(
                                      entry().item.id,
                                      entry().item.label,
                                    )}
                                    class="flex-1 truncate text-[13px] text-sidebar-foreground"
                                  />
                                  <Icon name="pin" size={11} tone="muted" />
                                </BaseButton>
                              </View>
                            )}
                            extraItems={
                              <>
                                <MenuItem
                                  label={t("sidebar.moveToIconGrid")}
                                  icon="layout-grid"
                                  onSelect={() =>
                                    moveSidebarShortcut(
                                      "favorites",
                                      entry().item.path,
                                      "grid",
                                      quickGridItems().length,
                                    )
                                  }
                                />
                                <MenuItem
                                  label={t("commandBar.unpinFromFavorites")}
                                  icon="pin-off"
                                  onSelect={() => removeFavorite(entry().item.path)}
                                />
                              </>
                            }
                          />
                        </View>
                      );
                    }}
                  </Each>
                  <If when={draggingFolders() || extDropFavorites()}>
                    <View
                      testID="sidebar-favorites-drop-hint"
                      class={`mt-1 h-7 flex-row items-center justify-center gap-1 rounded-(--radius) border border-dashed px-2 ${
                        internalFavDropHovered() || extDropFavorites()
                          ? "border-primary bg-primary/10"
                          : "border-primary/45 bg-accent/20"
                      }`}
                    >
                      <Icon name="pin" size={11} tone="primary" />
                      <Text class="truncate text-xs text-primary">
                        {t("sidebar.dropForFavorites")}
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </View>
            <View
              testID="sidebar-tags"
              style={activeFavTab() === "tags" ? undefined : { display: "none" }}
              class="gap-0.5 pt-0.5"
            >
              <Each of={TAG_COLORS} key={(tag) => tag.id}>
                {(tag) => {
                  const viewPath = () => tagViewPath(tag().id);
                  const active = () => currentPath() === viewPath();
                  const count = () => tagCounts()[tag().id];
                  const tagDropId = `sidebar:tag:${tag().id}`;
                  const tagDrop = createFileDropTarget(tagDropId, () => ({
                    kind: "tag", destPath: tag().id, label: localizedTagLabel(tag().id),
                  }));
                  const tagHovered = () =>
                    tagDrop.hovered() || extDropTag() === tag().id;
                  return (
                    <View
                      testID={`sidebar-tag-${tag().id}`}
                      canDrop={tagDrop.canDrop}
                      onDragEnter={tagDrop.enter}
                      onDragLeave={tagDrop.leave}
                      onDrop={tagDrop.drop}
                      onFileDragEnter={() => extDropTag.set(tag().id)}
                      onFileDragLeave={() => {
                        if (extDropTag() === tag().id) extDropTag.set(null);
                      }}
                      onFileDrop={(e) => {
                        extDropTag.set(null);
                        tagDroppedUrisWithColor(e.uris, tag().id);
                      }}
                      onAuxClick={(e) => {
                        if (isMiddleAuxClick(e)) openNewTab(viewPath());
                      }}
                      class={`rounded-(--radius) ${
                        tagHovered() ? "border border-primary bg-primary/15" : ""
                      }`}
                    >
                      <BaseButton
                        selected={active()}
                        accessibilityLabel={t("sidebar.tagItem", {
                          label: localizedTagLabel(tag().id),
                        })}
                        onPress={() => navigate(viewPath())}
                        class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                          active()
                            ? "bg-accent"
                            : "hover:bg-sidebar-accent active:bg-accent"
                        } ${MOTION_CLASSES.hoverWash}`}
                      >
                        <View
                          style={{ backgroundColor: tag().hex }}
                          class="size-2.5 shrink-0 rounded-full"
                        />
                        <Text class="flex-1 truncate text-[13px] text-sidebar-foreground">
                          {localizedTagLabel(tag().id)}
                        </Text>
                        <If when={count() > 0}>
                          <Text class="text-xs text-muted-foreground tabular-nums">{count()}</Text>
                        </If>
                      </BaseButton>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>
      </View>
      <Separator class="my-0" />
    </View>
  );
}
