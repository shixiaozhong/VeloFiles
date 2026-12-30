import { folderProviders, folderFor } from "../../store/plugins/extensions/kernel";
import { containerShape, dropFeedback, focusRing, navigationStyle, rowFeedback, rowShape, rowState, segmentStyle, segmentTrack } from "../../ui/chrome";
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
  isDraggingFolders,
  moveSidebarShortcut,
  navigate,
  openNewTab,
  pinDroppedFolders,
  quickGridItems,
  removeFavorite,
  resolveShortcutNavigationPath,
  setKeyboardZone,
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
  Separator,
  Text,
  TruncatedText,
} from "../../ui";
import { FolderShortcutIcon } from "../FileEntryIcon";
import { isMiddleAuxClick } from "../explorerMouseInteractions";
import { SidebarFolderContextMenu } from "./SidebarFolderContextMenu";
import {
  normalizeSidebarPath,
  quickTone,
  SectionHeader,
} from "./sidebarShared";
import { createShortcutDrag } from "./sidebarShortcutDrag";
import { createFileDropTarget } from "../fileDrag";
import { createExternalFolderTarget, createFolderOnlyHover } from "../externalDrop";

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
  const favTab = signal<string>("favorites");
  const owner = () => folderProviders().find((f) => f.prefix === favTab());
  const { enter: enterFavorites, leave: leaveFavorites, hovered: extDropFavorites } = createFolderOnlyHover();
  const extDropTag = signal<TagColor | null>(null);

  const draggingFolders = () => !draggingShortcut() && isDraggingFolders();
  const internalFavDropHovered = () =>
    favoritesDrop.hovered() || favTabDrop.hovered();
  const hasTabs = () => fileTagsEnabled() || folderProviders().length > 0;
  const activeFavTab = (): string => {
    const cur = favTab();
    if (cur === "tags" && !fileTagsEnabled()) return "favorites";
    if (cur !== "tags" && cur !== "favorites" && !owner()) return "favorites";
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
    folderProviders().length > 0 ||
    draggingShortcut()?.zone === "grid" ||
    extDropFavorites() ||
    props.isExternalDragOver() ||
    draggingFolders();

  let previous = "";
  effect(() => {
    const prefix = folderFor(currentPath())?.prefix ?? "";
    if (prefix && prefix !== previous) {
      favTab.set(prefix);
      props.setFavoritesOpen(true);
    }
    previous = prefix;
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
        onFileDragEnter={(e) => {
          if (activeFavTab() === "favorites") enterFavorites(e);
        }}
        onFileDragLeave={leaveFavorites}
        onFileDrop={(e) => {
          leaveFavorites();
          if (activeFavTab() === "favorites") {
            void pinDroppedFolders(e.uris);
          }
        }}
        style={containerShape()}
        class={`gap-0.5 p-0.5 ${
          shortcutDropSlot()?.zone === "favorites" ||
          extDropFavorites() ||
          internalFavDropHovered()
            ? `border border-dashed ${dropFeedback()}`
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
              style={rowShape()}
              class={`size-5 items-center justify-center ${rowFeedback()}`}
            >
              <Icon
                name={props.favoritesOpen() ? "chevron-down" : "chevron-right"}
                size={12}
                tone="muted"
              />
            </BaseButton>
            <View style={segmentTrack()} class="flex-1 flex-row items-center gap-0.5 p-0.5">
              <View
                canDrop={favTabDrop.canDrop}
                onDragEnter={favTabDrop.enter}
                onDragLeave={favTabDrop.leave}
                onDrop={favTabDrop.drop}
                onFileDragEnter={(e) => {
                  favTab.set("favorites");
                  props.setFavoritesOpen(true);
                  enterFavorites(e);
                }}
                onFileDragLeave={leaveFavorites}
                class={folderProviders().length > 0 && fileTagsEnabled() ? "flex-1 min-w-14" : "flex-1"}
              >
                <BaseButton
                  testID="sidebar-favorites-tab-btn"
                  selected={activeFavTab() === "favorites"}
                  accessibilityLabel={t("sidebar.favoritesTab")}
                  onPress={() => {
                    favTab.set("favorites");
                    props.setFavoritesOpen(true);
                  }}
                  style={segmentStyle(!favTabDrop.hovered() && activeFavTab() === "favorites")}
                  focusVisibleStyle={focusRing()}
                  class={`min-h-6 w-full items-center justify-center px-0.5 py-0.5 ${
                    favTabDrop.hovered() ? dropFeedback() : activeFavTab() === "favorites" ? "" : rowFeedback()
                  }`}
                >
                  <Text
                    variant="control" class={`truncate ${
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
                    style={segmentStyle(!tagsTabDrop.hovered() && activeFavTab() === "tags")}
                    focusVisibleStyle={focusRing()}
                    class={`min-h-6 w-full flex-row items-center justify-center gap-1 px-0.5 py-0.5 ${
                      tagsTabDrop.hovered() ? dropFeedback() : activeFavTab() === "tags" ? "" : rowFeedback()
                    }`}
                  >
                    <Text
                      variant="control" class={`truncate ${
                        activeFavTab() === "tags"
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      {t("common.tags")}
                    </Text>
                    <If when={totalTaggedCount() > 0}>
                      <Text variant="caption" class="text-muted-foreground tabular-nums">
                        {totalTaggedCount()}
                      </Text>
                    </If>
                  </BaseButton>
                </View>
              </If>
              <Each of={folderProviders()} key={(f) => f.prefix}>
                {(folder) => (
                <View class="flex-1">
                  <BaseButton
                    testID={"sidebar-" + folder().prefix.split(":")[0] + "-tab-btn"}
                    selected={activeFavTab() === folder().prefix}
                    accessibilityLabel={folder().title()}
                    onPress={() => {
                      favTab.set(folder().prefix);
                      props.setFavoritesOpen(true);
                    }}
                    style={segmentStyle(activeFavTab() === folder().prefix)}
                    focusVisibleStyle={focusRing()}
                    class={`min-h-6 w-full flex-row items-center justify-center gap-1 px-0.5 py-0.5 ${
                      activeFavTab() === folder().prefix ? "" : rowFeedback()
                    }`}
                  >
                    <Text
                      variant="control" class={`truncate ${
                        activeFavTab() === folder().prefix
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      {folder().label()}
                    </Text>
                  </BaseButton>
                </View>
                )}
              </Each>
            </View>
            <If when={owner()}>
              {(folder) => (
                <IconButton
                  testID={"sidebar-" + folder().prefix.split(":")[0] + "-add-btn"}
                  icon="plus" size="xs" class="size-6 shrink-0"
                  tooltip={folder().addLabel()} accessibilityLabel={folder().addLabel()}
                  onPress={() => folder().add()}
                />
              )}
            </If>
          </View>
        </If>
        {/* Keep the source and color targets mounted when a hover switches tabs. */}
        <View style={props.favoritesOpen() ? undefined : { display: "none" }}>
          <Scroll class="max-h-[240px]">
            <Each of={owner() ? [owner()!] : []} key={(folder) => folder}>
              {(folder) => folder().sidebar()}
            </Each>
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
                        <Text variant="detail" class="text-muted-foreground">
                          {t("sidebar.noPinnedFolders")}
                        </Text>
                      </View>
                    }
                  >
                    <View
                      testID="sidebar-favorites-drop-hint"
                      style={containerShape()}
                      class={`h-9 items-center justify-center border border-dashed mt-0.5 ${
                        internalFavDropHovered() || extDropFavorites()
                          ? dropFeedback()
                          : dropFeedback(false)
                      }`}
                    >
                      <Text variant="detail" class="text-muted-foreground">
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
                      const external = createExternalFolderTarget(() => entry().item.path);
                      const targeted = () => drop.hovered() || external.hovered();
                      return (
                        <View
                          style={keepFavoriteSource() ? { height: 0 } : containerShape()}
                          dragValue={value()}
                          canDrop={drop.canDrop}
                          onDragEnter={drop.enter}
                          onDragLeave={drop.leave}
                          onDrop={drop.drop}
                          onFileDragEnter={external.enter}
                          onFileDragOver={external.over}
                          onFileDragLeave={external.leave}
                          onFileDrop={external.drop}
                          onAuxClick={(e) => {
                            if (isMiddleAuxClick(e)) {
                              openNewTab(resolveShortcutNavigationPath(entry().item));
                            }
                          }}
                          class={`${
                            dragging() ? "opacity-40" : ""
                          } ${targeted() ? `border ${dropFeedback()}` : ""}`}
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
                                  style={navigationStyle()}
                                  focusVisibleStyle={focusRing()}
                                  class={`h-7 flex-row items-center gap-2 border px-2 ${rowState(active(), props.isShortcutCursor("sidebar-favorites", entry().item.path))}`}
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
                                    class="flex-1 truncate text-sidebar-foreground"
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
                      style={containerShape()}
                      class={`mt-1 h-7 flex-row items-center justify-center gap-1 border border-dashed px-2 ${
                        internalFavDropHovered() || extDropFavorites()
                          ? dropFeedback()
                          : dropFeedback(false)
                      }`}
                    >
                      <Icon name="pin" size={11} tone="primary" />
                      <Text variant="control" class="truncate text-primary">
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
                      style={containerShape()}
                      class={tagHovered() ? `border ${dropFeedback()}` : ""}
                    >
                      <BaseButton
                        selected={active()}
                        accessibilityLabel={t("sidebar.tagItem", {
                          label: localizedTagLabel(tag().id),
                        })}
                        onPress={() => navigate(viewPath())}
                        style={navigationStyle()}
                        focusVisibleStyle={focusRing()}
                        class={`h-7 flex-row items-center gap-2 px-2 ${rowFeedback(active())}`}
                      >
                        <View
                          style={{ backgroundColor: tag().hex }}
                          class="size-2.5 shrink-0 rounded-full"
                        />
                        <Text class="flex-1 truncate text-sidebar-foreground">
                          {localizedTagLabel(tag().id)}
                        </Text>
                        <If when={count() > 0}>
                          <Text variant="detail" class="text-muted-foreground tabular-nums">{count()}</Text>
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
