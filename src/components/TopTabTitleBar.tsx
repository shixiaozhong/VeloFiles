import { cleanup, signal, View } from "nsh";
import { Button as BaseButton, TitleBar } from "nsh/base";
import { t } from "../i18n";
import {
  activePaneDrag,
  activeTab,
  activeTabId,
  cancelTabDrag,
  canReopenClosedTab,
  canTabAcceptSplit,
  canTabMergeIntoDualPane,
  closeTab,
  duplicateTab,
  finishTabDrag,
  HOME_VIEW_PATH,
  isArchiveView,
  isDiskTreeView,
  isDraggingFolders,
  isDropTargetHovered,
  isHomeView,
  isNonDirectoryPath,
  isSettingsView,
  isTabBarDetachHovered,
  isTabBeingDragged,
  isTabSplitDropHovered,
  isTrashView,
  mergeTabIntoDualPane,
  moveTabToNewWindow,
  openDroppedFoldersInTabs,
  openNewTab,
  registerDropTarget,
  registerTabBarDropRef,
  registerTabElement,
  reopenClosedTab,
  selectTab,
  sidebarOpen,
  splitPaneToNewTab,
  startTabDrag,
  TAB_BAR_DROP_SENTINEL,
  tabs,
  tabTitle,
  togglePinTab,
  toggleSidebar,
  unregisterDropTarget,
  unregisterTabElement,
  updateTabDrag,
  windowBackdrop,
} from "../store";
import {
  ContextMenu,
  Icon,
  IconButton,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Text,
  TruncatedText,
} from "../ui";

const TAB_BAR_DROP_ID = "tabbar:new-tab";

/** Row 1: Custom TitleBar with Sidebar toggle + Horizontal Tabs + circular New Tab button. */
export function TopTabTitleBar() {
  const extDropTabBar = signal(false);
  const draggingFolders = () => isDraggingFolders();
  const tabBarFolderDropHovered = () =>
    isDropTargetHovered(TAB_BAR_DROP_ID) || extDropTabBar();

  cleanup(() => {
    registerTabBarDropRef(null);
    unregisterDropTarget(TAB_BAR_DROP_ID);
  });

  return (
    <TitleBar class={windowBackdrop() !== "none" ? "h-10 bg-transparent" : "h-10 bg-background"}>
      {/* Inner container holds our own padding so TitleBar's native window-control inset stays intact */}
      <View class="flex-1 flex-row items-end gap-1.5 px-2 pt-1.5">
        <View class="pb-1">
          <IconButton
            icon="panel-left"
            accessibilityLabel={sidebarOpen() ? t("tabs.hideSidebar") : t("tabs.showSidebar")}
            selected={sidebarOpen()}
            onPress={toggleSidebar}
          />
        </View>

        <View
          testID="top-tab-bar"
          ref={(r) => {
            registerTabBarDropRef(r);
            registerDropTarget({
              id: TAB_BAR_DROP_ID,
              kind: "tab-bar",
              priority: 18,
              ref: r,
              getDestPath: () => TAB_BAR_DROP_SENTINEL,
              getLabel: () => t("tabs.newTab"),
            });
          }}
          onFileDragEnter={() => extDropTabBar.set(true)}
          onFileDragLeave={() => extDropTabBar.set(false)}
          onFileDrop={(e) => {
            extDropTabBar.set(false);
            void openDroppedFoldersInTabs(e.uris);
          }}
          class={`flex-1 min-w-0 flex-row items-end gap-1 overflow-hidden rounded-t-lg ${
            isTabBarDetachHovered() || tabBarFolderDropHovered() ? "bg-primary/10" : ""
          }`}
        >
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
              cleanup(() => {
                unregisterDropTarget(dropId);
                unregisterTabElement(tab().id);
              });
              const dropHovered = () =>
                isDropTargetHovered(dropId) || isTabSplitDropHovered(tab().id);
              const draggingTab = () => isTabBeingDragged(tab().id);
              const canDragTab = () => tabs().length > 1;
              const canSplitIntoCurrent = () =>
                !isActive() &&
                canTabMergeIntoDualPane(tab()) &&
                canTabAcceptSplit(activeTab());

              return (
                <View
                  onMoveShouldSetResponder={(_e, g) =>
                    canDragTab() && Math.hypot(g.dx, g.dy) > 8
                  }
                  onResponderGrant={(e) => {
                    startTabDrag(tab().id, title(), e.pageX, e.pageY);
                    return true;
                  }}
                  onResponderMove={(e) => updateTabDrag(e.pageX, e.pageY)}
                  onResponderRelease={finishTabDrag}
                  onResponderTerminate={cancelTabDrag}
                  onResponderTerminationRequest={() => false}
                  class={draggingTab() ? "opacity-45" : ""}
                >
                <ContextMenu
                  trigger={
                    <View
                      ref={(r) => {
                        registerTabElement(tab().id, r);
                        registerDropTarget({
                          id: dropId,
                          kind: "tab",
                          priority: 25,
                          ref: r,
                          getDestPath: () =>
                            isNonDirectoryPath(activePath()) ? "" : activePath(),
                          getLabel: () => title(),
                        });
                      }}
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
                        <TruncatedText
                          text={title()}
                          class={`flex-1 truncate text-xs ${
                            isActive()
                              ? "font-medium text-foreground"
                              : "text-muted-foreground"
                          }`}
                        />
                      </BaseButton>
                      <If when={tab().pinned}>
                        <IconButton
                          icon="pin"
                          size="xs"
                          iconTone="primary"
                          accessibilityLabel={t("tabs.unpinNamedTab", { title: title() })}
                          tooltip={t("tabs.unpinTab")}
                          onPress={() => togglePinTab(tab().id)}
                          class="size-5"
                        />
                      </If>
                      <If when={!tab().pinned && canClose()}>
                        <IconButton
                          icon="x"
                          size="xs"
                          accessibilityLabel={t("tabs.closeNamedTab", { title: title() })}
                          tooltip={t("tabs.closeTab")}
                          onPress={() => closeTab(tab().id)}
                          class="size-5"
                        />
                      </If>
                    </View>
                  }
                >
                  <If when={canSplitIntoCurrent()}>
                    <MenuItem
                      label={t("tabs.splitIntoCurrent")}
                      icon="columns-2"
                      onSelect={() => mergeTabIntoDualPane(tab().id, activeTabId(), "right")}
                    />
                  </If>
                  <If when={tab().dualPane}>
                    <MenuItem
                      label={t("tabs.splitIntoSeparate")}
                      icon="columns-2"
                      onSelect={() => splitPaneToNewTab("right", tab().id)}
                    />
                  </If>
                  <MenuItem
                    label={tab().pinned ? t("tabs.unpinTab") : t("tabs.pinTab")}
                    icon={tab().pinned ? "pin-off" : "pin"}
                    onSelect={() => togglePinTab(tab().id)}
                  />
                  <MenuItem
                    label={t("tabs.duplicateTab")}
                    icon="copy"
                    onSelect={() => duplicateTab(tab().id)}
                  />
                  <If when={tabs().length > 1}>
                    <MenuItem
                      label={t("tabs.moveToNewWindow")}
                      icon="external-link"
                      onSelect={() => moveTabToNewWindow(tab().id)}
                    />
                  </If>
                  <MenuItem
                    label={t("tabs.reopenClosedTab")}
                    icon="rotate-ccw"
                    shortcut="Ctrl+Shift+T"
                    disabled={!canReopenClosedTab()}
                    onSelect={() => reopenClosedTab()}
                  />
                  <MenuSeparator />
                  <MenuItem
                    label={t("tabs.closeTab")}
                    icon="x"
                    shortcut="Ctrl+W"
                    disabled={!canClose()}
                    onSelect={() => closeTab(tab().id)}
                  />
                </ContextMenu>
                </View>
              );
            }}
          </Each>

          <If when={activePaneDrag() || draggingFolders() || extDropTabBar()}>
            <View
              testID={activePaneDrag() ? "tabbar-detach-indicator" : "tabbar-drop-folder-indicator"}
              class={`h-8 min-w-28 flex-row items-center justify-center gap-1.5 rounded-t-lg border-x border-t border-dashed px-2.5 ${
                isTabBarDetachHovered() || tabBarFolderDropHovered()
                  ? "border-primary bg-primary/15"
                  : "border-primary/45 bg-primary/5"
              }`}
            >
              <Icon name="plus" size={12} tone="primary" />
              <Text class="text-xs font-medium text-primary">
                {activePaneDrag()
                  ? isTabBarDetachHovered()
                    ? t("tabs.dropDetachTab")
                    : t("tabs.dropNewTab")
                  : t("tabs.dropNewTab")}
              </Text>
            </View>
          </If>

          <View class="pb-1 ps-0.5">
            <IconButton
              icon="plus"
              size="xs"
              variant="outline"
              accessibilityLabel={t("tabs.newTab")}
              tooltip={t("tabs.newTab")}
              shortcut="Ctrl+T"
              onPress={() => openNewTab()}
              class="size-6 rounded-full"
            />
          </View>
        </View>
      </View>
    </TitleBar>
  );
}
