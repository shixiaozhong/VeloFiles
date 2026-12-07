// Whole-app update store backed by NSH's built-in `nsh/updater` module.
import { batch, signal } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  promptForUpdate,
  shellInfo,
  type AppUpdate,
  type UpdateProgress,
} from "nsh/updater";
import { OsShell } from "os-shell";
import { locale } from "../i18n";
import { activeTaskCount, confirmQuitIfBusy } from "./actionsCore";
import { autoCheckUpdates, languagePref, prefsHydrated } from "./prefs";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "dev"
  | "error";

const _updateStatus = signal<UpdateStatus>("idle");
const _availableUpdate = signal<AppUpdate | null>(null);
const _updateProgress = signal<UpdateProgress | null>(null);
const _updateError = signal<string | null>(null);
const _installQueuedOnQuit = signal(false);
let _startupCheckScheduled = false;

export const updateStatus = () => _updateStatus();
export const availableUpdate = () => _availableUpdate();
export const updateProgress = () => _updateProgress();
export const updateError = () => _updateError();
export const installQueuedOnQuit = () => _installQueuedOnQuit();

/** Returns the active BCP 47 locale tag to request localized release notes from the update manifest. */
export function activeUpdateLocale(): string {
  const pref = languagePref();
  if (pref !== "system") return pref;
  return locale() || "en";
}

/** True when running inside a packaged desktop bundle configured with `updater` (false in dev/test runs). */
export function isUpdaterPackaged(): boolean {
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

/** Manually checks GitHub Releases (`latest.json`) for a newer whole-app version. */
export async function checkUpdatesManually(): Promise<AppUpdate | null> {
  if (_updateStatus() === "checking" || _updateStatus() === "downloading") {
    return _availableUpdate();
  }

  if (!isUpdaterPackaged()) {
    batch(() => {
      _updateStatus.set("dev");
      _availableUpdate.set(null);
      _updateProgress.set(null);
      _updateError.set(null);
      _installQueuedOnQuit.set(false);
    });
    return null;
  }

  batch(() => {
    _updateStatus.set("checking");
    _updateError.set(null);
    _updateProgress.set(null);
  });

  try {
    const found = await checkForUpdate({ locale: activeUpdateLocale() });
    batch(() => {
      _availableUpdate.set(found);
      _installQueuedOnQuit.set(false);
      _updateStatus.set(found ? "available" : "up-to-date");
    });
    return found;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      _updateError.set(msg);
      _updateStatus.set("error");
    });
    return null;
  }
}

/** Downloads the last discovered update archive with live progress updates. */
export async function downloadAvailableUpdate(): Promise<boolean> {
  const found = _availableUpdate();
  if (!found || !found.canInstall) return false;
  if (_updateStatus() === "downloading") return false;

  batch(() => {
    _updateStatus.set("downloading");
    _updateProgress.set({ received: 0, total: null });
    _updateError.set(null);
  });

  try {
    await downloadUpdate((progress) => {
      _updateProgress.set(progress);
    });
    _updateStatus.set("ready");
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    batch(() => {
      _updateError.set(msg);
      _updateStatus.set("error");
    });
    return false;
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
  try {
    await installAndRestart();
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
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
  try {
    await installOnQuit();
    _installQueuedOnQuit.set(true);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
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

/** Schedules a single quiet background update check shortly after startup when enabled in a packaged build. */
export function scheduleStartupUpdateCheck(): void {
  if (_startupCheckScheduled) return;
  _startupCheckScheduled = true;
  if (!isUpdaterPackaged()) return;

  void prefsHydrated.then(() => {
    if (!autoCheckUpdates()) return;
    setTimeout(() => {
      if (!autoCheckUpdates() || !isUpdaterPackaged()) return;
      void promptForUpdate({ quiet: true, locale: activeUpdateLocale() });
    }, 4000);
  });
}

/** Resets in-memory updater state (used by unit tests). */
export function resetUpdaterStateForTest(): void {
  batch(() => {
    _updateStatus.set("idle");
    _availableUpdate.set(null);
    _updateProgress.set(null);
    _updateError.set(null);
    _installQueuedOnQuit.set(false);
  });
}
