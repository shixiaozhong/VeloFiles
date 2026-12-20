// Use a complete snapshot per watched root. A directory notification alone cannot
// distinguish an existing file from a newly downloaded file.
import { FileSystem } from "explorer-fs";
import { folderTitleFromPath } from "../format";
import { t } from "../i18n";
import { logWarn } from "../logger";
import { showNotice } from "./actionsCore";
import { tidyEnabled } from "./plugins";
import { scanOrganizer } from "./tidyQuery";
import { normalizePathKey } from "./tabs";
import {
  autoWatchTargets,
  autoWatchTidyRulesForFolder,
  executeTidyPlan,
  planAutoWatchFolderTidy,
  tidyRulesVersion,
} from "./tidyRules";
import { tidyAutoWatchDebounceSec, tidyAutoWatchEnabled } from "./tidySettings";

interface Watch {
  path: string;
  version: number;
  rootId?: string;
  known?: Set<string>;
  recovering?: boolean;
  running?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  retry: number;
  dirty: boolean;
}

const watches = new Map<string, Watch>();

function current(watch: Watch) {
  return watches.get(normalizePathKey(watch.path)) === watch &&
    tidyEnabled() && tidyAutoWatchEnabled() && watch.version === tidyRulesVersion();
}

export function stopTidyAutoWatch() {
  for (const w of watches.values()) if (w.timer !== undefined) clearTimeout(w.timer);
  watches.clear();
}

// A move, rename or undo must not feed another rule, including in a nested watch.
export function rememberTidyOutput(path: string) {
  const key = normalizePathKey(path);
  for (const w of watches.values()) {
    if (key.startsWith(normalizePathKey(w.path) + "\\")) w.known?.add(key);
  }
}

async function scan(w: Watch) {
  const rules = autoWatchTidyRulesForFolder(w.path);
  if (!rules.length || !current(w)) return;
  const entries = await scanOrganizer(w.path, rules, true, () => current(w));
  if (!current(w)) return;
  // A notification from the old handle may already be queued when a new
  // directory appears at this path, before the native health check runs.
  const rootId = await FileSystem.directoryIdentity(w.path);
  if (!current(w)) return;
  if (!rootId) throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }));
  const next = new Set(entries.map((e) => normalizePathKey(e.path)));
  const previous = w.rootId === rootId ? w.known : undefined;
  w.rootId = rootId;
  if (w.recovering || !previous || ![...next].some((key) => !previous.has(key))) {
    w.recovering = false;
    w.known = next;
    return;
  }
  const arrivals = entries.filter((entry) => !entry.isDir && !previous.has(normalizePathKey(entry.path)));
  const plan = await planAutoWatchFolderTidy(w.path, arrivals);
  if (!current(w)) return;
  w.known = next;
  if (!plan.items.length) return;
  const result = await executeTidyPlan(plan, undefined, {
    trigger: "auto",
    checkWritable: true,
    isCurrent: () => current(w),
  });
  if (current(w) && result.deferredPaths?.length && w.retry < 2) {
    for (const path of result.deferredPaths) next.delete(normalizePathKey(path));
    w.retry++;
    w.dirty = true;
  } else {
    w.retry = 0;
  }
}

function run(w: Watch): Promise<void> {
  if (w.running) {
    w.dirty = true;
    return w.running;
  }
  w.running = scan(w).catch((err) => {
    logWarn("tidy-watch", w.path, err);
    if (current(w)) {
      w.recovering = true;
      showNotice(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }), true);
    }
  }).finally(() => {
    w.running = undefined;
    if (w.dirty && current(w)) schedule(w);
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
    const w: Watch = { path, version, retry: 0, dirty: false };
    watches.set(normalizePathKey(path), w);
    void run(w);
  }
}

/** Invalidate in-flight work from the previous directory even if its path is unchanged. */
export function resetTidyWatchBaselines(paths: string[]) {
  for (const path of paths) {
    const key = normalizePathKey(path);
    const old = watches.get(key);
    if (!old || !current(old)) continue;
    if (old.timer !== undefined) clearTimeout(old.timer);
    const next: Watch = { path: old.path, version: old.version, retry: 0, dirty: false };
    watches.set(key, next);
    void run(next);
  }
}

export function notifyTidyWatchedDirChanges(changedKeys: ReadonlySet<string>, delayMs?: number) {
  for (const key of changedKeys) {
    const w = watches.get(normalizePathKey(key));
    if (w && current(w)) schedule(w, delayMs);
  }
}

export async function flushAutoWatchFolderNow(path: string) {
  syncTidyAutoWatch();
  const w = watches.get(normalizePathKey(path));
  if (!w) return;
  if (w.running) await w.running;
  if (w.timer !== undefined) clearTimeout(w.timer);
  await run(w);
}
