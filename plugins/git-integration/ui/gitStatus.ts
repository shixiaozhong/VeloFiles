import { extension } from "./plugin";
import type { FileEntry } from "../../../sdk/types";
import {
  type GitEntryStatus,
  type GitEnvironment,
  type GitPollSnapshot,
  type GitRepoSummary,
  type GitStatusKind,
} from "./gitTypes";
import { isGitPluginActive } from "./provider";
import {
  gitExecutablePath,
  gitLocalDrivesOnly,
  gitMaxChildRepos,
  gitMaxConcurrency,
  gitScanChildRepos,
  gitShowCleanBadge,
  gitShowIgnoredBadge,
  gitTimeoutSecs,
  setGitExecutablePathPref,
} from "./preferences";
// Reactive Git repository status & TortoiseGit-style folder overlay cache store,
// backed by the optional `official.git-integration` persistent sidecar service plugin.
import { batch, signal } from "nsh";

const MAX_ENTRY_CACHE = 4000;
const MAX_SUMMARY_CACHE = 256;
const GIT_POLL_MS = 45;

const entryStatusCache = new Map<string, GitEntryStatus>();
const dirSummaryCache = new Map<string, GitRepoSummary | null>();
const dirChildReposCache = new Map<string, string[]>();

const _gitStatusVersion = signal(0);
const _gitRefreshSeq = signal(0);
const _gitEnv = signal<GitEnvironment>({
  available: false,
  version: "",
  executablePath: "",
  error: null,
});
let envInitialized = false;
let envProbed = false;
let envProbeGen = 0;
let jobs: import("../../../sdk").JobChannels | undefined;
function channels() {
  return jobs ??= extension.api.tasks.channels(GIT_POLL_MS);
}

/** True when the optional Git plugin is installed and enabled. */
export const isGitStatusActive = (): boolean => isGitPluginActive();

interface ServiceEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

// Keep command ordering (especially invalidation before a rescan) without
// blocking the UI. A failed session invalidates queued requests and job IDs.
let serviceTail = Promise.resolve();
let serviceGeneration = 0;
let pendingCalls = 0;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function resetService() {
  serviceGeneration++;
  if (retryTimer !== undefined) clearTimeout(retryTimer);
  retryTimer = undefined;
  extension.api.native.stop();
}

function handleServiceFailure() {
  resetService();
  if (!isGitPluginActive()) return;
  const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures++, 5));
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (isGitPluginActive()) void runAsyncEnvProbe(gitExecutablePath(), true, true);
  }, delay);
  envProbed = false;
  _gitEnv.set({ available: false, version: "", executablePath: gitExecutablePath(),
    error: "Git plugin service unavailable" });
}

export function callGitServiceAsync<T>(req: Record<string, unknown>): Promise<T | null> {
  if (!isGitPluginActive() || retryTimer !== undefined || pendingCalls >= 32) {
    return Promise.resolve(null);
  }
  const generation = serviceGeneration;
  pendingCalls++;
  const call = serviceTail.then(async () => {
    const plugin = isGitPluginActive() ? extension.api : null;
    if (!plugin || generation !== serviceGeneration) return null;
    try {
      const scope = req.op === "setExecutablePath" ? { executable: req.path }
        : req.op === "startDirQuery" ? { directory: req.dirPath, children: req.scanChildRepos }
        : req.op === "setWatchedRepos" ? { watch: req.repoRoots }
        : req.op === "stopAllWatchers" ? { watch: [] }
        : req.op === "clearCache" || req.op === "cancelAllJobs" ? { clear: true } : undefined;
      const parsed = await plugin.native.request<ServiceEnvelope<T>>({ ...req, scope });
      if (!isGitPluginActive() || generation !== serviceGeneration) return null;
      if (typeof parsed?.ok !== "boolean") throw new Error("Invalid service response");
      if (req.op === "pollJob" || req.op === "takeDirtyRepos") failures = 0;
      return parsed.ok ? parsed.data ?? null : null;
    } catch {
      if (generation === serviceGeneration) handleServiceFailure();
      return null;
    }
  });
  serviceTail = call.then(() => { pendingCalls--; }, () => { pendingCalls--; });
  return call;
}

function normalizeKey(path: string): string {
  const trimmed = path.trim().replace(/\//g, "\\").toLowerCase();
  if (trimmed.length <= 3) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

function setEntryStatus(key: string, entry: GitEntryStatus) {
  if (entryStatusCache.has(key)) {
    entryStatusCache.delete(key);
  }
  entryStatusCache.set(key, entry);
  while (entryStatusCache.size > MAX_ENTRY_CACHE) {
    const oldest = entryStatusCache.keys().next().value;
    if (oldest === undefined) break;
    entryStatusCache.delete(oldest);
  }
}

function setDirSummary(dirKey: string, summary: GitRepoSummary | null) {
  if (dirSummaryCache.has(dirKey)) {
    dirSummaryCache.delete(dirKey);
  }
  dirSummaryCache.set(dirKey, summary);
  while (dirSummaryCache.size > MAX_SUMMARY_CACHE) {
    const oldest = dirSummaryCache.keys().next().value;
    if (oldest === undefined) break;
    dirSummaryCache.delete(oldest);
  }
}

function recordDiscoveredChildRepo(dirKey: string, repoPath: string) {
  const existing = dirChildReposCache.get(dirKey) ?? [];
  const repoKey = normalizeKey(repoPath);
  if (existing.some((p) => normalizeKey(p) === repoKey)) return;
  const next = [...existing, repoPath];
  dirChildReposCache.delete(dirKey);
  dirChildReposCache.set(dirKey, next);
  while (dirChildReposCache.size > MAX_SUMMARY_CACHE) {
    const oldest = dirChildReposCache.keys().next().value;
    if (oldest === undefined) break;
    dirChildReposCache.delete(oldest);
  }
}

function applyProbedEnvironment(env: GitEnvironment, clearCaches: boolean) {
  envProbed = true;
  batch(() => {
    _gitEnv.set(env);
    if (clearCaches) {
      entryStatusCache.clear();
      dirSummaryCache.clear();
      _gitStatusVersion.update((n) => n + 1);
    }
    if (env.available) {
      _gitRefreshSeq.update((n) => n + 1);
    }
  });
}

function runAsyncEnvProbe(
  savedPath: string,
  force: boolean,
  clearCaches: boolean,
  explicitSetPath = false,
): Promise<GitEnvironment> {
  if (!isGitPluginActive()) {
    envInitialized = false;
    envProbed = false;
    const inactive: GitEnvironment = {
      available: false,
      version: "",
      executablePath: savedPath,
      error: null,
    };
    _gitEnv.set(inactive);
    return Promise.resolve(inactive);
  }
  const gen = ++envProbeGen;
  const req =
    explicitSetPath || savedPath
      ? { op: "setExecutablePath", path: savedPath }
      : { op: "probeEnvironment", force };
  return callGitServiceAsync<GitEnvironment>(req)
    .then((env) => {
      const resolved: GitEnvironment = env ?? {
        available: false,
        version: "",
        executablePath: savedPath,
        error: "Git plugin service unavailable",
      };
      if (gen === envProbeGen) {
        applyProbedEnvironment(resolved, clearCaches);
      }
      return resolved;
    })
    .catch((err) => {
      const fallback: GitEnvironment = {
        available: false,
        version: "",
        executablePath: savedPath,
        error: err instanceof Error ? err.message : String(err),
      };
      if (gen === envProbeGen) {
        applyProbedEnvironment(fallback, clearCaches);
      }
      return fallback;
    });
}

/** Ensures the host Git CLI environment probe has been kicked off off the UI thread (only when plugin is active). */
export function ensureGitEnvironmentProbed(): GitEnvironment {
  if (!isGitPluginActive()) {
    envInitialized = false;
    envProbed = false;
    return _gitEnv();
  }
  if (!envInitialized) {
    envInitialized = true;
    void runAsyncEnvProbe(gitExecutablePath(), false, false);
  }
  return _gitEnv();
}

export function startGit() {
  if (!isGitPluginActive()) return;
  jobs?.stopAll();
  jobs = undefined;
  const saved = gitExecutablePath();
  if (saved) {
    envInitialized = true;
    void runAsyncEnvProbe(saved, false, true);
  } else if (!envInitialized) {
    ensureGitEnvironmentProbed();
  }
}

/** Reactive detected host Git environment (availability, version, executable path). */
export const gitEnvironment = () => {
  if (!isGitPluginActive()) {
    envInitialized = false;
    envProbed = false;
    return _gitEnv();
  }
  if (!envInitialized) {
    ensureGitEnvironmentProbed();
  }
  return _gitEnv();
};

/** Re-probes the host Git CLI environment asynchronously and refreshes visible directories if available. */
export function refreshGitEnvironment(): Promise<GitEnvironment> {
  if (!isGitPluginActive()) {
    envInitialized = false;
    envProbed = false;
    return Promise.resolve(_gitEnv());
  }
  envInitialized = true;
  return runAsyncEnvProbe(gitExecutablePath(), true, true);
}

/** Saves a custom `git` executable path (empty string restores auto-detection) and re-probes asynchronously. */
export function applyGitExecutablePath(path: string): Promise<GitEnvironment> {
  const trimmed = path.trim();
  setGitExecutablePathPref(trimmed);
  if (!isGitPluginActive()) {
    return Promise.resolve(_gitEnv());
  }
  envInitialized = true;
  return runAsyncEnvProbe(trimmed, true, true, true);
}

/** Reactive signal incremented whenever Git status data updates. */
export const gitStatusVersion = () => _gitStatusVersion();

/** Reactive signal incremented when callers should re-query Git status for open panes. */
export const gitRefreshSeq = () => _gitRefreshSeq();

/** Returns the raw cached Git entry status for `path`, or `null` when unavailable/disabled. */
export function gitEntryStatusFor(path: string): GitEntryStatus | null {
  if (!isGitStatusActive()) return null;
  void _gitStatusVersion();
  const key = normalizeKey(path);
  if (!key) return null;
  return entryStatusCache.get(key) ?? null;
}

/** Returns the visible badge kind for `path` after applying user visibility preferences. */
export function gitVisibleBadgeFor(path: string): GitStatusKind {
  const info = gitEntryStatusFor(path);
  if (!info || info.status === "none") return "none";
  if (info.status === "clean" && !gitShowCleanBadge()) return "none";
  if (info.status === "ignored" && !gitShowIgnoredBadge()) return "none";
  return info.status;
}

/** Returns the cached enclosing Git repository summary for directory `dirPath`, if any. */
export function gitRepoSummaryFor(dirPath: string): GitRepoSummary | null {
  if (!isGitStatusActive()) return null;
  void _gitStatusVersion();
  const key = normalizeKey(dirPath);
  if (!key) return null;
  return dirSummaryCache.get(key) ?? null;
}

/** Returns discovered child Git repository root paths directly under `dirPath`. */
export function discoveredChildReposFor(dirPath: string): string[] {
  if (!isGitStatusActive()) return [];
  void _gitStatusVersion();
  const key = normalizeKey(dirPath);
  if (!key) return [];
  return dirChildReposCache.get(key) ?? [];
}

/** Triggers a stale-while-revalidate rescan for repositories reported dirty by the live watcher. */
export function handleWatchedReposDirty(repoRoots: string[]) {
  if (repoRoots.length === 0 || !isGitStatusActive()) return;
  const dirtyKeys = repoRoots.map(normalizeKey).filter(Boolean);
  if (dirtyKeys.length === 0) return;
  _gitRefreshSeq.update((n) => n + 1);
}

/** Cancels any active Git status scan running on `channel`. */
export function cancelGitStatusChannel(channel: string) {
  jobs?.stop(channel);
}

/** A refreshed file list triggers its own Git scan. Avoid broadcasting a second scan to other panes. */
export function invalidateGitStatusForDir(
  dirPath: string,
  options?: { listingWillReload?: boolean },
) {
  if (!isGitPluginActive() || !normalizeKey(dirPath)) return;
  void callGitServiceAsync({ op: "invalidatePath", path: dirPath });
  if (!options?.listingWillReload) _gitRefreshSeq.update((n) => n + 1);
}

function clearLocalStatus() {
  entryStatusCache.clear();
  dirSummaryCache.clear();
  dirChildReposCache.clear();
}

/** Clears all sidecar and JS Git status caches and triggers active panes to re-scan. */
export function clearGitStatusCache() {
  if (isGitPluginActive()) {
    void callGitServiceAsync({ op: "clearCache" });
  }
  batch(() => {
    clearLocalStatus();
    _gitStatusVersion.update((n) => n + 1);
    _gitRefreshSeq.update((n) => n + 1);
  });
}

/** Triggers a forced Git status re-scan for currently visible panes (e.g. from StatusBar click). */
export function triggerGitStatusRefresh(dirPath?: string) {
  if (!isGitStatusActive()) return;
  if (dirPath) {
    invalidateGitStatusForDir(dirPath);
  } else {
    clearGitStatusCache();
  }
}

/** Triggers a lightweight non-forced re-check (uses `.git/HEAD` & `.git/index` fingerprint). */
export function bumpGitRefreshSeq() {
  if (!isGitStatusActive()) return;
  _gitRefreshSeq.update((n) => n + 1);
}

/** Stops all active Git status poll timers, cancels background jobs, and stops sidecar services cleanly. */
export function cleanupGitStatusJobs() {
  envProbeGen++;
  jobs?.stopAll();
  jobs = undefined;
  const hadCache = entryStatusCache.size > 0 || dirSummaryCache.size > 0 || dirChildReposCache.size > 0;
  clearLocalStatus();
  if (hadCache) _gitStatusVersion.update((n) => n + 1);
  envInitialized = false;
  envProbed = false;
  try {
    resetService();
    failures = 0;
  } catch {
    // Ignore during headless teardown if mocked.
  }
}

/** Starts an asynchronous Git status scan for `dirPath` and its direct `entries` on `channel`. */
export function requestGitStatusForDir(
  dirPath: string,
  entries: FileEntry[],
  options: { channel: string; force?: boolean },
) {
  const { channel, force = false } = options;
  jobs?.stop(channel);

  if (!isGitStatusActive()) return;
  const env = ensureGitEnvironmentProbed();
  if (!envProbed || !env.available) return;
  const trimmedDir = dirPath.trim();
  if (!trimmedDir) return;

  const dirKey = normalizeKey(trimmedDir);
  const childPaths = entries.map((e) => e.path);
  const childIsDirs = entries.map((e) => e.isDir);

  const reqPayload = {
    op: "startDirQuery",
    dirPath: trimmedDir,
    childPaths,
    childIsDirs,
    includeIgnored: gitShowIgnoredBadge(),
    scanChildRepos: gitScanChildRepos(),
    localDrivesOnly: gitLocalDrivesOnly(),
    timeoutSecs: gitTimeoutSecs(),
    maxChildRepos: gitMaxChildRepos(),
    maxConcurrency: gitMaxConcurrency(),
    force,
  };

  const generation = serviceGeneration;
  channels().start(channel, {
    label: trimmedDir,
    open: async () => (await callGitServiceAsync<number>(reqPayload)) ?? 0,
    immediate: true,
    release: (id) => {
      if (generation === serviceGeneration && id !== undefined && id > 0) {
        void callGitServiceAsync({ op: "releaseJob", jobId: id });
      }
    },
    async poll(task, jobId) {
      if (!jobId || !isGitStatusActive() || generation !== serviceGeneration) return "completed";
      const snap = await callGitServiceAsync<GitPollSnapshot>({ op: "pollJob", jobId });
      if (task.disposed || generation !== serviceGeneration) return "cancelled";
      if (!snap) return "failed";
      let changed = false;
      if (snap.repoSummary !== undefined) {
        const nextSummary = snap.repoSummary ?? null;
        const prevSummary = dirSummaryCache.get(dirKey);
        if (snap.done || nextSummary !== null) {
          if (JSON.stringify(prevSummary) !== JSON.stringify(nextSummary)) {
            setDirSummary(dirKey, nextSummary);
            changed = true;
          }
        }
      }

      if (snap.updates.length > 0) {
        for (const item of snap.updates) {
          const key = normalizeKey(item.path);
          if (!key) continue;
          setEntryStatus(key, item);
          if (item.isRepoRoot) {
            recordDiscoveredChildRepo(dirKey, item.path);
          }
          changed = true;
        }
      }

      if (changed) {
        _gitStatusVersion.update((n) => n + 1);
      }

      return snap.done ? "completed" : null;
    },
  });
}
