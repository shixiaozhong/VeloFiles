// Use a complete snapshot per watched root. A directory notification alone cannot
// distinguish an existing file from a newly downloaded file.
import { folderTitleFromPath } from "../format";
import { t } from "../i18n";
import { logWarn } from "../logger";
import { showNotice } from "./actionsCore";
import { activeOrganizerPlugin, tidyEnabled } from "./plugins";
import { queryCollection } from "./smartQueryService";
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
  known?: Set<string>;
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
  const listing = await queryCollection(activeOrganizerPlugin, {
    roots: [w.path],
    recursive: rules.some((r) => r.recursive),
    maxDepth: Math.max(...rules.map((r) => r.recursive ? r.maxDepth : 1)),
    includeHidden: false,
    conditions: [],
    matchMode: "all",
    maxResults: 10000,
    taggedEntries: [],
  });
  if (!current(w)) return;
  if (listing.truncated || listing.missingRoots.length) {
    w.known = undefined;
    showNotice(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(w.path) }), true);
    return;
  }
  const next = new Set(listing.entries.map((e) => normalizePathKey(e.path)));
  const previous = w.known;
  if (!previous || ![...next].some((key) => !previous.has(key))) {
    w.known = next;
    return;
  }
  const plan = await planAutoWatchFolderTidy(w.path);
  if (!current(w)) return;
  plan.items = plan.items.filter(({ entry }) => {
    const key = normalizePathKey(entry.path);
    return !entry.isDir && next.has(key) && !previous.has(key);
  });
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
      w.known = undefined;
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
