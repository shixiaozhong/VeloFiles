// Full-featured folder context menu for Sidebar sections (Favorites, Quick Icons, Cloud Drives, This PC).
import type { ContextMenuEvent, JSX } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import { localizedTagLabel, t } from "../../i18n";
import {
  activePane,
  addEntriesToShelf,
  clearTagsOnPaths,
  copyPathsToClipboard,
  diskTreeEnabled,
  fileTagsEnabled,
  getMatchingPluginActions,
  hasTag,
  invokePluginAction,
  isNonDirectoryPath,
  localizedPluginText,
  navigate,
  navigateAndSelect,
  openDiskTree,
  openExplorerWindow,
  openFolderProperties,
  openInTerminal,
  openNewTab,
  shortcutLabel,
  TAG_COLORS,
  tagsForPath,
  toggleTagOnPaths,
} from "../../store";
import { MenuItem, MenuSeparator, MenuSub } from "../../ui";
import { resolvePluginIconName } from "../settings/SettingsPluginsSection";
import {
  MoreOptionsSubmenu,
  PinnedShellMenuItems,
  ShellContextMenuHost,
} from "../ShellContextMenu";

export function SidebarFolderContextMenu(props: {
  path: () => string;
  resolvePath?: () => string;
  label: () => string;
  class?: string;
  trigger: (onContextMenu: (e: ContextMenuEvent) => void) => JSX.Element;
  extraItems?: JSX.Element;
}) {
  const resolveTargetPath = () => (props.resolvePath ? props.resolvePath() : props.path());

  const makeEntry = (targetPath: string): FileEntry => ({
    name: props.label() || targetPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || targetPath,
    path: targetPath,
    isDir: true,
    size: 0,
    modifiedMs: 0,
    extension: "",
    kind: "folder",
    isHidden: false,
  });

  const parentDir = () => {
    const p = props.path();
    return p && !isNonDirectoryPath(p) ? FileSystem.parentDir(p) : null;
  };

  const pluginActions = () => {
    const p = props.path();
    if (!p || isNonDirectoryPath(p)) return [];
    return getMatchingPluginActions("dir", [makeEntry(p)]);
  };

  return (
    <ShellContextMenuHost
      pane={activePane()}
      class={props.class}
      getTarget={() => {
        const p = resolveTargetPath();
        if (!p || isNonDirectoryPath(p)) return null;
        return {
          paths: [p],
          background: false,
          context: "dir",
        };
      }}
      trigger={props.trigger}
    >
      {(shell) => (
        <>
          <MenuItem
            label={t("common.open")}
            icon="folder"
            onSelect={() => navigate(resolveTargetPath())}
          />
          <MenuItem
            label={t("common.openInNewTab")}
            icon="plus"
            onSelect={() => openNewTab(resolveTargetPath())}
          />
          <MenuItem
            label={t("sidebar.openInTerminal")}
            icon="terminal"
            shortcut={shortcutLabel("openTerminal")}
            onSelect={() => openInTerminal(resolveTargetPath())}
          />
          <MenuSeparator />
          <MenuItem
            label={t("common.copyPath")}
            icon="link-2"
            shortcut={shortcutLabel("copyPath")}
            onSelect={() => void copyPathsToClipboard([resolveTargetPath()])}
          />
          <MenuItem
            label={t("common.properties")}
            icon="info"
            shortcut={shortcutLabel("properties")}
            onSelect={() => void openFolderProperties(resolveTargetPath())}
          />
          <MenuSub label={t("sidebar.folderTools")} icon="folder-open">
            <MenuItem
              label={t("common.openInNewWindow")}
              icon="app-window"
              onSelect={() => openExplorerWindow({ initialPath: resolveTargetPath() })}
            />
            <If when={parentDir()}>
              {(parent) => (
                <>
                  <MenuItem
                    label={t("fileList.openFileLocation")}
                    icon="folder-open"
                    onSelect={() => {
                      const target = resolveTargetPath();
                      const liveParent = FileSystem.parentDir(target) ?? parent();
                      if (liveParent) {
                        navigateAndSelect(liveParent, target);
                      }
                    }}
                  />
                  <MenuItem
                    label={t("shelf.addToShelf")}
                    icon="inbox"
                    onSelect={() => addEntriesToShelf([makeEntry(resolveTargetPath())])}
                  />
                </>
              )}
            </If>
            <If when={fileTagsEnabled() && Boolean(parentDir())}>
              <MenuSub label={t("common.tags")} icon="tag">
                <Each of={TAG_COLORS} key={(tag) => tag.id}>
                  {(tag) => (
                    <MenuItem
                      label={localizedTagLabel(tag().id)}
                      dotColor={tag().hex}
                      checked={hasTag(props.path(), tag().id)}
                      onSelect={() => toggleTagOnPaths([resolveTargetPath()], tag().id)}
                    />
                  )}
                </Each>
                <MenuSeparator />
                <MenuItem
                  label={t("tags.clearTags")}
                  icon="x"
                  disabled={tagsForPath(props.path()).length === 0}
                  onSelect={() => clearTagsOnPaths([resolveTargetPath()])}
                />
              </MenuSub>
            </If>
            <If when={diskTreeEnabled()}>
              <MenuItem
                label={t("commandBar.analyzeSpaceTooltip")}
                icon="chart-pie"
                onSelect={() => openDiskTree(resolveTargetPath())}
              />
            </If>
            <If when={pluginActions().length > 0}>
              <MenuSeparator />
              <Each of={pluginActions()} key={(m) => `${m.plugin.id}:${m.action.id}`}>
                {(match) => (
                  <MenuItem
                    label={localizedPluginText(match().action.title, match().action.titleZh)}
                    icon={resolvePluginIconName(match().action.icon ?? match().plugin.manifest.icon)}
                    onSelect={() => {
                      const target = resolveTargetPath();
                      const entry = makeEntry(target);
                      const cwd = FileSystem.parentDir(target) ?? target;
                      void invokePluginAction(match(), "dir", [entry], cwd);
                    }}
                  />
                )}
              </Each>
            </If>
          </MenuSub>
          <If when={props.extraItems}>{props.extraItems}</If>
          <MenuSeparator />
          <PinnedShellMenuItems shell={shell} />
          <MoreOptionsSubmenu shell={shell} />
        </>
      )}
    </ShellContextMenuHost>
  );
}
