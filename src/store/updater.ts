// Whole-app update store backed by NSH's built-in `nsh/updater` module.
// Performs quiet startup & periodic background checks, optional auto-download with install-on-quit
// staging, Sidebar status controls, and post-upgrade What's New release notes.
import { registerTask, type BackgroundTask, type TaskResult } from "./backgroundTasks";
import { batch, lifecycle, Notifications, signal, Storage } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
  type UpdateProgress,
} from "nsh/updater";
import { OsShell } from "os-shell";
import nshManifest from "../../nsh.json";
import { locale, t } from "../i18n";
import { logError, logWarn } from "../logger";
import { getBundledReleaseNotes, notesMatchLocale, type ReleaseNotesEntry } from "../releaseNotes";
import { activeTaskCount, confirmQuitIfBusy, showNotice } from "./actionsCore";
import {
  autoCheckUpdates,
  autoDownloadUpdates,
  BUILTIN_UPDATE_PROXIES,
  languagePref,
  notifyOnUpdate,
  prefsHydrated,
  showReleaseNotesAfterUpdate,
  updateCustomProxyUrl,
  updateProxyPreset,
  updateRouteMode,
  type UpdateProxyPreset,
  type UpdateRouteMode,
} from "./prefs";
import { currentWindowId, openWindowCount, silentTrayActive } from "./windows";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "dev"
  | "error";

const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";
const GITHUB_LATEST_MANIFEST_URL = `${GITHUB_REPO_URL}/releases/latest/download/latest.json`;
const LAST_SEEN_VERSION_KEY = "explorer.updater.lastSeenVersion.v1";
const PENDING_RELEASE_NOTES_KEY = "explorer.updater.pendingReleaseNotes.v1";
const LAST_CHECK_AT_KEY = "explorer.updater.lastCheckedAt.v1";
const LAST_CHECK_SOURCE_KEY = "explorer.updater.lastCheckedSource.v1";
export const UPDATE_NOTIFICATION_PREFIX = "velofiles-update:";
const STARTUP_CHECK_DELAY_MS = 4000;
const STARTUP_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000];
const PERIODIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours for tray-resident sessions

export interface UpdateRouteCandidate {
  id: string;
  label: string;
  /** Undefined means use the default GitHub source declared in `nsh.json`. */
  url?: string;
}

/**
 * Normalizes a user-supplied or preset acceleration proxy host/base URL into an HTTPS prefix
 * ending with `/` (e.g. `"gh-proxy.com"` -> `"https://gh-proxy.com/"`), or returns `null` if invalid.
 */
export function normalizeUpdateProxyBase(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!/^https:\/\//i.test(withScheme)) return null;
  const withoutScheme = withScheme.slice("https://".length);
  const hostPart = withoutScheme.split(/[/?#]/)[0] ?? "";
  if (!hostPart || hostPart.includes("@") || !hostPart.includes(".")) return null;
  const cleaned = withScheme.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return `${cleaned}/`;
}

/** Extracts a concise display label (hostname) from a normalized proxy base URL. */
function proxyLabelFromBase(baseUrl: string): string {
  return baseUrl.replace(/^https:\/\//i, "").replace(/\/.*$/, "");
}

/** Builds the ordered list of manifest endpoints to attempt for an update check. */
export function buildUpdateCheckCandidates(
  route: UpdateRouteMode = updateRouteMode(),
  preset: UpdateProxyPreset = updateProxyPreset(),
  customProxyUrl: string = updateCustomProxyUrl(),
): UpdateRouteCandidate[] {
  const githubCandidate: UpdateRouteCandidate = { id: "github", label: "GitHub" };
  if (route === "github") {
    return [githubCandidate];
  }

  const orderedProxyBases: string[] = [];
  const pushProxy = (raw: string) => {
    const normalized = normalizeUpdateProxyBase(raw);
    if (normalized && !orderedProxyBases.includes(normalized)) {
      orderedProxyBases.push(normalized);
    }
  };

  if (preset === "custom") {
    pushProxy(customProxyUrl);
  } else {
    pushProxy(preset);
  }
  for (const builtin of BUILTIN_UPDATE_PROXIES) {
    pushProxy(builtin);
  }

  const proxyCandidates: UpdateRouteCandidate[] = orderedProxyBases.map((base) => {
    const label = proxyLabelFromBase(base);
    return {
      id: `proxy:${label}`,
      label,
      url: `${base}${GITHUB_LATEST_MANIFEST_URL}`,
    };
  });

  return route === "proxy" ? proxyCandidates : [githubCandidate, ...proxyCandidates];
}

const _updateStatus = signal<UpdateStatus>("idle");
const _availableUpdate = signal<AppUpdate | null>(null);
const _availableUpdateLocale = signal<string | null>(null);
const _updateProgress = signal<UpdateProgress | null>(null);
const _updateError = signal<string | null>(null);
const _installQueuedOnQuit = signal(false);
const _cancellingDownload = signal(false);
const _lastUpdateCheckAt = signal<number | null>(null);
const _lastUpdateCheckSource = signal<string>("GitHub");
const _releaseNotesModal = signal<{ windowId: string; entry: ReleaseNotesEntry } | null>(null);

let _startupCheckScheduled = false;
let _startupCheckTimer: ReturnType<typeof setTimeout> | null = null;
let _startupRetryTimer: ReturnType<typeof setTimeout> | null = null;
let _periodicCheckTimer: ReturnType<typeof setInterval> | null = null;
let _postUpdateChecked = false;
let _lastNotifiedKey: string | null = null;

void Promise.all([
  Storage.getItem(LAST_CHECK_AT_KEY),
  Storage.getItem(LAST_CHECK_SOURCE_KEY),
])
  .then(([rawAt, rawSource]) => {
    if (rawAt) {
      const ms = Number(rawAt);
      if (Number.isFinite(ms) && ms > 0) {
        _lastUpdateCheckAt.set(ms);
      }
    }
    if (rawSource && rawSource.trim().length > 0) {
      _lastUpdateCheckSource.set(rawSource.trim());
    }
  })
  .catch(() => {});

function recordUpdateCheckSuccess(sourceLabel: string): void {
  const now = Date.now();
  batch(() => {
    _lastUpdateCheckAt.set(now);
    _lastUpdateCheckSource.set(sourceLabel);
  });
  void Storage.setItem(LAST_CHECK_AT_KEY, String(now)).catch(() => {});
  void Storage.setItem(LAST_CHECK_SOURCE_KEY, sourceLabel).catch(() => {});
}

async function checkAcrossConfiguredRoutes(
  reqLocale: string,
): Promise<{ update: AppUpdate | null; sourceLabel: string }> {
  const candidates = buildUpdateCheckCandidates();
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const opts = candidate.url
        ? { locale: reqLocale, url: candidate.url }
        : { locale: reqLocale };
      const found = await _checkImpl(opts);
      return { update: found, sourceLabel: candidate.label };
    } catch (err) {
      lastError = err;
      logWarn("updater", `Update check via ${candidate.label} failed`, err);
    }
  }
  throw lastError ?? new Error("No update route succeeded.");
}

async function maybeSendBackgroundUpdateNotification(
  version: string,
  kind: "available" | "ready",
): Promise<void> {
  if (!notifyOnUpdate()) return;
  const inBackground =
    lifecycle() === "background" || silentTrayActive() || openWindowCount() === 0;
  if (!inBackground) return;
  const dedupeKey = `${kind}:${version}`;
  if (_lastNotifiedKey === dedupeKey) return;
  _lastNotifiedKey = dedupeKey;

  try {
    const perm = await Notifications.permission();
    if (perm === "denied" || perm === "unavailable") return;
    await Notifications.show({
      id: `${UPDATE_NOTIFICATION_PREFIX}${version}`,
      title:
        kind === "ready"
          ? t("settings.about.updateNotifyReadyTitle", { version })
          : t("settings.about.updateNotifyNotifTitle", { version }),
      body:
        kind === "ready"
          ? t("settings.about.updateNotifyReadyBody")
          : t("settings.about.updateNotifyNotifBody"),
    });
  } catch (err) {
    logWarn("updater", "Failed to show update notification", err);
  }
}
let downloadTask: BackgroundTask | null = null;
let _downloadImpl: typeof downloadUpdate = downloadUpdate;
let _checkImpl: typeof checkForUpdate = checkForUpdate;
let _packagedOverrideForTest: boolean | null = null;
let _startupDelayMs = STARTUP_CHECK_DELAY_MS;
let _startupRetryDelaysMs: readonly number[] = STARTUP_RETRY_DELAYS_MS;
let _periodicIntervalMs = PERIODIC_CHECK_INTERVAL_MS;

function clearStartupRetryTimer(): void {
  if (_startupRetryTimer !== null) {
    clearTimeout(_startupRetryTimer);
    _startupRetryTimer = null;
  }
}

/** Overrides `checkForUpdate` and startup retry timing for unit tests (reset by `resetUpdaterStateForTest`). */
export function setCheckForUpdateImplForTest(
  impl: typeof checkForUpdate | null,
  options?: {
    packaged?: boolean | null;
    startupDelayMs?: number;
    retryDelaysMs?: readonly number[];
    periodicIntervalMs?: number;
  },
): void {
  _checkImpl = impl ?? checkForUpdate;
  if (options?.packaged !== undefined) {
    _packagedOverrideForTest = options.packaged;
  }
  if (options?.startupDelayMs !== undefined) {
    _startupDelayMs = options.startupDelayMs;
  }
  if (options?.retryDelaysMs !== undefined) {
    _startupRetryDelaysMs = options.retryDelaysMs;
  }
  if (options?.periodicIntervalMs !== undefined) {
    _periodicIntervalMs = options.periodicIntervalMs;
  }
}

/** Overrides `downloadUpdate` for in-process unit tests (reset by `resetUpdaterStateForTest`). */
export function setDownloadUpdateImplForTest(
  impl: typeof downloadUpdate | null,
  seedAvailable?: AppUpdate | null,
): void {
  _downloadImpl = impl ?? downloadUpdate;
  if (seedAvailable !== undefined) {
    batch(() => {
      _availableUpdate.set(seedAvailable);
      _updateStatus.set(seedAvailable ? "available" : "idle");
      _updateProgress.set(null);
      _updateError.set(null);
      _installQueuedOnQuit.set(false);
    });
  }
}

export const updateStatus = () => _updateStatus();
export const availableUpdate = () => _availableUpdate();
export const updateProgress = () => _updateProgress();
export const updateError = () => _updateError();
export const installQueuedOnQuit = () => _installQueuedOnQuit();
export const updateCancelling = () => _cancellingDownload();
export const lastUpdateCheckAt = () => _lastUpdateCheckAt();
export const lastUpdateCheckSource = () => _lastUpdateCheckSource();
export const releaseNotesModal = (windowId?: string): ReleaseNotesEntry | null => {
  const cur = _releaseNotesModal();
  if (!cur) return null;
  const winId = windowId ?? currentWindowId();
  return cur.windowId === winId ? cur.entry : null;
};

/** Builds the canonical GitHub Release tag URL for `version`. */
export function githubReleaseUrlForVersion(version: string): string {
  const clean = version.trim().replace(/^v/i, "");
  return clean ? `${GITHUB_REPO_URL}/releases/tag/v${clean}` : `${GITHUB_REPO_URL}/releases`;
}

/** Returns the active BCP 47 locale tag to request localized release notes from the update manifest. */
export function activeUpdateLocale(): string {
  const pref = languagePref();
  if (pref !== "system") return pref;
  return locale() || "en";
}

/** True when running inside a packaged desktop bundle configured with `updater` (false in dev/test runs). */
export function isUpdaterPackaged(): boolean {
  if (_packagedOverrideForTest !== null) return _packagedOverrideForTest;
  try {
    const info = shellInfo();
    return Boolean(info && info.version);
  } catch {
    return false;
  }
}

/** Computes a 0..100 integer progress percent when total size is known, else `null`. */
export function updateProgressPercent(): number | null {
  const prog = _updateProgress();
  if (!prog || !prog.total || prog.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((prog.received / prog.total) * 100)));
}

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function persistPendingReleaseNotes(update: AppUpdate | null): Promise<void> {
  if (!update?.version) return;
  const payload: ReleaseNotesEntry = {
    version: update.version,
    date: todayIsoDate(),
    notes: (update.notes ?? "").trim(),
    url: githubReleaseUrlForVersion(update.version),
    source: "post-update",
  };
  try {
    await Storage.setItem(PENDING_RELEASE_NOTES_KEY, JSON.stringify(payload));
  } catch (err) {
    logWarn("updater", "Failed to persist pending release notes", err);
  }
}

/** Opens the What's New / Release Notes dialog for the supplied entry in the calling window. */
export function openReleaseNotesModal(
  entry: ReleaseNotesEntry,
  windowId: string = currentWindowId(),
): void {
  _releaseNotesModal.set({ windowId, entry });
}

/** Closes the Release Notes dialog. */
export function closeReleaseNotesModal(windowId?: string): void {
  const cur = _releaseNotesModal();
  if (!cur) return;
  if (!windowId || cur.windowId === windowId) {
    _releaseNotesModal.set(null);
  }
}

/** Opens the Release Notes dialog for the currently installed app version. */
export function openCurrentReleaseNotes(): void {
  const ver = nshManifest.version;
  const bundled = getBundledReleaseNotes(ver, activeUpdateLocale());
  _releaseNotesModal.set({
    windowId: currentWindowId(),
    entry: {
      version: ver,
      date: bundled?.date,
      notes: bundled?.notes ?? "",
      url: githubReleaseUrlForVersion(ver),
      source: "current",
    },
  });
}

/** Opens the Release Notes dialog for the discovered update (when available or ready). */
export function openAvailableReleaseNotes(): void {
  const upd = _availableUpdate();
  if (!upd) {
    openCurrentReleaseNotes();
    return;
  }
  _releaseNotesModal.set({
    windowId: currentWindowId(),
    entry: {
      version: upd.version,
      notes: (upd.notes ?? "").trim(),
      url: githubReleaseUrlForVersion(upd.version),
      source: "available",
    },
  });
  void refreshAvailableUpdateLocale();
}

/**
 * Re-fetches localized release notes for an already-discovered `"available"` update when the user
 * switches UI language. Never runs during `"downloading"` or `"ready"` so staged updates stay intact.
 */
export async function refreshAvailableUpdateLocale(): Promise<void> {
  if (!isUpdaterPackaged()) return;
  if (_checkInFlight) return;
  if (_updateStatus() !== "available") return;
  const existing = _availableUpdate();
  if (!existing) return;
  const targetLocale = activeUpdateLocale();
  if (_availableUpdateLocale() === targetLocale) return;

  try {
    const refreshed = await _checkImpl({ locale: targetLocale });
    if (!refreshed || _updateStatus() !== "available") return;
    batch(() => {
      _availableUpdate.set(refreshed);
      _availableUpdateLocale.set(targetLocale);
      const modal = _releaseNotesModal();
      if (modal && modal.entry.source === "available" && modal.entry.version === refreshed.version) {
        _releaseNotesModal.set({
          windowId: modal.windowId,
          entry: {
            ...modal.entry,
            notes: (refreshed.notes ?? "").trim(),
          },
        });
      }
    });
  } catch (err) {
    logWarn("updater", "Failed to refresh localized update notes", err);
  }
}

/**
 * Checks whether the app just upgraded from a previous version and, if so, automatically
 * presents the What's New release notes dialog once. First-time installs record the version
 * silently without popping a modal.
 */
export async function checkPostUpdateReleaseNotes(): Promise<void> {
  if (_postUpdateChecked) return;
  _postUpdateChecked = true;

  const currentVersion = nshManifest.version;
  try {
    const lastSeen = await Storage.getItem(LAST_SEEN_VERSION_KEY);
    if (!lastSeen) {
      await Storage.setItem(LAST_SEEN_VERSION_KEY, currentVersion);
      return;
    }
    if (lastSeen === currentVersion) {
      return;
    }

    // Version changed -> persist new seen version and surface release notes once.
    await Storage.setItem(LAST_SEEN_VERSION_KEY, currentVersion);

    let pending: ReleaseNotesEntry | null = null;
    try {
      const rawPending = await Storage.getItem(PENDING_RELEASE_NOTES_KEY);
      if (rawPending) {
        const parsed = JSON.parse(rawPending) as ReleaseNotesEntry;
        if (parsed && parsed.version === currentVersion) {
          pending = parsed;
        }
        await Storage.removeItem(PENDING_RELEASE_NOTES_KEY);
      }
    } catch (err) {
      logWarn("updater", "Failed to parse pending release notes", err);
    }

    if (!showReleaseNotesAfterUpdate()) {
      showNotice(t("settings.about.updatedToast", { version: currentVersion }));
      return;
    }

    const activeLocale = activeUpdateLocale();
    const bundled = getBundledReleaseNotes(currentVersion, activeLocale);
    const pendingNotes = pending?.notes?.trim() ?? "";
    const preferBundledLocalized =
      Boolean(bundled?.notes) &&
      pendingNotes.length > 0 &&
      !notesMatchLocale(pendingNotes, activeLocale);
    const notes = (preferBundledLocalized ? bundled?.notes : pendingNotes || bundled?.notes) || "";
    if (notes || pending) {
      _releaseNotesModal.set({
        windowId: currentWindowId(),
        entry: {
          version: currentVersion,
          date: pending?.date ?? bundled?.date,
          notes,
          url: pending?.url ?? githubReleaseUrlForVersion(currentVersion),
          source: "post-update",
        },
      });
    }
  } catch {
    // ignore storage errors on restricted/headless runtimes
  }
}

let _checkInFlight: Promise<AppUpdate | null> | null = null;
let _timerGen = 0;

async function performSilentUpdateCheck(): Promise<{ update: AppUpdate | null; failed: boolean }> {
  if (!isUpdaterPackaged()) return { update: null, failed: false };
  if (_checkInFlight) {
    return { update: await _checkInFlight, failed: false };
  }
  const st = _updateStatus();
  if (st === "checking" || st === "downloading" || st === "ready") {
    return { update: _availableUpdate(), failed: false };
  }

  let failed = false;
  let run: Promise<AppUpdate | null> | null = null;
  const task = registerTask("updateCheck", { priority: "maintenance" });
  run = (async (): Promise<AppUpdate | null> => {
    try {
      if (!(await task.ready) || task.disposed) {
        if (_updateStatus() === "checking") _updateStatus.set(st);
        return null;
      }
      const reqLocale = activeUpdateLocale();
      const { update: found, sourceLabel } = await checkAcrossConfiguredRoutes(reqLocale);
      if (task.disposed) return null;
      clearStartupRetryTimer();
      recordUpdateCheckSuccess(sourceLabel);
      const cur = _updateStatus();
      if (cur === "downloading" || cur === "ready") {
        return _availableUpdate();
      }
      if (!found) return null;
      batch(() => {
        _availableUpdate.set(found);
        _availableUpdateLocale.set(reqLocale);
        _installQueuedOnQuit.set(false);
        _updateError.set(null);
        _updateStatus.set("available");
      });
      if (found.canInstall && autoDownloadUpdates()) {
        void downloadAvailableUpdate({ autoQueueOnQuit: true, quiet: true });
      } else {
        void maybeSendBackgroundUpdateNotification(found.version, "available");
      }
      return found;
    } catch (err) {
      if (task.disposed) return null;
      failed = true;
      // Quiet background checks never surface error banners.
      logWarn("updater", "Silent update check failed", err);
      return null;
    } finally {
      task.finish(failed ? "failed" : "completed");
      if (_checkInFlight === run) {
        _checkInFlight = null;
      }
    }
  })();

  _checkInFlight = run;
  const update = await run;
  return { update, failed };
}

/** Silently checks for a newer whole-app version and auto-downloads when enabled. */
export async function checkUpdatesSilently(): Promise<AppUpdate | null> {
  const { update } = await performSilentUpdateCheck();
  return update;
}

/** Manually checks GitHub Releases (`latest.json`) for a newer whole-app version. */
export async function checkUpdatesManually(): Promise<AppUpdate | null> {
  const st = _updateStatus();
  if (st === "checking" || st === "downloading" || st === "ready") {
    return _availableUpdate();
  }
  if (_checkInFlight) {
    return _checkInFlight;
  }

  if (!isUpdaterPackaged()) {
    batch(() => {
      _updateStatus.set("dev");
      _availableUpdate.set(null);
      _availableUpdateLocale.set(null);
      _updateProgress.set(null);
      _updateError.set(null);
      _installQueuedOnQuit.set(false);
    });
    return null;
  }

  let failed = false;
  batch(() => {
    _updateStatus.set("checking");
    _updateError.set(null);
    _updateProgress.set(null);
  });

  let run: Promise<AppUpdate | null> | null = null;
  const task = registerTask("updateCheck", { priority: "foreground" });
  run = (async (): Promise<AppUpdate | null> => {
    try {
      if (!(await task.ready) || task.disposed) {
        if (_updateStatus() === "checking") _updateStatus.set(st);
        return null;
      }
      const reqLocale = activeUpdateLocale();
      const { update: found, sourceLabel } = await checkAcrossConfiguredRoutes(reqLocale);
      if (task.disposed) return null;
      clearStartupRetryTimer();
      recordUpdateCheckSuccess(sourceLabel);
      batch(() => {
        _availableUpdate.set(found);
        _availableUpdateLocale.set(found ? reqLocale : null);
        _installQueuedOnQuit.set(false);
        _updateStatus.set(found ? "available" : "up-to-date");
      });
      if (found && found.canInstall && autoDownloadUpdates()) {
        void downloadAvailableUpdate({ autoQueueOnQuit: true });
      }
      return found;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (task.disposed) return null;
      failed = true;
      logError("updater", "Manual update check failed", err);
      batch(() => {
        _updateError.set(msg);
        _updateStatus.set("error");
      });
      return null;
    } finally {
      task.finish(failed ? "failed" : "completed");
      if (_checkInFlight === run) {
        _checkInFlight = null;
      }
    }
  })();

  _checkInFlight = run;
  return run;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === "AbortError" || e.code === "ABORT_ERR";
}

/** Cancels an in-flight update download via `AbortSignal`, returning cleanly to the `available` state. */
export function cancelUpdateDownload(): void {
  if (_updateStatus() === "downloading") downloadTask?.cancel?.();
}

/** Downloads the last discovered update archive with live progress updates and `AbortSignal` cancellation. */
export async function downloadAvailableUpdate(options?: {
  autoQueueOnQuit?: boolean;
  quiet?: boolean;
}): Promise<boolean> {
  const found = _availableUpdate();
  if (!found || !found.canInstall) return false;
  const st = _updateStatus();
  if (st === "downloading" || st === "ready") return st === "ready";

  const controller = new AbortController();
  const task = registerTask("updateDownload", {
    priority: options?.quiet ? "maintenance" : "foreground",
    label: found.version,
    cancel: () => {
      _cancellingDownload.set(true);
      controller.abort();
    },
  });
  downloadTask = task;
  let outcome: TaskResult = "failed";

  batch(() => {
    _updateStatus.set("downloading");
    _updateProgress.set({ received: 0, total: null });
    _updateError.set(null);
    _cancellingDownload.set(false);
  });

  try {
    if (!(await task.ready) || task.disposed || controller.signal.aborted) {
      _updateProgress.set(null);
      _updateStatus.set("available");
      outcome = "cancelled";
      return false;
    }
    const abortPromise = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => {
          const err = new Error("Update download cancelled");
          err.name = "AbortError";
          (err as Error & { code?: string }).code = "ABORT_ERR";
          reject(err);
        },
        { once: true },
      );
    });
    const dlPromise = Promise.resolve(
      _downloadImpl(
        (progress) => {
          if (!controller.signal.aborted) {
            task.report(progress.received, progress.total ?? 0);
            _updateProgress.set(progress);
          }
        },
        { signal: controller.signal },
      ),
    );
    // Avoid unhandled rejection if the underlying transfer settles after cancellation.
    dlPromise.catch(() => {});
    await Promise.race([dlPromise, abortPromise]);
    if (controller.signal.aborted) {
      batch(() => {
        _updateProgress.set(null);
        _updateError.set(null);
        _updateStatus.set("available");
      });
      return false;
    }
    await persistPendingReleaseNotes(found);
    _updateStatus.set("ready");
    if (options?.quiet) {
      void maybeSendBackgroundUpdateNotification(found.version, "ready");
    }

    // Stage for seamless install-on-quit in the background; clicking "Update" still applies immediately.
    if (options?.autoQueueOnQuit) {
      try {
        await installOnQuit();
        _installQueuedOnQuit.set(true);
      } catch (err) {
        // Non-fatal: user can still click Update to installAndRestart().
        logWarn("updater", "Failed to stage update for install-on-quit", err);
      }
    }
    outcome = "completed";
    return true;
  } catch (err) {
    if (controller.signal.aborted || isAbortError(err)) {
      outcome = "cancelled";
      batch(() => {
        _updateProgress.set(null);
        _updateError.set(null);
        _updateStatus.set("available");
      });
      return false;
    }
    if (options?.quiet) {
      // Preserve the `"available"` state & Sidebar update icon on transient background network failures.
      logWarn("updater", "Background update download failed", err);
      batch(() => {
        _updateProgress.set(null);
        _updateError.set(null);
        _updateStatus.set("available");
      });
      return false;
    }
    const msg = err instanceof Error ? err.message : String(err);
    logError("updater", "Update download failed", err);
    batch(() => {
      _updateError.set(msg);
      _updateStatus.set("error");
    });
    return false;
  } finally {
    task.finish(controller.signal.aborted ? "cancelled" : outcome);
    if (downloadTask === task) {
      downloadTask = null;
      _cancellingDownload.set(false);
    }
  }
}

/** Replaces the installed app with the downloaded update and restarts, confirming first if transfers are active. */
export async function applyUpdateNow(): Promise<boolean> {
  if (_updateStatus() !== "ready") return false;
  if (activeTaskCount() > 0) {
    const allow = await confirmQuitIfBusy();
    if (!allow) return false;
  }
  _updateError.set(null);
  await persistPendingReleaseNotes(_availableUpdate());
  try {
    await installAndRestart();
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError("updater", "Install and restart failed", err);
    batch(() => {
      _updateError.set(msg);
      _updateStatus.set("error");
    });
    return false;
  }
}

/** Stages the downloaded update to replace the app cleanly when the user next quits. */
export async function applyUpdateOnQuit(): Promise<boolean> {
  if (_updateStatus() !== "ready") return false;
  _updateError.set(null);
  await persistPendingReleaseNotes(_availableUpdate());
  try {
    await installOnQuit();
    _installQueuedOnQuit.set(true);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError("updater", "Install on quit failed", err);
    batch(() => {
      _updateError.set(msg);
      _updateStatus.set("error");
    });
    return false;
  }
}

/** Opens the external download/release page for non-self-installable installs (e.g. read-only system directory). */
export function openUpdateDownloadPage(): void {
  const found = _availableUpdate();
  if (!found?.url) return;
  OsShell.openExternal(found.url);
}

/** Schedules always-on quiet startup (with bounded failure retries) & periodic (6h) update checks plus post-upgrade changelog check. */
export function scheduleStartupUpdateCheck(): void {
  if (_startupCheckScheduled) return;
  _startupCheckScheduled = true;
  const gen = ++_timerGen;

  const runStartupAttempt = (retryIndex: number) => {
    if (gen !== _timerGen || !_startupCheckScheduled) return;
    const st = _updateStatus();
    if (st === "available" || st === "downloading" || st === "ready" || st === "up-to-date") {
      return;
    }
    void performSilentUpdateCheck().then(({ failed }) => {
      if (!failed || gen !== _timerGen || !_startupCheckScheduled) return;
      const nextDelay = _startupRetryDelaysMs[retryIndex];
      if (nextDelay === undefined) return;
      clearStartupRetryTimer();
      _startupRetryTimer = setTimeout(() => {
        _startupRetryTimer = null;
        runStartupAttempt(retryIndex + 1);
      }, nextDelay);
    });
  };

  void prefsHydrated.then(() => {
    if (gen !== _timerGen || !_startupCheckScheduled) return;
    void checkPostUpdateReleaseNotes();
    if (!isUpdaterPackaged() || !autoCheckUpdates()) return;

    _startupCheckTimer = setTimeout(() => {
      _startupCheckTimer = null;
      if (!autoCheckUpdates()) return;
      runStartupAttempt(0);
    }, _startupDelayMs);

    _periodicCheckTimer = setInterval(() => {
      if (gen !== _timerGen || !autoCheckUpdates()) return;
      void checkUpdatesSilently();
    }, _periodicIntervalMs);
  });
}

/** Syncs background update check timers when the user toggles "Check for updates automatically". */
export function syncAutoCheckUpdatesSchedule(enabled: boolean): void {
  if (!enabled) {
    if (_startupCheckTimer !== null) {
      clearTimeout(_startupCheckTimer);
      _startupCheckTimer = null;
    }
    clearStartupRetryTimer();
    if (_periodicCheckTimer !== null) {
      clearInterval(_periodicCheckTimer);
      _periodicCheckTimer = null;
    }
    return;
  }
  if (!isUpdaterPackaged()) return;
  if (_periodicCheckTimer === null) {
    const gen = _timerGen;
    _periodicCheckTimer = setInterval(() => {
      if (gen !== _timerGen || !autoCheckUpdates()) return;
      void checkUpdatesSilently();
    }, _periodicIntervalMs);
  }
}

/** Stops background update check timers and aborts any active download cleanly on shutdown. */
export function cleanupUpdaterTimers(): void {
  _timerGen += 1;
  if (_startupCheckTimer !== null) {
    clearTimeout(_startupCheckTimer);
    _startupCheckTimer = null;
  }
  clearStartupRetryTimer();
  if (_periodicCheckTimer !== null) {
    clearInterval(_periodicCheckTimer);
    _periodicCheckTimer = null;
  }
  _startupCheckScheduled = false;
  downloadTask?.dispose();
  downloadTask = null;
  _cancellingDownload.set(false);
}

/** Resets in-memory updater state (used by unit tests). */
export interface TrayUpdatePresentation {
  showBadgeIcon: boolean;
  tooltip: string;
  menuLabel: string;
  action: "check" | "openAbout" | "install";
}

export function describeTrayUpdateState(
  status: UpdateStatus,
  version: string,
  progressPct: number | null,
): TrayUpdatePresentation {
  if (status === "ready" && version) {
    return {
      showBadgeIcon: true,
      tooltip: t("tray.tooltipUpdateReady", { version }),
      menuLabel: t("tray.updateReadyMenu", { version }),
      action: "install",
    };
  }
  if (status === "available" && version) {
    return {
      showBadgeIcon: true,
      tooltip: t("tray.tooltipUpdateAvailable", { version }),
      menuLabel: t("tray.updateAvailableMenu", { version }),
      action: "openAbout",
    };
  }
  if (status === "downloading" && version) {
    return {
      showBadgeIcon: false,
      tooltip:
        progressPct !== null
          ? t("tray.tooltipUpdateDownloadingPct", { version, pct: progressPct })
          : t("tray.tooltipUpdateDownloading", { version }),
      menuLabel:
        progressPct !== null
          ? t("tray.updateDownloadingPctMenu", { version, pct: progressPct })
          : t("tray.updateDownloadingMenu", { version }),
      action: "openAbout",
    };
  }
  return {
    showBadgeIcon: false,
    tooltip: "VeloFiles",
    menuLabel: t("tray.checkUpdates"),
    action: "check",
  };
}

export function resetUpdaterStateForTest(): void {
  cleanupUpdaterTimers();
  _downloadImpl = downloadUpdate;
  _checkImpl = checkForUpdate;
  _packagedOverrideForTest = null;
  _startupDelayMs = STARTUP_CHECK_DELAY_MS;
  _startupRetryDelaysMs = STARTUP_RETRY_DELAYS_MS;
  _periodicIntervalMs = PERIODIC_CHECK_INTERVAL_MS;
  _postUpdateChecked = false;
  _lastNotifiedKey = null;
  batch(() => {
    _updateStatus.set("idle");
    _availableUpdate.set(null);
    _availableUpdateLocale.set(null);
    _updateProgress.set(null);
    _updateError.set(null);
    _installQueuedOnQuit.set(false);
    _cancellingDownload.set(false);
    _lastUpdateCheckAt.set(null);
    _lastUpdateCheckSource.set("GitHub");
    _releaseNotesModal.set(null);
  });
}
