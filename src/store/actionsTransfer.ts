// Async file transfers, archive compress/extract jobs, OS shell commands, and deletion workflows.
import { batch, Clipboard } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  FileSystem,
  type ArchiveFormat,
  type ConflictPolicy,
  type ExtractConflictRule,
  type FileEntry,
  type TransferKind,
  type TransferPair,
  type TransferPlanItem,
} from "explorer-fs";
import { FilePreview } from "file-preview";
import { Git } from "git";
import { OsShell } from "os-shell";
import {
  archiveViewPath,
  isArchiveView,
  isBrowsableArchivePath,
  parseArchiveViewPath,
} from "../archivePath";
import { fileUrlsToPaths, folderTitleFromPath, formatBytes } from "../format";
import { localizedTagLabel, t } from "../i18n";
import {
  classifyArchivePasswordError,
  clearArchivePassword,
  getArchivePassword,
  setArchivePassword,
} from "./archivePasswords";
import { calculateFolderSizes, invalidateFolderSizesForDir } from "./folderSizes";
import { isFavorite, toggleFavorite } from "./prefs";
import {
  activePane,
  bumpRefreshTickAllWindows,
  bumpTrashVersion,
  clearAllDiskTreeSessions,
  currentTabsStore,
  dualPaneEnabled,
  isNonDirectoryPath,
  isVirtualView,
  navigate,
  navigateAndSelect,
  openNewTab,
  paneState,
  paneVisibleEntries,
  primarySelectedEntry,
  refreshGlobalDrives,
  selectedPaths,
  setActivePane,
  type PaneId,
} from "./tabs";
import { addTagToPaths, migrateMovedTags, type TagColor } from "./tags";
import { currentWindowId } from "./windows";
import {
  askArchivePassword,
  askConflictResolution,
  beginBackgroundTask,
  captureActionOrigin,
  clipboard,
  currentUi,
  endBackgroundTask,
  refreshSystemClipboard,
  removeActiveTransfer,
  setDialogState,
  setInternalClipboard,
  showNotice,
  upsertActiveTransfer,
  type ActionOrigin,
} from "./actionsCore";
import { historyRecord, pushUndo } from "./actionsHistory";

const TRANSFER_POLL_MS = 40;

export interface TransferBatchOutcome {
  completed: TransferPair[];
  processedCount: number;
  cancelled: boolean;
  error: string | null;
}

function normalizeDirKey(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

function joinDestPath(destDir: string, name: string): string {
  const sep = destDir.includes("/") && !destDir.includes("\\") ? "/" : "\\";
  return `${destDir.replace(/[\\/]+$/, "")}${sep}${name}`;
}

function isSameOrAncestor(sourcePath: string, destDir: string): boolean {
  const src = sourcePath.replace(/[\\/]+$/, "").toLowerCase();
  const dst = destDir.replace(/[\\/]+$/, "").toLowerCase();
  if (!src || !dst) return false;
  return src === dst || dst.startsWith(`${src}\\`) || dst.startsWith(`${src}/`);
}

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

export function openCompressDialog(overridePaths?: string[], pane?: PaneId) {
  const p = pane ?? activePane();
  const targets = overridePaths ?? selectedPaths();
  if (targets.length === 0) return;
  const defaultName =
    targets.length === 1
      ? folderTitleFromPath(targets[0]).replace(/\.[^.]+$/, "") || "Archive"
      : "Archive";
  setDialogState({ kind: "compress", paths: targets, defaultName, pane: p });
}

/** Prompts for an archive password and caches it so virtual archive views & previews refresh automatically. */
export async function unlockArchiveAndRefresh(
  archivePath: string,
  invalidAttempt = false,
  pane?: PaneId,
): Promise<boolean> {
  const origin = captureActionOrigin();
  const archiveName = folderTitleFromPath(archivePath);
  if (invalidAttempt) {
    clearArchivePassword(archivePath);
  }
  const entered = await askArchivePassword(archivePath, archiveName, invalidAttempt, origin.ui);
  if (!entered) return false;
  setArchivePassword(archivePath, entered);
  void pane;
  return true;
}

/** Extracts a single inner archive entry to temp and opens it with the default OS app. */
export async function openArchiveInnerEntry(archivePath: string, innerPath: string) {
  if (!archivePath || !innerPath) return;
  const originUi = currentUi();
  const archiveName = folderTitleFromPath(archivePath);
  showNotice(t("actions.openingInner", { name: folderTitleFromPath(innerPath) }), false, originUi, {
    tone: "info",
  });
  let password = getArchivePassword(archivePath);
  while (true) {
    try {
      const tempFile = await FilePreview.extractEntryToTemp(archivePath, innerPath, password);
      OsShell.openExternal(tempFile);
      return;
    } catch (err) {
      const pwKind = classifyArchivePasswordError(err);
      if (pwKind) {
        if (pwKind === "invalid") clearArchivePassword(archivePath);
        const entered = await askArchivePassword(
          archivePath,
          archiveName,
          pwKind === "invalid",
          originUi,
        );
        if (!entered) return;
        password = entered;
        setArchivePassword(archivePath, entered);
        continue;
      }
      showNotice(err instanceof Error ? err.message : String(err), true, originUi);
      return;
    }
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

export async function transferEntries(
  kind: TransferKind,
  paths: string[],
  dest: string,
  origin: ActionOrigin = captureActionOrigin(),
): Promise<TransferBatchOutcome> {
  if (!paths.length || !dest || isNonDirectoryPath(dest)) {
    return { completed: [], processedCount: 0, cancelled: false, error: null };
  }
  if (origin.ui.conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true, origin.ui);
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
          const res = await askConflictResolution(
            {
              kind,
              destDir: dest,
              source: srcEntry,
              existing: existingEntry,
              conflictIndex: seenConflicts,
              totalConflicts,
            },
            origin.ui,
          );
          if (res.choice === "cancel") {
            showNotice(t("actions.transferCancelled"), false, origin.ui, { tone: "info" });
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
    jobId = await Promise.resolve(FileSystem.startTransferJob(plan, dest, kind));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showNotice(msg, true, origin.ui);
    return { completed: [], processedCount: 0, cancelled: false, error: msg };
  }

  const taskKey = `transfer:${jobId}`;
  beginBackgroundTask();
  let lastTickAt = Date.now();
  let activeMs = 0;
  let finalSnap: ReturnType<typeof FileSystem.pollTransferJob> = null;

  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const now = Date.now();
      const dt = Math.max(0, now - lastTickAt);
      lastTickAt = now;
      const snap = await Promise.resolve(FileSystem.pollTransferJob(jobId));
      if (!snap) {
        finalSnap = null;
        break;
      }
      finalSnap = snap;
      if (snap.state !== "running" && snap.state !== "paused") {
        break;
      }
      const isPaused = snap.state === "paused";
      if (!isPaused) {
        activeMs += dt;
      }
      const elapsedSec = Math.max(0.05, activeMs / 1000);
      const bytesPerSec =
        !isPaused && snap.transferredBytes > 0 ? snap.transferredBytes / elapsedSec : 0;
      upsertActiveTransfer({
        taskKey,
        windowId: origin.windowId,
        jobId,
        kind,
        destDir: dest,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.transferredBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        paused: isPaused,
        cancelling: false,
      });
    }
  } finally {
    FileSystem.releaseTransferJob(jobId);
    removeActiveTransfer(taskKey);
    endBackgroundTask(finalSnap?.state === "error");
  }

  if (!finalSnap) {
    showNotice(t("actions.transferCancelled"), false, origin.ui, { tone: "info" });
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
    invalidateFolderSizesForDir(dest);
    if (kind === "move") {
      const srcParents = new Set<string>();
      for (const pair of completed) {
        const p = FileSystem.parentDir(pair.from);
        if (p) srcParents.add(p);
      }
      for (const dir of srcParents) {
        invalidateFolderSizesForDir(dir);
      }
    }
    batch(() => {
      if (kind === "move") {
        migrateMovedTags(completed);
        origin.tabs.removePathsFromSelection(completed.map((pair) => pair.from));
      }
      if (undoablePairs.length > 0) {
        pushUndo(historyRecord(kind, undoablePairs));
      }
      bumpRefreshTickAllWindows();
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
      origin.ui,
    );
  } else if (cancelled) {
    if (completed.length === 0) {
      showNotice(t("actions.transferCancelled"), false, origin.ui, { tone: "info" });
    } else if (kind === "copy") {
      showNotice(
        completed.length === 1
          ? t("actions.copiedBeforeCancelOne")
          : t("actions.copiedBeforeCancelMany", { count: completed.length }),
        false,
        origin.ui,
      );
    } else {
      showNotice(
        completed.length === 1
          ? t("actions.movedBeforeCancelOne")
          : t("actions.movedBeforeCancelMany", { count: completed.length }),
        false,
        origin.ui,
      );
    }
  } else if (completed.length === 0 && skippedCount > 0) {
    showNotice(
      skippedCount === 1
        ? t("actions.skippedOne")
        : t("actions.skippedMany", { count: skippedCount }),
      false,
      origin.ui,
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
        false,
        origin.ui,
      );
    } else {
      showNotice(
        completed.length === 1
          ? t("actions.movedToOne", { dest: destName, suffix })
          : t("actions.movedToMany", { count: completed.length, dest: destName, suffix }),
        false,
        origin.ui,
      );
    }
  }

  return { completed, processedCount, cancelled, error };
}

export async function pasteHere(targetPane?: PaneId) {
  const origin = captureActionOrigin();
  const dest = origin.tabs.paneState(targetPane ?? origin.tabs.activePane()).path;
  if (!dest || isNonDirectoryPath(dest)) return;
  const clip = clipboard();
  if (!clip) {
    await transferEntries("copy", await refreshSystemClipboard(), dest, origin);
    return;
  }
  const kind = clip.mode === "cut" ? "move" : "copy";
  const result = await transferEntries(kind, clip.paths, dest, origin);
  if (clip.mode === "cut" && result.processedCount > 0) {
    const remaining = clip.paths.slice(result.processedCount);
    setInternalClipboard(remaining.length ? { mode: "cut", paths: remaining } : null);
  }
}

function transferToOtherPane(kind: TransferKind, sourcePane: PaneId, paths: string[]) {
  if (!dualPaneEnabled()) return;
  const origin = captureActionOrigin();
  const dest = origin.tabs.paneState(sourcePane === "left" ? "right" : "left").path;
  void transferEntries(kind, paths, dest, origin);
}

export function copyToOtherPane(sourcePane: PaneId, paths: string[]) {
  transferToOtherPane("copy", sourcePane, paths);
}

export function moveToOtherPane(sourcePane: PaneId, paths: string[]) {
  transferToOtherPane("move", sourcePane, paths);
}

/** Drops internally dragged local or virtual-archive items (`dragDrop`) onto `destDir`. */
export function dropEntriesToFolder(
  kind: TransferKind,
  paths: string[],
  destDir: string,
  origin: ActionOrigin = captureActionOrigin(),
) {
  if (!destDir || isNonDirectoryPath(destDir) || paths.length === 0) return;

  if (paths.every((p) => isArchiveView(p))) {
    void extractSelectedArchiveItems(paths, destDir);
    return;
  }

  const validPaths = paths.filter((p) => !isArchiveView(p) && !isSameOrAncestor(p, destDir));
  if (validPaths.length > 0) {
    void transferEntries(kind, validPaths, destDir, origin);
  }
}

/** Copies externally dragged local files (`onFileDrop` URIs) into `destDir`. */
export function importDroppedFiles(uris: readonly string[], destDir: string) {
  if (!destDir || isNonDirectoryPath(destDir)) return;
  const paths = fileUrlsToPaths(uris).filter((p) => !isSameOrAncestor(p, destDir));
  void transferEntries("copy", paths, destDir);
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

export type RecycleFallbackReason =
  | { kind: "tooLarge"; limitBytes: number }
  | { kind: "unavailable" };

export function parseRecycleFallbackError(err: unknown): RecycleFallbackReason | null {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const tooLarge = /RECYCLE_TOO_LARGE:(\d+)/.exec(msg);
  if (tooLarge) {
    return { kind: "tooLarge", limitBytes: Number(tooLarge[1]) || 0 };
  }
  if (msg.includes("RECYCLE_UNAVAILABLE:")) {
    return { kind: "unavailable" };
  }
  return null;
}

export async function promptPermanentDeleteFallback(
  reason: RecycleFallbackReason,
  singleName: string | undefined,
  count: number,
): Promise<boolean> {
  const isSingle = count === 1 && Boolean(singleName);
  let title: string;
  let description: string;
  if (reason.kind === "tooLarge") {
    title = t("actions.recycleTooLargeTitle");
    if (reason.limitBytes > 0) {
      const limit = formatBytes(reason.limitBytes);
      description = isSingle
        ? t("actions.recycleTooLargeOneDesc", { name: singleName!, limit })
        : t("actions.recycleTooLargeManyDesc", { count, limit });
    } else {
      description = isSingle
        ? t("actions.recycleTooLargeUnknownOneDesc", { name: singleName! })
        : t("actions.recycleTooLargeUnknownManyDesc", { count });
    }
  } else {
    title = t("actions.recycleUnavailableTitle");
    description = isSingle
      ? t("actions.recycleUnavailableOneDesc", { name: singleName! })
      : t("actions.recycleUnavailableManyDesc", { count });
  }
  const { action } = await AlertDialog.show({
    title,
    description,
    actions: [
      { id: "cancel", label: t("common.cancel"), role: "cancel" },
      { id: "delete", label: t("common.deletePermanently"), role: "destructive" },
    ],
  });
  return action === "delete";
}

export interface DeleteJobOutcome {
  cancelled: boolean;
  removedTopLevel: string[];
  error: string | null;
}

export async function runPermanentDeleteJob(
  paths: string[],
  targetLabel: string | undefined,
  origin: ActionOrigin = captureActionOrigin(),
): Promise<DeleteJobOutcome> {
  try {
    Git.unwatchUnder(paths);
  } catch {
    // ignore if git module unavailable
  }
  const jobId = await Promise.resolve(FileSystem.startDeleteJob(paths));
  const taskKey = `delete:${jobId}`;
  const startedAt = Date.now();
  let finalSnap: ReturnType<typeof FileSystem.pollDeleteJob> = null;
  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const snap = await Promise.resolve(FileSystem.pollDeleteJob(jobId));
      if (!snap) {
        finalSnap = null;
        break;
      }
      finalSnap = snap;
      if (snap.state !== "running") {
        break;
      }
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
      const bytesPerSec = snap.deletedBytes > 0 ? snap.deletedBytes / elapsedSec : 0;
      upsertActiveTransfer({
        taskKey,
        windowId: origin.windowId,
        jobId,
        kind: "delete",
        destDir: "",
        targetLabel,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.deletedBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        cancelling: false,
      });
    }
  } finally {
    FileSystem.releaseDeleteJob(jobId);
    removeActiveTransfer(taskKey);
  }
  if (!finalSnap) {
    return { cancelled: true, removedTopLevel: [], error: null };
  }
  return {
    cancelled: finalSnap.state === "cancelled",
    removedTopLevel: finalSnap.removedTopLevel,
    error: finalSnap.error ?? null,
  };
}

export interface TrashJobOutcome {
  cancelled: boolean;
  error: string | null;
}

export async function runTrashJob(
  paths: string[],
  targetLabel: string | undefined,
  origin: ActionOrigin = captureActionOrigin(),
): Promise<TrashJobOutcome> {
  try {
    Git.unwatchUnder(paths);
  } catch {
    // ignore if git module unavailable
  }
  const jobId = await Promise.resolve(OsShell.startTrashJob(paths));
  const taskKey = `trash:${jobId}`;
  const startedAt = Date.now();
  let finalSnap: ReturnType<typeof OsShell.pollTrashJob> = null;
  try {
    while (true) {
      await new Promise<void>((resolve) => setTimeout(resolve, TRANSFER_POLL_MS));
      const snap = await Promise.resolve(OsShell.pollTrashJob(jobId));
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
      upsertActiveTransfer({
        taskKey,
        windowId: origin.windowId,
        jobId,
        kind: "trash",
        destDir: "",
        targetLabel,
        totalBytes: snap.totalBytes,
        transferredBytes: snap.processedBytes,
        totalItems: snap.totalItems,
        processedItems: snap.processedItems,
        currentName: snap.currentName,
        bytesPerSec,
        cancelling: false,
      });
    }
  } finally {
    OsShell.releaseTrashJob(jobId);
    removeActiveTransfer(taskKey);
  }
  if (!finalSnap) {
    return { cancelled: true, error: null };
  }
  return {
    cancelled: finalSnap.state === "cancelled",
    error: finalSnap.error ?? null,
  };
}

export async function confirmDelete(overrideEntries?: FileEntry[], permanent = false) {
  const origin = captureActionOrigin();
  const targets = overrideEntries ?? origin.tabs.selectedEntries();
  if (targets.length === 0) return;
  if (targets.some((e) => isArchiveView(e.path))) return;

  const isSingle = targets.length === 1;
  const targetLabel = isSingle ? targets[0].name : undefined;

  // Move to Recycle Bin is reversible and runs immediately (matching Windows 11 Explorer);
  // permanent deletion (Shift+Delete) always requires explicit confirmation.
  if (permanent) {
    const title = isSingle
      ? t("actions.deletePermOneTitle", { name: targets[0].name })
      : t("actions.deletePermManyTitle", { count: targets.length });
    const { action } = await AlertDialog.show({
      title,
      description: t("actions.deletePermDesc"),
      actions: [
        { id: "cancel", label: t("common.cancel"), role: "cancel" },
        { id: "delete", label: t("common.deletePermanently"), role: "destructive" },
      ],
    });
    if (action !== "delete") return;
  }
  const paths = targets.map((e) => e.path);
  let failed = false;
  let deletedPermanently = permanent;
  let cancelled = false;
  let removedPaths: string[] = paths;
  beginBackgroundTask();
  try {
    if (permanent) {
      const res = await runPermanentDeleteJob(paths, targetLabel, origin);
      cancelled = res.cancelled;
      removedPaths = res.removedTopLevel;
      if (res.error) throw new Error(res.error);
    } else {
      const trashRes = await runTrashJob(paths, targetLabel, origin);
      cancelled = trashRes.cancelled;
      if (trashRes.error) {
        const fallback = parseRecycleFallbackError(trashRes.error);
        if (!fallback) throw new Error(trashRes.error);
        const allowPerm = await promptPermanentDeleteFallback(
          fallback,
          targetLabel,
          targets.length,
        );
        if (!allowPerm) return;
        const permRes = await runPermanentDeleteJob(paths, targetLabel, origin);
        cancelled = permRes.cancelled;
        removedPaths = permRes.removedTopLevel;
        deletedPermanently = true;
        if (permRes.error) throw new Error(permRes.error);
      }
    }
    const touchedParents = new Set<string>();
    for (const p of paths) {
      const parent = FileSystem.parentDir(p);
      if (parent) touchedParents.add(parent);
    }
    for (const dir of touchedParents) {
      invalidateFolderSizesForDir(dir);
    }
    batch(() => {
      if (removedPaths.length > 0) {
        origin.tabs.removePathsFromSelection(removedPaths);
      }
      void refreshGlobalDrives();
      bumpRefreshTickAllWindows();
      bumpTrashVersion();
    });
    if (cancelled) {
      showNotice(
        deletedPermanently ? t("actions.deleteCancelled") : t("actions.trashCancelled"),
        false,
        origin.ui,
      );
      return;
    }
    showNotice(
      deletedPermanently
        ? targets.length === 1
          ? t("actions.deletedPermOne")
          : t("actions.deletedPermMany", { count: targets.length })
        : targets.length === 1
          ? t("actions.trashedOne")
          : t("actions.trashedMany", { count: targets.length }),
      false,
      origin.ui,
    );
  } catch (err) {
    failed = true;
    showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
  } finally {
    endBackgroundTask(failed);
  }
}

export async function compressEntries(
  format: ArchiveFormat,
  overridePaths?: string[],
  archiveName?: string,
  pane?: PaneId,
  password?: string,
) {
  const origin = captureActionOrigin();
  const p = pane ?? origin.tabs.activePane();
  const targets = overridePaths ?? origin.tabs.selectedPaths();
  if (targets.length === 0) return;
  if (origin.ui.conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true, origin.ui);
    return;
  }

  const destDir = origin.tabs.paneState(p).path;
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
    const cleanPw = password && password.length > 0 ? password : null;
    jobId = FileSystem.startCompressJob(targets, destDir, format, archiveName ?? null, cleanPw);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
    return;
  }

  const taskKey = `archive:${jobId}`;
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
      upsertActiveTransfer({
        taskKey,
        windowId: origin.windowId,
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
        cancelling: false,
      });
    }
  } finally {
    FileSystem.releaseArchiveJob(jobId);
    removeActiveTransfer(taskKey);
    endBackgroundTask(finalSnap?.state === "error");
  }

  if (!finalSnap || finalSnap.state === "cancelled") {
    showNotice(t("actions.compressionCancelled"), false, origin.ui, { tone: "info" });
    return;
  }
  if (finalSnap.state === "error") {
    showNotice(finalSnap.error ?? t("actions.compressionFailed"), true, origin.ui);
    return;
  }

  const outPath = finalSnap.outputPath;
  invalidateFolderSizesForDir(destDir);
  batch(() => {
    bumpRefreshTickAllWindows();
    if (outPath) {
      origin.tabs.selectOnly(outPath, p);
    }
  });
  showNotice(
    outPath
      ? t("actions.createdNamed", { name: folderTitleFromPath(outPath) })
      : t("actions.createdArchive", { format: label }),
    false,
    origin.ui,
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
  const origin = captureActionOrigin();
  const p = pane ?? origin.tabs.activePane();
  if (origin.ui.conflictPrompt()) {
    showNotice(t("actions.finishConflictFirst"), true, origin.ui);
    return;
  }

  const panePath = origin.tabs.paneState(p).path;
  const fallbackParent = FileSystem.parentDir(entry.path) ?? "";
  const destDir =
    overrideDestDir ?? (isNonDirectoryPath(panePath) ? fallbackParent : panePath);
  if (!destDir) {
    showNotice(t("actions.noExtractDest"), true, origin.ui);
    return;
  }

  let password = getArchivePassword(entry.path);

  // Stage 1: When extracting directly into an existing folder, check for collisions first
  // so existing files are never silently overwritten without confirmation.
  const conflictRules: ExtractConflictRule[] = [];
  let defaultPolicy: ConflictPolicy = "overwrite";
  if (!intoSubfolder) {
    let conflicts: Awaited<ReturnType<typeof FileSystem.inspectExtractConflicts>> = [];
    while (true) {
      try {
        conflicts = await FileSystem.inspectExtractConflicts(entry.path, destDir, password);
        break;
      } catch (err) {
        const pwKind = classifyArchivePasswordError(err);
        if (pwKind) {
          if (pwKind === "invalid") clearArchivePassword(entry.path);
          const entered = await askArchivePassword(
            entry.path,
            entry.name,
            pwKind === "invalid",
            origin.ui,
          );
          if (!entered) {
            showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
            return;
          }
          password = entered;
          setArchivePassword(entry.path, entered);
          continue;
        }
        showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
        return;
      }
    }

    if (conflicts.length > 0) {
      let applyAllPolicy: ConflictPolicy | null = null;
      const destTitle = folderTitleFromPath(destDir);
      for (let i = 0; i < conflicts.length; i++) {
        const item = conflicts[i];
        let policy: ConflictPolicy;
        if (applyAllPolicy) {
          policy = applyAllPolicy;
        } else {
          const slashIdx = item.relativePath.lastIndexOf("/");
          const innerParent = slashIdx > 0 ? item.relativePath.slice(0, slashIdx) : "";
          const sourceFolderLabel = innerParent ? `${entry.name}/${innerParent}` : entry.name;
          const destFolderLabel = innerParent ? `${destTitle}/${innerParent}` : destTitle;
          const res = await askConflictResolution(
            {
              kind: "extract",
              destDir,
              source: item.source,
              existing: item.existing,
              sourceFolderLabel,
              destFolderLabel,
              conflictIndex: i + 1,
              totalConflicts: conflicts.length,
            },
            origin.ui,
          );
          if (res.choice === "cancel") {
            showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
            return;
          }
          policy = res.choice;
          if (res.applyAll) {
            applyAllPolicy = policy;
          }
        }
        conflictRules.push({ relativePath: item.relativePath, policy });
      }
      if (applyAllPolicy) {
        defaultPolicy = applyAllPolicy;
      }
    }
  }

  let finalSnap: ReturnType<typeof FileSystem.pollArchiveJob> = null;
  while (true) {
    let jobId = 0;
    try {
      jobId = intoSubfolder
        ? FileSystem.startExtractJob(entry.path, destDir, true, password)
        : FileSystem.startExtractJobWithConflicts(
            entry.path,
            destDir,
            false,
            conflictRules,
            defaultPolicy,
            password,
          );
    } catch (err) {
      const pwKind = classifyArchivePasswordError(err);
      if (pwKind) {
        if (pwKind === "invalid") clearArchivePassword(entry.path);
        const entered = await askArchivePassword(
          entry.path,
          entry.name,
          pwKind === "invalid",
          origin.ui,
        );
        if (!entered) {
          showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
          return;
        }
        password = entered;
        setArchivePassword(entry.path, entered);
        continue;
      }
      showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
      return;
    }

    const taskKey = `archive:${jobId}`;
    beginBackgroundTask();
    const startedAt = Date.now();
    finalSnap = null;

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
        upsertActiveTransfer({
          taskKey,
          windowId: origin.windowId,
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
          cancelling: false,
        });
      }
    } finally {
      FileSystem.releaseArchiveJob(jobId);
      removeActiveTransfer(taskKey);
      endBackgroundTask(finalSnap?.state === "error" && !classifyArchivePasswordError(finalSnap.error));
    }

    if (finalSnap?.state === "error") {
      const pwKind = classifyArchivePasswordError(finalSnap.error);
      if (pwKind) {
        if (pwKind === "invalid") clearArchivePassword(entry.path);
        const entered = await askArchivePassword(
          entry.path,
          entry.name,
          pwKind === "invalid",
          origin.ui,
        );
        if (!entered) {
          showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
          return;
        }
        password = entered;
        setArchivePassword(entry.path, entered);
        continue;
      }
    }
    break;
  }

  if (!finalSnap || finalSnap.state === "cancelled") {
    showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
    return;
  }
  if (finalSnap.state === "error") {
    showNotice(finalSnap.error ?? t("actions.extractionFailed"), true, origin.ui);
    return;
  }

  const outDir = finalSnap.outputPath;
  invalidateFolderSizesForDir(destDir);
  batch(() => {
    bumpRefreshTickAllWindows();
    if (intoSubfolder && outDir) {
      origin.tabs.selectOnly(outDir, p);
    }
  });
  showNotice(
    intoSubfolder && outDir
      ? t("actions.extractedTo", { folder: folderTitleFromPath(outDir) })
      : t("actions.extractedHere", { name: entry.name }),
    false,
    origin.ui,
  );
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

/** Extracts selected files or folders from the currently opened virtual archive view. */
export async function extractSelectedArchiveItems(
  overridePaths?: string[],
  targetDestDir?: string,
  pane?: PaneId,
) {
  const origin = captureActionOrigin();
  const p = pane ?? origin.tabs.activePane();
  const state = origin.tabs.paneState(p);
  const selected = overridePaths ?? state.selectedPaths;
  if (selected.length === 0) {
    showNotice(t("actions.selectToExtract"), false, origin.ui);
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
    showNotice(t("actions.noDestFolder"), true, origin.ui);
    return;
  }

  showNotice(
    innerTargets.length === 1
      ? t("actions.extractingOne", { name: folderTitleFromPath(innerTargets[0]) })
      : t("actions.extractingMany", { count: innerTargets.length }),
    false,
    origin.ui,
  );
  const archiveName = folderTitleFromPath(archivePath);
  let password = getArchivePassword(archivePath);
  while (true) {
    beginBackgroundTask();
    let failed = false;
    let pwRetryKind: "required" | "invalid" | null = null;
    try {
      const extracted = await FileSystem.extractArchiveEntries(
        archivePath,
        innerTargets,
        destDir,
        password,
      );
      invalidateFolderSizesForDir(destDir);
      bumpRefreshTickAllWindows();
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
        false,
        origin.ui,
      );
      return;
    } catch (err) {
      pwRetryKind = classifyArchivePasswordError(err);
      if (!pwRetryKind) {
        failed = true;
        showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
        return;
      }
    } finally {
      endBackgroundTask(failed);
    }

    if (pwRetryKind === "invalid") clearArchivePassword(archivePath);
    const entered = await askArchivePassword(
      archivePath,
      archiveName,
      pwRetryKind === "invalid",
      origin.ui,
    );
    if (!entered) {
      showNotice(t("actions.extractionCancelled"), false, origin.ui, { tone: "info" });
      return;
    }
    password = entered;
    setArchivePassword(archivePath, entered);
  }
}

/** Extracts the entire currently browsed archive into a subfolder beside the archive. */
export async function extractCurrentArchiveAll(pane?: PaneId) {
  const originTabs = currentTabsStore();
  const p = pane ?? originTabs.activePane();
  const cur = originTabs.currentPath();
  const parsed = parseArchiveViewPath(cur) ?? parseArchiveViewPath(originTabs.paneState(p).path);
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
  const winId = currentWindowId();
  const p = pane ?? activePane();
  const dirs = paneVisibleEntries(p).filter((e) => e.isDir);
  if (dirs.length === 0) {
    showNotice(t("actions.noFoldersInView"));
    return;
  }
  calculateFolderSizes(dirs, { force, channel: `${winId}:${p}` });
}
