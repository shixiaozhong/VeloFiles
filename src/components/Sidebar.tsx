import { PluginViews } from "./ExtensionSlots";
import { activeModal } from "../store/plugins/extensions/kernel";
import { ExtensionButtons } from "./ExtensionSlots";
import { compactPress, focusRing, navigationStyle, rowFeedback } from "../ui/chrome";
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
  TRASH_VIEW_PATH,
} from "../store";
import { ContextMenu, Icon, MenuItem, Separator, Text } from "../ui";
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
import { createFolderOnlyHover } from "./externalDrop";

export function Sidebar() {
  // Reopen the destination on shortcut drags without expanding it for normal files.
  const movingShortcut = computed(() => !!draggingShortcut());
  const favoritesOpen = linkedSignal(() => {
    movingShortcut();
    return true;
  });
  const focusedShortcutPath = signal<string | null>(null);
  const extDragOverSidebar = createFolderOnlyHover();

  const sidebarOverlaysIdle = () =>
    !activeDialog() &&
    !activeModal() &&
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
      onFileDragEnter={extDragOverSidebar.enter}
      onFileDragLeave={extDragOverSidebar.leave}
      onFileDrop={extDragOverSidebar.leave}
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
            style={navigationStyle()}
            activeStyle={compactPress().activeStyle}
            focusVisibleStyle={focusRing()}
            class={`h-8 flex-row items-center gap-2.5 px-3 ${rowFeedback(isHomeView(currentPath()))}`}
          >
            <Icon
              name="home"
              size={15}
              tone={isHomeView(currentPath()) ? "primary" : "folder"}
            />
            <Text
              class={`${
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
        <ExtensionButtons slot="sidebar" />
        <PluginViews slot="sidebar.sections" />
        <SidebarFavoritesSection
          favoritesOpen={() => favoritesOpen()}
          setFavoritesOpen={(open) => favoritesOpen.set(open)}
          toggleFavoritesOpen={() => favoritesOpen.update((v) => !v)}
          isExternalDragOver={extDragOverSidebar.hovered}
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
                  style={navigationStyle()}
                  activeStyle={compactPress().activeStyle}
                  focusVisibleStyle={focusRing()}
                  class={`h-7 flex-row items-center gap-2 px-2 ${rowFeedback(isTrashView(currentPath()))}`}
                >
                  <Icon
                    name="trash-2"
                    size={14}
                    tone={isTrashView(currentPath()) ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate ${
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
      <PluginViews slot="sidebar.footer" />


      <SidebarFooter />
    </View>
  );
}
