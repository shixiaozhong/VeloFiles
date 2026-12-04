import { Scroll, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { folderTitleFromPath, formatBytes, quickAccessIcon } from "../format";
import {
  customFavorites,
  diskTreeEnabled,
  drives,
  navigate,
  openDiskTree,
  openNewTab,
  quickGridItems,
  recentPaths,
  removeFavorite,
  setActivePane,
  type PaneId,
} from "../store";
import {
  ContextMenu,
  Icon,
  type IconTone,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  ProgressBar,
} from "../ui";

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

  return (
    <Scroll
      class="flex-1 bg-card"
      contentClass="p-6 gap-6"
    >
      <Text role="header" class="text-xl font-semibold text-foreground">
        Home
      </Text>

      {/* Favorites cards row (Arke Home style) */}
      <View class="gap-2.5">
        <Text class="text-sm font-semibold text-foreground">Favorites</Text>
        <View class="flex-row flex-wrap gap-2.5">
          <Each of={favorites()} key={(item) => item.path}>
            {(item) => (
              <BaseButton
                accessibilityLabel={`Open ${item().label}`}
                onPress={() => {
                  setActivePane(props.pane);
                  navigate(item().path, props.pane);
                }}
                class={`w-28 items-center justify-center gap-2 rounded-lg border border-border bg-background/70 px-3 py-4 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
              >
                <Icon
                  name={quickAccessIcon(item().id ?? "folder")}
                  size={24}
                  tone={favoriteTone(item().id ?? "folder")}
                />
                <Text class="truncate text-xs font-medium text-foreground">
                  {item().label}
                </Text>
              </BaseButton>
            )}
          </Each>

          <Each of={customFavorites()} key={(fav) => fav.path}>
            {(fav) => (
              <ContextMenu
                trigger={
                  <BaseButton
                    accessibilityLabel={`Open favorite ${fav().label}`}
                    onPress={() => {
                      setActivePane(props.pane);
                      navigate(fav().path, props.pane);
                    }}
                    class={`w-28 items-center justify-center gap-2 rounded-lg border border-border bg-background/70 px-3 py-4 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
                  >
                    <Icon name="folder" size={24} tone="folder" />
                    <Text class="truncate text-xs font-medium text-foreground">
                      {fav().label}
                    </Text>
                  </BaseButton>
                }
              >
                <MenuItem
                  label="Open"
                  icon="folder"
                  onSelect={() => {
                    setActivePane(props.pane);
                    navigate(fav().path, props.pane);
                  }}
                />
                <MenuItem
                  label="Open in new tab"
                  icon="plus"
                  onSelect={() => openNewTab(fav().path)}
                />
                <MenuSeparator />
                <MenuItem
                  label="Unpin from Favorites"
                  icon="pin-off"
                  onSelect={() => removeFavorite(fav().path)}
                />
              </ContextMenu>
            )}
          </Each>
        </View>
      </View>

      {/* Drives cards grid */}
      <View class="gap-2.5">
        <Text class="text-sm font-semibold text-foreground">Drives</Text>
        <View class="flex-row flex-wrap gap-2.5">
          <Each of={drives()} key={(d) => d.path}>
            {(drive) => {
              const usedRatio = () => {
                const total = drive().totalBytes;
                const free = drive().freeBytes;
                if (!total || total <= 0) return 0;
                return Math.max(0, Math.min(1, (total - free) / total));
              };
              return (
                <ContextMenu
                  trigger={
                    <BaseButton
                      accessibilityLabel={`Open ${drive().label}`}
                      onPress={() => {
                        setActivePane(props.pane);
                        navigate(drive().path, props.pane);
                      }}
                      class={`w-64 flex-row items-center gap-3 rounded-lg border border-border bg-background/70 px-3.5 py-3 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
                    >
                      <Icon name="hard-drive" size={22} tone="primary" />
                      <View class="flex-1 min-w-0 gap-1.5">
                        <Text class="truncate text-sm font-medium text-foreground">
                          {drive().label}
                        </Text>
                        <If when={drive().totalBytes > 0}>
                          <ProgressBar value={usedRatio()} />
                          <Text class="text-xs text-muted-foreground tabular-nums">
                            {formatBytes(drive().freeBytes)} free of {formatBytes(drive().totalBytes)}
                          </Text>
                        </If>
                      </View>
                    </BaseButton>
                  }
                >
                  <MenuItem
                    label="Open"
                    icon="folder"
                    onSelect={() => {
                      setActivePane(props.pane);
                      navigate(drive().path, props.pane);
                    }}
                  />
                  <MenuItem
                    label="Open in new tab"
                    icon="plus"
                    onSelect={() => openNewTab(drive().path)}
                  />
                  <If when={diskTreeEnabled()}>
                    <MenuSeparator />
                    <MenuItem
                      label="Analyze space (DiskTree)"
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
        <Text class="text-sm font-semibold text-foreground">Recent locations</Text>
        <If
          when={recentPaths().length > 0}
          else={
            <Text class="text-xs text-muted-foreground">No recent folders yet.</Text>
          }
        >
          <View class="gap-1">
            <Each of={recentPaths()} key={(p) => p}>
              {(path) => (
                <BaseButton
                  accessibilityLabel={`Open recent folder ${folderTitleFromPath(path())}`}
                  onPress={() => {
                    setActivePane(props.pane);
                    navigate(path(), props.pane);
                  }}
                  class={`h-8 flex-row items-center gap-2.5 rounded-(--radius) px-2.5 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon name="folder" size={15} tone="folder" />
                  <Text class="text-sm font-medium text-foreground">
                    {folderTitleFromPath(path())}
                  </Text>
                  <Text class="flex-1 truncate text-xs text-muted-foreground">
                    {path()}
                  </Text>
                </BaseButton>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
