// File operations, clipboard, dialogs, and transient status notices.
import { batch, Clipboard, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";
import { FileSystem, type ArchiveFormat, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import { isFavorite, toggleFavorite } from "./prefs";
import {
  activePane,
  bumpRefreshTick,
  clearSelection,
  dualPaneEnabled,
  isVirtualView,
  navigate,
  paneState,
  primarySelectedEntry,
  refresh,
  selectedEntries,
  selectedPaths,
  selectOnly,
  updatePane,
  visibleEntries,
  type PaneId,
} from "./tabs";

export interface ClipboardState {
  mode: "copy" | "cut";
  paths: string[];
}

export type ExplorerDialog =
  | { kind: "newFolder" }
  | { kind: "newFile" }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "compress"; paths: string[]; defaultName: string; pane: PaneId };

export interface Notice {
  message: string;
  isError?: boolean;
}

const _clipboard = signal<ClipboardState | null>(null);
const _systemClipboardFiles = signal<string[]>([]);
const _dialog = signal<ExplorerDialog | null>(null);
const _quickLookEntry = signal<FileEntry | null>(null);
const _propertiesEntry = signal<FileEntry | null>(null);
const _notice = signal<Notice | null>(null);
const _activeTaskCount = signal(0);

let systemClipboardSignatureAtInternalCopy = "";
let progressErrorTimer: ReturnType<typeof setTimeout> | null = null;
let confirmingQuit = false;

/** Prompts before quitting if a background archive/file operation is still active. */
export async function confirmQuitIfBusy(): Promise<boolean> {
  if (_activeTaskCount() <= 0) return true;
  if (confirmingQuit) return false;
  confirmingQuit = true;
  try {
    const count = _activeTaskCount();
    const { action } = await AlertDialog.show({
      title: "File operation in progress",
      description:
        count === 1
          ? "VeloFiles is currently processing an archive operation. Quitting now may leave incomplete files."
          : `VeloFiles is currently running ${count} background file operations. Quitting now may leave incomplete files.`,
      actions: [
        { id: "stay", label: "Keep running", role: "cancel" },
        { id: "quit", label: "Quit anyway", role: "destructive" },
      ],
    });
    return action === "quit";
  } finally {
    confirmingQuit = false;
  }
}

/** Clears taskbar progress timers on application shutdown. */
export function cleanupActionResources() {
  if (progressErrorTimer) {
    clearTimeout(progressErrorTimer);
    progressErrorTimer = null;
  }
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  Window.get("main")?.set({ progress: null });
}

function pathListSignature(paths: readonly string[]): string {
  return paths.map((p) => p.toLowerCase()).join("\0");
}

/** Reads local files currently copied in the OS clipboard (e.g. from Windows Explorer). */
export async function refreshSystemClipboard(): Promise<string[]> {
  try {
    const uris = await Clipboard.readFiles();
    const paths = fileUrlsToPaths(uris);
    _systemClipboardFiles.set(paths);
    // If the user copied different files externally, let system clipboard supersede internal copy/cut.
    const sig = pathListSignature(paths);
    if (paths.length > 0 && _clipboard() && sig !== systemClipboardSignatureAtInternalCopy) {
      _clipboard.set(null);
    }
    return paths;
  } catch {
    return _systemClipboardFiles();
  }
}

function beginBackgroundTask() {
  if (progressErrorTimer) {
    clearTimeout(progressErrorTimer);
    progressErrorTimer = null;
  }
  _activeTaskCount.update((c) => c + 1);
  Window.get("main")?.set({ progress: { state: "indeterminate" } });
}

function endBackgroundTask(failed: boolean) {
  const remaining = Math.max(0, _activeTaskCount() - 1);
  _activeTaskCount.set(remaining);
  if (remaining > 0) return;

  const mainWin = Window.get("main");
  if (!mainWin) return;
  if (failed) {
    mainWin.set({ progress: { value: 1, state: "error" } });
    progressErrorTimer = setTimeout(() => {
      if (_activeTaskCount() === 0) {
        Window.get("main")?.set({ progress: null });
      }
      progressErrorTimer = null;
    }, 2500);
  } else {
    mainWin.set({ progress: null });
  }
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
function showNotice(message: string, isError = false) {
  if (noticeTimer) clearTimeout(noticeTimer);
  _notice.set({ message, isError });
  noticeTimer = setTimeout(() => {
    _notice.set(null);
    noticeTimer = null;
  }, 4000);
}

export const clipboard = () => _clipboard();
export const systemClipboardFiles = () => _systemClipboardFiles();
export const hasPasteableFiles = () =>
  (_clipboard()?.paths.length ?? 0) > 0 || _systemClipboardFiles().length > 0;
export const activeDialog = () => _dialog();
export const quickLookEntry = () => _quickLookEntry();
export const propertiesEntry = () => _propertiesEntry();
export const notice = () => _notice();
export const activeTaskCount = () => _activeTaskCount();

export function openProperties(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  _propertiesEntry.set(target);
}

export function closeProperties() {
  _propertiesEntry.set(null);
}

export function openQuickLook(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  _quickLookEntry.set(target);
}

export function closeQuickLook() {
  _quickLookEntry.set(null);
}

export function toggleQuickLook() {
  if (_quickLookEntry()) {
    _quickLookEntry.set(null);
  } else {
    openQuickLook();
  }
}

export function stepQuickLook(delta: -1 | 1) {
  const current = _quickLookEntry();
  if (!current) return;
  const list = visibleEntries();
  if (list.length <= 1) return;
  const idx = list.findIndex((e) => e.path === current.path);
  if (idx === -1) return;
  const next = list[(idx + delta + list.length) % list.length];
  batch(() => {
    _quickLookEntry.set(next);
    selectOnly(next.path);
  });
}

export function dismissNotice() {
  _notice.set(null);
}

export function openNewFolderDialog() {
  _dialog.set({ kind: "newFolder" });
}

export function openNewFileDialog() {
  _dialog.set({ kind: "newFile" });
}

export function openRenameDialog(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  _dialog.set({ kind: "rename", entry: target });
}

export function openCompressDialog(overridePaths?: string[], pane?: PaneId) {
  const p = pane ?? activePane();
  const targets = overridePaths ?? selectedPaths();
  if (targets.length === 0) return;
  const defaultName =
    targets.length === 1
      ? folderTitleFromPath(targets[0]).replace(/\.[^.]+$/, "") || "Archive"
      : "Archive";
  _dialog.set({ kind: "compress", paths: targets, defaultName, pane: p });
}

export function closeDialog() {
  _dialog.set(null);
}

export function openEntry(entry: FileEntry, targetPane?: PaneId) {
  if (entry.isDir) {
    navigate(entry.path, targetPane);
  } else {
    try {
      OsShell.openExternal(entry.path);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  }
}

export function createFolder(name: string): string | null {
  try {
    const pane = activePane();
    const created = FileSystem.createDir(paneState(pane).path, name);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [created] }));
      bumpRefreshTick();
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function createFile(name: string): string | null {
  try {
    const pane = activePane();
    const created = FileSystem.createFile(paneState(pane).path, name);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [created] }));
      bumpRefreshTick();
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function renameEntry(entry: FileEntry, newName: string): string | null {
  try {
    const pane = activePane();
    const renamed = FileSystem.renameEntry(entry.path, newName);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({ ...p, selectedPaths: [renamed] }));
      bumpRefreshTick();
    });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function copySelected(overridePaths?: string[]) {
  const paths = overridePaths ?? selectedPaths();
  if (paths.length === 0) return;
  systemClipboardSignatureAtInternalCopy = pathListSignature(_systemClipboardFiles());
  _clipboard.set({ mode: "copy", paths });
  showNotice(paths.length === 1 ? "1 item copied" : `${paths.length} items copied`);
}

export function cutSelected(overridePaths?: string[]) {
  const paths = overridePaths ?? selectedPaths();
  if (paths.length === 0) return;
  systemClipboardSignatureAtInternalCopy = pathListSignature(_systemClipboardFiles());
  _clipboard.set({ mode: "cut", paths });
  showNotice(paths.length === 1 ? "1 item cut" : `${paths.length} items cut`);
}

export async function pasteHere(targetPane?: PaneId) {
  const dest = paneState(targetPane ?? activePane()).path;
  if (!dest || isVirtualView(dest)) return;

  const sysPaths = await refreshSystemClipboard();
  const clip = _clipboard();

  try {
    if (clip && clip.paths.length > 0) {
      if (clip.mode === "copy") {
        FileSystem.copyEntries(clip.paths, dest);
      } else {
        FileSystem.moveEntries(clip.paths, dest);
        _clipboard.set(null);
      }
      refresh();
      return;
    }

    if (sysPaths.length > 0) {
      FileSystem.copyEntries(sysPaths, dest);
      refresh();
      showNotice(
        `Pasted ${sysPaths.length} ${sysPaths.length === 1 ? "item" : "items"} from system clipboard`,
      );
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function copyToOtherPane(sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled() || paths.length === 0) return;
  const other: PaneId = sourcePane === "left" ? "right" : "left";
  const dest = paneState(other).path;
  try {
    FileSystem.copyEntries(paths, dest);
    refresh();
    showNotice(
      `Copied ${paths.length} ${paths.length === 1 ? "item" : "items"} to ${folderTitleFromPath(dest)}`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function moveToOtherPane(sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled() || paths.length === 0) return;
  const other: PaneId = sourcePane === "left" ? "right" : "left";
  const dest = paneState(other).path;
  try {
    FileSystem.moveEntries(paths, dest);
    batch(() => {
      clearSelection(sourcePane);
      refresh();
    });
    showNotice(
      `Moved ${paths.length} ${paths.length === 1 ? "item" : "items"} to ${folderTitleFromPath(dest)}`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function isSameOrAncestor(sourcePath: string, destDir: string): boolean {
  const src = sourcePath.replace(/[\\/]+$/, "").toLowerCase();
  const dst = destDir.replace(/[\\/]+$/, "").toLowerCase();
  if (!src || !dst) return false;
  return src === dst || dst.startsWith(`${src}\\`) || dst.startsWith(`${src}/`);
}

/** Copies externally dragged local files (`onFileDrop` URIs) into `destDir`. */
export function importDroppedFiles(uris: readonly string[], destDir: string) {
  if (!destDir || isVirtualView(destDir)) return;
  const paths = fileUrlsToPaths(uris).filter((p) => !isSameOrAncestor(p, destDir));
  if (paths.length === 0) return;

  try {
    FileSystem.copyEntries(paths, destDir);
    refresh();
    showNotice(
      `Copied ${paths.length} ${paths.length === 1 ? "item" : "items"} to ${folderTitleFromPath(destDir)}`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

/** Pins externally dragged folders onto the Sidebar Favorites section. */
export async function pinDroppedFolders(uris: readonly string[]) {
  const paths = fileUrlsToPaths(uris);
  if (paths.length === 0) return;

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
      `Pinned ${pinnedCount} ${pinnedCount === 1 ? "folder" : "folders"} to Favorites`,
    );
  } else if (alreadyPinned > 0) {
    showNotice("Folder is already pinned to Favorites");
  } else if (skippedNonDir > 0) {
    showNotice("Only folders can be pinned to Favorites", true);
  }
}

export async function confirmDelete(overrideEntries?: FileEntry[], permanent = false) {
  const targets = overrideEntries ?? selectedEntries();
  if (targets.length === 0) return;

  const isSingle = targets.length === 1;
  const title = permanent
    ? isSingle
      ? `Delete “${targets[0].name}” permanently?`
      : `Delete ${targets.length} items permanently?`
    : isSingle
      ? `Move “${targets[0].name}” to Recycle Bin?`
      : `Move ${targets.length} items to Recycle Bin?`;

  const description = permanent
    ? "This permanently removes the selected items from disk and cannot be undone."
    : "You can restore these items later from the Recycle Bin.";

  const confirmLabel = permanent ? "Delete permanently" : "Move to Recycle Bin";

  const { action } = await AlertDialog.show({
    title,
    description,
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      { id: "delete", label: confirmLabel, role: "destructive" },
    ],
  });
  if (action !== "delete") return;
  try {
    const paths = targets.map((e) => e.path);
    if (permanent) {
      FileSystem.deleteEntries(paths);
    } else {
      OsShell.trashEntries(paths);
    }
    batch(() => {
      clearSelection();
      refresh();
    });
    showNotice(
      permanent
        ? `${targets.length} ${targets.length === 1 ? "item" : "items"} permanently deleted`
        : `${targets.length} ${targets.length === 1 ? "item" : "items"} moved to Recycle Bin`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}


export async function compressEntries(
  format: ArchiveFormat,
  overridePaths?: string[],
  archiveName?: string,
  pane?: PaneId,
) {
  const p = pane ?? activePane();
  const targets = overridePaths ?? selectedPaths();
  if (targets.length === 0) return;
  const destDir = paneState(p).path;
  const label = format === "sevenZ" ? "7z" : format === "tarGz" ? "TAR.GZ" : format === "tarXz" ? "TAR.XZ" : format.toUpperCase();
  showNotice(`Compressing to ${label}…`);
  beginBackgroundTask();
  let failed = false;
  try {
    const outPath = await FileSystem.compressEntries(
      targets,
      destDir,
      format,
      archiveName ?? null,
    );
    batch(() => {
      bumpRefreshTick();
      selectOnly(outPath, p);
    });
    showNotice(`Created “${folderTitleFromPath(outPath)}”`);
  } catch (err) {
    failed = true;
    showNotice(err instanceof Error ? err.message : String(err), true);
  } finally {
    endBackgroundTask(failed);
  }
}

export async function compressToZip(overridePaths?: string[], pane?: PaneId) {
  await compressEntries("zip", overridePaths, undefined, pane);
}

export async function extractArchiveEntry(
  entry: FileEntry,
  intoSubfolder: boolean,
  pane?: PaneId,
) {
  const p = pane ?? activePane();
  const destDir = paneState(p).path;
  showNotice(`Extracting “${entry.name}”…`);
  beginBackgroundTask();
  let failed = false;
  try {
    const outDir = await FileSystem.extractArchive(entry.path, destDir, intoSubfolder);
    batch(() => {
      bumpRefreshTick();
      if (intoSubfolder) {
        selectOnly(outDir, p);
      }
    });
    showNotice(
      intoSubfolder
        ? `Extracted to “${folderTitleFromPath(outDir)}”`
        : `Extracted “${entry.name}” here`,
    );
  } catch (err) {
    failed = true;
    showNotice(err instanceof Error ? err.message : String(err), true);
  } finally {
    endBackgroundTask(failed);
  }
}
