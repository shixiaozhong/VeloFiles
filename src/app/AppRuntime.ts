import { observeWorkspace } from "../store/plugins/extensions/platform";
import { activeExtensions, emit } from "../store/plugins/extensions/registry";
import { features, reconcileFeatures, stopFeatures } from "../store/plugins/extensions/kernel";
// App-level desktop runtime setup: lifecycle watchers, idle memory trim, system tray, and CLI/relaunch handling.
import { accentColor as systemAccentColor, cleanup, effect, lifecycle, Notifications, platform, signal } from "nsh";
import { Application, Tray, Window } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { t } from "../i18n";
import { logInfo, logWarn } from "../logger";
import { bindWinE } from "../store/winE";
import { bindExternalNavigation } from "../store/externalNavigation";
import { onSettingsWriteFailure } from "../store/localSettings";
import { trimSystemIconCache } from "../components/FileEntryIcon";
import { trimListPrefetchCache } from "../components/file-list/listPrefetch";
import { trimShellThumbnailCache } from "../components/file-list/shellThumbnailCache";
import { requestSettingsSection } from "../components/settings/settingsShared";
import {
  accentColor,
  applyCurrentAppearance,
  applyUpdateNow,
  autostartOpenWindow,
  availableUpdate,
  bumpRefreshTickAllWindows,
  checkUpdatesManually,
  cleanupActionResources,
  cleanupDiskTreeScans,
  cleanupQuickSearchTimers,
  cleanupUpdaterTimers,
  describeTrayUpdateState,
  flushTabSession,
  focusedWindowId,
  globalHotkeyCombo,
  hasVisibleExplorerWindow,
  isAutostartLaunchArgs,
  launcherOpen,
  markPrimaryWindowSkipSessionRestore,
  minimizeToTray,
  navigate,
  navigateAndSelect,
  shortcutKey,
  openAvailableReleaseNotes,
  openExplorerWindow,
  openLauncher,
  openNewTab,
  openSettings,
  openWindowCount,
  openWindows,
  parseLaunchTarget,
  parseVirtualShellNamespaceArg,
  pendingPluginMigrations,
  pluginsHydrated,
  prefsHydrated,
  launcherEnabled,
  refreshGlobalDrives,
  refreshSystemClipboard,
  selectItemsInWindowFolder,
  setQuickSearchIdle,
  showToast,
  silentTrayActive,
  singleWindowMode,
  stopDirWatchers,
  stopTabSessionTimer,
  closeProviderTabs,
  syncDirWatchers,
  syncQuickSearchLifecycle,
  syncLauncherShortcut,
  UPDATE_NOTIFICATION_PREFIX,
  updateProgressPercent,
  updateStatus,
  type LaunchTarget,
} from "../store";

type PreparedLaunchTarget = LaunchTarget & { capture: Promise<string[]> | null };

async function captureSelection(path: string): Promise<string[]> {
  try {
    return await OsShell.captureShellSelection(path);
  } catch (err) {
    // A failed selection must still allow the parent folder to open.
    logWarn("shell", "Selection capture failed", err);
    return [];
  }
}

export function prepareLaunchTarget(
  source: "cold" | "secondInstance",
  args: readonly string[],
  cwd: string,
): PreparedLaunchTarget | null {
  const target = parseLaunchTarget(args, cwd);
  const capture =
    target && !target.select && typeof OsShell.captureShellSelection === "function"
      ? captureSelection(target.path)
      : null;
  // Arguments can contain sensitive document names. Log only the parsed shape.
  const kind = !target ? "none" : target.select ? "select" : "path";
  logInfo("shell", `launch=${source} argc=${args.length} target=${kind}`);
  return target ? { ...target, capture } : null;
}

export function setupAppRuntime(options: {
  showActiveWindow: () => void;
  requestAppQuit: () => void;
  updateBadgeIcon: NonNullable<Parameters<typeof Tray.set>[0]>["icon"];
  initialLaunchTarget: PreparedLaunchTarget | null;
  silentStartupCandidate?: boolean;
}) {
  const { showActiveWindow, requestAppQuit, updateBadgeIcon, silentStartupCandidate } = options;
  let disposed = false;
  cleanup(onSettingsWriteFailure(() => {
    if (hasVisibleExplorerWindow()) showToast(t("common.saveFailed"), "error");
  }));

  void Promise.all([prefsHydrated, pluginsHydrated]).then(() => {
    if (disposed || !hasVisibleExplorerWindow()) return;
    const count = pendingPluginMigrations().length;
    if (count) showToast(t("settings.plugins.migrationNotice", { count }), "info", undefined, 9000);
  });

  // Re-apply theme whenever the OS accent color changes while "Follow system" is active.
  // Deferred via queueMicrotask to avoid writing theme signals synchronously inside an effect.
  let lastSystemAccentKey: string | null = null;
  effect(() => {
    const pref = accentColor();
    const sysHex = systemAccentColor();
    if (pref !== "system" && pref !== "theme") {
      lastSystemAccentKey = null;
      return;
    }
    const key = sysHex ?? "";
    if (lastSystemAccentKey === key) return;
    lastSystemAccentKey = key;
    queueMicrotask(() => {
      if (!disposed && (accentColor() === "system" || accentColor() === "theme")) {
        applyCurrentAppearance();
      }
    });
  });

  // Refresh OS clipboard file state, drive capacities, and folder listings on return.
  try {
    const stopNotifPress = Notifications.on("press", (ev) => {
      if (ev.id.startsWith(UPDATE_NOTIFICATION_PREFIX)) {
        options.showActiveWindow();
        openAvailableReleaseNotes();
      }
    });
    cleanup(stopNotifPress);
  } catch {
    // Notifications capability may be unavailable in headless/restricted runtimes.
  }

  let prevLifecycle = lifecycle();
  effect(() => {
    const cur = lifecycle();
    if (prevLifecycle !== "active" && cur === "active") {
      const fromBackground = prevLifecycle === "background";
      queueMicrotask(() => {
        if (disposed) return;
        void refreshSystemClipboard();
        if (fromBackground) {
          bumpRefreshTickAllWindows();
        } else {
          void refreshGlobalDrives(2000);
        }
      });
    }
    prevLifecycle = cur;
  });

  observeWorkspace(activeExtensions, emit);
  effect(() => { void reconcileFeatures(closeProviderTabs); });
  effect(() => {
    const paused = lifecycle() === "background";
    for (const f of features()) {
      try { f.sync?.(paused); }
      catch (err) { logWarn("extensions", "Extension sync hook failed", err); }
    }
  });
  // Watch open pane folder(s) across all windows via ReadDirectoryChangesW for live auto-refresh.
  effect(() => {
    syncDirWatchers(lifecycle() === "background");
  });

  // Keep search index & global hotkey synced even if main window is hidden in tray.
  // Read legacy opt-outs before opening a service session, even on a tray launch.
  const searchPrefsReady = signal(false);
  void prefsHydrated.then(() => { if (!disposed) searchPrefsReady.set(true); });
  effect(() => {
    if (searchPrefsReady()) syncQuickSearchLifecycle();
  });
  effect(() => {
    if (searchPrefsReady()) syncLauncherShortcut();
  });

  // Notify VeloFilesIndexService to enter light sleep and trim main-process idle memory when hidden in tray.
  let idleTrimTimer: ReturnType<typeof setTimeout> | null = null;
  const clearIdleTrimTimer = () => {
    if (idleTrimTimer !== null) {
      clearTimeout(idleTrimTimer);
      idleTrimTimer = null;
    }
  };
  effect(() => {
    const isBackgroundIdle =
      (lifecycle() === "background" || (silentTrayActive() && openWindowCount() === 0)) &&
      !launcherOpen();
    setQuickSearchIdle(isBackgroundIdle);
    clearIdleTrimTimer();
    if (isBackgroundIdle) {
      idleTrimTimer = setTimeout(() => {
        idleTrimTimer = null;
        if (
          (lifecycle() === "background" || (silentTrayActive() && openWindowCount() === 0)) &&
          !launcherOpen()
        ) {
          trimSystemIconCache();
          trimShellThumbnailCache();
          trimListPrefetchCache();
          try {
            DiskTree.pruneIdleScans(1800);
            OsShell.trimMemory();
          } catch {
            // ignore on non-desktop runtimes
          }
        }
      }, 5000);
    }
  });

  // Sync quit mode and system tray icon/tooltip/menu with background-resident preference,
  // silent login auto-start state, and updater state.
  effect(() => {
    const stayInTray = minimizeToTray() || silentTrayActive();
    const hasLauncher = launcherEnabled();
    const updStatus = updateStatus();
    const updVersion = availableUpdate()?.version ?? "";
    const updPct = updStatus === "downloading" ? updateProgressPercent() : null;

    Application.setQuitMode(stayInTray ? "explicit" : "platform");
    if (!stayInTray) {
      Tray.set(null);
      return;
    }

    const trayUpdate = describeTrayUpdateState(updStatus, updVersion, updPct);
    Tray.set({
      ...(trayUpdate.showBadgeIcon ? { icon: updateBadgeIcon } : {}),
      tooltip: trayUpdate.tooltip,
      onClick: () => showActiveWindow(),
      menu: [
        { label: t("tray.openApp"), onSelect: () => showActiveWindow() },
        {
          label: t("tray.newWindow"),
          ...(shortcutKey("newWindow") ? { shortcut: shortcutKey("newWindow")! } : {}),
          onSelect: () => openExplorerWindow(),
        },
        hasLauncher && {
          label: t("tray.quickLauncher"),
          shortcut: globalHotkeyCombo(),
          onSelect: () => openLauncher(),
        },
        { type: "separator" },
        {
          label: trayUpdate.menuLabel,
          onSelect: () => {
            if (trayUpdate.action === "install") {
              void applyUpdateNow().then((applied) => {
                if (!applied) {
                  showActiveWindow();
                  requestSettingsSection("about");
                  openSettings();
                }
              });
              return;
            }
            showActiveWindow();
            requestSettingsSection("about");
            openSettings();
            if (trayUpdate.action === "check") {
              void checkUpdatesManually();
            }
          },
        },
        {
          label: t("tray.settings"),
          onSelect: () => {
            showActiveWindow();
            openSettings();
          },
        },
        { type: "separator" },
        { label: t("tray.quitApp"), onSelect: () => requestAppQuit() },
      ],
    });
  });

  const finishShellSelection = (
    capture: Promise<string[]> | null,
    winId: string,
    folder: string,
  ) => {
    void capture?.then((items) => {
      // The store may still be mounting, but never redirect a stale selection to another window.
      if (!items.length || !openWindows().some((win) => win.id === winId)) return;
      if (!selectItemsInWindowFolder(winId, folder, items)) return;
      // Windows can activate the cloaked IShellWindows proxy. Once it has
      // closed, return focus to the window that received the selection.
      if (focusedWindowId() === winId) Window.get(winId)?.focus();
    });
  };

  const openLaunchTarget = (
    target: PreparedLaunchTarget,
    destination: "currentTab" | "newTab" | "newWindow",
  ) => {
    const { path } = target;
    void FileSystem.isDirectory(path)
      .then((isDir) => {
        const parent = target.select || !isDir ? FileSystem.parentDir(path) : null;
        if (destination === "newWindow" || openWindowCount() === 0) {
          if (parent) {
            openExplorerWindow({ initialPath: parent, selectPath: path });
          } else {
            const winId = openExplorerWindow({ initialPath: path });
            finishShellSelection(target.capture, winId, path);
          }
          return;
        }
        showActiveWindow();
        const winId = focusedWindowId();
        if (parent) {
          if (destination === "currentTab") {
            navigateAndSelect(parent, path);
          } else {
            openNewTab(parent, path);
          }
        } else {
          if (destination === "currentTab") {
            navigate(path);
          } else {
            openNewTab(path);
          }
          finishShellSelection(target.capture, winId, path);
        }
      })
      .catch((err) => {
        logWarn("app", `Failed to inspect launch target "${target.path}"`, err);
        if (destination === "newWindow") openExplorerWindow();
        else showActiveWindow();
      });
  };

  const handleRelaunch = (target: PreparedLaunchTarget | null) => {
    const visible = hasVisibleExplorerWindow();
    const newWindow = visible && !singleWindowMode();
    if (target) {
      openLaunchTarget(target, newWindow ? "newWindow" : "newTab");
    } else if (newWindow) {
      openExplorerWindow();
    } else {
      showActiveWindow();
      if (visible) openNewTab();
    }
  };

  const stopWinE = bindWinE(() => handleRelaunch(null));
  const stopExternalNavigation = bindExternalNavigation();

  let lastForwardedShellTarget = "";
  let lastForwardedShellAt = 0;

  const forwardVirtualShellNamespace = (virtualTarget: string) => {
    const now = Date.now();
    if (
      virtualTarget.toLowerCase() === lastForwardedShellTarget &&
      now - lastForwardedShellAt < 1500
    ) {
      return;
    }
    lastForwardedShellTarget = virtualTarget.toLowerCase();
    lastForwardedShellAt = now;
    logInfo("app", `Forwarding Windows shell target "${virtualTarget}" to Explorer`);
    try {
      OsShell.openInSystemExplorer?.(virtualTarget);
    } catch (err) {
      logWarn("app", `Failed to forward "${virtualTarget}" to Explorer`, err);
    }
  };

  if (options.initialLaunchTarget) {
    markPrimaryWindowSkipSessionRestore();
    openLaunchTarget(options.initialLaunchTarget, "currentTab");
  } else if (silentStartupCandidate) {
    // Wait for saved preferences: stay silently in tray by default, or open main window if enabled.
    void prefsHydrated.then(() => {
      if (!disposed && silentTrayActive() && autostartOpenWindow() && openWindowCount() === 0) {
        showActiveWindow();
      }
    });
  }

  // NSH sends reopen before secondInstance on Windows, even without arguments
  // (longbridge/nsh#8383). Other platforms can send a standalone reopen.
  const stopReopen = platform.os === "windows" ? undefined : Application.on("reopen", showActiveWindow);

  const stopSecondInstance = Application.on("secondInstance", ({ args, cwd }) => {
    const virtualTarget = parseVirtualShellNamespaceArg(args);
    if (virtualTarget) {
      forwardVirtualShellNamespace(virtualTarget);
      return;
    }
    const launchTarget = prepareLaunchTarget("secondInstance", args, cwd);
    if (!launchTarget && isAutostartLaunchArgs(args) && !autostartOpenWindow()) {
      return;
    }
    handleRelaunch(launchTarget);
  });

  const stopQuitRequest = Application.on("quitRequest", () => {
    requestAppQuit();
  });

  // Prewarm Windows shell STA thread & packaged app manifest/DLL caches shortly after startup
  // so the very first right-click opens without manifest-scanning latency.
  let prewarmShellTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    prewarmShellTimer = null;
    if (disposed) return;
    try {
      OsShell.prewarmShellMenu?.();
    } catch {
      // ignore on non-desktop runtimes or minimal test stand-ins
    }
  }, 800);

  Application.setQuitRequestOptions({ system: true });

  const stopQuit = Application.on("quit", () => {
    disposed = true;
    stopWinE();
    stopExternalNavigation();
    if (prewarmShellTimer !== null) {
      clearTimeout(prewarmShellTimer);
      prewarmShellTimer = null;
    }
    clearIdleTrimTimer();
    Tray.set(null);
    flushTabSession();
    stopDirWatchers();
    stopFeatures();
    cleanupQuickSearchTimers();
    cleanupActionResources();
    cleanupDiskTreeScans();
    cleanupUpdaterTimers();
    try {
      OsShell.releaseAllShellMenus?.();
    } catch {
      // ignore on non-desktop runtimes or minimal test stand-ins
    }
  });

  cleanup(() => {
    disposed = true;
    stopWinE();
    stopExternalNavigation();
    if (prewarmShellTimer !== null) {
      clearTimeout(prewarmShellTimer);
      prewarmShellTimer = null;
    }
    clearIdleTrimTimer();
    Tray.set(null);
    stopTabSessionTimer();
    stopDirWatchers();
    stopFeatures();
    cleanupQuickSearchTimers();
    cleanupDiskTreeScans();
    cleanupUpdaterTimers();
    stopReopen?.();
    stopSecondInstance();
    stopQuitRequest();
    stopQuit();
  });
}
