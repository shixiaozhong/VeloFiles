// OS shell commands, folder pinning, tagging, tab opening, and folder-size actions.
import { Clipboard, platform } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import {
  archiveViewPath,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  parseArchiveViewPath,
} from "../archivePath";
import { fileUrlToPath, fileUrlsToPaths, folderTitleFromPath } from "../format";
import { localizedTagLabel, t } from "../i18n";
import { calculateFolderSizes } from "./folderSizes";
import { isFavorite, toggleFavorite } from "./prefs";
import { addPathsToShelf } from "./shelf";
import {
  activePane,
  clearAllDiskTreeSessions,
  currentTabsStore,
  isNonDirectoryPath,
  isVirtualView,
  navigate,
  navigateAndSelect,
  paneState,
  paneVisibleEntries,
  primarySelectedEntry,
  setActivePane,
  type PaneId,
  type TabsStore,
} from "./tabs";
import { terminalApp, terminalCustomPath } from "./prefs";
import { addTagToPaths, type TagColor } from "./tags";
import { currentWindowId } from "./windows";
import { captureActionOrigin, showNotice, type ActionOrigin } from "./actionsCore";
import { openArchiveInnerEntry } from "./actionsArchive";

const addressRequests = new WeakMap<TabsStore, Record<PaneId, number>>();

/** Only explicit address submissions may launch programs. Navigation and search stay path-only. */
export async function submitAddress(raw: string, pane: PaneId = activePane()) {
  const input = raw.trim();
  const { tabs, ui } = captureActionOrigin();
  const tab = tabs.activeTabId();
  const current = tabs.paneState(pane).path;
  // An earlier network lookup may finish after the user submitted another address.
  let requests = addressRequests.get(tabs);
  if (!requests) {
    requests = { left: 0, right: 0 };
    addressRequests.set(tabs, requests);
  }
  const request = ++requests[pane];
  if (!input || input === current) return;

  const internal = isNonDirectoryPath(input);
  if (internal || platform.os !== "windows") {
    tabs.navigate(!internal && isBrowsableArchivePath(input) ? archiveViewPath(input) : input, pane);
    return;
  }

  const stillCurrent = () =>
    requests[pane] === request &&
    tabs.activeTabId() === tab &&
    tabs.paneState(pane).path === current &&
    (pane === "left" || tabs.dualPaneEnabled());
  const directory = isNonDirectoryPath(current) ? "" : current;
  try {
    const value = /^file:/i.test(input) ? fileUrlToPath(input) : input;
    if (!value) throw new Error(t("nativeErrors.doesNotExist", { name: input }));
    const { kind, target, parameters } = await OsShell.resolveAddress(value, directory);
    if (!stillCurrent()) return;
    if (kind === "directory") {
      tabs.navigate(target, pane);
    } else if (kind === "file" && isBrowsableArchivePath(target)) {
      tabs.navigate(archiveViewPath(target), pane);
    } else if (kind === "program") {
      await OsShell.openAddressProgram(target, parameters, directory);
    } else if (kind === "shell") {
      OsShell.openInSystemExplorer(target);
    } else {
      OsShell.openExternal(target);
    }
  } catch (err) {
    if (stillCurrent()) showNotice(err instanceof Error ? err.message : String(err), true, ui);
  }
}

export function openInTerminal(targetPath?: string) {
  const path = targetPath ?? paneState(activePane()).path;
  if (!path || isNonDirectoryPath(path)) return;
  const app = terminalApp();
  const customPath = terminalCustomPath();
  if (app === "custom" && !customPath.trim()) {
    showNotice(t("actions.terminalCustomPathMissing"), true);
    return;
  }
  try {
    if (typeof OsShell.openInTerminalWith === "function") {
      OsShell.openInTerminalWith(path, app, customPath);
    } else {
      OsShell.openInTerminal(path);
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function openInVsCode(targetPath?: string) {
  const path = targetPath ?? primarySelectedEntry()?.path ?? paneState(activePane()).path;
  if (!path || isNonDirectoryPath(path)) return;
  try {
    OsShell.openInVsCode(path);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function openFileLocation(shortcutPath: string, targetPane?: PaneId) {
  if (!shortcutPath || isNonDirectoryPath(shortcutPath)) return;
  try {
    const resolved = OsShell.resolveShortcutTarget(shortcutPath);
    if (!resolved) {
      showNotice(t("actions.shortcutResolveFail"), true);
      return;
    }
    const parent = FileSystem.parentDir(resolved);
    if (!parent) {
      navigate(resolved, targetPane ?? activePane());
      return;
    }
    if (targetPane) {
      setActivePane(targetPane);
    }
    navigateAndSelect(parent, resolved);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function runAsAdministrator(path: string) {
  if (!path || isNonDirectoryPath(path)) return;
  try {
    OsShell.runAsAdministrator(path);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function setAsDesktopWallpaper(path: string) {
  if (!path || isNonDirectoryPath(path)) return;
  try {
    OsShell.setDesktopWallpaper(path);
    showNotice(t("actions.setWallpaperOk", { name: folderTitleFromPath(path) }));
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function revealInFileExplorer(path: string) {
  if (!path || isNonDirectoryPath(path)) return;
  try {
    OsShell.revealInFileExplorer(path);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export async function copyPathsToClipboard(overridePaths?: string[]) {
  const origin = captureActionOrigin();
  const activePaneId = origin.tabs.activePane();
  const paths =
    overridePaths && overridePaths.length > 0
      ? overridePaths
      : origin.tabs.selectedPaths().length > 0
        ? origin.tabs.selectedPaths()
        : !isVirtualView(origin.tabs.paneState(activePaneId).path)
          ? [origin.tabs.paneState(activePaneId).path]
          : [];
  if (paths.length === 0) return;
  try {
    await Clipboard.writeText(paths.join("\n"));
    showNotice(
      paths.length === 1
        ? t("actions.copiedPath", { path: paths[0] })
        : t("actions.copiedPathsMany", { count: paths.length }),
      false,
      origin.ui,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
  }
}

export function openEntry(entry: FileEntry, targetPane?: PaneId) {
  if (entry.isDir) {
    navigate(entry.path, targetPane);
    return;
  }
  const inner = parseArchiveViewPath(entry.path);
  if (inner && inner.innerPath) {
    void openArchiveInnerEntry(inner.archivePath, inner.innerPath);
    return;
  }
  if (isBrowsableArchivePath(entry.path) && !is3mfPath(entry.path)) {
    navigate(archiveViewPath(entry.path), targetPane);
    return;
  }
  try {
    OsShell.openExternal(entry.path);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

/** Pins one or more local folder paths onto the Sidebar Favorites section. */
export async function pinFolderPaths(
  paths: readonly string[],
  origin: ActionOrigin = captureActionOrigin(),
): Promise<number> {
  if (paths.length === 0) return 0;

  let pinnedCount = 0;
  let alreadyPinned = 0;
  let skippedNonDir = 0;

  for (const p of paths) {
    try {
      const info = await FileSystem.inspectProperties(p);
      if (!info.isDir) {
        skippedNonDir += 1;
        continue;
      }
      if (isFavorite(info.path)) {
        alreadyPinned += 1;
      } else {
        toggleFavorite(info.path, info.name);
        pinnedCount += 1;
      }
    } catch {
      skippedNonDir += 1;
    }
  }

  if (pinnedCount > 0) {
    showNotice(
      pinnedCount === 1
        ? t("actions.pinnedOne")
        : t("actions.pinnedMany", { count: pinnedCount }),
      false,
      origin.ui,
    );
  } else if (alreadyPinned > 0) {
    showNotice(t("actions.alreadyPinned"), false, origin.ui, { tone: "info" });
  } else if (skippedNonDir > 0) {
    showNotice(t("actions.onlyFoldersPinned"), true, origin.ui);
  }
  return pinnedCount;
}

/** Pins externally dragged folders onto the Sidebar Favorites section. */
export async function pinDroppedFolders(uris: readonly string[]) {
  const origin = captureActionOrigin();
  await pinFolderPaths(fileUrlsToPaths(uris), origin);
}

/** Opens one or more local folder paths as new tab(s) in `origin`'s window. */
export async function openFolderPathsInTabs(
  paths: readonly string[],
  origin: ActionOrigin = captureActionOrigin(),
): Promise<number> {
  if (paths.length === 0) return 0;

  let openedCount = 0;
  let skippedNonDir = 0;

  for (const p of paths) {
    try {
      const info = await FileSystem.inspectProperties(p);
      if (!info.isDir) {
        skippedNonDir += 1;
        continue;
      }
      origin.tabs.openNewTab(info.path);
      openedCount += 1;
    } catch {
      skippedNonDir += 1;
    }
  }

  if (openedCount === 0 && skippedNonDir > 0) {
    showNotice(t("actions.onlyFoldersOpenedInTab"), true, origin.ui);
  }
  return openedCount;
}

/** Opens externally dragged folders onto the top Tab Bar as new tab(s). */
export async function openDroppedFoldersInTabs(uris: readonly string[]) {
  const origin = captureActionOrigin();
  await openFolderPathsInTabs(fileUrlsToPaths(uris), origin);
}

/** Applies a colored file tag to one or more local file/folder paths. */
export function tagPathsWithColor(
  paths: readonly string[],
  color: TagColor,
  origin: ActionOrigin = captureActionOrigin(),
): number {
  const valid = paths.filter((p) => Boolean(p) && !isArchiveView(p) && !isVirtualView(p));
  if (valid.length === 0) return 0;

  const added = addTagToPaths(valid, color);
  const tagName = localizedTagLabel(color);
  if (added > 0) {
    showNotice(
      added === 1
        ? t("actions.taggedOne", { tag: tagName })
        : t("actions.taggedMany", { count: added, tag: tagName }),
      false,
      origin.ui,
    );
  } else {
    showNotice(t("actions.alreadyTagged", { tag: tagName }), false, origin.ui);
  }
  return added;
}

/** Applies a colored file tag to externally dragged OS file/folder URIs dropped on a Sidebar tag row. */
export function tagDroppedUrisWithColor(uris: readonly string[], color: TagColor) {
  const origin = captureActionOrigin();
  tagPathsWithColor(fileUrlsToPaths(uris), color, origin);
}

/** Stages externally dragged OS file/folder URIs onto the File Shelf. */
export function addDroppedUrisToShelf(uris: readonly string[]) {
  const origin = captureActionOrigin();
  const paths = fileUrlsToPaths(uris);
  if (paths.length === 0) return;
  void addPathsToShelf(paths, origin);
}

/** Reveals a file or folder from DiskTree inside a new VeloFiles tab. */
export async function revealPathInExplorer(targetPath: string) {
  if (!targetPath) return;
  const originTabs = currentTabsStore();
  try {
    const info = await FileSystem.inspectProperties(targetPath);
    if (info.isDir) {
      originTabs.openNewTab(info.path);
      return;
    }
    const parent = info.parentPath ?? FileSystem.parentDir(info.path);
    if (parent) {
      originTabs.openNewTab(parent);
      originTabs.navigateAndSelect(parent, info.path);
    }
  } catch {
    const parent = FileSystem.parentDir(targetPath);
    if (parent) {
      originTabs.openNewTab(parent);
    }
  }
}

/** Cancels and releases all DiskTree background scans on app exit. */
export function cleanupDiskTreeScans() {
  clearAllDiskTreeSessions();
}

/** Triggers recursive size calculation for all visible folders in the target or active pane. */
export function calculateCurrentFolderSizes(pane?: PaneId, force = false) {
  const winId = currentWindowId();
  const p = pane ?? activePane();
  const dirs = paneVisibleEntries(p).filter((e) => e.isDir);
  if (dirs.length === 0) {
    showNotice(t("actions.noFoldersInView"));
    return;
  }
  calculateFolderSizes(dirs, { force, channel: `${winId}:${p}` });
}
