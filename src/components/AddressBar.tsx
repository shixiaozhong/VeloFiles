import type { InputRef } from "nsh";
import { effect, signal, Text, View } from "nsh";
import { Button as BaseButton, Toolbar } from "nsh/base";
import {
  canGoBack,
  canGoForward,
  canGoUp,
  currentPath,
  detailsOpen,
  diskTreeTargetFromPath,
  dualPaneEnabled,
  editingPath,
  goBack,
  goForward,
  goUp,
  HOME_VIEW_PATH,
  isHomeView,
  isSettingsView,
  isTagView,
  isVirtualView,
  navigate,
  openLauncher,
  pathSegments,
  quickSearchEnabled,
  refresh,
  searchQuery,
  setEditingPath,
  setSearchQuery,
  tagColorFromPath,
  tagDef,
  toggleDetailsPane,
  toggleDualPane,
} from "../store";
import { Icon, IconButton, Input, MOTION_CLASSES } from "../ui";

/** Row 2: Back/Forward/Up/Refresh + Full-width Pill Breadcrumb/Search Bar + Pane Toggles. */
export function AddressBar(props: {
  onPathInputRef?: (ref: InputRef) => void;
  onSearchInputRef?: (ref: InputRef) => void;
}) {
  const pathDraft = signal(currentPath());
  let pathInput: InputRef | undefined;

  effect(() => {
    const p = currentPath();
    if (!editingPath()) {
      pathDraft.set(isVirtualView(p) ? "" : p);
    }
  });

  const startPathEdit = () => {
    pathDraft.set(isVirtualView(currentPath()) ? "" : currentPath());
    setEditingPath(true);
    setTimeout(() => pathInput?.focus(), 0);
  };

  const commitPathEdit = () => {
    const next = pathDraft().trim();
    setEditingPath(false);
    if (next && next !== currentPath()) {
      navigate(next);
    }
  };

  return (
    <View class="h-11 flex-row items-center gap-2 border-b border-border bg-card px-2.5">
      <Toolbar accessibilityLabel="Navigation" class="flex-row items-center gap-0.5">
        <IconButton
          icon="arrow-left"
          accessibilityLabel="Back"
          shortcut="Alt+Left"
          disabled={!canGoBack()}
          onPress={goBack}
        />
        <IconButton
          icon="arrow-right"
          accessibilityLabel="Forward"
          shortcut="Alt+Right"
          disabled={!canGoForward()}
          onPress={goForward}
        />
        <IconButton
          icon="arrow-up"
          accessibilityLabel="Up to parent folder"
          shortcut="Alt+Up"
          disabled={!canGoUp()}
          onPress={goUp}
        />
        <IconButton
          icon="refresh-cw"
          accessibilityLabel="Refresh"
          shortcut="F5"
          onPress={refresh}
        />
      </Toolbar>

      {/* Full-width Pill Omnibar: Home + Breadcrumb Path | Inline Filter/Search */}
      <View class="flex-1 min-w-0 h-8 flex-row items-center rounded-full border border-input bg-background px-2.5 gap-1.5">
        <IconButton
          icon="home"
          size="xs"
          iconTone={isHomeView(currentPath()) ? "primary" : "muted"}
          accessibilityLabel="Go to Home"
          tooltip="Home"
          onPress={() => navigate(HOME_VIEW_PATH)}
          class="size-6 rounded-full"
        />

        <View class="flex-1 min-w-0">
          <If
            when={editingPath()}
            else={
              <View class="h-7 flex-row items-center overflow-hidden">
                <If
                  when={isVirtualView(currentPath()) || isTagView(currentPath())}
                  else={
                    <View class="flex-row items-center gap-0.5 overflow-hidden">
                      <Each of={pathSegments()} key={(seg) => seg.path}>
                        {(seg) => (
                          <View class="flex-row items-center">
                            <View class="px-0.5">
                              <Icon name="chevron-right" size={12} tone="muted" />
                            </View>
                            <BaseButton
                              accessibilityLabel={`Navigate to ${seg().label}`}
                              onPress={() => navigate(seg().path)}
                              class={`h-6 items-center justify-center rounded-full px-2 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                            >
                              <Text class="truncate text-xs font-medium text-foreground">
                                {seg().label}
                              </Text>
                            </BaseButton>
                          </View>
                        )}
                      </Each>
                    </View>
                  }
                >
                  <If
                    when={tagColorFromPath(currentPath())}
                    else={
                      <If
                        when={diskTreeTargetFromPath(currentPath())}
                        else={
                          <Text class="px-1 text-xs font-medium text-muted-foreground">
                            {isSettingsView(currentPath()) ? "Settings" : "Home"}
                          </Text>
                        }
                      >
                        {(dtRoot) => (
                          <View class="flex-row items-center gap-1.5 px-1.5 min-w-0">
                            <Icon name="chart-pie" size={12} tone="primary" />
                            <Text class="truncate text-xs font-medium text-foreground">
                              DiskTree · {dtRoot()}
                            </Text>
                          </View>
                        )}
                      </If>
                    }
                  >
                    {(color) => (
                      <View class="flex-row items-center gap-1.5 px-1.5">
                        <View
                          style={{ backgroundColor: tagDef(color()).hex }}
                          class="size-2.5 rounded-full"
                        />
                        <Text class="text-xs font-medium text-foreground">
                          {tagDef(color()).label} Tag
                        </Text>
                      </View>
                    )}
                  </If>
                </If>
                <BaseButton
                  accessibilityLabel="Edit path"
                  onPress={startPathEdit}
                  class="flex-1 h-full min-w-8"
                />
              </View>
            }
          >
            <Input
              ref={(r) => {
                pathInput = r;
                props.onPathInputRef?.(r);
              }}
              value={pathDraft()}
              onChange={pathDraft.set}
              onSubmit={commitPathEdit}
              onBlur={() => setEditingPath(false)}
              placeholder="Enter folder path…"
              accessibilityLabel="Folder path"
              returnKeyType="done"
              testID="path-input"
              class="h-6 border-0 bg-transparent px-1 text-xs"
            />
          </If>
        </View>

        <If when={!isVirtualView(currentPath())}>
          <View class="h-4 w-px bg-border" />
          <View class="w-44 flex-row items-center gap-1.5 ps-1">
            <Icon name="search" size={13} tone="muted" />
            <Input
              ref={(r) => props.onSearchInputRef?.(r)}
              value={searchQuery()}
              onChange={setSearchQuery}
              placeholder="Filter folder"
              accessibilityLabel="Filter current folder"
              returnKeyType="search"
              testID="search-input"
              class="h-6 flex-1 border-0 bg-transparent px-0 text-xs"
            />
            <If when={searchQuery().length > 0}>
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel="Clear filter"
                onPress={() => setSearchQuery("")}
                class="size-4 rounded-full"
              />
            </If>
          </View>
        </If>
      </View>

      <View class="flex-row items-center gap-0.5">
        <If when={quickSearchEnabled()}>
          <IconButton
            icon="zap"
            iconTone="primary"
            accessibilityLabel="Quick Launcher"
            tooltip="Quick Launcher & Search"
            shortcut="Ctrl+K"
            onPress={() => openLauncher("all")}
          />
        </If>
        <IconButton
          icon="columns-2"
          accessibilityLabel="Dual pane"
          tooltip={dualPaneEnabled() ? "Close dual pane" : "Dual pane"}
          shortcut="Alt+Shift+P"
          selected={dualPaneEnabled()}
          onPress={toggleDualPane}
        />
        <IconButton
          icon="panel-right"
          accessibilityLabel={detailsOpen() ? "Hide details pane" : "Show details pane"}
          selected={detailsOpen()}
          onPress={toggleDetailsPane}
        />
      </View>
    </View>
  );
}
