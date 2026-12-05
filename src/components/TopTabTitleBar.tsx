import { cleanup, Text, View } from "nsh";
import { Button as BaseButton, TitleBar } from "nsh/base";
import {
  activeTabId,
  canReopenClosedTab,
  closeTab,
  duplicateTab,
  HOME_VIEW_PATH,
  isArchiveView,
  isDiskTreeView,
  isDropTargetHovered,
  isHomeView,
  isNonDirectoryPath,
  isSettingsView,
  isTrashView,
  openNewTab,
  registerDropTarget,
  reopenClosedTab,
  selectTab,
  sidebarOpen,
  tabs,
  tabTitle,
  togglePinTab,
  toggleSidebar,
  unregisterDropTarget,
  windowBackdrop,
} from "../store";
import {
  ContextMenu,
  Icon,
  IconButton,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
} from "../ui";

/** Row 1: Custom TitleBar with Sidebar toggle + Horizontal Tabs + circular New Tab button. */
export function TopTabTitleBar() {
  return (
    <TitleBar class={windowBackdrop() !== "none" ? "h-10 bg-transparent" : "h-10 bg-background"}>
      {/* Inner container holds our own padding so TitleBar's native window-control inset stays intact */}
      <View class="flex-1 flex-row items-end gap-1.5 px-2 pt-1.5">
        <View class="pb-1">
          <IconButton
            icon="panel-left"
            accessibilityLabel={sidebarOpen() ? "Hide sidebar" : "Show sidebar"}
            selected={sidebarOpen()}
            onPress={toggleSidebar}
          />
        </View>

        <View class="flex-1 min-w-0 flex-row items-end gap-1 overflow-hidden">
          <Each of={tabs()} key={(t) => t.id}>
            {(tab) => {
              const isActive = () => tab().id === activeTabId();
              const canClose = () => tabs().length > 1;
              const title = () => tabTitle(tab());
              const activePath = () =>
                tab().dualPane ? tab()[tab().activePane].path : tab().left.path;
              const onHome = () => isHomeView(activePath());
              const onSettings = () => isSettingsView(activePath());
              const onTrash = () => isTrashView(activePath());
              const onDiskTree = () => isDiskTreeView(activePath());
              const onArchive = () => isArchiveView(activePath());
              const dropId = `tab:${tab().id}`;
              cleanup(() => unregisterDropTarget(dropId));
              const dropHovered = () => isDropTargetHovered(dropId);

              return (
                <ContextMenu
                  trigger={
                    <View
                      ref={(r) =>
                        registerDropTarget({
                          id: dropId,
                          kind: "tab",
                          priority: 25,
                          ref: r,
                          getDestPath: () =>
                            isNonDirectoryPath(activePath()) ? "" : activePath(),
                          getLabel: () => title(),
                        })
                      }
                      class={`h-8 max-w-52 min-w-32 flex-row items-center rounded-t-lg border-x border-t px-2.5 gap-1.5 ${
                        dropHovered()
                          ? "border-primary bg-primary/15"
                          : isActive()
                            ? "border-border bg-card shadow-xs"
                            : "border-transparent bg-transparent hover:bg-muted/70"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <BaseButton
                        role="tab"
                        selected={isActive()}
                        accessibilityLabel={title()}
                        onPress={() => selectTab(tab().id)}
                        class="flex-1 min-w-0 flex-row items-center gap-2 py-1 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <Icon
                          name={
                            onSettings()
                              ? "settings"
                              : onTrash()
                                ? "trash-2"
                                : onDiskTree()
                                  ? "chart-pie"
                                  : onArchive()
                                    ? "file-archive"
                                    : tab().dualPane
                                      ? "columns-2"
                                      : onHome()
                                        ? "home"
                                        : "folder"
                          }
                          size={14}
                          tone={
                            isActive()
                              ? onArchive()
                                ? "archive"
                                : onHome() || onSettings() || onTrash() || onDiskTree()
                                  ? "primary"
                                  : "folder"
                              : "muted"
                          }
                        />
                        <Text
                          class={`flex-1 truncate text-xs ${
                            isActive()
                              ? "font-medium text-foreground"
                              : "text-muted-foreground"
                          }`}
                        >
                          {title()}
                        </Text>
                      </BaseButton>
                      <If when={tab().pinned}>
                        <IconButton
                          icon="pin"
                          size="xs"
                          iconTone="primary"
                          accessibilityLabel={`Unpin ${title()} tab`}
                          tooltip="Unpin tab"
                          onPress={() => togglePinTab(tab().id)}
                          class="size-5"
                        />
                      </If>
                      <If when={!tab().pinned && canClose()}>
                        <IconButton
                          icon="x"
                          size="xs"
                          accessibilityLabel={`Close ${title()} tab`}
                          tooltip="Close tab"
                          onPress={() => closeTab(tab().id)}
                          class="size-5"
                        />
                      </If>
                    </View>
                  }
                >
                  <MenuItem
                    label={tab().pinned ? "Unpin tab" : "Pin tab"}
                    icon={tab().pinned ? "pin-off" : "pin"}
                    onSelect={() => togglePinTab(tab().id)}
                  />
                  <MenuItem
                    label="Duplicate tab"
                    icon="copy"
                    onSelect={() => duplicateTab(tab().id)}
                  />
                  <MenuItem
                    label="Reopen closed tab"
                    icon="rotate-ccw"
                    shortcut="Ctrl+Shift+T"
                    disabled={!canReopenClosedTab()}
                    onSelect={() => reopenClosedTab()}
                  />
                  <MenuSeparator />
                  <MenuItem
                    label="Close tab"
                    icon="x"
                    shortcut="Ctrl+W"
                    disabled={!canClose()}
                    onSelect={() => closeTab(tab().id)}
                  />
                </ContextMenu>
              );
            }}
          </Each>

          <View class="pb-1 ps-0.5">
            <IconButton
              icon="plus"
              size="xs"
              variant="outline"
              accessibilityLabel="New tab"
              tooltip="New tab"
              shortcut="Ctrl+T"
              onPress={() => openNewTab(HOME_VIEW_PATH)}
              class="size-6 rounded-full"
            />
          </View>
        </View>
      </View>
    </TitleBar>
  );
}
