import { emit } from "./plugins/extensions/registry";
// Recycle Bin and permanent delete background job workflows.
import { pathConflict, withPaths } from "./pathConflicts";
import { runFileJob } from "./fileJobs";
import { batch, signal, type Signal } from "nsh";
import { dismissFinishedTask, finishedTasks, type FinishedTask } from "./backgroundTasks";
import { AlertDialog } from "nsh/base";
import { FileSystem, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { isArchiveView } from "../archivePath";
import { formatBytes } from "../format";
import { localizeNativeError, t } from "../i18n";
import { invalidateFolderSizesForPaths } from "./folderSizes";
import { beforeDelete } from "./plugins/extensions/kernel";
import { clearTagsUnderPaths } from "./tags";
import { bumpTrashVersion, refreshChangedPaths } from "./tabs";
import { beginOperation, captureActionOrigin, showNotice, type ActionOrigin } from "./actionsCore";
import { historyRecord, pushUndo } from "./actionsHistory";

export type RecycleFallbackReason =
  | { kind: "tooLarge"; limitBytes: number }
  | { kind: "unavailable" };

export function parseRecycleFallbackError(err: unknown): RecycleFallbackReason | null {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const tooLarge = /^RECYCLE_TOO_LARGE:(\d+)/.exec(msg);
  if (tooLarge) {
    return { kind: "tooLarge", limitBytes: Number(tooLarge[1]) || 0 };
  }
  if (msg.startsWith("RECYCLE_UNAVAILABLE:")) {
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

interface FailedItem {
  path: string;
  error: string;
  original?: FileEntry;
}

interface DeleteContext {
  entries?: FileEntry[];
  retry?: FinishedTask;
}

interface FailureDetails {
  items: Signal<FailedItem[]>;
  identities: Promise<Map<string, string>>;
  busy: Signal<boolean>;
  total: number;
}

// Keep paths and native diagnostics out of the generic task history. Clearing
// a result also releases its retry data, without retaining a window or job.
const details = new WeakMap<FinishedTask, FailureDetails>();
export const deleteFailureDetails = (task: FinishedTask) => details.get(task);

// Capture only failed paths. A directory's timestamp changes during a partial
// deletion, but its filesystem identity survives changes to its children.
async function retryIdentities(items: FailedItem[]) {
  const result = new Map<string, string>();
  const files = items.filter((item) => !item.original?.isDir);
  const stamps = files.length ? await FileSystem.fileStamps(files.map((f) => f.path)) : [];
  for (const [index, item] of files.entries()) {
    if (stamps[index]) result.set(item.path, stamps[index]);
  }
  for (const { path, original } of items) {
    // DiskTree can submit paths without FileEntry metadata.
    if (original?.isDir === false || result.has(path)) continue;
    const id = await FileSystem.directoryIdentity(path);
    if (id) result.set(path, id);
  }
  return result;
}

function rememberFailures(
  task: FinishedTask,
  paths: string[],
  failures: FailedItem[],
  entries?: FileEntry[],
) {
  if (!failures?.length) return;
  const requested = new Set(paths);
  const originals = new Map(entries?.map((entry) => [entry.path, entry]));
  const items: FailedItem[] = [];
  for (const { path, error } of failures) {
    if (requested.delete(path)) items.push({ path, error, original: originals.get(path) });
  }
  if (items.length) {
    details.set(task, {
      items: signal(items),
      identities: retryIdentities(items).catch(() => new Map<string, string>()),
      busy: signal(false),
      total: paths.length,
    });
  }
}

function updateFailures(task: FinishedTask, removed: string[], failures: FailedItem[]) {
  const state = details.get(task);
  if (!state) return;
  const done = new Set(removed);
  const reasons = new Map(failures.map((f) => [f.path, f.error]));
  const remaining = state.items()
    .filter((f) => !done.has(f.path))
    .map((f) => ({ ...f, error: reasons.get(f.path) ?? f.error }));
  state.items.set(remaining);
  if (!remaining.length) dismissFinishedTask(task);
}

function changedSinceDelete(original: FileEntry, current: FileEntry) {
  if (original.isDir !== current.isDir) return true;
  return !current.isDir && (current.size !== original.size || current.modifiedMs !== original.modifiedMs);
}

export async function retryDeleteFailures(task: FinishedTask, path?: string) {
  const state = details.get(task);
  if (!state || state.busy() || !finishedTasks().includes(task)) return;
  const selected = state.items().filter((f) => path === undefined || f.path === path);
  if (!selected.length) return;
  const origin = captureActionOrigin();
  state.busy.set(true);
  try {
    // A retry may happen long after the list changed. Never use the current selection.
    const originalIds = await state.identities;
    const [current, currentIds] = await Promise.all([
      FileSystem.statEntries(selected.map((f) => f.path)),
      retryIdentities(selected),
    ]);
    const byPath = new Map(current.map((entry) => [entry.path, entry]));
    const entries: FileEntry[] = [];
    const blocked: FailedItem[] = [];
    for (const { path, original } of selected) {
      const entry = byPath.get(path);
      const before = originalIds.get(path);
      const now = currentIds.get(path);
      if (!entry) {
        blocked.push({ path, error: t("actions.retryInaccessible") });
      } else if ((original && changedSinceDelete(original, entry)) || (before && now && before !== now)) {
        blocked.push({ path, error: t("actions.retryChanged") });
      } else if (!before || !now) {
        blocked.push({ path, error: t("actions.retryUnverified") });
      } else {
        entries.push(entry);
      }
    }
    if (blocked.length) {
      updateFailures(task, [], blocked);
      showNotice(t("actions.retrySkipped", { count: blocked.length }), true, origin.ui);
    }
    if (entries.length) await deleteTargets(entries, task.kind === "delete", origin, task);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
  } finally {
    state.busy.set(false);
  }
}

export interface DeleteJobOutcome {
  cancelled: boolean;
  removedTopLevel: string[];
  error: string | null;
}

// Count selections, not nested files or cleanup errors on their parent folders.
function batchError(total: number, removed: number, error: string | null): string | null {
  if (!error || total < 2) return error;
  return t("actions.deleteBatchFailed", {
    removed, failed: total - removed, reason: localizeNativeError(error),
  });
}

export async function runPermanentDeleteJob(
  paths: string[],
  targetLabel: string | undefined,
  origin: ActionOrigin = captureActionOrigin(),
  context: DeleteContext = {},
): Promise<DeleteJobOutcome> {
  const finalSnap = await withPaths({ write: paths }, () =>
    runFileJob({
      kind: "delete",
      label: targetLabel ?? paths[0],
      beforeStart: () => beforeDelete(paths),
      start: () => FileSystem.startDeleteJob(paths),
      windowId: origin.windowId,
      destDir: "",
      targetLabel,
      poll: (id) => FileSystem.pollDeleteJob(id),
      bytes: (snap) => snap.deletedBytes,
      retrying: () => !!context.retry,
      onFailure: (task, snap) => rememberFailures(task, paths, snap.failures, context.entries),
    }),
  );
  if (!finalSnap) {
    return { cancelled: true, removedTopLevel: [], error: null };
  }
  if (context.retry) updateFailures(context.retry, finalSnap.removedTopLevel, finalSnap.failures ?? []);
  return {
    cancelled: finalSnap.state === "cancelled",
    removedTopLevel: finalSnap.removedTopLevel,
    error: batchError(paths.length, finalSnap.removedTopLevel.length, finalSnap.error ?? null),
  };
}

export interface TrashJobOutcome {
  cancelled: boolean;
  removedTopLevel: string[];
  error: string | null;
}

async function confirmedTrashedPaths(paths: string[]): Promise<string[]> {
  if (!paths.length || typeof FileSystem.confirmedMissingPaths !== "function") return [];
  try {
    return await FileSystem.confirmedMissingPaths(paths);
  } catch {
    return [];
  }
}

export async function runTrashJob(
  paths: string[],
  targetLabel: string | undefined,
  origin: ActionOrigin = captureActionOrigin(),
  context: DeleteContext = {},
): Promise<TrashJobOutcome> {
  const finalSnap = await withPaths({ write: paths, trash: "add" }, () =>
    runFileJob({
      kind: "trash",
      label: targetLabel ?? paths[0],
      beforeStart: () => beforeDelete(paths),
      start: () => OsShell.startTrashJob(paths),
      windowId: origin.windowId,
      destDir: "",
      targetLabel,
      poll: (id) => OsShell.pollTrashJob(id),
      bytes: (snap) => snap.processedBytes,
      retrying: (snap) => !!context.retry ||
        (!snap.removedTopLevel?.length && !!parseRecycleFallbackError(snap.error)),
      onFailure: (task, snap) => rememberFailures(task, paths, snap.failures, context.entries),
    }),
  );
  if (!finalSnap) {
    return { cancelled: true, removedTopLevel: [], error: null };
  }
  const cancelled = finalSnap.state === "cancelled";
  const error = finalSnap.error ?? null;
  const removedTopLevel = finalSnap.removedTopLevel ??
    (cancelled || error ? await confirmedTrashedPaths(paths) : paths);
  if (context.retry) updateFailures(context.retry, removedTopLevel, finalSnap.failures ?? []);
  // A whole-selection fallback is only safe if nothing was recycled.
  const fallback = !removedTopLevel.length && parseRecycleFallbackError(error);
  return {
    cancelled,
    removedTopLevel,
    error: fallback ? error : batchError(paths.length, removedTopLevel.length, error),
  };
}

export async function confirmDelete(overrideEntries?: FileEntry[], permanent = false) {
  const origin = captureActionOrigin();
  return deleteTargets(overrideEntries ?? origin.tabs.selectedEntries(), permanent, origin);
}

async function deleteTargets(
  targets: FileEntry[],
  permanent: boolean,
  origin: ActionOrigin,
  retry?: FinishedTask,
) {
  const context = { entries: targets, retry };
  if (targets.length === 0) return;
  if (targets.some((e) => isArchiveView(e.path))) return;

  const paths = targets.map((e) => e.path);
  const conflict = pathConflict({ write: paths, trash: permanent ? undefined : "add" });
  if (conflict) {
    showNotice(conflict, true, origin.ui);
    return;
  }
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
  let failed = false;
  let deletedPermanently = permanent;
  let cancelled = false;
  let removedPaths: string[] = [];
  let deleteErr: string | null = null;
  let trashedAtMs: number | undefined;
  const operation = beginOperation(permanent ? "delete" : "trash", { hidden: true });
  try {
    if (permanent) {
      const res = await runPermanentDeleteJob(paths, targetLabel, origin, context);
      cancelled = res.cancelled;
      removedPaths = res.removedTopLevel;
      deleteErr = res.error;
    } else {
      trashedAtMs = Date.now();
      const trashRes = await runTrashJob(paths, targetLabel, origin, context);
      cancelled = trashRes.cancelled;
      removedPaths = trashRes.removedTopLevel;
      if (trashRes.error) {
        const fallback = parseRecycleFallbackError(trashRes.error);
        // Retrying a recycle failure must never switch to permanent deletion.
        if (!fallback || retry) {
          deleteErr = trashRes.error;
        } else {
          const allowPerm = await promptPermanentDeleteFallback(
            fallback,
            targetLabel,
            targets.length,
          );
          if (!allowPerm) {
            cancelled = true;
            return;
          }
          const permRes = await runPermanentDeleteJob(paths, targetLabel, origin, context);
          cancelled = permRes.cancelled;
          removedPaths = permRes.removedTopLevel;
          deletedPermanently = true;
          deleteErr = permRes.error;
        }
      }
    }
    if (removedPaths.length > 0 || cancelled || deleteErr) {
      invalidateFolderSizesForPaths(removedPaths.length > 0 ? removedPaths : paths);
      batch(() => {
        if (removedPaths.length > 0) {
          emit("file.deleted", [...removedPaths]);
          origin.tabs.removePathsFromSelection(removedPaths);
          if (deletedPermanently) {
            clearTagsUnderPaths(removedPaths);
            pushUndo(null);
          } else {
            pushUndo(
              historyRecord(
                "trash",
                removedPaths.map((p) => ({ from: p, to: p })),
                trashedAtMs,
              ),
            );
          }
        }
        refreshChangedPaths(cancelled || deleteErr ? paths : removedPaths);
        if (!deletedPermanently && removedPaths.length > 0) bumpTrashVersion();
      });
    }
    if (deleteErr) throw new Error(deleteErr);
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
    operation.finish(failed ? "failed" : cancelled ? "cancelled" : "completed");
  }
}
