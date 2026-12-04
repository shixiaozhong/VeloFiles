// File operations, clipboard, dialogs, and transient status notices.
import { batch, Clipboard, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import { FileSystem, type ArchiveFormat, type FileEntry, type TransferPair, type TransferKind } from "explorer-fs";
import { OsShell } from "os-shell";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import { isFavorite, toggleFavorite } from "./prefs";
import { migrateMovedTags } from "./tags";
import {
  activePane,
  bumpRefreshTick,
  clearSelection,
  dualPaneEnabled,
  isNonDirectoryPath,
  isVirtualView,
  navigate,
  navigateAndSelect,
  openNewTab,
  paneState,
  primarySelectedEntry,
  refresh,
  removePathsFromSelection,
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

export interface UndoRecord {
  kind: TransferKind | "rename";
  pairs: TransferPair[];
  label: string;
}

const MAX_UNDO_STACK = 50;

const _clipboard = signal<ClipboardState | null>(null);
const _systemClipboardFiles = signal<string[]>([]);
const _dialog = signal<ExplorerDialog | null>(null);
const _quickLookEntry = signal<FileEntry | null>(null);
const _propertiesEntry = signal<FileEntry | null>(null);
const _notice = signal<Notice | null>(null);
const _activeTaskCount = signal(0);
const _undoStack = signal<UndoRecord[]>([]);
const _redoStack = signal<UndoRecord[]>([]);

function pushUndo(record: UndoRecord) {
  batch(() => {
    _undoStack.update((stack) => [...stack.slice(-(MAX_UNDO_STACK - 1)), record]);
    _redoStack.set([]);
  });
}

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
export const canUndo = () => _undoStack().length > 0;
export const canRedo = () => _redoStack().length > 0;
export const undoLabel = () => {
  const s = _undoStack();
  return s.length > 0 ? s[s.length - 1].label : "";
};
export const redoLabel = () => {
  const s = _redoStack();
  return s.length > 0 ? s[s.length - 1].label : "";
};

export function openInTerminal(targetPath?: string) {
  const path = targetPath ?? paneState(activePane()).path;
  if (!path || isNonDirectoryPath(path)) return;
  try {
    OsShell.openInTerminal(path);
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

export async function copyPathsToClipboard(overridePaths?: string[]) {
  const paths =
    overridePaths && overridePaths.length > 0
      ? overridePaths
      : selectedPaths().length > 0
        ? selectedPaths()
        : !isVirtualView(paneState(activePane()).path)
          ? [paneState(activePane()).path]
          : [];
  if (paths.length === 0) return;
  try {
    await Clipboard.writeText(paths.join("\n"));
    showNotice(
      paths.length === 1
        ? `Copied path “${folderTitleFromPath(paths[0])}”`
        : `Copied ${paths.length} paths to clipboard`,
    );
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function replayPair(kind: UndoRecord["kind"], pair: TransferPair, undo: boolean): TransferPair {
  if (kind === "copy") {
    if (undo) {
      FileSystem.deleteEntries([pair.to]);
      return pair;
    }
    const dest = FileSystem.parentDir(pair.to);
    if (!dest) throw new Error("Copy destination has no parent directory.");
    const result = FileSystem.transferEntries([pair.from], dest, "copy");
    if (result.error) throw new Error(result.error);
    return result.completed[0];
  }
  const from = undo ? pair.to : pair.from;
  const to = undo ? pair.from : pair.to;
  FileSystem.moveExact(from, to);
  return pair;
}

function replayHistory(direction: "undo" | "redo") {
  const undo = direction === "undo";
  const source = undo ? _undoStack : _redoStack;
  const target = undo ? _redoStack : _undoStack;
  const stack = source();
  const action = stack[stack.length - 1];
  if (!action) return;

  const pending = undo ? action.pairs.slice().reverse() : action.pairs;
  const completed: TransferPair[] = [];
  let failure: string | null = null;
  for (const pair of pending) {
    try {
      completed.push(replayPair(action.kind, pair, undo));
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  if (completed.length > 0) {
    const remaining = pending.slice(completed.length);
    if (undo) {
      completed.reverse();
      remaining.reverse();
    }
    batch(() => {
      const next = stack.slice(0, -1);
      if (remaining.length) next.push(historyRecord(action.kind, remaining));
      source.set(next);
      target.update((items) => [
        ...items.slice(-(MAX_UNDO_STACK - 1)),
        historyRecord(action.kind, completed),
      ]);
      if (action.kind !== "copy") {
        const moves = undo ? completed.map(({ from, to }) => ({ from: to, to: from })) : completed;
        migrateMovedTags(moves);
      }
      if (action.kind !== "copy" || undo) {
        removePathsFromSelection(completed.map((pair) => undo ? pair.to : pair.from));
      }
      if (action.kind === "rename") {
        selectOnly(undo ? completed[0].from : completed[0].to);
      }
      bumpRefreshTick();
    });
  }

  if (failure !== null) {
    showNotice(`Could not ${direction} ${action.label}: ${completed.length}/${pending.length} completed. ${failure}`, true);
  } else {
    showNotice(`${undo ? "Undid" : "Redid"} ${action.label}`);
  }
}

export function undoLastAction() {
  replayHistory("undo");
}

export function redoLastAction() {
  replayHistory("redo");
}

function historyRecord(kind: UndoRecord["kind"], pairs: TransferPair[]): UndoRecord {
  const first = pairs[0];
  let label = `${kind} ${pairs.length} items`;
  if (kind === "rename") {
    label = `rename “${folderTitleFromPath(first.from)}” → “${folderTitleFromPath(first.to)}”`;
  } else if (pairs.length === 1) {
    label = `${kind} “${folderTitleFromPath(first.to)}”`;
  }
  return { kind, pairs, label };
}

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
    if (renamed !== entry.path) {
      const pairs = [{ from: entry.path, to: renamed }];
      migrateMovedTags(pairs);
      pushUndo(historyRecord("rename", pairs));
    }
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({
        ...p,
        selectedPaths: [renamed],
        selectionAnchor: renamed,
        selectionFocus: renamed,
      }));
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

function transferEntries(kind: TransferKind, paths: string[], dest: string): TransferPair[] {
  if (!paths.length || !dest || isNonDirectoryPath(dest)) return [];
  const result = FileSystem.transferEntries(paths, dest, kind);
  const completed = result.completed;
  if (completed.length > 0) {
    batch(() => {
      if (kind === "move") {
        migrateMovedTags(completed);
        removePathsFromSelection(completed.map((pair) => pair.from));
      }
      pushUndo(historyRecord(kind, completed));
      bumpRefreshTick();
    });
  }
  const verb = kind === "copy" ? "Copied" : "Moved";
  if (result.error) {
    showNotice(`${verb} ${completed.length} of ${paths.length} items. ${result.error}`, true);
  } else {
    const count = completed.length;
    showNotice(`${verb} ${count} ${count === 1 ? "item" : "items"} to ${folderTitleFromPath(dest)}`);
  }
  return completed;
}

export async function pasteHere(targetPane?: PaneId) {
  const dest = paneState(targetPane ?? activePane()).path;
  if (!dest || isNonDirectoryPath(dest)) return;
  const clip = _clipboard();
  if (!clip) {
    transferEntries("copy", await refreshSystemClipboard(), dest);
    return;
  }
  const kind = clip.mode === "cut" ? "move" : "copy";
  const completed = transferEntries(kind, clip.paths, dest);
  if (clip.mode === "cut" && completed.length > 0) {
    const remaining = clip.paths.slice(completed.length);
    _clipboard.set(remaining.length ? { mode: "cut", paths: remaining } : null);
  }
}

function transferToOtherPane(kind: TransferKind, sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled()) return;
  const dest = paneState(sourcePane === "left" ? "right" : "left").path;
  transferEntries(kind, paths, dest);
}

export function copyToOtherPane(sourcePane: PaneId, paths: string[]) {
  transferToOtherPane("copy", sourcePane, paths);
}

export function moveToOtherPane(sourcePane: PaneId, paths: string[]) {
  transferToOtherPane("move", sourcePane, paths);
}

function isSameOrAncestor(sourcePath: string, destDir: string): boolean {
  const src = sourcePath.replace(/[\\/]+$/, "").toLowerCase();
  const dst = destDir.replace(/[\\/]+$/, "").toLowerCase();
  if (!src || !dst) return false;
  return src === dst || dst.startsWith(`${src}\\`) || dst.startsWith(`${src}/`);
}

/** Copies externally dragged local files (`onFileDrop` URIs) into `destDir`. */
export function importDroppedFiles(uris: readonly string[], destDir: string) {
  if (!destDir || isNonDirectoryPath(destDir)) return;
  const paths = fileUrlsToPaths(uris).filter((p) => !isSameOrAncestor(p, destDir));
  transferEntries("copy", paths, destDir);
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

/** Reveals a file or folder from DiskTree inside a new VeloFiles tab. */
export async function revealPathInExplorer(targetPath: string) {
  if (!targetPath) return;
  try {
    const info = await FileSystem.inspectProperties(targetPath);
    if (info.isDir) {
      openNewTab(info.path);
      return;
    }
    const parent = info.parentPath ?? FileSystem.parentDir(info.path);
    if (parent) {
      openNewTab(parent);
      navigateAndSelect(parent, info.path);
    }
  } catch {
    const parent = FileSystem.parentDir(targetPath);
    if (parent) {
      openNewTab(parent);
    }
  }
}

/** Cancels and releases all DiskTree background scans on app exit. */
export function cleanupDiskTreeScans() {
  DiskTree.cancelAll();
}
