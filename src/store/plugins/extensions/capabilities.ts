import type { Platform, PluginPermission, PluginAPI } from "../../../../sdk";
import { Clipboard } from "nsh";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { PluginHost } from "plugin-host";
import { Icon as SvgIcon } from "nsh-icon";
import { Checkbox } from "shadcn-nsh/checkbox";
import { colors, parseCssColorToRgba } from "shadcn-nsh/theme";
import { Badge, Button, ContextMenu, Dialog, EmptyState, Field, Icon, IconButton, Input,
  MenuItem, MenuSeparator, Separator, Slider, Switch, Text, TooltipBubble, TruncatedText } from "../../../ui";
import { CompactButton } from "../../../ui/Button";
import { RowCheckMark } from "../../../ui/RowCheckMark";
import { SelectField } from "../../../ui/SelectField";
import { OptionChip, SettingCard, SettingGroupRow, requestSettingsSection } from "../../../components/settings/settingsShared";
import { badgeStyle, checkedRow, compactPress, containerShape, focusRing, navigationStyle,
  panelStyle, rowFeedback, rowShape, segmentTrack } from "../../../ui/chrome";
import { logWarn } from "../../../logger";
import { archiveStemName } from "../../../archivePath";
import { formatDate, pathToFileUrl } from "../../../format";
import { localizedQuickAccessLabel } from "../../../i18n";
import { activePathPicker, beginOperation, pickFile, pickFolder, showNotice } from "../../actionsCore";
import { batchRenameEntries, canRedo, canUndo, discardPluginHistory, pushUndo } from "../../actionsHistory";
import { createJobChannels } from "../../jobChannels";
import { invalidateFolderSizesForPaths } from "../../folderSizes";
import { numberedCopyVariant, pathConflict, reservePaths } from "../../pathConflicts";
import { HOME_VIEW_PATH, bumpRefreshTick, isNonDirectoryPath, navigate, openExplorerWindow, openSettings,
  searchQuery, searchScope } from "../..";
import { bumpRefreshTickAllWindows, bumpTrashVersion, getAllTabsStores, normalizePathKey, refreshGlobalDrives } from "../../tabs";
import { addTagToPaths, allTaggedRecords, clearTagsOnPaths, hasTag, migrateMovedTags,
  removeTagFromPaths, tagsForPath, TAG_COLORS, tagDef, tagsVersion } from "../../tags";
import { activeVirtualFolderProvider, getInstalledPlugin } from "../registry";
import type { InstalledPlugin } from "../types";

export const controls: Platform["ui"]["controls"] = Object.freeze({
  Badge, Button, Checkbox, CompactButton, ContextMenu, Dialog, EmptyState, Field, Icon, IconButton,
  Input, MenuItem, MenuSeparator, OptionChip, RowCheckMark, SelectField, Separator, SettingCard,
  SettingGroupRow, Slider, SvgIcon, Switch, Text, TooltipBubble, TruncatedText,
});

export function capabilities(id: string, requireActive: () => InstalledPlugin, current: () => boolean, cleanup: Set<() => void>) {
  function allow(permission: PluginPermission) {
    if (!requireActive().manifest.permissions?.includes(permission)) throw new Error("Requires " + permission);
  }
  // Bind only the listed operations. Never expose a native module, store or another plugin's identity.
  function permitted<A extends unknown[], R>(permission: PluginPermission, op: (...args: A) => R) {
    return (...args: A) => { allow(permission); return op(...args); };
  }
  const read = <A extends unknown[], R>(op: (...args: A) => R) => permitted("fs:read", op);
  const write = <A extends unknown[], R>(op: (...args: A) => R) => permitted("fs:write", op);
  const live = <A extends unknown[], R>(op: (...args: A) => R) =>
    (...args: A) => { requireActive(); return op(...args); };
  return {
    enabled: () => current() && !!getInstalledPlugin(id)?.enabled,
    hasPermission: (permission) => current() && !!getInstalledPlugin(id)?.manifest.permissions?.includes(permission),
    supportsFolder: (scheme, protocol) => current() && !!activeVirtualFolderProvider(id, scheme, protocol),
    theme: { badgeStyle, checkedRow, compactPress, containerShape, focusRing, navigationStyle, panelStyle,
      rowFeedback, rowShape, segmentTrack, card: () => colors.card, rgba: parseCssColorToRgba },
    format: { date: formatDate, quickAccessLabel: localizedQuickAccessLabel, fileUrl: pathToFileUrl,
      archiveStem: archiveStemName, pathKey: normalizePathKey, numberedCopy: numberedCopyVariant },
    tags: {
      colors: TAG_COLORS, definition: tagDef, version: tagsVersion, list: read(tagsForPath),
      has: read(hasTag), records: read(allTaggedRecords), add: write(addTagToPaths),
      remove: write(removeTagFromPaths), clear: write(clearTagsOnPaths), move: write(migrateMovedTags),
    },
    fs: {
      homeDirectory: () => FileSystem.homeDir(), quickAccess: () => FileSystem.quickAccess(),
      parentDirectory: (path) => FileSystem.parentDir(path),
      isSupportedArchive: (path) => FileSystem.isSupportedArchive(path),
      async readDirectory(path, hidden = false) {
        allow("fs:read");
        const result = await FileSystem.listDir(path, hidden);
        requireActive();
        return result;
      },
      statEntries: read((paths) => FileSystem.statEntries(paths)),
      statScopedFile: read((root, path) => FileSystem.statScopedFile(root, path)),
      directoryIdentity: read((path) => FileSystem.directoryIdentity(path)),
      fileStamps: read((paths) => FileSystem.fileStamps(paths)),
      confirmedMissingPaths: read((paths) => FileSystem.confirmedMissingPaths(paths)),
      createDirectory: write((path) => FileSystem.createTrackedDir(path)),
      removeCreatedDirectory: write((path, identity) => FileSystem.removeCreatedDir(path, identity)),
      moveFile: write((from, to, identity) => FileSystem.moveVerifiedFile(from, to, identity)),
      writeTextFile: write((path, content) => FileSystem.writeTextFile(path, content)),
      extractArchiveFresh: write((archive, dest) => FileSystem.extractArchiveFresh(archive, dest)),
      trash: write((paths) => OsShell.trashEntriesAsync(paths)),
      renameBatch: write(batchRenameEntries), conflict: write(pathConflict),
      reserve: write(reservePaths), invalidateSizes: write(invalidateFolderSizesForPaths),
    },
    clipboard: {
      readText: permitted("clipboard:read", async () => (await Clipboard.readText()) ?? ""),
      writeText: permitted("clipboard:write", async (text: string) => { await Clipboard.writeText(text); }),
    },
    history: {
      canUndo: live(canUndo), canRedo: live(canRedo),
      push(step) {
        allow("fs:write");
        pushUndo(step && { kind: "plugin", owner: id, label: step.label, pairs: step.pairs,
          historyId: step.historyId, replayPlugin: step.replay });
      },
      discard(historyId) { if (current()) discardPluginHistory(id, historyId); },
    },
    window: {
      notify(text, error, options) { requireActive(); showNotice(text, error, undefined, options); },
      warn(message, error) { logWarn(id, message, error); },
      open: live(openExplorerWindow), picking: () => !!activePathPicker(),
      openSettings() { requireActive(); requestSettingsSection("plugins", id); openSettings(); },
      pickFile: live(pickFile), pickFolder: live(pickFolder),
    },
    workspace: {
      home: HOME_VIEW_PATH, isVirtual: isNonDirectoryPath, searchQuery, searchScope,
      navigate: live(navigate), refresh: live(bumpRefreshTick), refreshAll: live(bumpRefreshTickAllWindows),
      refreshDrives: live(refreshGlobalDrives), refreshTrash: live(bumpTrashVersion),
      visibleDirectories() {
        requireActive();
        return getAllTabsStores().flatMap((store) => {
          const tab = store.activeTab();
          return tab.dualPane ? [tab.left.path, tab.right.path] : [tab.left.path];
        }).filter((path) => path && !isNonDirectoryPath(path));
      },
    },
    tasks: {
      begin: live(() => {
        const cancel = () => task.dispose();
        const task = beginOperation("operation", { hidden: true, release: () => { cleanup.delete(cancel); } });
        cleanup.add(cancel);
        return task;
      }),
      channels(interval) {
        const channels = createJobChannels("extension", interval);
        cleanup.add(channels.stopAll);
        return { ...channels, start: live(channels.start) };
      },
    },
    native: {
      async request<T>(message: object): Promise<T> {
        const plugin = requireActive();
        const raw = await PluginHost.serviceCallAsync(id, plugin.manifest.entry, JSON.stringify(message));
        if (requireActive().approval !== plugin.approval) throw new Error("Service replaced during request");
        return JSON.parse(raw) as T;
      },
      stop() { if (current()) PluginHost.stopService(id); },
    },
  } satisfies Pick<PluginAPI, "enabled" | "hasPermission" | "supportsFolder" | "theme" | "format"
    | "tags" | "fs" | "clipboard" | "history" | "window"> & {
    workspace: Omit<Platform["workspace"], "getSelection" | "currentDirectory" | "openTab">;
    tasks: Omit<Platform["tasks"], "run">;
    native: Pick<Platform["native"], "request" | "stop">;
  };
}
