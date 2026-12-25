// App-level desktop runtime setup: lifecycle watchers, idle memory trim, system tray, and CLI/relaunch handling.
import { accentColor as systemAccentColor, cleanup, effect, lifecycle, Notifications } from "nsh";
import { Application, Tray, Window } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { t } from "../i18n";
import { logInfo, logWarn } from "../logger";
import { bindWinE } from "../store/winE";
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
  cleanupAmbientWallpaperTimers,
  cleanupDiskTreeScans,
  cleanupGitStatusJobs,
  cleanupQuickSearchTimers,
  cleanupUpdaterTimers,
  createRelaunchCoordinator,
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
  parseLaunchTarget,
  parseVirtualShellNamespaceArg,
  pendingPluginMigrations,
  pluginsHydrated,
  prefsHydrated,
  quickSearchEnabled,
  refreshGlobalDrives,
  refreshSystemClipboard,
  selectItemsInWindowFolder,
  setQuickSearchIdle,
  showToast,
  silentTrayActive,
  singleWindowMode,
  stopDirWatchers,
  stopGitWatchers,
  stopTabSessionTimer,
  loadSmartCollections,
  loadTidyRules,
  closeAllSmartTabs,
  closeSmartCollectionDialog,
  cancelDeleteSmartCollection,
  cancelDeleteTidyRule,
  closeTidyRuleDialog,
  closeTidyDryRunDialog,
  closeSmartRulesTransferDialog,
  tidyEnabled,
  smartCollectionsEnabled,
  syncDirWatchers,
  syncGitWatchers,
  syncQuickSearchLifecycle,
  UPDATE_NOTIFICATION_PREFIX,
  updateProgressPercent,
  updateStatus,
  type LaunchTarget,
} from "../store";

export function setupAppRuntime(options: {
  showActiveWindow: () => void;
  requestAppQuit: () => void;
  updateBadgeIcon: NonNullable<Parameters<typeof Tray.set>[0]>["icon"];
  initialLaunchArgs?: readonly string[];
  silentStartupCandidate?: boolean;
}) {
  const { showActiveWindow, requestAppQuit, updateBadgeIcon, silentStartupCandidate } = options;
  let disposed = false;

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

  let organizerWasEnabled = false;
  effect(() => {
    const enabled = tidyEnabled();
    if (enabled) void loadTidyRules();
    if (organizerWasEnabled && !enabled) {
      closeTidyRuleDialog();
      closeTidyDryRunDialog();
      closeSmartRulesTransferDialog();
      cancelDeleteTidyRule();
    }
    organizerWasEnabled = enabled;
  });

  let smartWasEnabled = false;
  effect(() => {
    const enabled = smartCollectionsEnabled();
    if (enabled) void loadSmartCollections();
    if (smartWasEnabled && !enabled) {
      closeSmartCollectionDialog();
      cancelDeleteSmartCollection();
      closeAllSmartTabs();
    }
    smartWasEnabled = enabled;
  });

  // Watch open pane folder(s) across all windows via ReadDirectoryChangesW for live auto-refresh.
  effect(() => {
    syncDirWatchers(lifecycle() === "background");
  });

  // Watch active Git repository roots (debounced, ignoring .gitignore churn) for live badge/branch updates.
  effect(() => {
    syncGitWatchers(lifecycle() === "background");
  });

  // Keep search index & global hotkey synced even if main window is hidden in tray.
  effect(() => {
    syncQuickSearchLifecycle();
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
    const hasLauncher = quickSearchEnabled();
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

  const startShellSelectionCapture = (target: LaunchTarget): Promise<string[]> | null => {
    if (target.select || typeof OsShell.captureShellSelection !== "function") {
      return null;
    }
    return Promise.resolve(OsShell.captureShellSelection(target.path)).catch(() => []);
  };

  const finishShellSelection = (
    capture: Promise<string[]> | null,
    winId: string,
    folder: string,
  ) => {
    void capture?.then((items) => {
      if (!items.length) return;
      const target = Window.get(winId);
      if (!target || !selectItemsInWindowFolder(winId, folder, items)) return;
      // Windows can activate the cloaked IShellWindows proxy. Once it has
      // closed, return focus to the window that received the selection.
      if (focusedWindowId() === winId) target.focus();
    });
  };

  const applyLaunchTargetInActiveWindow = (
    target: LaunchTarget,
    reuseCurrentTab = false,
  ) => {
    const capturePromise = startShellSelectionCapture(target);
    void FileSystem.inspectProperties(target.path)
      .then((info) => {
        if (openWindowCount() === 0) {
          if ((target.select || !info.isDir) && info.parentPath) {
            openExplorerWindow({ initialPath: info.parentPath, selectPath: info.path });
          } else {
            const winId = openExplorerWindow({ initialPath: info.path });
            if (capturePromise) {
              void capturePromise.then((items) => {
                if (items.length > 0) {
                  selectItemsInWindowFolder(winId, info.path, items);
                }
              });
            }
          }
          return;
        }
        showActiveWindow();
        const winId = focusedWindowId();
        if ((target.select || !info.isDir) && info.parentPath) {
          if (reuseCurrentTab) {
            navigateAndSelect(info.parentPath, info.path);
          } else {
            openNewTab(info.parentPath, info.path);
          }
        } else {
          if (reuseCurrentTab) {
            navigate(info.path);
          } else {
            openNewTab(info.path);
          }
          finishShellSelection(capturePromise, winId, info.path);
        }
      })
      .catch((err) => {
        logWarn("app", `Failed to inspect launch target "${target.path}"`, err);
        showActiveWindow();
      });
  };

  const relaunch = createRelaunchCoordinator<LaunchTarget>({
    hasVisibleWindow: hasVisibleExplorerWindow,
    isSingleWindowMode: singleWindowMode,
    showActiveWindow,
    openNewTab: (path?: string) => openNewTab(path),
    openNewWindow: (opts) => openExplorerWindow(opts),
    openTargetInActiveWindow: (target) => {
      applyLaunchTargetInActiveWindow(target, false);
    },
    openTargetInNewWindow: (target) => {
      const capturePromise = startShellSelectionCapture(target);
      void FileSystem.inspectProperties(target.path)
        .then((info) => {
          if ((target.select || !info.isDir) && info.parentPath) {
            openExplorerWindow({ initialPath: info.parentPath, selectPath: info.path });
          } else {
            const winId = openExplorerWindow({ initialPath: info.path });
            finishShellSelection(capturePromise, winId, info.path);
          }
        })
        .catch((err) => {
          logWarn("app", `Failed to inspect new-window target "${target.path}"`, err);
          openExplorerWindow();
        });
    },
  });

  const stopWinE = bindWinE(() => relaunch.handleSecondInstance(null));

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

  // Handle cold-start CLI arguments (e.g. `VeloFiles.exe /select,"C:\dir\file.txt"` or folder path).
  const initialLaunchArgs =
    options.initialLaunchArgs ??
    (() => {
      try {
        return OsShell.launchArgs?.() ?? [];
      } catch {
        return [];
      }
    })();
  const initialVirtualShellTarget = parseVirtualShellNamespaceArg(initialLaunchArgs);
  if (initialVirtualShellTarget) {
    forwardVirtualShellNamespace(initialVirtualShellTarget);
  } else {
    const initialLaunchTarget = parseLaunchTarget(initialLaunchArgs, FileSystem.currentDir());
    if (initialLaunchTarget) {
      markPrimaryWindowSkipSessionRestore();
      applyLaunchTargetInActiveWindow(initialLaunchTarget, true);
    } else if (silentStartupCandidate) {
      // Wait for saved preferences: stay silently in tray by default, or open main window if enabled.
      void prefsHydrated.then(() => {
        if (!disposed && silentTrayActive() && autostartOpenWindow() && openWindowCount() === 0) {
          showActiveWindow();
        }
      });
    }
  }

  const stopReopen = Application.on("reopen", () => {
    relaunch.handleReopen();
  });

  const stopSecondInstance = Application.on("secondInstance", ({ args, cwd }) => {
    const virtualTarget = parseVirtualShellNamespaceArg(args);
    if (virtualTarget) {
      relaunch.suppressNextReopen();
      forwardVirtualShellNamespace(virtualTarget);
      return;
    }
    const launchTarget = parseLaunchTarget(args, cwd);
    if (!launchTarget && isAutostartLaunchArgs(args) && !autostartOpenWindow()) {
      relaunch.suppressNextReopen();
      return;
    }
    relaunch.handleSecondInstance(launchTarget);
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
    if (prewarmShellTimer !== null) {
      clearTimeout(prewarmShellTimer);
      prewarmShellTimer = null;
    }
    clearIdleTrimTimer();
    relaunch.dispose();
    Tray.set(null);
    flushTabSession();
    stopDirWatchers();
    stopGitWatchers();
    cleanupQuickSearchTimers();
    cleanupActionResources();
    cleanupAmbientWallpaperTimers();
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
    if (prewarmShellTimer !== null) {
      clearTimeout(prewarmShellTimer);
      prewarmShellTimer = null;
    }
    clearIdleTrimTimer();
    relaunch.dispose();
    Tray.set(null);
    stopTabSessionTimer();
    stopDirWatchers();
    stopGitWatchers();
    cleanupQuickSearchTimers();
    cleanupAmbientWallpaperTimers();
    cleanupDiskTreeScans();
    cleanupGitStatusJobs();
    cleanupUpdaterTimers();
    stopReopen();
    stopSecondInstance();
    stopQuitRequest();
    stopQuit();
  });
}
