import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import { t } from "./i18n";
import { tidyEnabled } from "./provider";
import { activeSmartConditions } from "../../../shared/rules/conditions";
import { tidyFileIdentity } from "./tidyIdentity";
import { scanOrganizer } from "./tidyQuery";
import { isTempDownloadEntry } from "./tidyTemplates";
import {
  autoWatchTargets,
  autoWatchTidyRulesForFolder,
  executeTidyPlan,
  planAutoWatchFolderTidy,
  tidyRulesVersion,
} from "./tidyRules";
import { tidyAutoWatchDebounceSec, tidyAutoWatchEnabled } from "./tidySettings";
// Use a complete snapshot per watched root. A directory notification alone cannot
// distinguish an existing file from a newly downloaded file.

interface KnownFile {
  id: string;
  growing?: { size: number; quietScans: number };
}

interface Watch {
  path: string;
  version: number;
  outputVersion: number;
  rootId?: string;
  known?: Map<string, KnownFile>;
  retries: Map<string, number>;
  retryDelay?: number;
  running?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  dirty: boolean;
}

const watches = new Map<string, Watch>();

function current(watch: Watch) {
  return watches.get(extension.api.format.pathKey(watch.path)) === watch &&
    tidyEnabled() && tidyAutoWatchEnabled() && watch.version === tidyRulesVersion();
}

export function stopTidyAutoWatch() {
  for (const w of watches.values()) if (w.timer !== undefined) clearTimeout(w.timer);
  watches.clear();
}

// A move, rename or undo must not feed another rule, including in a nested watch.
export function rememberTidyOutput(from: string, to: string, stamp: string) {
  const source = extension.api.format.pathKey(from);
  const target = extension.api.format.pathKey(to);
  for (const w of watches.values()) {
    const prefix = extension.api.format.pathKey(w.path) + "\\";
    if (!source.startsWith(prefix) && !target.startsWith(prefix)) continue;
    w.outputVersion++;
    w.known?.delete(source);
    w.retries.delete(source);
    w.retries.delete(target);
    if (target.startsWith(prefix)) {
      w.known?.set(target, { id: tidyFileIdentity(stamp) });
    }
  }
}

async function readSnapshot(w: Watch, enumerate: typeof scanOrganizer) {
  const rules = autoWatchTidyRulesForFolder(w.path);
  if (!rules.length || !current(w)) return;
  const before = await extension.api.fs.directoryIdentity(w.path);
  if (!current(w)) return;
  if (!before) throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }));
  const entries = (await enumerate(w.path, rules, true, () => current(w))).filter((e) => !e.isDir);
  if (!current(w)) return;
  // One batch, no file contents. Compare identities, not mtimes or sizes.
  const stamps = entries.length ? await extension.api.fs.fileStamps(entries.map((e) => e.path)) : [];
  const rootId = await extension.api.fs.directoryIdentity(w.path);
  if (!current(w)) return;
  if (!rootId || stamps.length !== entries.length) {
    throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }));
  }
  if (before !== rootId) {
    // Never pair a listing from the old directory with the replacement's ID.
    w.known = undefined;
    w.retries.clear();
    w.dirty = true;
    return;
  }
  // Match indices are relative to this exact scan's ordered list of rules.
  const sizeLimits = rules.map((rule) => {
    let limit = 0;
    for (const c of activeSmartConditions(rule.conditions, rule.selectConditions)) {
      if (c.field !== "size" || (c.op !== "gt" && c.op !== "gte")) continue;
      const bytes = c.numberValue ?? Number(c.value);
      limit = Math.max(limit, c.op === "gt" ? Math.floor(bytes) + 1 : Math.ceil(bytes));
    }
    return limit;
  });
  return { entries, stamps, rootId, sizeLimits };
}

async function scan(w: Watch, enumerate: typeof scanOrganizer) {
  const outputVersion = w.outputVersion;
  // Only an incomplete scan or a different root invalidates the baseline.
  // Execution and planning errors must not swallow the following arrivals.
  const snapshot = await readSnapshot(w, enumerate).catch((err) => {
    w.known = undefined;
    w.retries.clear();
    throw err;
  });
  if (!snapshot || !current(w)) return;
  // A move or undo updated the baseline while the provider was scanning.
  // Keep those identities and retry so unrelated arrivals are still handled.
  if (w.outputVersion !== outputVersion) {
    w.dirty = true;
    return;
  }
  const { entries, stamps, rootId, sizeLimits } = snapshot;
  const previous = w.rootId === rootId ? w.known : undefined;
  const retries = w.retries;
  w.retries = new Map();
  const next = new Map<string, KnownFile>();
  const arrivals = entries.filter((entry, i) => {
    const key = extension.api.format.pathKey(entry.path);
    const old = previous?.get(key);
    const id = tidyFileIdentity(stamps[i]);
    // Losing read access temporarily must not turn an old file into a new one.
    const file: KnownFile = { id: id || old?.id || "" };
    next.set(key, file);
    if (!previous) return false;
    const fresh = !old || !!(id && old.id && id !== old.id);
    if (fresh) retries.delete(key);
    const pending = fresh ? undefined : old?.growing;
    if (!fresh && !pending && !retries.has(key)) return false;

    // A writer may pause below a size threshold. Only track unmatched arrivals,
    // and retire them after two quiet scans so later edits stay out of scope.
    if (entry.matchedRules?.length) {
      return !pending || (entry.size > pending.size &&
        entry.matchedRules.some((index) => pending.size < sizeLimits[index]));
    }
    if (isTempDownloadEntry(entry)) return false;
    const quietScans = pending && entry.size === pending.size ? pending.quietScans + 1 : 0;
    if (quietScans < 2 && sizeLimits.some((limit) => entry.size < limit)) {
      file.growing = { size: entry.size, quietScans };
      w.retryDelay = Math.min(w.retryDelay ?? Infinity, tidyAutoWatchDebounceSec() * 1000);
    }
    return false;
  });
  w.rootId = rootId;
  w.known = next;
  if (!arrivals.length) return;
  const plan = await planAutoWatchFolderTidy(w.path, arrivals);
  if (!current(w)) return;
  if (plan.invalidDestinations?.length) {
    extension.api.window.notify(t("tidyRules.invalidDestinations", {
      count: plan.invalidDestinations.length, path: plan.invalidDestinations[0],
    }), true);
  }
  if (!plan.items.length) return;
  const result = await executeTidyPlan(plan, undefined, {
    trigger: "auto",
    checkWritable: true,
    isCurrent: () => current(w),
  });
  if (!current(w)) return;
  let exhausted: string | undefined;
  const defer = (path: string, limit: number, baseDelay: number) => {
    const key = extension.api.format.pathKey(path);
    const attempt = retries.get(key) ?? 0;
    if (attempt >= limit) {
      exhausted ??= path;
      return;
    }
    w.retries.set(key, attempt + 1);
    w.retryDelay = Math.min(w.retryDelay ?? Infinity, baseDelay * 2 ** attempt);
  };
  for (const path of result.busyPaths ?? []) defer(path, 5, 500);
  for (const path of result.deferredPaths ?? []) defer(path, 2, tidyAutoWatchDebounceSec() * 1000);
  if (exhausted) extension.api.window.notify(t("actions.pathBusy", { path: exhausted }), true);
}

function run(w: Watch, enumerate = scanOrganizer): Promise<void> {
  if (w.running) {
    w.dirty = true;
    return w.running;
  }
  w.retryDelay = undefined;
  w.running = scan(w, enumerate).catch((err) => {
    extension.api.window.warn(w.path, err);
    if (current(w)) {
      extension.api.window.notify(w.known ? String(err) : t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }), true);
    }
  }).finally(() => {
    w.running = undefined;
    if (current(w) && (w.dirty || w.retryDelay !== undefined)) schedule(w, w.retryDelay);
  });
  return w.running;
}

function schedule(w: Watch, delayMs = tidyAutoWatchDebounceSec() * 1000) {
  w.dirty = false;
  if (w.timer !== undefined) clearTimeout(w.timer);
  w.timer = setTimeout(() => {
    w.timer = undefined;
    void run(w);
  }, Math.max(50, delayMs));
}

// Reset the baseline when rules change, even if the watched paths are the same.
export function syncTidyAutoWatch() {
  if (!tidyEnabled() || !tidyAutoWatchEnabled()) return stopTidyAutoWatch();
  const version = tidyRulesVersion();
  if (watches.size && [...watches.values()].every((w) => w.version === version)) return;
  stopTidyAutoWatch();
  for (const { path } of autoWatchTargets()) {
    const w: Watch = { path, version, outputVersion: 0, retries: new Map(), dirty: false };
    watches.set(extension.api.format.pathKey(path), w);
    void run(w);
  }
}

/** Invalidate in-flight work from the previous directory even if its path is unchanged. */
export function resetTidyWatchBaselines(paths: string[]) {
  for (const path of paths) {
    const key = extension.api.format.pathKey(path);
    const old = watches.get(key);
    if (!old || !current(old)) continue;
    if (old.timer !== undefined) clearTimeout(old.timer);
    const next: Watch = { path: old.path, version: old.version, outputVersion: 0, retries: new Map(), dirty: false };
    watches.set(key, next);
    void run(next);
  }
}

export function notifyTidyWatchedDirChanges(changedKeys: ReadonlySet<string>, delayMs?: number) {
  for (const key of changedKeys) {
    const w = watches.get(extension.api.format.pathKey(key));
    if (w && current(w)) schedule(w, delayMs);
  }
}

export async function flushAutoWatchFolderNow(path: string, enumerate = scanOrganizer) {
  syncTidyAutoWatch();
  const w = watches.get(extension.api.format.pathKey(path));
  if (!w) return;
  if (w.running) await w.running;
  if (w.timer !== undefined) clearTimeout(w.timer);
  await run(w, enumerate);
}
