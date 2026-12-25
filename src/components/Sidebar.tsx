// Navigation sidebar composing Quick Access, Favorites/Tags, Cloud Drives, This PC tree, WSL, Trash, and Settings footer.
import { computed, linkedSignal, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { t } from "../i18n";
import {
  activeDialog,
  currentPath,
  draggingShortcut,
  HOME_VIEW_PATH,
  isHomeView,
  isTrashView,
  keyboardZone,
  launcherOpen,
  navigate,
  openNewTab,
  openTrash,
  propertiesEntry,
  quickLookEntry,
  settingsOpen,
  smoothScrolling,
  chromeTranslucent,
  smartCollectionDialog,
  TRASH_VIEW_PATH,
} from "../store";
import { ContextMenu, Icon, MenuItem, MOTION_CLASSES, Separator, Text } from "../ui";
import { SidebarCloudSection } from "./sidebar/SidebarCloudSection";
import { SidebarFavoritesSection } from "./sidebar/SidebarFavoritesSection";
import { SidebarFooter } from "./sidebar/SidebarFooter";
import { SidebarQuickGrid } from "./sidebar/SidebarQuickGrid";
import {
  normalizeSidebarPath,
  SidebarShortcutsKeymap,
} from "./sidebar/sidebarShared";
import { SidebarTreeSection } from "./sidebar/SidebarTreeSection";
import { SidebarWslSection } from "./sidebar/SidebarWslSection";
import { isMiddleAuxClick } from "./explorerMouseInteractions";

export function Sidebar() {
  // Reopen the destination on shortcut drags without expanding it for normal files.
  const movingShortcut = computed(() => !!draggingShortcut());
  const favoritesOpen = linkedSignal(() => {
    movingShortcut();
    return true;
  });
  const focusedShortcutPath = signal<string | null>(null);
  const extDragOverSidebar = signal(false);

  const sidebarOverlaysIdle = () =>
    !activeDialog() &&
    !smartCollectionDialog() &&
    !settingsOpen() &&
    !quickLookEntry() &&
    !propertiesEntry() &&
    !launcherOpen();

  const sidebarShortcutKeysActive = () =>
    sidebarOverlaysIdle() &&
    (keyboardZone() === "sidebar-favorites" || keyboardZone() === "sidebar-grid");

  const isShortcutCursor = (zone: "sidebar-favorites" | "sidebar-grid", path: string) =>
    keyboardZone() === zone &&
    focusedShortcutPath() !== null &&
    normalizeSidebarPath(focusedShortcutPath()!) === normalizeSidebarPath(path);

  return (
    <View
      onFileDragEnter={() => extDragOverSidebar.set(true)}
      onFileDragLeave={() => extDragOverSidebar.set(false)}
      onFileDrop={() => extDragOverSidebar.set(false)}
      class={chromeTranslucent() ? "flex-1 bg-transparent" : "flex-1 bg-sidebar"}
    >
      <If when={sidebarShortcutKeysActive()}>
        <SidebarShortcutsKeymap
          focusedPath={() => focusedShortcutPath()}
          setFocusedPath={(p) => focusedShortcutPath.set(p)}
        />
      </If>

      <Scroll smoothWheel={smoothScrolling()} class="flex-1" contentClass="p-2 gap-2.5">
        {/* Arke-style Home pill button */}
        <View
          onAuxClick={(e) => {
            if (isMiddleAuxClick(e)) openNewTab(HOME_VIEW_PATH);
          }}
        >
          <BaseButton
            selected={isHomeView(currentPath())}
            accessibilityLabel={t("common.home")}
            onPress={() => navigate(HOME_VIEW_PATH)}
            class={`h-8 flex-row items-center gap-2.5 rounded-lg px-3 hover:bg-sidebar-accent active:bg-accent selected:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
          >
            <Icon
              name="home"
              size={15}
              tone={isHomeView(currentPath()) ? "primary" : "folder"}
            />
            <Text
              class={`text-[13px] ${
                isHomeView(currentPath())
                  ? "font-semibold text-foreground"
                  : "text-sidebar-foreground"
              }`}
            >
              {t("common.home")}
            </Text>
          </BaseButton>
        </View>

        {/* Draggable Quick Access Icon Grid (3 per row, interoperable with Favorites below) */}
        <SidebarQuickGrid
          isShortcutCursor={isShortcutCursor}
          onFocusShortcut={(p) => focusedShortcutPath.set(p)}
        />

        <Separator class="my-0" />

        {/* Draggable Favorites / Tags / Smart Collections Tabbed Section */}
        <SidebarFavoritesSection
          favoritesOpen={() => favoritesOpen()}
          setFavoritesOpen={(open) => favoritesOpen.set(open)}
          toggleFavoritesOpen={() => favoritesOpen.update((v) => !v)}
          isExternalDragOver={() => extDragOverSidebar()}
          isShortcutCursor={isShortcutCursor}
          onFocusShortcut={(p) => focusedShortcutPath.set(p)}
        />

        {/* Cloud Drives (OneDrive, iCloud, Dropbox, Google Drive, Nutstore, etc.) */}
        <SidebarCloudSection />

        {/* This PC, Linux (WSL), and Recycle Bin (matching Windows 11 File Explorer) */}
        <View class="gap-0.5">
          <SidebarTreeSection overlaysIdle={sidebarOverlaysIdle} />
          <SidebarWslSection />

          {/* Recycle Bin inside scrollable navigation below system roots */}
          <View
            onAuxClick={(e) => {
              if (isMiddleAuxClick(e)) openNewTab(TRASH_VIEW_PATH);
            }}
            class="pt-1"
          >
            <ContextMenu
              trigger={
                <BaseButton
                  selected={isTrashView(currentPath())}
                  accessibilityLabel={t("common.recycleBin")}
                  onPress={openTrash}
                  class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                    isTrashView(currentPath())
                      ? "bg-accent"
                      : "hover:bg-sidebar-accent active:bg-accent"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon
                    name="trash-2"
                    size={14}
                    tone={isTrashView(currentPath()) ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-[13px] ${
                      isTrashView(currentPath())
                        ? "font-semibold text-foreground"
                        : "text-sidebar-foreground"
                    }`}
                  >
                    {t("common.recycleBin")}
                  </Text>
                </BaseButton>
              }
            >
              <MenuItem label={t("common.open")} icon="trash-2" onSelect={openTrash} />
              <MenuItem
                label={t("common.openInNewTab")}
                icon="plus"
                onSelect={() => openNewTab(TRASH_VIEW_PATH)}
              />
            </ContextMenu>
          </View>
        </View>
      </Scroll>


      {/* Bottom Settings Footer aligned with StatusBar (h-8) and quiet update pill */}
      <SidebarFooter />
    </View>
  );
}
