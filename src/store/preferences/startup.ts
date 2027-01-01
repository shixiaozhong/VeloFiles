import { platform } from "nsh";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import { OsShell } from "os-shell";
import type { DefaultOpenLocation } from "./model";
import {
  _minimizeToTray,
  _autostartOpenWindow,
  _singleWindowMode,
  _externalNavigationEnabled,
  _defaultOpenLocation,
  _restoreTabsOnStartup,
  _launchAtLogin,
  _launchAtLoginBusy,
} from "./state";
import { persistPrefs } from "./persistence";

let _launchAtLoginGen = 0;
let _launchAtLoginRefreshPromise: Promise<boolean> | null = null;

export const minimizeToTray = () => _minimizeToTray();
export const autostartOpenWindow = () => _autostartOpenWindow();
export const singleWindowMode = () => _singleWindowMode();
export const externalNavigationEnabled = () => _externalNavigationEnabled();
export const defaultOpenLocation = () => _defaultOpenLocation();
export const restoreTabsOnStartup = () => _restoreTabsOnStartup();
export const launchAtLogin = () => _launchAtLogin();
export const launchAtLoginBusy = () => _launchAtLoginBusy();

function isWindowsPackagedAutostartSupported(): boolean {
  if (platform.os !== "windows") return false;
  try {
    return (
      Boolean(OsShell.shellIntegrationStatus?.().available) &&
      typeof OsShell.syncWindowsLaunchAtLogin === "function" &&
      typeof OsShell.setWindowsLaunchAtLogin === "function"
    );
  } catch {
    return false;
  }
}

async function queryOsLaunchAtLogin(): Promise<boolean> {
  if (isWindowsPackagedAutostartSupported()) {
    const state = OsShell.syncWindowsLaunchAtLogin();
    if (state === "enabled") return true;
    if (state === "disabled_by_os") return false;
    // No VeloFiles HKCU\...\Run entry yet: check whether an earlier NSH-managed login item exists
    // (e.g. Startup folder) and migrate it to pass `--autostart`.
    const legacyEnabled = await Application.launchAtLogin().catch(() => false);
    if (legacyEnabled) {
      await Application.setLaunchAtLogin(false).catch(() => {});
      try {
        return OsShell.setWindowsLaunchAtLogin(true);
      } catch {
        return true;
      }
    }
    return false;
  }
  return Application.launchAtLogin();
}

/** Refreshes the OS "launch at login" state without resetting the cached toggle or racing a write. */
export async function refreshLaunchAtLogin(): Promise<boolean> {
  if (!desktopAvailable) {
    _launchAtLogin.set(false);
    return false;
  }
  if (_launchAtLoginBusy()) {
    return _launchAtLogin() ?? false;
  }
  if (_launchAtLoginRefreshPromise) {
    return _launchAtLoginRefreshPromise;
  }
  const gen = ++_launchAtLoginGen;
  const pending = queryOsLaunchAtLogin()
    .then((enabled) => {
      if (gen === _launchAtLoginGen && !_launchAtLoginBusy()) {
        _launchAtLogin.set(enabled);
      }
      return enabled;
    })
    .catch(() => {
      if (gen === _launchAtLoginGen && _launchAtLogin() === null) {
        _launchAtLogin.set(false);
      }
      return _launchAtLogin() ?? false;
    })
    .finally(() => {
      if (_launchAtLoginRefreshPromise === pending) {
        _launchAtLoginRefreshPromise = null;
      }
    });
  _launchAtLoginRefreshPromise = pending;
  return pending;
}

/** Updates the OS "launch at login" setting and keeps the cached store signal in sync. */
export async function setLaunchAtLogin(next: boolean): Promise<void> {
  if (!desktopAvailable || _launchAtLoginBusy()) return;
  _launchAtLoginBusy.set(true);
  _launchAtLoginRefreshPromise = null;
  const gen = ++_launchAtLoginGen;
  try {
    if (isWindowsPackagedAutostartSupported()) {
      // Remove any legacy NSH-managed entry first so Windows never launches VeloFiles twice.
      await Application.setLaunchAtLogin(false).catch(() => {});
      const applied = OsShell.setWindowsLaunchAtLogin(next);
      if (gen === _launchAtLoginGen) {
        _launchAtLogin.set(applied);
      }
    } else {
      await Application.setLaunchAtLogin(next);
      if (gen === _launchAtLoginGen) {
        _launchAtLogin.set(next);
      }
    }
  } finally {
    _launchAtLoginBusy.set(false);
  }
}

if (desktopAvailable) {
  void refreshLaunchAtLogin();
}

export function setMinimizeToTray(enabled: boolean) {
  _minimizeToTray.set(enabled);
  persistPrefs();
}

export function setAutostartOpenWindow(open: boolean) {
  _autostartOpenWindow.set(open);
  persistPrefs();
}

export function setSingleWindowMode(enabled: boolean) {
  _singleWindowMode.set(enabled);
  persistPrefs();
}

export function setExternalNavigationEnabled(enabled: boolean) {
  _externalNavigationEnabled.set(enabled);
  persistPrefs();
}

export function setDefaultOpenLocation(location: DefaultOpenLocation) {
  _defaultOpenLocation.set(location);
  persistPrefs();
}

export function setRestoreTabsOnStartup(enabled: boolean) {
  _restoreTabsOnStartup.set(enabled);
  persistPrefs();
}
