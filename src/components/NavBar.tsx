import type { InputRef } from "nsh";
import { effect, signal, Text, View } from "nsh";
import { Button as BaseButton, TitleBar, Toolbar, ToolbarGroup, ToolbarSeparator } from "nsh/base";
import {
  activeTabId,
  canGoBack,
  canGoForward,
  canGoUp,
  clipboard,
  closeTab,
  confirmDelete,
  copySelected,
  currentPath,
  cutSelected,
  detailsOpen,
  dualPaneEnabled,
  duplicateTab,
  editingPath,
  goBack,
  goForward,
  goUp,
  HOME_VIEW_PATH,
  isHomeView,
  navigate,
  openNewFileDialog,
  openNewFolderDialog,
  openNewTab,
  openRenameDialog,
  pasteHere,
  pathSegments,
  refresh,
  searchQuery,
  selectedPaths,
  selectTab,
  setEditingPath,
  setSearchQuery,
  setSort,
  setSortDirection,
  setViewMode,
  showHidden,
  sidebarOpen,
  sortDir,
  sortKey,
  tabs,
  tabTitle,
  toggleDetailsPane,
  toggleDualPane,
  togglePinTab,
  toggleShowHidden,
  toggleSidebar,
  viewMode,
} from "../store";
import {
  Button,
  ContextMenu,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  ToggleGroup,
  ToggleIcon,
} from "../ui";

/** Row 1: Custom TitleBar with Sidebar toggle + Horizontal Tabs + circular New Tab button. */
export function TopTabTitleBar() {
  return (
    <TitleBar class="h-10 bg-background">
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
              const onHome = () =>
                isHomeView(tab().dualPane ? tab()[tab().activePane].path : tab().left.path);

              return (
                <ContextMenu
                  trigger={
                    <View
                      class={`h-8 max-w-52 min-w-32 flex-row items-center rounded-t-lg border-x border-t px-2.5 gap-1.5 ${
                        isActive()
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
                          name={tab().dualPane ? "columns-2" : onHome() ? "home" : "folder"}
                          size={14}
                          tone={isActive() ? (onHome() ? "primary" : "folder") : "muted"}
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

          {/* Circular New Tab button (matches reference screenshot) */}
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
      pathDraft.set(isHomeView(p) ? "" : p);
    }
  });

  const startPathEdit = () => {
    pathDraft.set(isHomeView(currentPath()) ? "" : currentPath());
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
      {/* Left Navigation Buttons */}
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

        {/* Breadcrumb or Direct Path Input */}
        <View class="flex-1 min-w-0">
          <If
            when={editingPath()}
            else={
              <View class="h-7 flex-row items-center overflow-hidden">
                <If
                  when={isHomeView(currentPath())}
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
                  <Text class="px-1 text-xs font-medium text-muted-foreground">Home</Text>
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

        {/* Inline Search / Filter on the right inside the Pill */}
        <If when={!isHomeView(currentPath())}>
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

      {/* Right pane toggles */}
      <View class="flex-row items-center gap-0.5">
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

/** Compact Command Bar inside the main canvas when browsing a folder. */
export function CommandBar() {
  const hasSelection = () => selectedPaths().length > 0;
  const hasSingleSelection = () => selectedPaths().length === 1;
  const hasClipboard = () => (clipboard()?.paths.length ?? 0) > 0;

  return (
    <Toolbar
      accessibilityLabel="File actions"
      class="h-9 flex-row items-center justify-between gap-2 border-b border-border bg-card px-2.5"
    >
      <View class="flex-row items-center gap-1">
        <Menu
          trigger={
            <Button
              label="New"
              icon="plus"
              iconTone="primary"
              trailingIcon="chevron-down"
              variant="outline"
              size="xs"
              testID="new-menu-trigger"
            />
          }
        >
          <MenuItem
            label="Folder…"
            icon="folder-plus"
            shortcut="Ctrl+Shift+N"
            onSelect={openNewFolderDialog}
          />
          <MenuItem
            label="Text file…"
            icon="file-plus"
            onSelect={openNewFileDialog}
          />
        </Menu>

        <ToolbarSeparator class="mx-1 h-4 w-px bg-border" />

        <ToolbarGroup accessibilityLabel="Clipboard" class="flex-row items-center gap-0.5">
          <IconButton
            icon="scissors"
            size="xs"
            accessibilityLabel="Cut"
            shortcut="Ctrl+X"
            disabled={!hasSelection()}
            onPress={() => cutSelected()}
          />
          <IconButton
            icon="copy"
            size="xs"
            accessibilityLabel="Copy"
            shortcut="Ctrl+C"
            disabled={!hasSelection()}
            onPress={() => copySelected()}
          />
          <IconButton
            icon="clipboard-paste"
            size="xs"
            accessibilityLabel="Paste"
            shortcut="Ctrl+V"
            disabled={!hasClipboard()}
            onPress={() => pasteHere()}
          />
          <IconButton
            icon="pencil"
            size="xs"
            accessibilityLabel="Rename"
            shortcut="F2"
            disabled={!hasSingleSelection()}
            onPress={() => openRenameDialog()}
          />
          <IconButton
            icon="trash-2"
            size="xs"
            accessibilityLabel="Move to Recycle Bin"
            tooltip="Move to Recycle Bin"
            shortcut="Del"
            iconTone={hasSelection() ? "destructive" : "muted"}
            disabled={!hasSelection()}
            onPress={() => void confirmDelete(undefined, false)}
          />
        </ToolbarGroup>

        <ToolbarSeparator class="mx-1 h-4 w-px bg-border" />

        <Menu
          trigger={
            <Button
              label="Sort"
              icon="arrow-up-down"
              trailingIcon="chevron-down"
              variant="ghost"
              size="xs"
            />
          }
        >
          <MenuItem
            label="Name"
            checked={sortKey() === "name"}
            onSelect={() => setSort("name")}
          />
          <MenuItem
            label="Date modified"
            checked={sortKey() === "modified"}
            onSelect={() => setSort("modified")}
          />
          <MenuItem
            label="Type"
            checked={sortKey() === "kind"}
            onSelect={() => setSort("kind")}
          />
          <MenuItem
            label="Size"
            checked={sortKey() === "size"}
            onSelect={() => setSort("size")}
          />
          <MenuSeparator />
          <MenuItem
            label="Ascending"
            checked={sortDir() === "asc"}
            onSelect={() => setSortDirection("asc")}
          />
          <MenuItem
            label="Descending"
            checked={sortDir() === "desc"}
            onSelect={() => setSortDirection("desc")}
          />
        </Menu>
      </View>

      <View class="flex-row items-center gap-1.5">
        <ToggleGroup>
          <ToggleIcon
            icon="list"
            pressed={viewMode() === "details"}
            accessibilityLabel="Details view"
            onChange={(on) => {
              if (on) setViewMode("details");
            }}
          />
          <ToggleIcon
            icon="layout-grid"
            pressed={viewMode() === "grid"}
            accessibilityLabel="Grid view"
            onChange={(on) => {
              if (on) setViewMode("grid");
            }}
          />
        </ToggleGroup>

        <IconButton
          icon={showHidden() ? "eye" : "eye-off"}
          size="xs"
          accessibilityLabel={showHidden() ? "Hide hidden items" : "Show hidden items"}
          selected={showHidden()}
          onPress={toggleShowHidden}
        />
      </View>
    </Toolbar>
  );
}
