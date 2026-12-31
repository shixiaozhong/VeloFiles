// Core per-window UI state, clipboard state, conflict prompt state, and concurrent transfer queue.
import { batch, Clipboard, context, platform, signal, type Signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { Window } from "nsh/desktop";
import {
  FileSystem,
  type ArchiveFormat,
  type FileEntry,
  type TransferKind,
  type TransferPair,
} from "explorer-fs";
import { OsShell } from "os-shell";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import { localizeNativeError, t } from "../i18n";
import { logWarn } from "../logger";
import { newFileTitle, suggestedFileName, type NewFileType } from "../newItems";
import { logError } from "../logger";
import { is3mfPath, isArchiveView, isBrowsableArchivePath } from "../archivePath";
import { clearAllArchivePasswords } from "./archivePasswords";
import {
  blockingTaskCount,
  disposeBackgroundTasks,
  getBackgroundTask,
  registerTask,
  type BackgroundTask,
  type FinishedTask,
  type TaskKind,
  type TaskOptions,
} from "./backgroundTasks";
import { cleanupFolderSizeJobs } from "./folderSizes";
import { features } from "./plugins/extensions/kernel";
import {
  currentPath,
  currentTabsStore,
  isNonDirectoryPath,
  primarySelectedEntry,
  rawEntries,
  selectedPaths,
  selectOnly,
  visibleEntries,
  type PaneId,
  type TabsStore,
} from "./tabs";
import { currentWindowId, openWindows, tasksForWindow } from "./windows";

export interface ClipboardState {
  mode: "copy" | "cut";
  paths: string[];
}

export type ExplorerDialog =
  | { kind: "newFolder" }
  | { kind: "newFile"; ext: NewFileType; defaultName: string; target: string }
  | { kind: "batchRename"; entries: FileEntry[] }
  | { kind: "deleteFailures"; task: FinishedTask }
  | { kind: "compress"; paths: string[]; defaultName: string; pane: PaneId }
  | { kind: "extract"; entry: FileEntry; defaultDestDir: string; pane: PaneId }
  | { kind: "archivePassword"; archivePath: string; archiveName: string; invalidAttempt: boolean };

export interface InlineRenameState {
  pane: PaneId;
  entry: FileEntry;
}

export type ToastTone = "success" | "info" | "warning" | "error";

export interface Notice {
  message: string;
  isError?: boolean;
}

interface ToastAction {
  label: string;
  onPress: () => void;
}

export interface ToastItem {
  action?: ToastAction;
  id: string;
  message: string;
  tone: ToastTone;
  isError: boolean;
  durationMs: number;
  createdAt: number;
}

export interface ShowNoticeOptions {
  action?: ToastAction;
  tone?: ToastTone;
  durationMs?: number;
}

export interface UndoRecord {
  kind: TransferKind | "rename" | "trash" | "plugin";
  owner?: string;
  historyId?: string;
  replayPlugin?: (undo: boolean) => Promise<boolean>;
  pairs: TransferPair[];
  label: string;
  /** Epoch timestamp captured right before moving entries to the Recycle Bin. */
  trashedAtMs?: number;
}

export type ConflictChoice = "overwrite" | "skip" | "keepBoth" | "cancel";

export type ConflictPromptKind = TransferKind | "extract";

export interface TransferConflictPrompt {
  kind: ConflictPromptKind;
  destDir: string;
  source: FileEntry;
  existing: FileEntry;
  sourceFolderLabel?: string;
  destFolderLabel?: string;
  conflictIndex: number;
  totalConflicts: number;
}

export type ActiveTransferKind = TransferKind | "compress" | "extract" | "delete" | "trash";

export interface ActiveTransferProgress {
  taskKey: string;
  windowId: string;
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
  paused?: boolean;
  cancelling: boolean;
}

type FileFilter = { label: string; extensions: ReadonlySet<string> } & (
  | { allowAll: true }
  | { allowAll: false; mismatchMessage: string }
);

export interface PathPickerRequest {
  mode: "file" | "folder";
  filter?: FileFilter;
  initialPath: string;
  title: string;
  finish: (path?: string) => void;
}

export interface WindowActionUi {
  pathPicker: Signal<PathPickerRequest | null>;
  dialog: Signal<ExplorerDialog | null>;
  inlineRename: Signal<InlineRenameState | null>;
  inlineRenameDraft: Signal<string>;
  quickLookEntry: Signal<FileEntry | null>;
  propertiesEntry: Signal<FileEntry | null>;
  conflictPrompt: Signal<TransferConflictPrompt | null>;
  conflictResolver: ((res: { choice: ConflictChoice; applyAll: boolean }) => void) | null;
  archivePasswordResolver: ((password: string | null) => void) | null;
  notice: Signal<Notice | null>;
  toasts: Signal<ToastItem[]>;
  toastTimers: Map<string, ReturnType<typeof setTimeout>>;
}

export interface ActionOrigin {
  windowId: string;
  tabs: TabsStore;
  ui: WindowActionUi;
}

const _windowActionUis = new Map<string, WindowActionUi>();
const _closedActionUis = new WeakSet<WindowActionUi>();
const _windowActionUiCtx = context<WindowActionUi | null>(null);
export const WindowActionUiProvider = _windowActionUiCtx.Provider;

export function createWindowActionUi(): WindowActionUi {
  return {
    pathPicker: signal<PathPickerRequest | null>(null),
    dialog: signal<ExplorerDialog | null>(null),
    inlineRename: signal<InlineRenameState | null>(null),
    inlineRenameDraft: signal(""),
    quickLookEntry: signal<FileEntry | null>(null),
    propertiesEntry: signal<FileEntry | null>(null),
    conflictPrompt: signal<TransferConflictPrompt | null>(null),
    conflictResolver: null,
    archivePasswordResolver: null,
    notice: signal<Notice | null>(null),
    toasts: signal<ToastItem[]>([]),
    toastTimers: new Map<string, ReturnType<typeof setTimeout>>(),
  };
}

export function registerWindowActionUi(windowId: string, ui: WindowActionUi) {
  _closedActionUis.delete(ui);
  _windowActionUis.set(windowId, ui);
}

export function unregisterWindowActionUi(windowId: string, ui?: WindowActionUi) {
  const existing = _windowActionUis.get(windowId);
  if (ui && existing && existing !== ui) return;
  if (existing) {
    _closedActionUis.add(existing);
    existing.pathPicker()?.finish();
    for (const timer of existing.toastTimers.values()) {
      clearTimeout(timer);
    }
    existing.toastTimers.clear();
    existing.toasts.set([]);
    existing.notice.set(null);
    if (existing.conflictResolver) {
      const resolve = existing.conflictResolver;
      existing.conflictResolver = null;
      existing.conflictPrompt.set(null);
      resolve({ choice: "cancel", applyAll: false });
    }
    if (existing.archivePasswordResolver) {
      const resolve = existing.archivePasswordResolver;
      existing.archivePasswordResolver = null;
      existing.dialog.set(null);
      resolve(null);
    }
    _windowActionUis.delete(windowId);
  }
}

let fallbackActionUi: WindowActionUi | null = null;

export function currentUi(): WindowActionUi {
  const fromCtx = _windowActionUiCtx();
  if (fromCtx) return fromCtx;
  const focused = _windowActionUis.get(currentWindowId());
  if (focused) return focused;
  const first = _windowActionUis.values().next().value;
  if (first) return first;
  if (!fallbackActionUi) fallbackActionUi = createWindowActionUi();
  return fallbackActionUi;
}

function resolveLiveUi(targetUi?: WindowActionUi): WindowActionUi {
  if (targetUi && !_closedActionUis.has(targetUi)) return targetUi;
  return currentUi();
}

export function captureActionOrigin(): ActionOrigin {
  return {
    windowId: currentWindowId(),
    tabs: currentTabsStore(),
    ui: currentUi(),
  };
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
const _activeTransfers = signal<ActiveTransferProgress[]>([]);

let systemClipboardSignatureAtInternalCopy = "";
let publishedSequence = 0;
let progressErrorTimer: ReturnType<typeof setTimeout> | null = null;
let confirmingQuit = false;

let clipboardRevision = 0;

async function publishClipboard(next: ClipboardState | null, expected = 0) {
  const revision = ++clipboardRevision;
  const paths = next?.paths ?? [];
  const cutting = next?.mode === "cut";
  let sequence = 0;
  try {
    const result = OsShell.writeFileClipboard(paths, cutting, expected) as number | Promise<number>;
    if (typeof result === "number") {
      sequence = result;
    } else {
      // A deferred publication must not leave the previous cut active.
      publishedSequence = 0;
      _clipboard.set(null);
      sequence = await result;
    }
  } catch {
    // Handle a failed bridge call like an unavailable clipboard.
  }
  if (clipboardRevision !== revision) return;

  publishedSequence = sequence;
  if (sequence) _systemClipboardFiles.set(paths);
  systemClipboardSignatureAtInternalCopy = pathListSignature(_systemClipboardFiles());
  // Only Windows can verify that a cut still owns the system clipboard.
  if (cutting && platform.os === "windows" && !sequence) {
    _clipboard.set(null);
    return false;
  }
  _clipboard.set(next);
  return true;
}

// Never replay an old cut after the clipboard changed, even if the new
// payload contains the same paths with a different preferred drop effect.
export function clipboardForPaste() {
  if (publishedSequence && OsShell.clipboardSequence() !== publishedSequence) {
    publishedSequence = 0;
    _clipboard.set(null);
  }
  return _clipboard();
}

export function finishCut(clip: ClipboardState, processedPaths: readonly string[]) {
  if (clipboardForPaste() !== clip) return;
  // Parallel workers can commit a later item before an earlier item fails.
  const processed = new Set(processedPaths);
  const remaining = clip.paths.filter((path) => !processed.has(path));
  const next = remaining.length ? { mode: "cut" as const, paths: remaining } : null;
  if (publishedSequence) void publishClipboard(next, publishedSequence);
  else _clipboard.set(next);
}

export function setDialogState(next: ExplorerDialog | null, targetUi?: WindowActionUi) {
  (targetUi ?? currentUi()).dialog.set(next);
}

export function setInlineRenameState(
  next: InlineRenameState | null,
  draft = "",
  targetUi?: WindowActionUi,
) {
  const ui = targetUi ?? currentUi();
  ui.inlineRename.set(next);
  ui.inlineRenameDraft.set(draft);
}

function syncAggregateWindowsProgress() {
  const jobs = _activeTransfers();
  if (jobs.length === 0) {
    if (blockingTaskCount() > 0) {
      setAllWindowsProgress({ state: "indeterminate" });
    }
    return;
  }
  let totalBytes = 0;
  let doneBytes = 0;
  let totalItems = 0;
  let doneItems = 0;
  for (const j of jobs) {
    if (j.totalBytes > 0) {
      totalBytes += j.totalBytes;
      doneBytes += Math.min(j.transferredBytes, j.totalBytes);
    } else if (j.totalItems > 0) {
      totalItems += j.totalItems;
      doneItems += Math.min(j.processedItems, j.totalItems);
    }
  }
  const allPaused = jobs.every((j) => Boolean(j.paused));
  const progressState: "normal" | "paused" = allPaused ? "paused" : "normal";
  if (totalBytes > 0) {
    setAllWindowsProgress({
      value: Math.max(0, Math.min(1, doneBytes / totalBytes)),
      state: progressState,
    });
  } else if (totalItems > 0) {
    setAllWindowsProgress({
      value: Math.max(0, Math.min(1, doneItems / totalItems)),
      state: progressState,
    });
  } else {
    setAllWindowsProgress({ state: allPaused ? "paused" : "indeterminate" });
  }
}

export function upsertActiveTransfer(next: ActiveTransferProgress) {
  _activeTransfers.update((list) => {
    const idx = list.findIndex((item) => item.taskKey === next.taskKey);
    if (idx === -1) return [...list, next];
    const existing = list[idx];
    const copy = list.slice();
    copy[idx] = {
      ...next,
      cancelling: existing.cancelling || next.cancelling,
    };
    return copy;
  });
  syncAggregateWindowsProgress();
}

export function removeActiveTransfer(taskKey: string) {
  _activeTransfers.update((list) => list.filter((item) => item.taskKey !== taskKey));
  syncAggregateWindowsProgress();
}

export function activeTransfersForWindow(windowId = currentWindowId()): ActiveTransferProgress[] {
  return tasksForWindow(_activeTransfers(), windowId);
}

/** Prompts before quitting if a background archive/file operation is still active. */
export async function confirmQuitIfBusy(): Promise<boolean> {
  if (blockingTaskCount() <= 0) return true;
  if (confirmingQuit) return false;
  confirmingQuit = true;
  try {
    const count = blockingTaskCount();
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
  for (const ui of _windowActionUis.values()) {
    if (ui.conflictResolver) {
      const resolve = ui.conflictResolver;
      ui.conflictResolver = null;
      ui.conflictPrompt.set(null);
      resolve({ choice: "cancel", applyAll: false });
    }
    if (ui.archivePasswordResolver) {
      const resolve = ui.archivePasswordResolver;
      ui.archivePasswordResolver = null;
      ui.dialog.set(null);
      resolve(null);
    }
    for (const timer of ui.toastTimers.values()) {
      clearTimeout(timer);
    }
    ui.toastTimers.clear();
  }
  if (fallbackActionUi) {
    for (const timer of fallbackActionUi.toastTimers.values()) {
      clearTimeout(timer);
    }
    fallbackActionUi.toastTimers.clear();
  }
  if (fallbackActionUi?.conflictResolver) {
    const resolve = fallbackActionUi.conflictResolver;
    fallbackActionUi.conflictResolver = null;
    fallbackActionUi.conflictPrompt.set(null);
    resolve({ choice: "cancel", applyAll: false });
  }
  if (fallbackActionUi?.archivePasswordResolver) {
    const resolve = fallbackActionUi.archivePasswordResolver;
    fallbackActionUi.archivePasswordResolver = null;
    fallbackActionUi.dialog.set(null);
    resolve(null);
  }
  clearAllArchivePasswords();
  disposeBackgroundTasks();
  legacyTasks.length = 0;
  FileSystem.cancelAllTransferJobs();
  FileSystem.cancelAllArchiveJobs();
  FileSystem.cancelAllDeleteJobs();
  OsShell.cancelAllTrashJobs();
  cleanupFolderSizeJobs();
  for (const f of features()) {
    try { f.cancelJobs?.(); }
    catch (err) { logWarn("extensions", "Extension cancelJobs hook failed", err); }
  }
  _activeTransfers.set([]);
  if (progressErrorTimer) {
    clearTimeout(progressErrorTimer);
    progressErrorTimer = null;
  }
  setAllWindowsProgress(null);
}

function pathListSignature(paths: readonly string[]): string {
  return paths.map((p) => p.toLowerCase()).join("\0");
}

/** Reads local files currently copied in the OS clipboard (e.g. from Windows Explorer). */
export async function refreshSystemClipboard(): Promise<string[]> {
  try {
    const before = _clipboard();
    const revision = clipboardRevision;
    const uris = await Clipboard.readFiles();
    if (revision !== clipboardRevision || _clipboard() !== before) return [];
    const paths = fileUrlsToPaths(uris);
    _systemClipboardFiles.set(paths);
    const sig = pathListSignature(paths);
    if (
      clipboardForPaste() &&
      !publishedSequence &&
      paths.length > 0 &&
      sig !== systemClipboardSignatureAtInternalCopy
    ) {
      _clipboard.set(null);
    }
    return paths;
  } catch {
    // Cached paths may still be useful for the UI, never for a transfer.
    return [];
  }
}

export function copySelected(overridePaths?: string[]) {
  const paths = (overridePaths ?? selectedPaths()).filter((p) => !isArchiveView(p));
  if (paths.length === 0) return;
  void publishClipboard({ mode: "copy", paths });
  showNotice(
    paths.length === 1
      ? t("actions.copiedOne")
      : t("actions.copiedMany", { count: paths.length }),
    false,
    undefined,
    { tone: "info" },
  );
}

export function cutSelected(overridePaths?: string[]) {
  const paths = (overridePaths ?? selectedPaths()).filter((p) => !isArchiveView(p));
  if (paths.length === 0) return;
  const ui = currentUi();
  void publishClipboard({ mode: "cut", paths }).then((published) => {
    if (published === undefined) return;
    if (!published) {
      showNotice(t("actions.cutFailed"), true, ui);
      return;
    }
    showNotice(
      paths.length === 1
        ? t("actions.cutOne")
        : t("actions.cutMany", { count: paths.length }),
      false,
      ui,
      { tone: "info" },
    );
  });
}

// Retain the original paired API for callers without native task handles.
const legacyTasks: BackgroundTask[] = [];
export function beginBackgroundTask() {
  legacyTasks.push(beginOperation("operation", { hidden: true }));
}

export function endBackgroundTask(failed: boolean) {
  legacyTasks.pop()?.finish(failed ? "failed" : "completed");
}

export function beginOperation(
  kind: TaskKind,
  controls: Omit<TaskOptions, "blocksQuit" | "onFinish"> = {},
) {
  if (progressErrorTimer) {
    clearTimeout(progressErrorTimer);
    progressErrorTimer = null;
  }
  const task = registerTask(kind, {
    ...controls,
    blocksQuit: true,
    onFinish: (result) => finishOperation(result === "failed"),
  });
  syncAggregateWindowsProgress();
  return task;
}

function finishOperation(failed: boolean) {
  if (blockingTaskCount() > 0) {
    syncAggregateWindowsProgress();
    return;
  }

  if (failed) {
    setAllWindowsProgress({ value: 1, state: "error" });
    progressErrorTimer = setTimeout(() => {
      if (blockingTaskCount() === 0) {
        setAllWindowsProgress(null);
      }
      progressErrorTimer = null;
    }, 2500);
  } else {
    setAllWindowsProgress(null);
  }
}

const MAX_VISIBLE_TOASTS = 3;
let nextToastSeq = 1;

function defaultToastDurationMs(tone: ToastTone): number {
  if (tone === "error") return 10_000;
  if (tone === "warning") return 5_000;
  return 3_500;
}

function syncLatestNotice(ui: WindowActionUi) {
  const list = ui.toasts();
  const latest = list.length > 0 ? list[list.length - 1] : null;
  ui.notice.set(latest ? { message: latest.message, isError: latest.isError } : null);
}

function clearToastTimer(ui: WindowActionUi, id: string) {
  const timer = ui.toastTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    ui.toastTimers.delete(id);
  }
}

function scheduleToastDismiss(ui: WindowActionUi, id: string, delayMs: number) {
  clearToastTimer(ui, id);
  if (delayMs <= 0) return;
  const timer = setTimeout(() => {
    ui.toastTimers.delete(id);
    dismissToast(id, ui);
  }, delayMs);
  ui.toastTimers.set(id, timer);
}

export function dismissToast(id: string, targetUi?: WindowActionUi) {
  const ui = targetUi ?? currentUi();
  clearToastTimer(ui, id);
  const prev = ui.toasts();
  const next = prev.filter((item) => item.id !== id);
  if (next.length !== prev.length) {
    ui.toasts.set(next);
    syncLatestNotice(ui);
  }
}

export function pauseToastTimer(id: string, targetUi?: WindowActionUi) {
  const ui = targetUi ?? currentUi();
  clearToastTimer(ui, id);
}

export function resumeToastTimer(id: string, targetUi?: WindowActionUi) {
  const ui = targetUi ?? currentUi();
  const item = ui.toasts().find((t) => t.id === id);
  if (!item) return;
  const graceMs = item.tone === "error" ? 4_000 : 2_000;
  scheduleToastDismiss(ui, id, graceMs);
}

export function showCleanupWarnings(
  warnings: TransferPair[],
  done: number,
  total: number,
  ui: WindowActionUi,
  extra: string[],
) {
  const messages = warnings.map((pair) => {
    const cleanup = pair.cleanup!;
    const backup = cleanup.backupPath ?? "";
    if (cleanup.stage === "backup") {
      return t("actions.backupCleanupFailed", { dest: pair.to, backup, error: cleanup.detail });
    }
    const stopped = cleanup.detail.startsWith("MOVE_CLEANUP_STOPPED:");
    const text = t(stopped ? "actions.moveCleanupStopped" : "actions.sourceCleanupFailed", {
      source: pair.from,
      dest: pair.to,
      error: localizeNativeError(cleanup.detail.replace(/^MOVE_CLEANUP_STOPPED:\s*/, "")),
    });
    return backup ? text + " " + t("actions.backupRetained", { backup }) : text;
  });
  messages.push(...extra);
  const summary = t("actions.destinationsCommitted", { done, total });
  // Keep all recovery paths together in one copyable error, even for a mixed batch.
  showNotice([summary, ...messages].join("\n"), true, ui, { durationMs: 15000 });
}

export function showNotice(
  message: string,
  isError = false,
  targetUi?: WindowActionUi,
  options?: ShowNoticeOptions,
) {
  const tone: ToastTone = options?.tone ?? (isError ? "error" : "success");
  const errFlag = isError || tone === "error";
  if (errFlag) {
    logError("actions", message);
  }
  const displayMessage = errFlag ? localizeNativeError(message) : message;
  const durationMs = options?.durationMs ?? defaultToastDurationMs(tone);
  const ui = resolveLiveUi(targetUi);
  const existing = ui.toasts();

  // Deduplicate identical active toasts by refreshing their timer and moving them to the front.
  const dup = existing.find((item) => item.message === displayMessage && item.tone === tone);
  if (dup) {
    const reordered = [...existing.filter((item) => item.id !== dup.id), { ...dup, durationMs, action: options?.action }];
    ui.toasts.set(reordered);
    syncLatestNotice(ui);
    scheduleToastDismiss(ui, dup.id, durationMs);
    return;
  }

  const item: ToastItem = {
    id: `toast-${nextToastSeq++}`,
    message: displayMessage,
    tone,
    action: options?.action,
    isError: errFlag,
    durationMs,
    createdAt: Date.now(),
  };

  const next = [...existing, item];
  while (next.length > MAX_VISIBLE_TOASTS) {
    // Prefer evicting the oldest non-error toast so errors aren't immediately knocked out.
    const evictIdx = next.findIndex((t) => t.tone !== "error");
    const removed = next.splice(evictIdx >= 0 ? evictIdx : 0, 1)[0];
    if (removed) clearToastTimer(ui, removed.id);
  }

  ui.toasts.set(next);
  syncLatestNotice(ui);
  scheduleToastDismiss(ui, item.id, durationMs);
}

export function showToast(
  message: string,
  tone: ToastTone = "info",
  targetUi?: WindowActionUi,
  durationMs?: number,
) {
  showNotice(message, tone === "error", targetUi, { tone, durationMs });
}

export function dismissNotice(targetUi?: WindowActionUi) {
  const ui = targetUi ?? currentUi();
  const list = ui.toasts();
  if (list.length === 0) {
    ui.notice.set(null);
    return;
  }
  dismissToast(list[list.length - 1].id, ui);
}

export const clipboard = () => _clipboard();
export const conflictPrompt = () => currentUi().conflictPrompt();
export const activeTransfers = () => activeTransfersForWindow(currentWindowId());
export const allActiveTransfers = () => _activeTransfers();
export const activeTransfer = () => activeTransfers()[0] ?? null;
export const systemClipboardFiles = () => _systemClipboardFiles();
export const hasPasteableFiles = () =>
  (_clipboard()?.paths.length ?? 0) > 0 || _systemClipboardFiles().length > 0;
export const activeDialog = () => currentUi().dialog();
export const activePathPicker = () => currentUi().pathPicker();

export function pickFolder(initialPath: string, title: string): Promise<string | null> {
  return pickPath({ mode: "folder", initialPath, title });
}

export function pickFile(initialPath: string, title: string, filter?: FileFilter): Promise<string | null> {
  return pickPath({ mode: "file", initialPath, title, filter });
}

/** Keep the caller's draft alive and resolve only the request in its own window. */
function pickPath(options: Omit<PathPickerRequest, "finish">): Promise<string | null> {
  const picker = currentUi().pathPicker;
  if (picker()) return Promise.resolve(null);
  return new Promise((resolve) => {
    const request: PathPickerRequest = {
      ...options,
      finish(path) {
        if (picker() !== request) return;
        picker.set(null);
        resolve(path ?? null);
      },
    };
    picker.set(request);
  });
}

export const inlineRename = () => currentUi().inlineRename();
export const inlineRenameDraft = () => currentUi().inlineRenameDraft();
export const setInlineRenameDraft = (value: string) => currentUi().inlineRenameDraft.set(value);
export const isInlineRenaming = (pane: PaneId, path: string) => {
  const cur = currentUi().inlineRename();
  return cur !== null && cur.pane === pane && cur.entry.path === path;
};
export const quickLookEntry = () => currentUi().quickLookEntry();
export const propertiesEntry = () => currentUi().propertiesEntry();
export const notice = () => currentUi().notice();
export const toasts = () => currentUi().toasts();
export const activeTaskCount = () => blockingTaskCount();

export function resolveConflictPrompt(
  choice: ConflictChoice,
  applyAll = false,
  targetUi?: WindowActionUi,
) {
  const ui = targetUi ?? currentUi();
  const resolve = ui.conflictResolver;
  ui.conflictResolver = null;
  ui.conflictPrompt.set(null);
  resolve?.({ choice, applyAll });
}

export function cancelConflictPrompt(targetUi?: WindowActionUi) {
  resolveConflictPrompt("cancel", false, targetUi);
}

export function askConflictResolution(
  prompt: TransferConflictPrompt,
  targetUi: WindowActionUi,
): Promise<{ choice: ConflictChoice; applyAll: boolean }> {
  // Never attach a blocking prompt to an already-closed window; cancel so path locks release.
  if (_closedActionUis.has(targetUi)) {
    return Promise.resolve({ choice: "cancel", applyAll: false });
  }
  return new Promise((resolve) => {
    targetUi.conflictResolver = resolve;
    targetUi.conflictPrompt.set(prompt);
  });
}

export function togglePauseActiveTransfer(taskKey?: string) {
  const target = taskKey
    ? _activeTransfers().find((item) => item.taskKey === taskKey)
    : activeTransfer();
  if (!target || target.cancelling) return;
  const task = getBackgroundTask(target.taskKey);
  if (!task?.pause || !task.resume) return;
  const nextPaused = !target.paused;
  if (nextPaused) task.pause();
  else task.resume();
  upsertActiveTransfer({
    ...target,
    paused: nextPaused,
    bytesPerSec: nextPaused ? 0 : target.bytesPerSec,
  });
}

export function cancelActiveTransfer(taskKey?: string) {
  const target = taskKey
    ? _activeTransfers().find((item) => item.taskKey === taskKey)
    : activeTransfer();
  if (!target || target.cancelling) return;
  const task = getBackgroundTask(target.taskKey);
  if (!task?.cancel) return;
  task.cancel();
  upsertActiveTransfer({ ...target, cancelling: true });
}

export function openProperties(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target) return;
  currentUi().propertiesEntry.set(target);
}

export async function openFolderProperties(folderPath: string) {
  if (!folderPath || isNonDirectoryPath(folderPath)) return;
  const originUi = currentUi();
  try {
    const entries = await FileSystem.statEntries([folderPath]);
    if (entries.length > 0) {
      originUi.propertiesEntry.set(entries[0]);
      return;
    }
  } catch {
    // Fall back to synthetic folder entry below.
  }
  originUi.propertiesEntry.set({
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
  currentUi().propertiesEntry.set(null);
}

function isQuickLookDisabled(entry: FileEntry): boolean {
  return !entry.isDir && isBrowsableArchivePath(entry.path) && !is3mfPath(entry.path);
}

export function openQuickLook(entry?: FileEntry) {
  const target = entry ?? primarySelectedEntry();
  if (!target || isQuickLookDisabled(target)) return;
  currentUi().quickLookEntry.set(target);
}

export function closeQuickLook() {
  currentUi().quickLookEntry.set(null);
}

export function toggleQuickLook() {
  const ui = currentUi();
  if (ui.quickLookEntry()) {
    ui.quickLookEntry.set(null);
  } else {
    openQuickLook();
  }
}

export function stepQuickLook(delta: -1 | 1) {
  const ui = currentUi();
  const current = ui.quickLookEntry();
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
        ui.quickLookEntry.set(candidate);
        selectOnly(candidate.path);
      });
      return;
    }
  }
}

export function openNewFolderDialog() {
  if (isNonDirectoryPath(currentPath())) return;
  setDialogState({ kind: "newFolder" });
}

export function openNewFileDialog(ext: NewFileType = "txt") {
  if (isNonDirectoryPath(currentPath())) return;
  const entry = ext === "lnk" && selectedPaths().length === 1 ? primarySelectedEntry() : null;
  const stem = entry ? t("dialogs.shortcutName", { name: entry.name }) : newFileTitle(ext);
  const defaultName = suggestedFileName(stem, ext, rawEntries());
  setDialogState({ kind: "newFile", ext, defaultName, target: entry?.path ?? "" });
}

export function askArchivePassword(
  archivePath: string,
  archiveName: string,
  invalidAttempt = false,
  targetUi?: WindowActionUi,
): Promise<string | null> {
  if (targetUi && _closedActionUis.has(targetUi)) {
    return Promise.resolve(null);
  }
  const ui = resolveLiveUi(targetUi);
  if (ui.archivePasswordResolver) {
    const prev = ui.archivePasswordResolver;
    ui.archivePasswordResolver = null;
    prev(null);
  }
  return new Promise<string | null>((resolve) => {
    ui.archivePasswordResolver = resolve;
    ui.dialog.set({
      kind: "archivePassword",
      archivePath,
      archiveName,
      invalidAttempt,
    });
  });
}

export function resolveArchivePasswordPrompt(
  password: string | null,
  targetUi?: WindowActionUi,
) {
  const ui = targetUi ?? currentUi();
  const resolve = ui.archivePasswordResolver;
  ui.archivePasswordResolver = null;
  if (ui.dialog()?.kind === "archivePassword") {
    ui.dialog.set(null);
  }
  resolve?.(password);
}

export function closeDialog() {
  const ui = currentUi();
  if (ui.dialog()?.kind === "archivePassword" || ui.archivePasswordResolver) {
    resolveArchivePasswordPrompt(null, ui);
    return;
  }
  setDialogState(null, ui);
}

export type { ArchiveFormat };
