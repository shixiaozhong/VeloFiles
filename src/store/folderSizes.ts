// Asynchronous cached folder-size calculation store for Details view and StatusBar.
import { createJobChannels } from "./jobChannels";
import { FileSystem, type FileEntry } from "explorer-fs";
import { QuickSearch } from "quick-search";
import { signal } from "nsh";
import { logInfo } from "../logger";

export interface CachedFolderSize {
  bytes: number;
  fileCount: number;
  modifiedMs: number;
}

const MAX_CACHE_ENTRIES = 2000;

const sizeCache = new Map<string, CachedFolderSize>();
// Track only the paths for invalidation and to avoid an immediate retry.
// Partial counts and bytes must never be displayed, sorted or reused.
const incompleteKeys = new Set<string>();

function forgetDisplayed(key: string) {
  return sizeCache.delete(key) || incompleteKeys.delete(key);
}
const _folderSizesVersion = signal(0);
// Notify all mounted panes of journal evictions, independently of result writes.
const invalidations = signal(0);
export const folderSizeInvalidations = () => invalidations();
const _calculatingPaths = signal<Record<string, boolean>>({});
// Non-reactive ref-counted mirror so effects calling `calculateFolderSizes` never subscribe
// to `_calculatingPaths` (which would otherwise form a reactive read/write feedback loop).
const calculatingKeyCounts = new Map<string, number>();
const cursors = new Map<string, string>();
const layouts = new Set<string>();
let cacheRevision = 0;
const checking = new Map<string, Promise<boolean>>();
const requests = new Map<string, object>();
const warming = new Map<string, { root: string; resume: () => void }>();
// Per-session diagnostics with no file names or directory paths.
interface SizeQuery {
  requested: number; hits: number; misses: number; deferred: number; exhausted: number;
  checks: number; rechecked: number; denied: number; unavailable: number; checkMs: number; elapsedMs: number; failed: boolean;
}
let lastSizeQuery: SizeQuery | undefined;
const loggedAt = new Map<string, number>();

// One summary per drive and outcome every 30 seconds at most. Only the
// drive letter and aggregate counters leave the calculation job.
function logSizeQuery(root: string | undefined, reason: string, scans: number, query?: SizeQuery) {
  if (!scans && !query) return;
  const drive = root?.match(/^[a-z]:/i)?.[0].toUpperCase() ?? "other";
  const key = drive + reason;
  const now = Date.now();
  if (now - (loggedAt.get(key) ?? 0) < 30_000) return;
  loggedAt.set(key, now);
  logInfo("folderSizes", JSON.stringify({
    drive, reason, scans, ...query,
    hitPercent: query?.requested ? Math.round(query.hits * 1000 / query.requested) / 10 : undefined,
  }));
}

export function folderSizeDiagnostics() {
  return lastSizeQuery && { ...lastSizeQuery };
}
const manual = new Set<string>();
interface ActiveSizeJob {
  keys: Set<string>;
  dirty: Set<string>;
}
const activeJobs = new Set<ActiveSizeJob>();
function markActiveDirty(predicate: (key: string) => boolean) {
  for (const job of activeJobs) {
    for (const key of job.keys) {
      if (predicate(key)) job.dirty.add(key);
    }
  }
}
const channels = createJobChannels("folderSize", (id, notify) =>
  FileSystem.onFolderSizeProgress(id, notify),
);

function normalizeKey(path: string): string {
  return path.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function parentKeyOf(key: string): string | null {
  const idx = key.lastIndexOf("\\");
  if (idx <= 0) return null;
  if (key.startsWith("\\\\")) {
    const rest = key.slice(2);
    const firstSep = rest.indexOf("\\");
    if (firstSep === -1 || idx <= firstSep + 2) return null;
  }
  return key.slice(0, idx);
}

function setCacheEntry(key: string, entry: CachedFolderSize | null) {
  forgetDisplayed(key);
  if (entry) sizeCache.set(key, entry);
  else incompleteKeys.add(key);
  const store = entry ? sizeCache : incompleteKeys;
  while (store.size > MAX_CACHE_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

let calculatingFlushScheduled = false;
function scheduleCalculatingPathsFlush() {
  if (calculatingFlushScheduled) return;
  calculatingFlushScheduled = true;
  queueMicrotask(() => {
    calculatingFlushScheduled = false;
    const next: Record<string, boolean> = {};
    for (const [k, count] of calculatingKeyCounts) {
      if (count > 0) next[k] = true;
    }
    _calculatingPaths.set(next);
  });
}

function updateCalculatingKeys(keys: string[], active: boolean) {
  if (keys.length === 0) return;
  let signalChanged = false;
  for (const k of keys) {
    const prevCount = calculatingKeyCounts.get(k) ?? 0;
    if (active) {
      calculatingKeyCounts.set(k, prevCount + 1);
      if (prevCount === 0) signalChanged = true;
    } else if (prevCount <= 1) {
      if (prevCount === 1) {
        calculatingKeyCounts.delete(k);
        signalChanged = true;
      }
    } else {
      calculatingKeyCounts.set(k, prevCount - 1);
    }
  }
  if (!signalChanged) return;
  scheduleCalculatingPathsFlush();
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
  warming.delete(channel);
  requests.delete(channel);
  channels.stop(channel);
}

export function cancelAutomaticFolderSizes(channel: string) {
  if (!manual.has(channel)) cancelFolderSizeChannel(channel);
}

// One ordered cursor per volume, shared by all panes. A disconnected/older
// service, fallback index or unavailable journal never authorizes subtree reuse.
function syncVolume(root: string, fresh = false): Promise<boolean> {
  const pending = checking.get(root);
  if (pending) {
    if (!fresh) return pending;
    return pending.then(() => syncVolume(root, false));
  }
  const previous = cursors.get(root) ?? "";
  let check!: Promise<boolean>;
  check = (async () => {
    try {
      const change = await QuickSearch.folderSizeChanges(root, previous);
      if (checking.get(root) !== check) return false;
      if (!change.cursor) return false;
      if (change.reset || change.keys.length || change.subtrees.length) {
        const activeKeys: string[] = [];
        for (const job of activeJobs) {
          for (const key of job.keys) activeKeys.push(key);
        }
        const displayed = [
          ...new Set([...sizeCache.keys(), ...incompleteKeys, ...calculatingKeyCounts.keys(), ...activeKeys]),
        ].filter((key) => key.startsWith(root));
        const removed = await FileSystem.applyFolderSizeChanges(
          root, change.reset, change.keys, change.subtrees, displayed,
        );
        if (checking.get(root) !== check) return false;
        const removedSet = new Set(removed);
        if (change.reset) {
          markActiveDirty((key) => key.startsWith(root));
        } else if (removedSet.size) {
          markActiveDirty((key) => removedSet.has(key));
        }
        let refresh = false;
        for (const key of removed) {
          if (forgetDisplayed(key)) refresh = true;
        }
        if (refresh) {
          _folderSizesVersion.update((n) => n + 1);
          invalidations.update((n) => n + 1);
        }
      }
      if (change.mftReady) layouts.add(root);
      else layouts.delete(root);
      cursors.set(root, change.cursor);
      return true;
    } catch {
      return false;
    }
  })();
  checking.set(root, check);
  void check.then((ok) => {
    if (checking.get(root) !== check) return;
    checking.delete(root);
    if (ok && layouts.has(root)) {
      for (const [channel, waiting] of warming) {
        if (waiting.root !== root) continue;
        warming.delete(channel);
        waiting.resume();
      }
    }
    if (!ok) layouts.delete(root);
    if (!ok && cursors.delete(root)) {
      invalidateFolderSizesForDir(root);
      invalidations.update((n) => n + 1);
    }
  });
  return check;
}

/** Restrict speculative work to drives open in this window. */
export function openSizeDrives(volumes: string[], paths: string[]): string[] {
  const available = new Set(volumes.map(normalizeKey));
  const roots = new Set<string>();
  for (const path of paths) {
    const drive = path.replace(/\//g, "\\").match(/^[a-z]:\\/i)?.[0].toLowerCase();
    if (drive && available.has(drive.slice(0, 2))) roots.add(drive);
  }
  return [...roots];
}

export function prepareIndexedFolderSizes(visible: string[], other: string[]) {
  for (const root of visible) {
    if (!cursors.has(root)) void syncVolume(root);
  }
  // Navigation, tab closure and backgrounding cancel outstanding timers.
  const pending = other.filter(root => !visible.includes(root) && !cursors.has(root));
  if (!pending.length) return;
  const next = () => {
    const root = pending.shift();
    if (root && !cursors.has(root)) void syncVolume(root);
    if (pending.length) timer = setTimeout(next, 2_000);
  };
  let timer = setTimeout(next, 2_000);
  return () => clearTimeout(timer);
}

/** Only poll volumes which successfully negotiated a journal checkpoint. */
export function refreshIndexedFolderSizes(path: string) {
  const root = path.replace(/\//g, "\\").toLowerCase().match(/^[a-z]:\\/)?.[0];
  if (root && cursors.has(root)) void syncVolume(root);
}

/** Invalidates cached folder sizes for `dirPath` and nested child directories under it. */
export function invalidateFolderSizesForDir(dirPath: string) {
  const dirKey = normalizeKey(dirPath);
  if (!dirKey) return;
  cacheRevision++;
  FileSystem.forgetFolderSizes([dirPath]);
  const prefix = `${dirKey}\\`;
  markActiveDirty((key) => key === dirKey || key.startsWith(prefix));
  let removed = false;
  for (const key of [...sizeCache.keys(), ...incompleteKeys]) {
    if (key === dirKey || key.startsWith(prefix)) {
      forgetDisplayed(key);
      removed = true;
    }
  }
  if (removed) {
    _folderSizesVersion.update((n) => n + 1);
  }
}

/**
 * Surgically invalidates cached folder sizes for mutated `paths` (each path + its descendants)
 * and their ancestor directories (exact ancestor keys only), preserving untouched sibling folders.
 */
export function invalidateFolderSizesForPaths(paths: readonly string[]) {
  if (paths.length === 0) return;
  cacheRevision++;
  FileSystem.forgetFolderSizes([...paths]);
  if (!sizeCache.size && !incompleteKeys.size && !calculatingKeyCounts.size && !activeJobs.size) return;
  const exactKeys = new Set<string>();
  const seenTargets = new Set<string>();

  for (const raw of paths) {
    const key = normalizeKey(raw);
    if (!key || seenTargets.has(key)) continue;
    seenTargets.add(key);
    exactKeys.add(key);

    let ancestor = parentKeyOf(key);
    while (ancestor) {
      exactKeys.add(ancestor);
      ancestor = parentKeyOf(ancestor);
    }
  }

  if (seenTargets.size === 0) return;
  const affected = (key: string) => {
    if (exactKeys.has(key)) return true;
    for (let parent = parentKeyOf(key); parent; parent = parentKeyOf(parent)) {
      if (seenTargets.has(parent)) return true;
    }
    return false;
  };

  let removed = false;
  markActiveDirty(affected);
  for (const key of [...sizeCache.keys(), ...incompleteKeys]) {
    if (affected(key)) {
      forgetDisplayed(key);
      removed = true;
    }
  }
  if (removed) {
    _folderSizesVersion.update((n) => n + 1);
  }
}

/** Clears all cached folder sizes without stopping active jobs. */
export function clearFolderSizeCache() {
  FileSystem.forgetFolderSizes([]);
  cacheRevision++;
  markActiveDirty(() => true);
  warming.clear();
  layouts.clear();
  cursors.clear();
  checking.clear();
  if (!sizeCache.size && !incompleteKeys.size) return;
  sizeCache.clear();
  incompleteKeys.clear();
  _folderSizesVersion.update((n) => n + 1);
}

/** Stops all active folder-size subscriptions and workers on shutdown or reset. */
export function cleanupFolderSizeJobs() {
  cacheRevision++;
  warming.clear();
  layouts.clear();
  requests.clear();
  checking.clear();
  activeJobs.clear();
  incompleteKeys.clear();
  loggedAt.clear();
  channels.stopAll();
  calculatingKeyCounts.clear();
  _calculatingPaths.set({});
  FileSystem.cancelAllFolderSizeJobs();
}

/** Starts or refreshes recursive size calculation for folder entries on a named channel. */
export function calculateFolderSizes(
  entries: FileEntry[],
  options?: {
    force?: boolean;
    channel?: string;
    automatic?: boolean;
    useIndex?: boolean;
    viewport?: Viewport;
    skipIncomplete?: boolean;
  },
) {
  const force = options?.force ?? false;
  const channel = options?.channel ?? "manual";
  const skipIncomplete = !force && Boolean(options?.skipIncomplete);
  const dirs = entries.filter((e) => e.isDir);
  if (options?.automatic && manual.has(channel)) return;
  const ticket = {};
  warming.delete(channel);
  requests.set(channel, ticket);
  if (dirs.length === 0) {
    if (force) cancelFolderSizeChannel(channel);
    return;
  }
  const root = normalizeKey(dirs[0].path).match(/^[a-z]:\\/)?.[0];
  if (!force && options?.useIndex && root && dirs.every((d) => normalizeKey(d.path).startsWith(root))) {
    void calculateIndexed(dirs, root, channel, ticket, options.viewport, skipIncomplete);
    return;
  }
  if (force) invalidateFolderSizesForPaths(dirs.map((d) => d.path));
  const scans = startScan(dirs, channel, force, !!options?.automatic, undefined, true, skipIncomplete);
  if (options?.automatic && scans) logSizeQuery(root, "no_index", scans);
}

type Viewport = () => string[];

// Resolve each path at most once per pass. Read the viewport again after
// every await so scrolling can change the next page without cancelling I/O.
export function takeSizePage<T>(queue: Map<string, T>, visible: string[], limit: number) {
  const page = new Map<string, T>();
  const take = (path: string) => {
    const entry = queue.get(path);
    if (entry === undefined) return;
    page.set(path, entry);
    queue.delete(path);
  };
  for (const path of visible) {
    if (page.size >= limit) break;
    take(path);
  }
  for (const path of queue.keys()) {
    if (page.size >= limit) break;
    take(path);
  }
  return page;
}

async function calculateIndexed(
  dirs: FileEntry[], root: string, channel: string, ticket: object,
  viewport?: Viewport, skipIncomplete = false,
) {
  const synced = await syncVolume(root);
  if (requests.get(channel) !== ticket) return;
  const resolved = new Set<string>();
  let query: SizeQuery | undefined;
  let reason = synced ? "not_ready" : "no_cursor";
  if (synced && layouts.has(root)) {
    reason = "indexed";
    const queue = new Map<string, number>();
    const later = new Map<string, number>();
    for (const dir of dirs) {
      const key = normalizeKey(dir.path);
      const cached = sizeCache.get(key);
      if (
        !calculatingKeyCounts.has(key) &&
        !(skipIncomplete && incompleteKeys.has(key)) &&
        (!cached || cached.modifiedMs !== dir.modifiedMs)
      ) {
        queue.set(dir.path, dir.modifiedMs);
      }
    }
    const started = Date.now();
    const requested = queue.size;
    let checks = 0, rechecked = 0, denied = 0, unavailable = 0;
    let checkMs = 0, deferred = 0, exhausted = 0;
    let failed = false;
    const job: ActiveSizeJob = {
      keys: new Set([...queue.keys()].map(normalizeKey)),
      dirty: new Set(),
    };
    const retriesByPath = new Map<string, number>();
    activeJobs.add(job);
    try {
      while (queue.size || later.size) {
        const visible = viewport?.() ?? [];
        const extended = queue.size === 0 ||
          (!visible.some(path => queue.has(path)) && visible.some(path => later.has(path)));
        const candidates = takeSizePage(extended ? later : queue, visible, extended ? 1 : 256);
        for (const path of candidates.keys()) job.dirty.delete(normalizeKey(path));
        try {
          const batch = await QuickSearch.folderSizeBatch(root, [...candidates.keys()], extended);
          if (requests.get(channel) !== ticket) return;
          if (!layouts.has(root) || !cursors.has(root)) {
            reason = "invalidated";
            break;
          }
          checks += batch.checks;
          rechecked += batch.rechecked;
          denied += batch.denied;
          unavailable += batch.unavailable;
          checkMs += batch.checkMs;
          for (const path of batch.deferred) {
            if (!candidates.has(path)) continue;
            if (extended) exhausted++;
            else {
              deferred++;
              later.set(path, candidates.get(path)!);
            }
          }
          let wrote = false;
          for (const { path, bytes, fileCount } of batch.totals) {
            const key = normalizeKey(path);
            if (!candidates.has(path) || calculatingKeyCounts.has(key)) continue;
            if (job.dirty.delete(key)) {
              const tries = retriesByPath.get(path) ?? 0;
              if (tries < 2) {
                retriesByPath.set(path, tries + 1);
                queue.set(path, candidates.get(path)!);
              }
              continue;
            }
            setCacheEntry(key, { bytes, fileCount, modifiedMs: candidates.get(path)! });
            resolved.add(path);
            wrote = true;
          }
          if (wrote) _folderSizesVersion.update((n) => n + 1);
        } catch {
          failed = true;
          break;
        }
      }
    } finally {
      activeJobs.delete(job);
    }
    if (requested) {
      query = {
        requested, hits: resolved.size, misses: requested - resolved.size, deferred, exhausted,
        checks, rechecked, denied, unavailable, checkMs, elapsedMs: Date.now() - started, failed,
      };
      lastSizeQuery = query;
      if (failed) reason = "query_failed";
      else if (reason === "indexed" && query.misses) reason = "partial";
    }
    if (resolved.size && requests.get(channel) === ticket) void syncVolume(root, true);
  }
  if (requests.get(channel) !== ticket) return;
  // A large listing can evict early cache hits before the last page.
  // Never rescan those paths only because the display cache is bounded.
  const remaining = resolved.size ? dirs.filter(d => !resolved.has(d.path)) : dirs;
  const scheduled = startScan(
    remaining, channel, false, true, synced && cursors.has(root) ? root : undefined, true, skipIncomplete,
  );
  logSizeQuery(root, reason, scheduled ?? 0, query);
  if (scheduled && synced && !layouts.has(root)) {
    // Only replace an automatic scan owned by this pane. Completed entries
    // stay cached and a manual recalculation always wins.
    warming.set(channel, { root, resume: () => {
      if (requests.get(channel) !== ticket || manual.has(channel)) return;
      channels.stop(channel);
      void calculateIndexed(dirs, root, channel, ticket, viewport, false);
    }});
  }
}

function startScan(
  dirs: FileEntry[], channel: string, force: boolean, automatic: boolean,
  root?: string, retry = true, skipIncomplete = false,
) {
  const seenKeys = new Set<string>();
  const uncachedDirs: FileEntry[] = [];
  let hasUnscheduledDir = false;

  for (const entry of dirs) {
    const key = normalizeKey(entry.path);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (!force) {
      const cached = sizeCache.get(key);
      if (
        (cached && cached.modifiedMs === entry.modifiedMs) ||
        (skipIncomplete && incompleteKeys.has(key))
      ) {
        continue;
      }
      if (!calculatingKeyCounts.has(key)) {
        hasUnscheduledDir = true;
      }
    } else {
      hasUnscheduledDir = true;
    }
    uncachedDirs.push(entry);
  }

  if (!hasUnscheduledDir || uncachedDirs.length === 0) {
    return;
  }

  // Stop any previous job on this channel first, then re-filter against other channels' active keys
  // so restarting this channel never drops its own still-pending folders or collides with another pane.
  channels.stop(channel);

  const queuedDirs: FileEntry[] = [];
  const modifiedByKey = new Map<string, number>();
  for (const entry of uncachedDirs) {
    const key = normalizeKey(entry.path);
    if (!force && calculatingKeyCounts.has(key)) {
      continue;
    }
    queuedDirs.push(entry);
    modifiedByKey.set(key, entry.modifiedMs);
  }

  if (queuedDirs.length === 0) {
    return;
  }
  const paths = queuedDirs.map((e) => e.path);
  let pendingKeys = queuedDirs.map((e) => normalizeKey(e.path));
  const staleKeys = new Set<string>();
  const job: ActiveSizeJob = { keys: new Set(pendingKeys), dirty: new Set() };
  activeJobs.add(job);
  if (!automatic) manual.add(channel);
  updateCalculatingKeys(pendingKeys, true);
  channels.start(channel, {
    label: paths[0],
    hidden: automatic,
    open: () => root ? FileSystem.startIndexedFolderSizeJob(paths) : FileSystem.startFolderSizeJob(paths),
    async poll(task, jobId) {
      const snap = await FileSystem.pollFolderSizeJob(jobId);
      if (task.disposed) return "cancelled";
      if (!snap) return "failed";
      if (snap.newlyCompleted.length > 0) {
        const doneKeys: string[] = [];
        for (const item of snap.newlyCompleted) {
          const key = normalizeKey(item.path);
          doneKeys.push(key);
          job.keys.delete(key);
          if (job.dirty.delete(key)) {
            staleKeys.add(key);
            continue;
          }
          const modMs = modifiedByKey.get(key) ?? 0;
          setCacheEntry(key, item.incomplete ? null : {
            bytes: item.bytes,
            fileCount: item.fileCount,
            modifiedMs: modMs,
          });
        }
        if (doneKeys.length > 0) {
          const doneSet = new Set(doneKeys);
          pendingKeys = pendingKeys.filter((k) => !doneSet.has(k));
          updateCalculatingKeys(doneKeys, false);
        }
        _folderSizesVersion.update((n) => n + 1);
      }

      task.report(queuedDirs.length - pendingKeys.length, queuedDirs.length);
      if (snap.cancelled) return "cancelled";
      if (snap.done && (root || staleKeys.size)) {
        // Recheck changes during a long scan. Retry affected roots once, without
        // a recursive retry loop when the directory is continuously changing.
        const ticket = requests.get(channel);
        const checked = root ? syncVolume(root, true) : Promise.resolve(false);
        void checked.then((ok) => {
          if (!retry || !ticket || requests.get(channel) !== ticket) return;
          const stale = queuedDirs.filter((e) => {
            const key = normalizeKey(e.path);
            return staleKeys.has(key) || (queuedDirs.length <= MAX_CACHE_ENTRIES && !sizeCache.has(key) && !incompleteKeys.has(key));
          });
          if (stale.length) startScan(stale, channel, false, automatic, ok ? root : undefined, false);
        });
      }
      return snap.done ? "completed" : null;
    },
    release(jobId) {
      activeJobs.delete(job);
      warming.delete(channel);
      manual.delete(channel);
      if (pendingKeys.length) updateCalculatingKeys(pendingKeys, false);
      if (jobId !== undefined) FileSystem.releaseFolderSizeJob(jobId);
    },
  });
  return queuedDirs.length;
}
