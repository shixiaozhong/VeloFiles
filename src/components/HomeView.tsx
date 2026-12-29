import { PluginViews } from "./ExtensionSlots";
import { compactPress, focusRing, panelStyle, rowFeedback, rowShape } from "../ui/chrome";
import { feedback } from "shadcn-nsh/theme";
import { cleanup, lifecycle, Scroll, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { folderTitleFromPath, formatBytes, quickAccessIcon } from "../format";
import { localizedDriveLabel, localizedQuickAccessLabel, t } from "../i18n";
import {
  customFavorites,
  diskTreeEnabled,
  drives,
  navigate,
  openDiskTree,
  openNewTab,
  quickGridItems,
  recentPaths,
  refreshGlobalDrives,
  removeFavorite,
  resolveShortcutNavigationPath,
  setActivePane,
  smoothScrolling,
  type PaneId,
} from "../store";
import {
  ContextMenu,
  Icon,
  type IconTone,
  MenuItem,
  MenuSeparator,
  ProgressBar,
  Text,
} from "../ui";
import { FolderShortcutIcon } from "./FileEntryIcon";
import { isMiddleAuxClick } from "./explorerMouseInteractions";

function favoriteTone(id: string): IconTone {
  switch (id) {
    case "desktop":
      return "primary";
    case "downloads":
      return "success";
    case "documents":
      return "code";
    case "pictures":
      return "archive";
    case "music":
      return "media";
    case "videos":
      return "destructive";
    default:
      return "folder";
  }
}

export function HomeView(props: { pane: PaneId }) {
  const favorites = () => quickGridItems();

  // Keep drive capacity cards fresh when opening Home and while Home stays visible.
  void refreshGlobalDrives(1500);
  const driveRefreshTimer = setInterval(() => {
    if (lifecycle() === "active") {
      void refreshGlobalDrives(5000);
    }
  }, 10000);
  cleanup(() => clearInterval(driveRefreshTimer));

  return (
    <Scroll
      smoothWheel={smoothScrolling()}
      class="flex-1 bg-transparent"
      contentClass="p-6 gap-6"
    >
      <Text role="header" variant="page" class="text-foreground">
        {t("common.home")}
      </Text>

      <PluginViews slot="home.sections" />
      {/* Favorites cards row (Arke Home style) */}
      <View class="gap-2.5">
        <Text variant="section" class="text-foreground">{t("common.favorites")}</Text>
        <View class="flex-row flex-wrap gap-2.5">
          <Each of={favorites()} key={(item) => item.path}>
            {(item) => {
              const itemLabel = () => localizedQuickAccessLabel(item().id, item().label);
              return (
                <View
                  onAuxClick={(e) => {
                    if (isMiddleAuxClick(e)) {
                      openNewTab(resolveShortcutNavigationPath(item()));
                    }
                  }}
                >
                  <BaseButton
                    accessibilityLabel={t("home.openItem", { label: itemLabel() })}
                    onPress={() => {
                      setActivePane(props.pane);
                      navigate(resolveShortcutNavigationPath(item()), props.pane);
                    }}
                    style={{ ...panelStyle("card"), ...compactPress().transition }}
                    hoverStyle={feedback.hoverStyle()}
                    activeStyle={compactPress().activeStyle}
                    focusVisibleStyle={focusRing()}
                    class="w-28 items-center justify-center gap-2 border bg-background/70 px-3 py-4"
                  >
                    <FolderShortcutIcon
                      path={item().path}
                      size={24}
                      systemSize={32}
                      fallbackIcon={quickAccessIcon(item().id ?? "folder")}
                      fallbackTone={favoriteTone(item().id ?? "folder")}
                    />
                    <Text class="truncate font-medium text-foreground">
                      {itemLabel()}
                    </Text>
                  </BaseButton>
                </View>
              );
            }}
          </Each>

          <Each of={customFavorites()} key={(fav) => fav.path}>
            {(fav) => {
              const favLabel = () => localizedQuickAccessLabel(fav().id, fav().label);
              return (
                <ContextMenu
                  trigger={
                    <View
                      onAuxClick={(e) => {
                        if (isMiddleAuxClick(e)) {
                          openNewTab(resolveShortcutNavigationPath(fav()));
                        }
                      }}
                    >
                      <BaseButton
                        accessibilityLabel={t("home.openFavorite", { label: favLabel() })}
                        onPress={() => {
                          setActivePane(props.pane);
                          navigate(resolveShortcutNavigationPath(fav()), props.pane);
                        }}
                        style={{ ...panelStyle("card"), ...compactPress().transition }}
                        hoverStyle={feedback.hoverStyle()}
                        activeStyle={compactPress().activeStyle}
                        focusVisibleStyle={focusRing()}
                        class="w-28 items-center justify-center gap-2 border bg-background/70 px-3 py-4"
                      >
                        <FolderShortcutIcon
                          path={fav().path}
                          size={24}
                          systemSize={32}
                          fallbackIcon={quickAccessIcon(fav().id ?? "folder")}
                          fallbackTone={favoriteTone(fav().id ?? "folder")}
                        />
                        <Text class="truncate font-medium text-foreground">
                          {favLabel()}
                        </Text>
                      </BaseButton>
                    </View>
                  }
                >
                  <MenuItem
                    label={t("common.open")}
                    icon="folder"
                    onSelect={() => {
                      setActivePane(props.pane);
                      navigate(resolveShortcutNavigationPath(fav()), props.pane);
                    }}
                  />
                  <MenuItem
                    label={t("common.openInNewTab")}
                    icon="plus"
                    onSelect={() => openNewTab(resolveShortcutNavigationPath(fav()))}
                  />
                  <MenuSeparator />
                  <MenuItem
                    label={t("commandBar.unpinFromFavorites")}
                    icon="pin-off"
                    onSelect={() => removeFavorite(fav().path)}
                  />
                </ContextMenu>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Drives cards grid */}
      <View class="gap-2.5">
        <Text variant="section" class="text-foreground">{t("common.drives")}</Text>
        <View class="flex-row flex-wrap gap-2.5">
          <Each of={drives()} key={(d) => d.path}>
            {(drive) => {
              const driveLabel = () => localizedDriveLabel(drive().label);
              const usedRatio = () => {
                const total = drive().totalBytes;
                const free = drive().freeBytes;
                if (!total || total <= 0) return 0;
                return Math.max(0, Math.min(1, (total - free) / total));
              };
              const isLowSpace = () => usedRatio() >= 0.9;
              return (
                <ContextMenu
                  trigger={
                    <View
                      onAuxClick={(e) => {
                        if (isMiddleAuxClick(e)) {
                          openNewTab(drive().path);
                        }
                      }}
                    >
                      <BaseButton
                        accessibilityLabel={t("home.openItem", { label: driveLabel() })}
                        onPress={() => {
                          setActivePane(props.pane);
                          navigate(drive().path, props.pane);
                        }}
                        style={{ ...panelStyle("card"), ...compactPress().transition }}
                        hoverStyle={feedback.hoverStyle()}
                        activeStyle={compactPress().activeStyle}
                        focusVisibleStyle={focusRing()}
                        class="w-64 flex-row items-center gap-3 border bg-background/70 px-3.5 py-3"
                      >
                        <Icon name="hard-drive" size={22} tone="primary" />
                        <View class="flex-1 min-w-0 gap-1.5">
                          <Text class="truncate font-medium text-foreground">
                            {driveLabel()}
                          </Text>
                          <If when={drive().totalBytes > 0}>
                            <ProgressBar
                              value={usedRatio()}
                              tone={isLowSpace() ? "destructive" : "primary"}
                            />
                            <Text variant="detail" class="text-muted-foreground tabular-nums">
                              {t("home.freeOf", {
                                free: formatBytes(drive().freeBytes),
                                total: formatBytes(drive().totalBytes),
                              })}
                            </Text>
                          </If>
                        </View>
                      </BaseButton>
                    </View>
                  }
                >
                  <MenuItem
                    label={t("common.open")}
                    icon="folder"
                    onSelect={() => {
                      setActivePane(props.pane);
                      navigate(drive().path, props.pane);
                    }}
                  />
                  <MenuItem
                    label={t("common.openInNewTab")}
                    icon="plus"
                    onSelect={() => openNewTab(drive().path)}
                  />
                  <If when={diskTreeEnabled()}>
                    <MenuSeparator />
                    <MenuItem
                      label={t("commandBar.analyzeSpaceTooltip")}
                      icon="chart-pie"
                      onSelect={() => openDiskTree(drive().path)}
                    />
                  </If>
                </ContextMenu>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Recent locations */}
      <View class="gap-2.5">
        <Text variant="section" class="text-foreground">{t("home.recentLocations")}</Text>
        <If
          when={recentPaths().length > 0}
          else={
            <Text variant="detail" class="text-muted-foreground">{t("home.noRecentFolders")}</Text>
          }
        >
          <View class="gap-1">
            <Each of={recentPaths()} key={(p) => p}>
              {(path) => (
                <View
                  onAuxClick={(e) => {
                    if (isMiddleAuxClick(e)) {
                      openNewTab(path());
                    }
                  }}
                >
                  <BaseButton
                    accessibilityLabel={t("home.openRecentFolder", {
                      label: folderTitleFromPath(path()),
                    })}
                    onPress={() => {
                      setActivePane(props.pane);
                      navigate(path(), props.pane);
                    }}
                    style={{ ...rowShape(), ...compactPress().transition }}
                    activeStyle={compactPress().activeStyle}
                    focusVisibleStyle={focusRing()}
                    class={`h-8 flex-row items-center gap-2.5 px-2.5 ${rowFeedback()}`}
                  >
                    <Icon name="folder" size={15} tone="folder" />
                    <Text class="font-medium text-foreground">
                      {folderTitleFromPath(path())}
                    </Text>
                    <Text variant="detail" class="flex-1 truncate text-muted-foreground">
                      {path()}
                    </Text>
                  </BaseButton>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
