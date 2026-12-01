import type { InputRef } from "nsh";
import { colorScheme, effect, setColorScheme, signal, Text, View } from "nsh";
import { Button as BaseButton, Toolbar, ToolbarGroup, ToolbarSeparator } from "nsh/base";
import {
  canGoBack,
  canGoForward,
  canGoUp,
  clipboard,
  confirmDelete,
  copySelected,
  currentPath,
  cutSelected,
  detailsOpen,
  dualPaneEnabled,
  editingPath,
  goBack,
  goForward,
  goUp,
  navigate,
  openNewFileDialog,
  openNewFolderDialog,
  openRenameDialog,
  pasteHere,
  pathSegments,
  refresh,
  searchQuery,
  selectedPaths,
  setEditingPath,
  setSearchQuery,
  setSort,
  setSortDirection,
  setViewMode,
  showHidden,
  sortDir,
  sortKey,
  toggleDetailsPane,
  toggleDualPane,
  toggleShowHidden,
  viewMode,
} from "../store";
import {
  Button,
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

export function NavBar(props: {
  onPathInputRef?: (ref: InputRef) => void;
  onSearchInputRef?: (ref: InputRef) => void;
}) {
  const pathDraft = signal(currentPath());
  let pathInput: InputRef | undefined;

  effect(() => {
    const p = currentPath();
    if (!editingPath()) {
      pathDraft.set(p);
    }
  });

  const startPathEdit = () => {
    pathDraft.set(currentPath());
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

  const hasSelection = () => selectedPaths().length > 0;
  const hasSingleSelection = () => selectedPaths().length === 1;
  const hasClipboard = () => (clipboard()?.paths.length ?? 0) > 0;
  const isDark = () => colorScheme() === "dark";

  return (
    <View class="border-b border-border bg-card">
      {/* Row 1: Address Bar & Search (Files App style) */}
      <View class="h-11 flex-row items-center gap-2 border-b border-border px-2.5">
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

        {/* Breadcrumb / Editable Address Bar */}
        <View class="flex-1 min-w-0">
          <If
            when={editingPath()}
            else={
              <View class="h-8 flex-row items-center rounded-(--radius) border border-input bg-background px-1.5 overflow-hidden">
                <View class="flex-row items-center gap-0.5 overflow-hidden">
                  <Each of={pathSegments()} key={(seg) => seg.path}>
                    {(seg, idx) => (
                      <View class="flex-row items-center">
                        <If when={idx() > 0}>
                          <View class="px-0.5">
                            <Icon name="chevron-right" size={12} tone="muted" />
                          </View>
                        </If>
                        <BaseButton
                          accessibilityLabel={`Navigate to ${seg().label}`}
                          onPress={() => navigate(seg().path)}
                          class={`h-6 items-center justify-center rounded-sm px-1.5 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text class="truncate text-xs text-foreground">
                            {seg().label}
                          </Text>
                        </BaseButton>
                      </View>
                    )}
                  </Each>
                </View>
                {/* Clicking empty trailing space switches to direct path editing */}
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
              class="h-8 text-xs"
            />
          </If>
        </View>

        {/* Search / Filter input */}
        <View class="w-56 flex-row items-center rounded-(--radius) border border-input bg-background px-2 gap-1.5">
          <Icon name="search" size={14} tone="muted" />
          <Input
            ref={(r) => props.onSearchInputRef?.(r)}
            value={searchQuery()}
            onChange={setSearchQuery}
            placeholder="Filter current folder"
            accessibilityLabel="Filter current folder"
            returnKeyType="search"
            testID="search-input"
            class="h-7 flex-1 border-0 bg-transparent px-0 text-xs"
          />
          <If when={searchQuery().length > 0}>
            <IconButton
              icon="x"
              size="xs"
              accessibilityLabel="Clear filter"
              onPress={() => setSearchQuery("")}
              class="size-5"
            />
          </If>
        </View>
      </View>

      {/* Row 2: Command Bar (New, Clipboard, Sort, Layout, Details, Theme) */}
      <Toolbar
        accessibilityLabel="File actions"
        class="h-10 flex-row items-center justify-between gap-2 px-2.5"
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
                size="sm"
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
              accessibilityLabel="Cut"
              shortcut="Ctrl+X"
              disabled={!hasSelection()}
              onPress={() => cutSelected()}
            />
            <IconButton
              icon="copy"
              accessibilityLabel="Copy"
              shortcut="Ctrl+C"
              disabled={!hasSelection()}
              onPress={() => copySelected()}
            />
            <IconButton
              icon="clipboard-paste"
              accessibilityLabel="Paste"
              shortcut="Ctrl+V"
              disabled={!hasClipboard()}
              onPress={pasteHere}
            />
            <IconButton
              icon="pencil"
              accessibilityLabel="Rename"
              shortcut="F2"
              disabled={!hasSingleSelection()}
              onPress={() => openRenameDialog()}
            />
            <IconButton
              icon="trash-2"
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
                size="sm"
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
            accessibilityLabel={showHidden() ? "Hide hidden items" : "Show hidden items"}
            selected={showHidden()}
            onPress={toggleShowHidden}
          />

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

          <ToolbarSeparator class="mx-0.5 h-4 w-px bg-border" />

          <IconButton
            icon={isDark() ? "sun" : "moon"}
            accessibilityLabel={isDark() ? "Switch to light mode" : "Switch to dark mode"}
            onPress={() => setColorScheme(isDark() ? "light" : "dark")}
          />
        </View>
      </Toolbar>
    </View>
  );
}
