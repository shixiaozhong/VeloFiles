// Asynchronous cached folder-size calculation store for Details view and StatusBar.
import { FileSystem, type FileEntry } from "explorer-fs";
import { signal } from "nsh";

export interface CachedFolderSize {
  bytes: number;
  fileCount: number;
  modifiedMs: number;
}

const MAX_CACHE_ENTRIES = 2000;
const FOLDER_SIZE_POLL_MS = 50;

const sizeCache = new Map<string, CachedFolderSize>();
const _folderSizesVersion = signal(0);
const _calculatingPaths = signal<Record<string, boolean>>({});

interface ActiveChannelJob {
  jobId: number;
  timer: ReturnType<typeof setInterval> | null;
  pendingKeys: string[];
  modifiedByKey: Map<string, number>;
}

const activeChannels = new Map<string, ActiveChannelJob>();

function normalizeKey(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

function setCacheEntry(key: string, entry: CachedFolderSize) {
  if (sizeCache.has(key)) {
    sizeCache.delete(key);
  }
  sizeCache.set(key, entry);
  while (sizeCache.size > MAX_CACHE_ENTRIES) {
    const oldest = sizeCache.keys().next().value;
    if (oldest === undefined) break;
    sizeCache.delete(oldest);
  }
}

function updateCalculatingKeys(keys: string[], active: boolean) {
  if (keys.length === 0) return;
  _calculatingPaths.update((prev) => {
    const next = { ...prev };
    let changed = false;
    for (const k of keys) {
      if (active) {
        if (!next[k]) {
          next[k] = true;
          changed = true;
        }
      } else if (next[k]) {
        delete next[k];
        changed = true;
      }
    }
    return changed ? next : prev;
  });
}

function stopChannel(channel: string) {
  const existing = activeChannels.get(channel);
  if (!existing) return;
  activeChannels.delete(channel);
  if (existing.timer !== null) {
    clearInterval(existing.timer);
  }
  FileSystem.releaseFolderSizeJob(existing.jobId);
  updateCalculatingKeys(existing.pendingKeys, false);
}

/** Reactive signal incremented whenever cached folder sizes update or clear. */
export const folderSizesVersion = () => _folderSizesVersion();

/** Returns cached recursive size for `path` (or `null` when uncached or mtime changed). */
export function folderSizeFor(path: string, modifiedMs?: number): CachedFolderSize | null {
  void _folderSizesVersion();
  const cached = sizeCache.get(normalizeKey(path));
  if (!cached) return null;
  if (modifiedMs !== undefined && cached.modifiedMs !== modifiedMs) {
    return null;
  }
  return cached;
}

/** Returns `true` while a background folder-size calculation is active for `path`. */
export function isFolderSizeCalculating(path: string): boolean {
  return Boolean(_calculatingPaths()[normalizeKey(path)]);
}

/** Cancels any active folder-size calculation running on `channel`. */
export function cancelFolderSizeChannel(channel: string) {
  stopChannel(channel);
}

/** Invalidates cached folder sizes for `dirPath` and nested child directories under it. */
export function invalidateFolderSizesForDir(dirPath: string) {
  const dirKey = normalizeKey(dirPath);
  if (!dirKey) return;
  const prefixBackslash = `${dirKey}\\`;
  const prefixSlash = `${dirKey}/`;
  let removed = false;
  for (const key of Array.from(sizeCache.keys())) {
    if (key === dirKey || key.startsWith(prefixBackslash) || key.startsWith(prefixSlash)) {
      sizeCache.delete(key);
      removed = true;
    }
  }
  if (removed) {
    _folderSizesVersion.update((n) => n + 1);
  }
}

/** Clears all cached folder sizes without stopping active jobs. */
export function clearFolderSizeCache() {
  if (sizeCache.size === 0) return;
  sizeCache.clear();
  _folderSizesVersion.update((n) => n + 1);
}

/** Stops all active folder-size timers/workers cleanly on shutdown or reset. */
export function cleanupFolderSizeJobs() {
  for (const ch of Array.from(activeChannels.keys())) {
    stopChannel(ch);
  }
  _calculatingPaths.set({});
  FileSystem.cancelAllFolderSizeJobs();
}

/** Starts or refreshes recursive size calculation for folder entries on a named channel. */
export function calculateFolderSizes(
  entries: FileEntry[],
  options?: { force?: boolean; channel?: string },
) {
  const force = options?.force ?? false;
  const channel = options?.channel ?? "manual";
  const dirs = entries.filter((e) => e.isDir);
  if (dirs.length === 0) {
    if (force) stopChannel(channel);
    return;
  }

  const seenKeys = new Set<string>();
  const queuedDirs: FileEntry[] = [];
  const modifiedByKey = new Map<string, number>();

  for (const entry of dirs) {
    const key = normalizeKey(entry.path);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (!force) {
      const cached = sizeCache.get(key);
      if (cached && cached.modifiedMs === entry.modifiedMs) {
        continue;
      }
      if (_calculatingPaths()[key]) {
        continue;
      }
    }
    queuedDirs.push(entry);
    modifiedByKey.set(key, entry.modifiedMs);
  }

  if (queuedDirs.length === 0) {
    return;
  }

  stopChannel(channel);

  const pendingKeys = queuedDirs.map((e) => normalizeKey(e.path));
  updateCalculatingKeys(pendingKeys, true);

  const jobId = FileSystem.startFolderSizeJob(queuedDirs.map((e) => e.path));
  const record: ActiveChannelJob = {
    jobId,
    timer: null,
    pendingKeys,
    modifiedByKey,
  };

  const pollOnce = () => {
    const current = activeChannels.get(channel);
    if (!current || current.jobId !== jobId) return;

    const snap = FileSystem.pollFolderSizeJob(jobId);
    if (!snap) {
      stopChannel(channel);
      return;
    }

    if (snap.newlyCompleted.length > 0) {
      const doneKeys: string[] = [];
      for (const item of snap.newlyCompleted) {
        const key = normalizeKey(item.path);
        const modMs = record.modifiedByKey.get(key) ?? 0;
        setCacheEntry(key, {
          bytes: item.bytes,
          fileCount: item.fileCount,
          modifiedMs: modMs,
        });
        doneKeys.push(key);
      }
      updateCalculatingKeys(doneKeys, false);
      _folderSizesVersion.update((n) => n + 1);
    }

    if (snap.done) {
      stopChannel(channel);
    }
  };

  activeChannels.set(channel, record);
  record.timer = setInterval(pollOnce, FOLDER_SIZE_POLL_MS);
}
