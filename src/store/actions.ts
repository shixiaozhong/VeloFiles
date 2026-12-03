// File operations, clipboard, dialogs, and transient status notices.
import { batch, Clipboard, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";
import { FileSystem, type ArchiveFormat, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import { isFavorite, toggleFavorite } from "./prefs";
import { migrateTagsOnMove } from "./tags";
import {
  activePane,
  bumpRefreshTick,
  clearSelection,
  dualPaneEnabled,
  isNonDirectoryPath,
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

export type UndoRecord =
  | { kind: "rename"; from: string; to: string; label: string }
  | { kind: "move"; pairs: { from: string; to: string }[]; label: string }
  | { kind: "copy"; created: string[]; sources: string[]; destDir: string; label: string };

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

/** Reverses the most recent rename, move, or copy operation. */
export function undoLastAction() {
  const stack = _undoStack();
  if (stack.length === 0) return;
  const action = stack[stack.length - 1];
  try {
    if (action.kind === "rename") {
      FileSystem.moveExact(action.to, action.from);
      migrateTagsOnMove(action.to, action.from);
      batch(() => {
        _undoStack.set(stack.slice(0, -1));
        _redoStack.update((r) => [...r.slice(-(MAX_UNDO_STACK - 1)), action]);
        selectOnly(action.from);
        refresh();
      });
      showNotice(`Undid ${action.label}`);
      return;
    }
    if (action.kind === "move") {
      for (let i = action.pairs.length - 1; i >= 0; i -= 1) {
        const pair = action.pairs[i];
        FileSystem.moveExact(pair.to, pair.from);
        migrateTagsOnMove(pair.to, pair.from);
      }
      batch(() => {
        _undoStack.set(stack.slice(0, -1));
        _redoStack.update((r) => [...r.slice(-(MAX_UNDO_STACK - 1)), action]);
        clearSelection();
        refresh();
      });
      showNotice(`Undid ${action.label}`);
      return;
    }
    if (action.kind === "copy") {
      FileSystem.deleteEntries(action.created);
      batch(() => {
        _undoStack.set(stack.slice(0, -1));
        _redoStack.update((r) => [...r.slice(-(MAX_UNDO_STACK - 1)), action]);
        clearSelection();
        refresh();
      });
      showNotice(`Undid ${action.label}`);
    }
  } catch (err) {
    showNotice(
      `Could not undo ${action.label}: ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}

/** Re-applies the most recently undone rename, move, or copy operation. */
export function redoLastAction() {
  const stack = _redoStack();
  if (stack.length === 0) return;
  const action = stack[stack.length - 1];
  try {
    if (action.kind === "rename") {
      FileSystem.moveExact(action.from, action.to);
      migrateTagsOnMove(action.from, action.to);
      batch(() => {
        _redoStack.set(stack.slice(0, -1));
        _undoStack.update((u) => [...u.slice(-(MAX_UNDO_STACK - 1)), action]);
        selectOnly(action.to);
        refresh();
      });
      showNotice(`Redid ${action.label}`);
      return;
    }
    if (action.kind === "move") {
      for (const pair of action.pairs) {
        FileSystem.moveExact(pair.from, pair.to);
        migrateTagsOnMove(pair.from, pair.to);
      }
      batch(() => {
        _redoStack.set(stack.slice(0, -1));
        _undoStack.update((u) => [...u.slice(-(MAX_UNDO_STACK - 1)), action]);
        clearSelection();
        refresh();
      });
      showNotice(`Redid ${action.label}`);
      return;
    }
    if (action.kind === "copy") {
      const pairs = FileSystem.copyEntriesDetailed(action.sources, action.destDir);
      const updated: UndoRecord = {
        ...action,
        created: pairs.map((p) => p.to),
      };
      batch(() => {
        _redoStack.set(stack.slice(0, -1));
        _undoStack.update((u) => [...u.slice(-(MAX_UNDO_STACK - 1)), updated]);
        refresh();
      });
      showNotice(`Redid ${action.label}`);
    }
  } catch (err) {
    showNotice(
      `Could not redo ${action.label}: ${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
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
      migrateTagsOnMove(entry.path, renamed);
      pushUndo({
        kind: "rename",
        from: entry.path,
        to: renamed,
        label: `rename “${entry.name}” → “${folderTitleFromPath(renamed)}”`,
      });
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

export async function pasteHere(targetPane?: PaneId) {
  const dest = paneState(targetPane ?? activePane()).path;
  if (!dest || isNonDirectoryPath(dest)) return;

  const clip = _clipboard();

  try {
    if (clip && clip.paths.length > 0) {
      if (clip.mode === "copy") {
        const pairs = FileSystem.copyEntriesDetailed(clip.paths, dest);
        if (pairs.length > 0) {
          pushUndo({
            kind: "copy",
            created: pairs.map((p) => p.to),
            sources: clip.paths.slice(),
            destDir: dest,
            label:
              pairs.length === 1
                ? `copy “${folderTitleFromPath(pairs[0].to)}”`
                : `copy ${pairs.length} items`,
          });
        }
      } else {
        const pairs = FileSystem.moveEntriesDetailed(clip.paths, dest);
        if (pairs.length > 0) {
          pushUndo({
            kind: "move",
            pairs: pairs.map((p) => ({ from: p.from, to: p.to })),
            label:
              pairs.length === 1
                ? `move “${folderTitleFromPath(pairs[0].to)}”`
                : `move ${pairs.length} items`,
          });
        }
        _clipboard.set(null);
      }
      refresh();
      return;
    }

    const sysPaths = await refreshSystemClipboard();
    if (sysPaths.length > 0) {
      const pairs = FileSystem.copyEntriesDetailed(sysPaths, dest);
      if (pairs.length > 0) {
        pushUndo({
          kind: "copy",
          created: pairs.map((p) => p.to),
          sources: sysPaths.slice(),
          destDir: dest,
          label:
            pairs.length === 1
              ? `paste “${folderTitleFromPath(pairs[0].to)}”`
              : `paste ${pairs.length} items`,
        });
      }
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
    const pairs = FileSystem.copyEntriesDetailed(paths, dest);
    if (pairs.length > 0) {
      pushUndo({
        kind: "copy",
        created: pairs.map((p) => p.to),
        sources: paths.slice(),
        destDir: dest,
        label:
          pairs.length === 1
            ? `copy “${folderTitleFromPath(pairs[0].to)}”`
            : `copy ${pairs.length} items`,
      });
    }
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
    const pairs = FileSystem.moveEntriesDetailed(paths, dest);
    if (pairs.length > 0) {
      pushUndo({
        kind: "move",
        pairs: pairs.map((p) => ({ from: p.from, to: p.to })),
        label:
          pairs.length === 1
            ? `move “${folderTitleFromPath(pairs[0].to)}”`
            : `move ${pairs.length} items`,
      });
    }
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
  if (!destDir || isNonDirectoryPath(destDir)) return;
  const paths = fileUrlsToPaths(uris).filter((p) => !isSameOrAncestor(p, destDir));
  if (paths.length === 0) return;

  try {
    const pairs = FileSystem.copyEntriesDetailed(paths, destDir);
    if (pairs.length > 0) {
      pushUndo({
        kind: "copy",
        created: pairs.map((p) => p.to),
        sources: paths.slice(),
        destDir,
        label:
          pairs.length === 1
            ? `drop “${folderTitleFromPath(pairs[0].to)}”`
            : `drop ${pairs.length} items`,
      });
    }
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
