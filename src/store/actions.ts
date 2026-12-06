// File operations, clipboard, dialogs, and transient status notices.
import { batch, Clipboard, context, signal, type Signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";
import { currentWindowId, openWindows } from "./windows";
import {
  FileSystem,
  type ArchiveFormat,
  type ConflictPolicy,
  type FileEntry,
  type TransferKind,
  type TransferPair,
  type TransferPlanItem,
} from "explorer-fs";
import { OsShell } from "os-shell";
import { FilePreview } from "file-preview";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import { t } from "../i18n";
import {
  archiveViewPath,
  isArchiveView,
  isBrowsableArchivePath,
  parseArchiveViewPath,
} from "../archivePath";
import { isFavorite, toggleFavorite } from "./prefs";
import { calculateFolderSizes, cleanupFolderSizeJobs } from "./folderSizes";
import { migrateMovedTags } from "./tags";
import {
  activePane,
  bumpRefreshTick,
  bumpTrashVersion,
  clearAllDiskTreeSessions,
  clearSelection,
  currentPath,
  dualPaneEnabled,
  isNonDirectoryPath,
  isVirtualView,
  navigate,
  navigateAndSelect,
  openNewTab,
  paneState,
  paneVisibleEntries,
  primarySelectedEntry,
  refresh,
  removePathsFromSelection,
  selectedEntries,
  selectedPaths,
  selectOnly,
  setActivePane,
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
  | { kind: "batchRename"; entries: FileEntry[] }
  | { kind: "compress"; paths: string[]; defaultName: string; pane: PaneId };

export interface InlineRenameState {
  pane: PaneId;
  entry: FileEntry;
}

export interface Notice {
  message: string;
  isError?: boolean;
}

export interface UndoRecord {
  kind: TransferKind | "rename";
  pairs: TransferPair[];
  label: string;
}

export type ConflictChoice = "overwrite" | "skip" | "keepBoth" | "cancel";

export interface TransferConflictPrompt {
  kind: TransferKind;
  destDir: string;
  source: FileEntry;
  existing: FileEntry;
  conflictIndex: number;
  totalConflicts: number;
}

export type ActiveTransferKind = TransferKind | "compress" | "extract";

export interface ActiveTransferProgress {
  jobId: number;
  kind: ActiveTransferKind;
  destDir: string;
  targetLabel?: string;
  totalBytes: number;
  transferredBytes: number;
  totalItems: number;
  processedItems: number;
  currentName: string;
  bytesPerSec: number;
  cancelling: boolean;
}

const MAX_UNDO_STACK = 50;

export interface WindowActionUi {
  dialog: Signal<ExplorerDialog | null>;
  inlineRename: Signal<InlineRenameState | null>;
  inlineRenameDraft: Signal<string>;
  quickLookEntry: Signal<FileEntry | null>;
  propertiesEntry: Signal<FileEntry | null>;
  notice: Signal<Notice | null>;
  noticeTimer: ReturnType<typeof setTimeout> | null;
}

const _windowActionUis = new Map<string, WindowActionUi>();
const _windowActionUiCtx = context<WindowActionUi | null>(null);
export const WindowActionUiProvider = _windowActionUiCtx.Provider;

export function createWindowActionUi(): WindowActionUi {
  return {
    dialog: signal<ExplorerDialog | null>(null),
    inlineRename: signal<InlineRenameState | null>(null),
    inlineRenameDraft: signal(""),
    quickLookEntry: signal<FileEntry | null>(null),
    propertiesEntry: signal<FileEntry | null>(null),
    notice: signal<Notice | null>(null),
    noticeTimer: null,
  };
}

export function registerWindowActionUi(windowId: string, ui: WindowActionUi) {
  _windowActionUis.set(windowId, ui);
}

export function unregisterWindowActionUi(windowId: string, ui?: WindowActionUi) {
  const existing = _windowActionUis.get(windowId);
  if (ui && existing && existing !== ui) return;
  if (existing) {
    if (existing.noticeTimer) {
      clearTimeout(existing.noticeTimer);
      existing.noticeTimer = null;
    }
    _windowActionUis.delete(windowId);
  }
}

let fallbackActionUi: WindowActionUi | null = null;
function currentUi(): WindowActionUi {
  const fromCtx = _windowActionUiCtx();
  if (fromCtx) return fromCtx;
  const focused = _windowActionUis.get(currentWindowId());
  if (focused) return focused;
  const first = _windowActionUis.values().next().value;
  if (first) return first;
  if (!fallbackActionUi) fallbackActionUi = createWindowActionUi();
  return fallbackActionUi;
}

function setAllWindowsProgress(
  progress: { value?: number | null; state?: "normal" | "indeterminate" | "paused" | "error" } | null,
) {
  for (const w of openWindows()) {
    Window.get(w.id)?.set({ progress });
  }
}

const _clipboard = signal<ClipboardState | null>(null);
const _systemClipboardFiles = signal<string[]>([]);
const _dialog = Object.assign(() => currentUi().dialog(), {
  set: (v: ExplorerDialog | null) => currentUi().dialog.set(v),
});
const _inlineRename = Object.assign(() => currentUi().inlineRename(), {
  set: (v: InlineRenameState | null) => currentUi().inlineRename.set(v),
});
const _inlineRenameDraft = Object.assign(() => currentUi().inlineRenameDraft(), {
  set: (v: string) => currentUi().inlineRenameDraft.set(v),
});
const _quickLookEntry = Object.assign(() => currentUi().quickLookEntry(), {
  set: (v: FileEntry | null) => currentUi().quickLookEntry.set(v),
});
const _propertiesEntry = Object.assign(() => currentUi().propertiesEntry(), {
  set: (v: FileEntry | null) => currentUi().propertiesEntry.set(v),
});
const _notice = Object.assign(() => currentUi().notice(), {
  set: (v: Notice | null) => currentUi().notice.set(v),
});
const _activeTaskCount = signal(0);
const _undoStack = signal<UndoRecord[]>([]);
const _redoStack = signal<UndoRecord[]>([]);
const _conflictPrompt = signal<TransferConflictPrompt | null>(null);
const _activeTransfer = signal<ActiveTransferProgress | null>(null);
let conflictResolver: ((res: { choice: ConflictChoice; applyAll: boolean }) => void) | null = null;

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
      title: t("actions.quitBusyTitle"),
      description:
        count === 1
          ? t("actions.quitBusyDescOne")
          : t("actions.quitBusyDescMany", { count }),
      actions: [
        { id: "stay", label: t("actions.keepRunning"), role: "cancel" },
        { id: "quit", label: t("actions.quitAnyway"), role: "destructive" },
      ],
    });
    return action === "quit";
  } finally {
    confirmingQuit = false;
  }
}

/** Clears taskbar progress timers on application shutdown. */
export function cleanupActionResources() {
  cancelConflictPrompt();
  FileSystem.cancelAllTransferJobs();
  FileSystem.cancelAllArchiveJobs();
  cleanupFolderSizeJobs();
  _activeTransfer.set(null);
  if (progressErrorTimer) {
    clearTimeout(progressErrorTimer);
    progressErrorTimer = null;
  }
  for (const ui of _windowActionUis.values()) {
    if (ui.noticeTimer) {
      clearTimeout(ui.noticeTimer);
      ui.noticeTimer = null;
    }
  }
  setAllWindowsProgress(null);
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
  setAllWindowsProgress({ state: "indeterminate" });
}

function endBackgroundTask(failed: boolean) {
  const remaining = Math.max(0, _activeTaskCount() - 1);
  _activeTaskCount.set(remaining);
  if (remaining > 0) return;

  if (failed) {
    setAllWindowsProgress({ value: 1, state: "error" });
    progressErrorTimer = setTimeout(() => {
      if (_activeTaskCount() === 0) {
        setAllWindowsProgress(null);
      }
      progressErrorTimer = null;
    }, 2500);
  } else {
    setAllWindowsProgress(null);
  }
}

export function showNotice(message: string, isError = false) {
  const ui = currentUi();
  if (ui.noticeTimer) clearTimeout(ui.noticeTimer);
  ui.notice.set({ message, isError });
  ui.noticeTimer = setTimeout(() => {
    ui.notice.set(null);
    ui.noticeTimer = null;
  }, 4000);
}

export const clipboard = () => _clipboard();
export const conflictPrompt = () => _conflictPrompt();
export const activeTransfer = () => _activeTransfer();
export const systemClipboardFiles = () => _systemClipboardFiles();
export const hasPasteableFiles = () =>
  (_clipboard()?.paths.length ?? 0) > 0 || _systemClipboardFiles().length > 0;
export const activeDialog = () => _dialog();
export const inlineRename = () => _inlineRename();
export const inlineRenameDraft = () => _inlineRenameDraft();
export const setInlineRenameDraft = (value: string) => _inlineRenameDraft.set(value);
export const isInlineRenaming = (pane: PaneId, path: string) => {
  const cur = _inlineRename();
  return cur !== null && cur.pane === pane && cur.entry.path === path;
};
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
        ? t("actions.copiedPath", { path: paths[0] })
        : t("actions.copiedPathsMany", { count: paths.length }),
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
  let completed: TransferPair[] = [];
  let remaining: TransferPair[] = [];
  let failure: string | null = null;

  if (action.kind === "rename") {
    try {
      const renameInputs = pending.map((pair) => ({
        from: undo ? pair.to : pair.from,
        toName: folderTitleFromPath(undo ? pair.from : pair.to),
      }));
      const executed = executeTwoPhaseRenames(renameInputs);
      completed = undo
        ? executed.map((ex) => ({ from: ex.to, to: ex.from }))
        : executed;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
  } else {
    for (const pair of pending) {
      try {
        completed.push(replayPair(action.kind, pair, undo));
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
        break;
      }
    }
    if (completed.length > 0) {
      remaining = pending.slice(completed.length);
    }
  }

  if (completed.length > 0) {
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
        const nextPaths = completed.map((pair) => (undo ? pair.from : pair.to));
        updatePane(activePane(), (p) => ({
          ...p,
          selectedPaths: nextPaths,
          selectionAnchor: nextPaths[0] ?? null,
          selectionFocus: nextPaths[0] ?? null,
        }));
      }
      bumpRefreshTick();
    });
  }

  if (failure !== null) {
    showNotice(
      undo
        ? t("actions.undoFailed", {
            action: action.label,
            done: completed.length,
            total: pending.length,
            error: failure,
          })
        : t("actions.redoFailed", {
            action: action.label,
            done: completed.length,
            total: pending.length,
            error: failure,
          }),
      true,
    );
  } else {
    showNotice(
      undo
        ? t("actions.undid", { action: action.label })
        : t("actions.redid", { action: action.label }),
    );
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
  let label = "";
  if (kind === "rename") {
    label =
      pairs.length === 1
        ? t("actions.histRenameOne", {
            from: folderTitleFromPath(first.from),
            to: folderTitleFromPath(first.to),
          })
        : t("actions.histBatchRename", { count: pairs.length });
  } else if (kind === "copy") {
    label =
      pairs.length === 1
        ? t("actions.histCopyOne", { name: folderTitleFromPath(first.to) })
        : t("actions.histCopyMany", { count: pairs.length });
  } else {
    label =
      pairs.length === 1
        ? t("actions.histMoveOne", { name: folderTitleFromPath(first.to) })
        : t("actions.histMoveMany", { count: pairs.length });
  }
  return { kind, pairs, label };
}

export function openProperties(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  _propertiesEntry.set(target);
}

export async function openFolderProperties(folderPath: string) {
  if (!folderPath || isNonDirectoryPath(folderPath)) return;
  try {
    const entries = await FileSystem.statEntries([folderPath]);
    if (entries.length > 0) {
      _propertiesEntry.set(entries[0]);
      return;
    }
  } catch {
    // Fall back to synthetic folder entry below.
  }
  _propertiesEntry.set({
    name: folderTitleFromPath(folderPath),
    path: folderPath,
    isDir: true,
    size: 0,
    modifiedMs: 0,
    extension: "",
    kind: "folder",
    isHidden: false,
  });
}

export function closeProperties() {
  _propertiesEntry.set(null);
}

function isQuickLookDisabled(entry: FileEntry): boolean {
  return !entry.isDir && isBrowsableArchivePath(entry.path);
}

export function openQuickLook(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target || isQuickLookDisabled(target)) return;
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
  for (let step = 1; step <= list.length; step++) {
    const candidate = list[((idx + delta * step) % list.length + list.length) % list.length];
    if (!isQuickLookDisabled(candidate)) {
      if (candidate.path === current.path) return;
      batch(() => {
        _quickLookEntry.set(candidate);
        selectOnly(candidate.path);
      });
      return;
    }
  }
}

export function dismissNotice() {
  _notice.set(null);
}

export function openNewFolderDialog() {
  if (isNonDirectoryPath(currentPath())) return;
  _dialog.set({ kind: "newFolder" });
}

export function openNewFileDialog() {
  if (isNonDirectoryPath(currentPath())) return;
  _dialog.set({ kind: "newFile" });
}

export function startInlineRename(entry?: FileEntry, pane?: PaneId) {
  const p = pane ?? activePane();
  const curPath = paneState(p).path;
  if (isArchiveView(curPath) || isVirtualView(curPath)) return;
  const target = entry ?? primarySelectedEntry();
  if (!target || isArchiveView(target.path)) return;
  batch(() => {
    _dialog.set(null);
    selectOnly(target.path, p);
    _inlineRenameDraft.set(target.name);
    _inlineRename.set({ pane: p, entry: target });
  });
}

export function cancelInlineRename() {
  batch(() => {
    _inlineRename.set(null);
    _inlineRenameDraft.set("");
  });
}

export function commitInlineRename(rawName?: string): boolean {
  const target = _inlineRename();
  if (!target) return false;
  const next = (rawName ?? _inlineRenameDraft()).trim();
  batch(() => {
    _inlineRename.set(null);
    _inlineRenameDraft.set("");
  });
  if (!next || next === target.entry.name) {
    return true;
  }
  const err = renameEntry(target.entry, next, target.pane);
  if (err) {
    showNotice(err, true);
    return false;
  }
  return true;
}

export function openRenameDialog(entry?: FileEntry, pane?: PaneId) {
  const p = pane ?? activePane();
  if (isArchiveView(paneState(p).path) || isVirtualView(paneState(p).path)) return;
  if (!entry) {
    const sel = selectedEntries();
    if (sel.length >= 2) {
      _dialog.set({ kind: "batchRename", entries: sel });
      return;
    }
    const target = primarySelectedEntry();
    if (!target || isArchiveView(target.path)) return;
    startInlineRename(target, p);
    return;
  }
  if (isArchiveView(entry.path)) return;
  startInlineRename(entry, p);
}

export function openBatchRenameDialog(entries?: FileEntry[]) {
  const targets = entries ?? selectedEntries();
  if (targets.length >= 2) {
    _dialog.set({ kind: "batchRename", entries: targets });
  } else if (targets.length === 1) {
    startInlineRename(targets[0]);
  }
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

/** Extracts a single inner archive entry to temp and opens it with the default OS app. */
export async function openArchiveInnerEntry(archivePath: string, innerPath: string) {
  if (!archivePath || !innerPath) return;
  showNotice(t("actions.openingInner", { name: folderTitleFromPath(innerPath) }));
  try {
    const tempFile = await FilePreview.extractEntryToTemp(archivePath, innerPath);
    OsShell.openExternal(tempFile);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

/** Opens an archive file (`.zip`, `.7z`, `.3mf`) as a browsable virtual folder. */
export function openArchiveInExplorer(archivePath: string, newTab = false, targetPane?: PaneId) {
  if (!archivePath || !isBrowsableArchivePath(archivePath)) return;
  const viewPath = archiveViewPath(archivePath);
  if (newTab) {
    openNewTab(viewPath);
  } else {
    navigate(viewPath, targetPane);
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
  if (isBrowsableArchivePath(entry.path)) {
    navigate(archiveViewPath(entry.path), targetPane);
    return;
  }
  try {
    OsShell.openExternal(entry.path);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

export function createFolder(name: string): string | null {
  try {
    const pane = activePane();
    const curPath = paneState(pane).path;
    if (isNonDirectoryPath(curPath)) {
      return t("actions.cannotCreateInView");
    }
    const created = FileSystem.createDir(curPath, name);
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({
        ...p,
        selectedPaths: [created],
        selectionAnchor: created,
        selectionFocus: created,
      }));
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

let batchTempSeq = 1;

function executeTwoPhaseRenames(items: { from: string; toName: string }[]): TransferPair[] {
  if (items.length === 0) return [];
  const staged: { originalFrom: string; tempPath: string; toName: string }[] = [];
  const stamp = Date.now();
  try {
    for (let i = 0; i < items.length; i++) {
      const { from, toName } = items[i];
      const tempName = `.velofiles_batch_tmp_${stamp}_${i}_${batchTempSeq++}`;
      const tempPath = FileSystem.renameEntry(from, tempName);
      staged.push({ originalFrom: from, tempPath, toName });
    }
  } catch (err) {
    for (let i = staged.length - 1; i >= 0; i--) {
      const s = staged[i];
      try {
        FileSystem.renameEntry(s.tempPath, folderTitleFromPath(s.originalFrom));
      } catch {
        // Best-effort rollback
      }
    }
    throw err;
  }

  const finished: { originalFrom: string; tempPath: string; finalPath: string }[] = [];
  try {
    for (const s of staged) {
      const finalPath = FileSystem.renameEntry(s.tempPath, s.toName);
      finished.push({ originalFrom: s.originalFrom, tempPath: s.tempPath, finalPath });
    }
    return finished.map((f) => ({ from: f.originalFrom, to: f.finalPath }));
  } catch (err) {
    for (let i = finished.length - 1; i >= 0; i--) {
      const f = finished[i];
      try {
        f.tempPath = FileSystem.renameEntry(
          f.finalPath,
          `.velofiles_batch_rb_${stamp}_${i}_${batchTempSeq++}`,
        );
      } catch {
        try {
          FileSystem.renameEntry(f.finalPath, folderTitleFromPath(f.originalFrom));
          f.tempPath = "";
        } catch {
          // Best-effort rollback
        }
      }
    }
    for (let i = staged.length - 1; i >= finished.length; i--) {
      const s = staged[i];
      try {
        FileSystem.renameEntry(s.tempPath, folderTitleFromPath(s.originalFrom));
      } catch {
        // Best-effort rollback
      }
    }
    for (let i = finished.length - 1; i >= 0; i--) {
      const f = finished[i];
      if (!f.tempPath) continue;
      try {
        FileSystem.renameEntry(f.tempPath, folderTitleFromPath(f.originalFrom));
      } catch {
        // Best-effort rollback
      }
    }
    throw err;
  }
}

export function batchRenameEntries(renames: { entry: FileEntry; newName: string }[]): string | null {
  const changing = renames.filter((r) => r.entry.name !== r.newName);
  if (changing.length === 0) {
    _dialog.set(null);
    return null;
  }
  try {
    const pane = activePane();
    const pairs = executeTwoPhaseRenames(
      changing.map((r) => ({ from: r.entry.path, toName: r.newName })),
    );
    const pairMap = new Map(pairs.map((p) => [p.from.toLowerCase(), p.to]));
    const nextPaths = renames.map((r) => pairMap.get(r.entry.path.toLowerCase()) ?? r.entry.path);
    migrateMovedTags(pairs);
    pushUndo(historyRecord("rename", pairs));
    batch(() => {
      _dialog.set(null);
      updatePane(pane, (p) => ({
        ...p,
        selectedPaths: nextPaths,
        selectionAnchor: nextPaths[0] ?? null,
        selectionFocus: nextPaths[0] ?? null,
      }));
      bumpRefreshTick();
    });
    showNotice(
      pairs.length === 1
        ? t("actions.renamedOne")
        : t("actions.renamedMany", { count: pairs.length }),
    );
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export function renameEntry(
  entry: FileEntry,
  newName: string,
  targetPane?: PaneId,
): string | null {
  try {
    const pane = targetPane ?? activePane();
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
  const paths = (overridePaths ?? selectedPaths()).filter((p) => !isArchiveView(p));
  if (paths.length === 0) return;
  systemClipboardSignatureAtInternalCopy = pathListSignature(_systemClipboardFiles());
  _clipboard.set({ mode: "copy", paths });
  showNotice(
    paths.length === 1
      ? t("actions.copiedOne")
      : t("actions.copiedMany", { count: paths.length }),
  );
}

export function cutSelected(overridePaths?: string[]) {
  const paths = (overridePaths ?? selectedPaths()).filter((p) => !isArchiveView(p));
  if (paths.length === 0) return;
  systemClipboardSignatureAtInternalCopy = pathListSignature(_systemClipboardFiles());
  _clipboard.set({ mode: "cut", paths });
  showNotice(
    paths.length === 1
      ? t("actions.cutOne")
      : t("actions.cutMany", { count: paths.length }),
  );
}

export function resolveConflictPrompt(choice: ConflictChoice, applyAll = false) {
  const resolve = conflictResolver;
  conflictResolver = null;
  _conflictPrompt.set(null);
  resolve?.({ choice, applyAll });
}

export function cancelConflictPrompt() {
  resolveConflictPrompt("cancel", false);
}

function askConflictResolution(
  prompt: TransferConflictPrompt,
): Promise<{ choice: ConflictChoice; applyAll: boolean }> {
  return new Promise((resolve) => {
    conflictResolver = resolve;
    _conflictPrompt.set(prompt);
  });
}

function normalizeDirKey(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

function joinDestPath(destDir: string, name: string): string {
  const sep = destDir.includes("/") && !destDir.includes("\\") ? "/" : "\\";
  return `${destDir.replace(/[\\/]+$/, "")}${sep}${name}`;
}

interface TransferBatchOutcome {
  completed: TransferPair[];
  processedCount: number;
  cancelled: boolean;
  error: string | null;
}

export function cancelActiveTransfer() {
  const cur = _activeTransfer();
  if (!cur || cur.cancelling) return;
  _activeTransfer.set({ ...cur, cancelling: true });
  if (cur.kind === "compress" || cur.kind === "extract") {
    FileSystem.cancelArchiveJob(cur.jobId);
  } else {
    FileSystem.cancelTransferJob(cur.jobId);
  }
}

const TRANSFER_POLL_MS = 40;

async function transferEntries(
  kind: TransferKind,
  paths: string[],
  dest: string,
): Promise<TransferBatchOutcome> {
  if (!paths.length || !dest || isNonDirectoryPath(dest)) {
    return { completed: [], processedCount: 0, cancelled: false, error: null };
  }
  if (_conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true);
    return { completed: [], processedCount: 0, cancelled: false, error: null };
  }
  if (_activeTransfer()) {
    showNotice(t("actions.transferInProgress"), true);
    return { completed: [], processedCount: 0, cancelled: false, error: null };
  }

  const destKey = normalizeDirKey(dest);
  const probePaths = new Set<string>();
  const expectedDestByIndex: (string | null)[] = paths.map((src) => {
    probePaths.add(src);
    const parent = FileSystem.parentDir(src) ?? "";
    if (normalizeDirKey(parent) === destKey) return null;
    const dstPath = joinDestPath(dest, folderTitleFromPath(src));
    probePaths.add(dstPath);
    return dstPath;
  });

  const stats = await FileSystem.statEntries(Array.from(probePaths));
  const statByPath = new Map<string, FileEntry>();
  for (const entry of stats) {
    statByPath.set(entry.path.toLowerCase(), entry);
  }

  let totalConflicts = 0;
  for (let i = 0; i < paths.length; i++) {
    const dstPath = expectedDestByIndex[i];
    if (!dstPath) continue;
    if (statByPath.has(paths[i].toLowerCase()) && statByPath.has(dstPath.toLowerCase())) {
      totalConflicts += 1;
    }
  }

  // Stage 1: Resolve all conflict choices before launching background I/O.
  const plan: TransferPlanItem[] = [];
  let applyAllPolicy: ConflictPolicy | null = null;
  let seenConflicts = 0;

  for (let i = 0; i < paths.length; i++) {
    const src = paths[i];
    const dstPath = expectedDestByIndex[i];
    const sameDir = dstPath === null;

    if (sameDir && kind === "move") {
      plan.push({ source: src, policy: "skip" });
      continue;
    }

    let policy: ConflictPolicy = "keepBoth";
    if (!sameDir && dstPath) {
      const srcEntry = statByPath.get(src.toLowerCase());
      const existingEntry = statByPath.get(dstPath.toLowerCase());
      if (srcEntry && existingEntry) {
        seenConflicts += 1;
        if (applyAllPolicy) {
          policy = applyAllPolicy;
        } else {
          const res = await askConflictResolution({
            kind,
            destDir: dest,
            source: srcEntry,
            existing: existingEntry,
            conflictIndex: seenConflicts,
            totalConflicts,
          });
          if (res.choice === "cancel") {
            showNotice(t("actions.transferCancelled"));
            return { completed: [], processedCount: 0, cancelled: true, error: null };
          }
          policy = res.choice;
          if (res.applyAll) {
            applyAllPolicy = policy;
          }
        }
      }
    }
    plan.push({ source: src, policy });
  }

  // Stage 2: Execute chunked copy/move in background thread and stream progress.
  let jobId = 0;
  try {
    jobId = FileSystem.startTransferJob(plan, dest, kind);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showNotice(msg, true);
    return { completed: [], processedCount: 0, cancelled: false, error: msg };
  }

  beginBackgroundTask();
  const startedAt = Date.now();
  let finalSnap: ReturnType<typeof FileSystem.pollTransferJob> = null;

  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const snap = FileSystem.pollTransferJob(jobId);
      if (!snap) {
        finalSnap = null;
        break;
      }
      finalSnap = snap;
      if (snap.state !== "running") {
        break;
      }
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const bytesPerSec = snap.transferredBytes > 0 ? snap.transferredBytes / elapsedSec : 0;
      _activeTransfer.set({
        jobId,
        kind,
        destDir: dest,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.transferredBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        cancelling: _activeTransfer()?.cancelling ?? false,
      });
      if (snap.totalBytes > 0) {
        const value = Math.max(0, Math.min(1, snap.transferredBytes / snap.totalBytes));
        setAllWindowsProgress({ value, state: "normal" });
      }
    }
  } finally {
    FileSystem.releaseTransferJob(jobId);
    _activeTransfer.set(null);
    endBackgroundTask(finalSnap?.state === "error");
  }

  if (!finalSnap) {
    showNotice(t("actions.transferCancelled"));
    return { completed: [], processedCount: 0, cancelled: true, error: null };
  }

  const completed = finalSnap.completed;
  const overwrittenSet = new Set(
    finalSnap.overwrittenDestinations.map((p) => p.toLowerCase()),
  );
  const undoablePairs = completed.filter(
    (pair) => !overwrittenSet.has(pair.to.toLowerCase()),
  );
  const overwrittenCount = finalSnap.overwrittenDestinations.length;
  const skippedCount = finalSnap.skippedCount;
  const processedCount = finalSnap.processedItems;
  const cancelled = finalSnap.state === "cancelled";
  const error = finalSnap.error ?? null;

  if (completed.length > 0) {
    batch(() => {
      if (kind === "move") {
        migrateMovedTags(completed);
        removePathsFromSelection(completed.map((pair) => pair.from));
      }
      if (undoablePairs.length > 0) {
        pushUndo(historyRecord(kind, undoablePairs));
      }
      bumpRefreshTick();
    });
  }

  if (error) {
    showNotice(
      kind === "copy"
        ? t("actions.copiedPartialError", {
            done: completed.length,
            total: paths.length,
            error,
          })
        : t("actions.movedPartialError", {
            done: completed.length,
            total: paths.length,
            error,
          }),
      true,
    );
  } else if (cancelled) {
    if (completed.length === 0) {
      showNotice(t("actions.transferCancelled"));
    } else if (kind === "copy") {
      showNotice(
        completed.length === 1
          ? t("actions.copiedBeforeCancelOne")
          : t("actions.copiedBeforeCancelMany", { count: completed.length }),
      );
    } else {
      showNotice(
        completed.length === 1
          ? t("actions.movedBeforeCancelOne")
          : t("actions.movedBeforeCancelMany", { count: completed.length }),
      );
    }
  } else if (completed.length === 0 && skippedCount > 0) {
    showNotice(
      skippedCount === 1
        ? t("actions.skippedOne")
        : t("actions.skippedMany", { count: skippedCount }),
    );
  } else if (completed.length > 0) {
    const details: string[] = [];
    if (overwrittenCount > 0) details.push(t("actions.replacedDetail", { count: overwrittenCount }));
    if (skippedCount > 0) details.push(t("actions.skippedDetail", { count: skippedCount }));
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    const destName = folderTitleFromPath(dest);
    if (kind === "copy") {
      showNotice(
        completed.length === 1
          ? t("actions.copiedToOne", { dest: destName, suffix })
          : t("actions.copiedToMany", { count: completed.length, dest: destName, suffix }),
      );
    } else {
      showNotice(
        completed.length === 1
          ? t("actions.movedToOne", { dest: destName, suffix })
          : t("actions.movedToMany", { count: completed.length, dest: destName, suffix }),
      );
    }
  }

  return { completed, processedCount, cancelled, error };
}

export async function pasteHere(targetPane?: PaneId) {
  const dest = paneState(targetPane ?? activePane()).path;
  if (!dest || isNonDirectoryPath(dest)) return;
  const clip = _clipboard();
  if (!clip) {
    await transferEntries("copy", await refreshSystemClipboard(), dest);
    return;
  }
  const kind = clip.mode === "cut" ? "move" : "copy";
  const result = await transferEntries(kind, clip.paths, dest);
  if (clip.mode === "cut" && result.processedCount > 0) {
    const remaining = clip.paths.slice(result.processedCount);
    _clipboard.set(remaining.length ? { mode: "cut", paths: remaining } : null);
  }
}

function transferToOtherPane(kind: TransferKind, sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled()) return;
  const dest = paneState(sourcePane === "left" ? "right" : "left").path;
  void transferEntries(kind, paths, dest);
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

/** Drops internally dragged local or virtual-archive items (`dragDrop`) onto `destDir`. */
export function dropEntriesToFolder(kind: TransferKind, paths: string[], destDir: string) {
  if (!destDir || isNonDirectoryPath(destDir) || paths.length === 0) return;

  // Dragging entries out of a read-only archive view onto a real folder extracts directly into destDir
  if (paths.every((p) => isArchiveView(p))) {
    void extractSelectedArchiveItems(paths, destDir);
    return;
  }

  const validPaths = paths.filter((p) => !isArchiveView(p) && !isSameOrAncestor(p, destDir));
  if (validPaths.length > 0) {
    void transferEntries(kind, validPaths, destDir);
  }
}

/** Copies externally dragged local files (`onFileDrop` URIs) into `destDir`. */
export function importDroppedFiles(uris: readonly string[], destDir: string) {
  if (!destDir || isNonDirectoryPath(destDir)) return;
  const paths = fileUrlsToPaths(uris).filter((p) => !isSameOrAncestor(p, destDir));
  void transferEntries("copy", paths, destDir);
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
      pinnedCount === 1
        ? t("actions.pinnedOne")
        : t("actions.pinnedMany", { count: pinnedCount }),
    );
  } else if (alreadyPinned > 0) {
    showNotice(t("actions.alreadyPinned"));
  } else if (skippedNonDir > 0) {
    showNotice(t("actions.onlyFoldersPinned"), true);
  }
}

export async function confirmDelete(overrideEntries?: FileEntry[], permanent = false) {
  const targets = overrideEntries ?? selectedEntries();
  if (targets.length === 0) return;
  if (targets.some((e) => isArchiveView(e.path))) return;

  const isSingle = targets.length === 1;
  const title = permanent
    ? isSingle
      ? t("actions.deletePermOneTitle", { name: targets[0].name })
      : t("actions.deletePermManyTitle", { count: targets.length })
    : isSingle
      ? t("actions.trashOneTitle", { name: targets[0].name })
      : t("actions.trashManyTitle", { count: targets.length });

  const description = permanent ? t("actions.deletePermDesc") : t("actions.trashDesc");

  const confirmLabel = permanent ? t("common.deletePermanently") : t("common.moveToRecycleBin");

  const { action } = await AlertDialog.show({
    title,
    description,
    actions: [
      { id: "cancel", label: t("common.cancel"), role: "cancel" },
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
      bumpTrashVersion();
    }
    batch(() => {
      clearSelection();
      refresh();
    });
    showNotice(
      permanent
        ? targets.length === 1
          ? t("actions.deletedPermOne")
          : t("actions.deletedPermMany", { count: targets.length })
        : targets.length === 1
          ? t("actions.trashedOne")
          : t("actions.trashedMany", { count: targets.length }),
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
  if (_conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true);
    return;
  }
  if (_activeTransfer()) {
    showNotice(t("actions.anotherOpInProgress"), true);
    return;
  }

  const destDir = paneState(p).path;
  const label =
    format === "sevenZ"
      ? "7z"
      : format === "tarGz"
        ? "TAR.GZ"
        : format === "tarXz"
          ? "TAR.XZ"
          : format.toUpperCase();

  let jobId = 0;
  try {
    jobId = FileSystem.startCompressJob(targets, destDir, format, archiveName ?? null);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
    return;
  }

  beginBackgroundTask();
  const startedAt = Date.now();
  let finalSnap: ReturnType<typeof FileSystem.pollArchiveJob> = null;

  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const snap = FileSystem.pollArchiveJob(jobId);
      if (!snap) {
        finalSnap = null;
        break;
      }
      finalSnap = snap;
      if (snap.state !== "running") {
        break;
      }
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const bytesPerSec = snap.processedBytes > 0 ? snap.processedBytes / elapsedSec : 0;
      _activeTransfer.set({
        jobId,
        kind: "compress",
        destDir,
        targetLabel: label,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.processedBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        cancelling: _activeTransfer()?.cancelling ?? false,
      });
      if (snap.totalBytes > 0 || snap.totalItems > 0) {
        const value =
          snap.totalBytes > 0
            ? Math.max(0, Math.min(1, snap.processedBytes / snap.totalBytes))
            : Math.max(0, Math.min(1, snap.processedItems / snap.totalItems));
        setAllWindowsProgress({ value, state: "normal" });
      }
    }
  } finally {
    FileSystem.releaseArchiveJob(jobId);
    _activeTransfer.set(null);
    endBackgroundTask(finalSnap?.state === "error");
  }

  if (!finalSnap || finalSnap.state === "cancelled") {
    showNotice(t("actions.compressionCancelled"));
    return;
  }
  if (finalSnap.state === "error") {
    showNotice(finalSnap.error ?? t("actions.compressionFailed"), true);
    return;
  }

  const outPath = finalSnap.outputPath;
  batch(() => {
    bumpRefreshTick();
    if (outPath) {
      selectOnly(outPath, p);
    }
  });
  showNotice(
    outPath
      ? t("actions.createdNamed", { name: folderTitleFromPath(outPath) })
      : t("actions.createdArchive", { format: label }),
  );
}

export async function compressToZip(overridePaths?: string[], pane?: PaneId) {
  await compressEntries("zip", overridePaths, undefined, pane);
}

export async function extractArchiveEntry(
  entry: FileEntry,
  intoSubfolder: boolean,
  pane?: PaneId,
  overrideDestDir?: string,
) {
  const p = pane ?? activePane();
  if (_conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true);
    return;
  }
  if (_activeTransfer()) {
    showNotice(t("actions.anotherOpInProgress"), true);
    return;
  }

  const panePath = paneState(p).path;
  const fallbackParent = FileSystem.parentDir(entry.path) ?? "";
  const destDir =
    overrideDestDir ?? (isNonDirectoryPath(panePath) ? fallbackParent : panePath);
  if (!destDir) {
    showNotice(t("actions.noExtractDest"), true);
    return;
  }
  let jobId = 0;
  try {
    jobId = FileSystem.startExtractJob(entry.path, destDir, intoSubfolder);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
    return;
  }

  beginBackgroundTask();
  const startedAt = Date.now();
  let finalSnap: ReturnType<typeof FileSystem.pollArchiveJob> = null;

  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const snap = FileSystem.pollArchiveJob(jobId);
      if (!snap) {
        finalSnap = null;
        break;
      }
      finalSnap = snap;
      if (snap.state !== "running") {
        break;
      }
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const bytesPerSec = snap.processedBytes > 0 ? snap.processedBytes / elapsedSec : 0;
      _activeTransfer.set({
        jobId,
        kind: "extract",
        destDir,
        targetLabel: entry.name,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.processedBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        cancelling: _activeTransfer()?.cancelling ?? false,
      });
      if (snap.totalBytes > 0 || snap.totalItems > 0) {
        const value =
          snap.totalBytes > 0
            ? Math.max(0, Math.min(1, snap.processedBytes / snap.totalBytes))
            : Math.max(0, Math.min(1, snap.processedItems / snap.totalItems));
        setAllWindowsProgress({ value, state: "normal" });
      }
    }
  } finally {
    FileSystem.releaseArchiveJob(jobId);
    _activeTransfer.set(null);
    endBackgroundTask(finalSnap?.state === "error");
  }

  if (!finalSnap || finalSnap.state === "cancelled") {
    showNotice(t("actions.extractionCancelled"));
    return;
  }
  if (finalSnap.state === "error") {
    showNotice(finalSnap.error ?? t("actions.extractionFailed"), true);
    return;
  }

  const outDir = finalSnap.outputPath;
  batch(() => {
    bumpRefreshTick();
    if (intoSubfolder && outDir) {
      selectOnly(outDir, p);
    }
  });
  showNotice(
    intoSubfolder && outDir
      ? t("actions.extractedTo", { folder: folderTitleFromPath(outDir) })
      : t("actions.extractedHere", { name: entry.name }),
  );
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
  clearAllDiskTreeSessions();
}

/** Extracts selected files or folders from the currently opened virtual archive view. */
export async function extractSelectedArchiveItems(
  overridePaths?: string[],
  targetDestDir?: string,
  pane?: PaneId,
) {
  const p = pane ?? activePane();
  const state = paneState(p);
  const selected = overridePaths ?? state.selectedPaths;
  if (selected.length === 0) {
    showNotice(t("actions.selectToExtract"));
    return;
  }

  let archivePath = parseArchiveViewPath(state.path)?.archivePath ?? "";
  const innerTargets: string[] = [];
  for (const raw of selected) {
    const parsed = parseArchiveViewPath(raw);
    if (parsed && parsed.innerPath) {
      if (!archivePath) archivePath = parsed.archivePath;
      innerTargets.push(parsed.innerPath);
    }
  }
  if (!archivePath || innerTargets.length === 0) return;

  const destDir = targetDestDir ?? FileSystem.parentDir(archivePath) ?? "";
  if (!destDir || isNonDirectoryPath(destDir)) {
    showNotice(t("actions.noDestFolder"), true);
    return;
  }

  showNotice(
    innerTargets.length === 1
      ? t("actions.extractingOne", { name: folderTitleFromPath(innerTargets[0]) })
      : t("actions.extractingMany", { count: innerTargets.length }),
  );
  beginBackgroundTask();
  let failed = false;
  try {
    const extracted = await FileSystem.extractArchiveEntries(
      archivePath,
      innerTargets,
      destDir,
    );
    bumpRefreshTick();
    showNotice(
      extracted.length === 1
        ? t("actions.extractedNamedTo", {
            name: folderTitleFromPath(extracted[0]),
            dest: folderTitleFromPath(destDir),
          })
        : t("actions.extractedManyTo", {
            count: extracted.length,
            dest: folderTitleFromPath(destDir),
          }),
    );
  } catch (err) {
    failed = true;
    showNotice(err instanceof Error ? err.message : String(err), true);
  } finally {
    endBackgroundTask(failed);
  }
}

/** Extracts the entire currently browsed archive into a subfolder beside the archive. */
export async function extractCurrentArchiveAll(pane?: PaneId) {
  const p = pane ?? activePane();
  const cur = currentPath();
  const parsed = parseArchiveViewPath(cur) ?? parseArchiveViewPath(paneState(p).path);
  if (!parsed) return;
  const hostParent = FileSystem.parentDir(parsed.archivePath);
  if (!hostParent) return;
  const name = folderTitleFromPath(parsed.archivePath);
  await extractArchiveEntry(
    {
      name,
      path: parsed.archivePath,
      isDir: false,
      isHidden: false,
      size: 0,
      modifiedMs: 0,
      extension: name.split(".").pop()?.toLowerCase() ?? "",
      kind: "archive",
    },
    true,
    p,
    hostParent,
  );
}

/** Triggers recursive size calculation for all visible folders in the target or active pane. */
export function calculateCurrentFolderSizes(pane?: PaneId, force = false) {
  const p = pane ?? activePane();
  const dirs = paneVisibleEntries(p).filter((e) => e.isDir);
  if (dirs.length === 0) {
    showNotice(t("actions.noFoldersInView"));
    return;
  }
  calculateFolderSizes(dirs, { force, channel: p });
}
