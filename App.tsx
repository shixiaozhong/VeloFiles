import type { InputRef } from "nsh";
import { cleanup, effect, keymap, lifecycle, mount, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Application, isAvailable as desktopAvailable, Tray, Window } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import nshManifest from "./nsh.json";
import appUpdateIcon from "./assets/icon-update.png";
import { t } from "./src/i18n";
import { installGlobalErrorLogging, logWarn } from "./src/logger";
import { AddressBar } from "./src/components/AddressBar";
import { AppErrorBoundary } from "./src/components/AppErrorBoundary";
import { BatchRenameDialog } from "./src/components/BatchRenameDialog";
import { CommandBar } from "./src/components/CommandBar";
import { DetailsPane } from "./src/components/DetailsPane";
import { DiskTreeView } from "./src/components/DiskTreeView";
import { ExplorerDialogs } from "./src/components/ExplorerDialogs";
import { FileDragGhost } from "./src/components/FileDragGhost";
import { prewarmCommonSystemIcons, trimSystemIconCache } from "./src/components/FileEntryIcon";
import { FileListView } from "./src/components/FileListView";
import { PropertiesDialog } from "./src/components/PropertiesDialog";
import { QuickLauncherModal, QuickLauncherPanel } from "./src/components/QuickLauncherModal";
import { QuickLookModal } from "./src/components/QuickLookModal";
import { ReleaseNotesModal } from "./src/components/ReleaseNotesModal";
import { ServiceUpdateBanner } from "./src/components/ServiceUpdateBanner";
import { SettingsView } from "./src/components/SettingsView";
import { ShelfPanel } from "./src/components/ShelfPanel";
import { requestSettingsSection } from "./src/components/settings/settingsShared";
import { Sidebar } from "./src/components/Sidebar";
import { StatusBar } from "./src/components/StatusBar";
import { ToastStack } from "./src/components/ToastStack";
import { TopTabTitleBar } from "./src/components/TopTabTitleBar";
import { TransferConflictDialog } from "./src/components/TransferConflictDialog";
import { TransferProgressBanner } from "./src/components/TransferProgressBanner";
import { TrashView } from "./src/components/TrashView";
import {
  activeDialog,
  activeFileDrag,
  activePane,
  activePaneDrag,
  activeTabDrag,
  activeTabId,
  activeTaskCount,
  applyCurrentAppearance,
  applyUpdateNow,
  availableUpdate,
  bumpGitRefreshSeq,
  bumpRefreshTickAllWindows,
  cancelConflictPrompt,
  cancelFileDrag,
  cancelInlineRename,
  cancelPaneDrag,
  cancelTabDrag,
  checkUpdatesManually,
  cleanupActionResources,
  cleanupDiskTreeScans,
  cleanupGitStatusJobs,
  cleanupQuickSearchTimers,
  cleanupUpdaterTimers,
  cleanupWindowDragRefs,
  cleanupWindowShelf,
  clearSelection,
  closeDialog,
  closeLauncher,
  closeProperties,
  closeQuickLook,
  closeReleaseNotesModal,
  closeTab,
  confirmDelete,
  confirmQuitIfBusy,
  conflictPrompt,
  copyPathsToClipboard,
  copySelected,
  createRelaunchCoordinator,
  createTabsStore,
  createWindowActionUi,
  currentPath,
  currentWindowId,
  cutSelected,
  describeTrayUpdateState,
  detailsOpen,
  detailsWidth,
  diskTreeTargetFromPath,
  dualPaneEnabled,
  editingPath,
  floatingLauncher,
  flushTabSession,
  focusExplorerWindow,
  focusedWindowId,
  goBack,
  goForward,
  goUp,
  gridColumnCount,
  hasVisibleExplorerWindow,
  HOME_VIEW_PATH,
  inlineRename,
  isBrowsableArchivePath,
  isDiskTreeView,
  isSettingsView,
  isTrashView,
  isVirtualView,
  keyboardZone,
  launcherOpen,
  markPrimaryWindowSkipSessionRestore,
  minimizeToTray,
  moveSelection,
  navigate,
  navigateAndSelect,
  notifyLauncherWindowFocused,
  openEntry,
  openExplorerWindow,
  openInTerminal,
  openLauncher,
  openNewFolderDialog,
  openNewTab,
  openProperties,
  openRenameDialog,
  openSettings,
  openWindowCount,
  openWindows,
  paneIsGlobalSearch,
  parseLaunchTarget,
  pasteHere,
  primarySelectedEntry,
  propertiesEntry,
  quickLookEntry,
  quickSearchEnabled,
  redoLastAction,
  refresh,
  refreshGlobalDrives,
  refreshSystemClipboard,
  registerTabsStore,
  registerWindowActionUi,
  registerWorkspaceDropRef,
  removeExplorerWindow,
  reopenClosedTab,
  scheduleStartupUpdateCheck,
  searchQuery,
  selectAll,
  selectEdge,
  selectItemsInWindowFolder,
  setDetailsWidth,
  setEditingPath,
  setFocusedWindowId,
  setQuickSearchIdle,
  setSearchQuery,
  setSearchScope,
  setSidebarWidth,
  settingsOpen,
  sidebarOpen,
  sidebarWidth,
  singleWindowMode,
  stepQuickLook,
  switchActivePane,
  stopDirWatchers,
  stopGitWatchers,
  stopTabSessionTimer,
  syncDirWatchers,
  syncGitWatchers,
  syncQuickSearchLifecycle,
  tabs,
  TabsStoreProvider,
  toggleDualPane,
  toggleLauncher,
  toggleQuickLook,
  toggleShelf,
  undoLastAction,
  unregisterTabsStore,
  unregisterWindowActionUi,
  updateProgressPercent,
  updateStatus,
  viewMode,
  WindowActionUiProvider,
  windowBackdrop,
  WindowIdProvider,
  workspaceSplitDropSide,
  workspaceSwapDropSide,
  type ExplorerWindowSpec,
  type LaunchTarget,
} from "./src/store";
import { Icon, Text } from "./src/ui";

/** Active only while browsing a real folder; auto-unbinds when dialogs, Settings, Home, or Quick Look open. */
function FileListKeymap() {
  const isGridMode = () => viewMode() === "grid";
  const isColumnsMode = () => viewMode() === "columns" && !dualPaneEnabled();

  keymap.bind(
    {
      up: () => moveSelection(isGridMode() ? -gridColumnCount() : -1, false),
      down: () => moveSelection(isGridMode() ? gridColumnCount() : 1, false),
      "shift+up": () => moveSelection(isGridMode() ? -gridColumnCount() : -1, true),
      "shift+down": () => moveSelection(isGridMode() ? gridColumnCount() : 1, true),
    },
    { when: "notEditing", repeat: true, overFocused: true },
  );

  keymap.bind(
    {
      left: () => {
        if (isGridMode()) {
          moveSelection(-1, false);
        } else if (isColumnsMode()) {
          goUp();
        }
      },
      right: () => {
        if (isGridMode()) {
          moveSelection(1, false);
        } else if (isColumnsMode()) {
          const entry = primarySelectedEntry();
          if (entry?.isDir) openEntry(entry);
        }
      },
      "shift+left": () => {
        if (isGridMode()) moveSelection(-1, true);
      },
      "shift+right": () => {
        if (isGridMode()) moveSelection(1, true);
      },
      home: () => selectEdge("first", false),
      end: () => selectEdge("last", false),
      "shift+home": () => selectEdge("first", true),
      "shift+end": () => selectEdge("last", true),
      backspace: () => goUp(),
      tab: () => {
        if (dualPaneEnabled()) switchActivePane();
      },
    },
    { when: "notEditing", overFocused: true },
  );

  return (
    <If when={primarySelectedEntry() !== null}>
      <SelectedEntryOpenKey />
    </If>
  );
}

/** Active only when at least one file/folder is selected in the file list so Enter opens it instead of re-clicking a focused row. */
function SelectedEntryOpenKey() {
  keymap.bind(
    "enter",
    () => {
      const entry = primarySelectedEntry();
      if (entry) openEntry(entry);
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );
  return null;
}

/** Active only while Quick Look can toggle (open or an entry is selected). */
function QuickLookSpaceKey() {
  keymap.bind(
    "space",
    () => toggleQuickLook(),
    { when: "notEditing", forFocus: true, overFocused: true },
  );
  return null;
}

function App(props: { windowId: string }) {
  let pathInput: InputRef | undefined;
  let searchInput: InputRef | undefined;

  keymap.bind({
    "alt+left": () => goBack(),
    "alt+right": () => goForward(),
    "alt+up": () => goUp(),
    f5: () => refresh(),
    "mod+r": () => refresh(),
    "mod+n": () => openExplorerWindow(),
    "mod+t": () => openNewTab(),
    "mod+shift+t": () => reopenClosedTab(),
    "mod+w": () => {
      if (tabs().length > 1) {
        closeTab(activeTabId());
      } else if (openWindowCount() > 1) {
        removeExplorerWindow(props.windowId);
      }
    },
    "mod+k": () => {
      if (quickSearchEnabled()) {
        setSearchScope("global");
        searchInput?.focus();
        searchInput?.setSelection(0, 99999);
      }
    },
    "alt+space": () => {
      if (quickSearchEnabled()) toggleLauncher();
    },
    "mod+shift+n": () => openNewFolderDialog(),
    "mod+,": () => openSettings(),
    "mod+`": () => openInTerminal(),
    "alt+shift+p": () => toggleDualPane(),
    "alt+shift+s": () => toggleShelf(),
  });

  keymap.bind(
    {
      "mod+l": () => {
        if (editingPath()) {
          pathInput?.focus();
          pathInput?.setSelection(0, 99999);
        } else {
          setEditingPath(true);
        }
      },
      "mod+f": () => searchInput?.focus(),
    },
    { when: "always" },
  );

  let lastRenameRoute = "";
  effect(() => {
    const route = `${activeTabId()}|${currentPath()}`;
    if (lastRenameRoute && route !== lastRenameRoute) {
      cancelInlineRename();
    }
    lastRenameRoute = route;
  });

  const canNavigateFileList = () =>
    !activeDialog() &&
    !inlineRename() &&
    !conflictPrompt() &&
    !editingPath() &&
    !settingsOpen() &&
    !quickLookEntry() &&
    !propertiesEntry() &&
    !launcherOpen() &&
    (!isVirtualView(currentPath()) || paneIsGlobalSearch(activePane())) &&
    keyboardZone() === "files";

  const canToggleQuickLook = () => {
    if (
      activeDialog() ||
      inlineRename() ||
      conflictPrompt() ||
      settingsOpen() ||
      launcherOpen()
    ) {
      return false;
    }
    if (quickLookEntry() !== null) return true;
    const selected = primarySelectedEntry();
    return selected !== null && (selected.isDir || !isBrowsableArchivePath(selected.path));
  };

  keymap.bind(
    {
      f2: () => openRenameDialog(),
      "mod+c": () => copySelected(),
      "mod+shift+c": () => void copyPathsToClipboard(),
      "mod+x": () => cutSelected(),
      "mod+v": () => void pasteHere(),
      "mod+z": () => undoLastAction(),
      "mod+y": () => redoLastAction(),
      "mod+shift+z": () => redoLastAction(),
      "mod+a": () => selectAll(),
      delete: () => void confirmDelete(undefined, false),
      "shift+delete": () => void confirmDelete(undefined, true),
      left: () => {
        if (quickLookEntry()) stepQuickLook(-1);
      },
      right: () => {
        if (quickLookEntry()) stepQuickLook(1);
      },
      "alt+enter": () => {
        if (
          activeDialog() ||
          conflictPrompt() ||
          settingsOpen() ||
          quickLookEntry() ||
          launcherOpen()
        ) {
          return;
        }
        openProperties();
      },
      escape: () => {
        if (launcherOpen()) {
          closeLauncher();
        } else if (inlineRename()) {
          cancelInlineRename();
        } else if (activeFileDrag()) {
          cancelFileDrag();
        } else if (activeTabDrag()) {
          cancelTabDrag();
        } else if (activePaneDrag()) {
          cancelPaneDrag();
        } else if (quickLookEntry()) {
          closeQuickLook();
        } else if (propertiesEntry()) {
          closeProperties();
        } else if (conflictPrompt()) {
          cancelConflictPrompt();
        } else if (activeDialog()) {
          closeDialog();
        } else if (editingPath()) {
          setEditingPath(false);
        } else if (searchQuery()) {
          setSearchQuery("");
        } else {
          clearSelection();
        }
      },
    },
    { when: "notEditing" },
  );

  const hasBackdrop = () => windowBackdrop() !== "none";
  cleanup(() => registerWorkspaceDropRef(null));

  return (
    <View
      testID={`explorer-window-${props.windowId}`}
      onTouchStartCapture={() => setFocusedWindowId(props.windowId)}
      class={hasBackdrop() ? "relative flex-1 bg-background/65" : "relative flex-1 bg-background"}
    >
      <If when={canNavigateFileList()}>
        <FileListKeymap />
      </If>
      <If when={canToggleQuickLook()}>
        <QuickLookSpaceKey />
      </If>
      {/* Row 1: Custom TitleBar with Sidebar toggle + Horizontal Tabs + circular New Tab */}
      <TopTabTitleBar />

      {/* Row 2: Back/Forward/Up/Refresh + Full-width Pill Breadcrumb/Search Bar + Pane Toggles */}
      <AddressBar
        onPathInputRef={(r) => (pathInput = r)}
        onSearchInputRef={(r) => (searchInput = r)}
      />

      {/* Main Shell: Sidebar | Content Canvas */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1 min-h-0"
        handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary transition-colors"
        handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50 transition"
        handleAccessibilityLabel={t("app.resizeSidebar")}
      >
        <ResizablePanel
          fixed
          visible={sidebarOpen()}
          size={sidebarWidth()}
          minSize={196}
          maxSize={340}
          onResize={({ size }) => setSidebarWidth(size)}
        >
          <If when={sidebarOpen()}>
            <Sidebar />
          </If>
        </ResizablePanel>

        <ResizablePanel minSize={420}>
          <View class={hasBackdrop() ? "flex-1 min-w-0 bg-card/90" : "flex-1 min-w-0 bg-card"}>
            <AppErrorBoundary scope="workspace" onGoHome={() => navigate(HOME_VIEW_PATH)}>
            <If
              when={isSettingsView(currentPath())}
              else={
                <If
                  when={isTrashView(currentPath())}
                  else={
                    <If
                      when={diskTreeTargetFromPath(currentPath())}
                      else={
                        <View class="flex-1 min-h-0">
                          <If when={!isVirtualView(currentPath())}>
                            <CommandBar />
                          </If>

                          <View
                            ref={(r) => registerWorkspaceDropRef(r)}
                            class="relative flex-1 min-h-0 min-w-0"
                          >
                            <ResizablePanelGroup
                              axis="horizontal"
                              class="flex-1 min-h-0"
                              handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary transition-colors"
                              handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50 transition"
                              handleAccessibilityLabel={t("app.resizePane")}
                            >
                              <ResizablePanel minSize={260}>
                                <FileListView pane="left" />
                              </ResizablePanel>

                              <ResizablePanel visible={dualPaneEnabled()} minSize={260}>
                                <If when={dualPaneEnabled()}>
                                  <FileListView pane="right" />
                                </If>
                              </ResizablePanel>

                              <ResizablePanel
                                fixed
                                visible={detailsOpen()}
                                size={detailsWidth()}
                                minSize={220}
                                maxSize={380}
                                onResize={({ size }) => setDetailsWidth(size)}
                              >
                                <If when={detailsOpen()}>
                                  <DetailsPane />
                                </If>
                              </ResizablePanel>
                            </ResizablePanelGroup>

                            <If when={workspaceSplitDropSide() ?? workspaceSwapDropSide()}>
                              {(side) => {
                                const isSwap = () => workspaceSwapDropSide() !== null;
                                return (
                                  <View
                                    testID="tab-split-drop-preview"
                                    style={{ pointerEvents: "none" }}
                                    class={`absolute inset-y-2 z-20 items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 ${
                                      side() === "left" ? "left-2 right-1/2 mr-1" : "left-1/2 right-2 ml-1"
                                    }`}
                                  >
                                    <View class="flex-row items-center gap-2 rounded-lg border border-primary/40 bg-popover px-4 py-2.5 shadow-lg">
                                      <Icon
                                        name={isSwap() ? "arrow-left-right" : "columns-2"}
                                        size={16}
                                        tone="primary"
                                      />
                                      <Text class="text-xs font-semibold text-foreground">
                                        {isSwap()
                                          ? t("app.dropSwapPanes")
                                          : side() === "left"
                                            ? t("app.dropSplitLeft")
                                            : t("app.dropSplitRight")}
                                      </Text>
                                    </View>
                                  </View>
                                );
                              }}
                            </If>
                          </View>

                          <ShelfPanel />
                          <ServiceUpdateBanner />
                          <TransferProgressBanner />
                          <StatusBar />
                        </View>
                      }
                    >
                      {(root) => (
                        <View class="flex-1 min-h-0">
                          <DiskTreeView tabId={activeTabId()} rootPath={root()} />
                          <TransferProgressBanner />
                        </View>
                      )}
                    </If>
                  }
                >
                  <TrashView />
                </If>
              }
            >
              <SettingsView />
            </If>
            </AppErrorBoundary>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>

      <ExplorerDialogs />
      <BatchRenameDialog />
      <TransferConflictDialog />
      <FileDragGhost />
      <PropertiesDialog />
      <AppErrorBoundary scope="quick-look">
        <QuickLookModal />
      </AppErrorBoundary>
      <AppErrorBoundary scope="launcher">
        <QuickLauncherModal />
      </AppErrorBoundary>
      <ReleaseNotesModal />
      <ToastStack />
    </View>
  );
}

function ExplorerWindow(props: { spec: ExplorerWindowSpec; onQuitRequested: () => void }) {
  const { spec } = props;
  const tabsStore = createTabsStore({
    windowId: spec.id,
    initialPath: spec.initialPath,
    selectPath: spec.selectPath,
    initialTab: spec.initialTab,
    isPrimary: spec.isPrimary,
    skipSessionRestore: spec.skipSessionRestore,
  });
  const actionUi = createWindowActionUi();
  registerTabsStore(spec.id, tabsStore);
  registerWindowActionUi(spec.id, actionUi);

  cleanup(() => {
    unregisterTabsStore(spec.id, tabsStore);
    unregisterWindowActionUi(spec.id, actionUi);
    cleanupWindowDragRefs(spec.id);
    cleanupWindowShelf(spec.id);
    closeReleaseNotesModal(spec.id);
  });

  const isSoleWindow = () => openWindowCount() <= 1;

  return (
    <Window
      id={spec.id}
      title="VeloFiles"
      titleBar={{ style: "hidden", height: 40 }}
      defaultSize={{ width: 1220, height: 780 }}
      minSize={{ width: 820, height: 520 }}
      defaultPosition={spec.defaultPosition}
      restoreBounds={Boolean(spec.isPrimary)}
      backdrop={windowBackdrop()}
      closeOnPress={!isSoleWindow() || (!minimizeToTray() && activeTaskCount() === 0)}
      onFocusChange={(e) => {
        if (e.focused) {
          setFocusedWindowId(spec.id);
          bumpGitRefreshSeq();
        }
      }}
      onOpenChange={(e) => {
        if (!e.open && !isSoleWindow()) {
          removeExplorerWindow(spec.id);
        }
      }}
      onClosePress={() => {
        if (!isSoleWindow()) {
          removeExplorerWindow(spec.id);
          return;
        }
        if (minimizeToTray()) {
          Window.get(spec.id)?.hide();
          return;
        }
        if (activeTaskCount() <= 0) {
          Window.get(spec.id)?.close();
          return;
        }
        props.onQuitRequested();
      }}
    >
      <WindowIdProvider value={spec.id}>
        <TabsStoreProvider value={tabsStore}>
          <WindowActionUiProvider value={actionUi}>
            <AppErrorBoundary scope="window">
              <App windowId={spec.id} />
            </AppErrorBoundary>
          </WindowActionUiProvider>
        </TabsStoreProvider>
      </WindowIdProvider>
    </Window>
  );
}

function Root() {
  installGlobalErrorLogging(nshManifest.version);
  applyCurrentAppearance();
  prewarmCommonSystemIcons();
  scheduleStartupUpdateCheck();

  const showActiveWindow = () => {
    focusExplorerWindow();
  };

  const requestAppQuit = () => {
    if (activeTaskCount() <= 0) {
      Application.quit();
      return;
    }
    showActiveWindow();
    void confirmQuitIfBusy().then((allowQuit) => {
      if (allowQuit) {
        Application.quit();
      } else {
        Application.cancelQuitRequest();
      }
    });
  };

  // Refresh OS clipboard file state, drive capacities, and folder listings on return.
  let prevLifecycle = lifecycle();
  effect(() => {
    const cur = lifecycle();
    if (prevLifecycle !== "active" && cur === "active") {
      void refreshSystemClipboard();
      void refreshGlobalDrives(2000);
      if (prevLifecycle === "background") {
        bumpRefreshTickAllWindows();
      }
    }
    prevLifecycle = cur;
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
    const isBackgroundIdle = lifecycle() === "background" && !launcherOpen();
    setQuickSearchIdle(isBackgroundIdle);
    clearIdleTrimTimer();
    if (isBackgroundIdle) {
      idleTrimTimer = setTimeout(() => {
        idleTrimTimer = null;
        if (lifecycle() === "background" && !launcherOpen()) {
          trimSystemIconCache();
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

  // Sync quit mode and system tray icon/tooltip/menu with background-resident preference & updater state.
  effect(() => {
    const stayInTray = minimizeToTray();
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
      ...(trayUpdate.showBadgeIcon ? { icon: appUpdateIcon } : {}),
      tooltip: trayUpdate.tooltip,
      onClick: () => showActiveWindow(),
      menu: [
        { label: t("tray.openApp"), onSelect: () => showActiveWindow() },
        {
          label: t("tray.newWindow"),
          shortcut: "mod+n",
          onSelect: () => openExplorerWindow(),
        },
        hasLauncher && {
          label: t("tray.quickLauncher"),
          shortcut: "alt+space",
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

  const applyLaunchTargetInActiveWindow = (
    target: LaunchTarget,
    reuseCurrentTab = false,
  ) => {
    const capturePromise = startShellSelectionCapture(target);
    void FileSystem.inspectProperties(target.path)
      .then((info) => {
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
          if (capturePromise) {
            void capturePromise.then((items) => {
              if (items.length > 0) {
                selectItemsInWindowFolder(winId, info.path, items);
              }
            });
          }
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
            if (capturePromise) {
              void capturePromise.then((items) => {
                if (items.length > 0) {
                  selectItemsInWindowFolder(winId, info.path, items);
                }
              });
            }
          }
        })
        .catch((err) => {
          logWarn("app", `Failed to inspect new-window target "${target.path}"`, err);
          openExplorerWindow();
        });
    },
  });

  // Handle cold-start CLI arguments (e.g. `VeloFiles.exe /select,"C:\dir\file.txt"` or folder path).
  const initialLaunchArgs = (() => {
    try {
      return OsShell.launchArgs?.() ?? [];
    } catch {
      return [];
    }
  })();
  const initialLaunchTarget = parseLaunchTarget(initialLaunchArgs, FileSystem.currentDir());
  if (initialLaunchTarget) {
    markPrimaryWindowSkipSessionRestore();
    applyLaunchTargetInActiveWindow(initialLaunchTarget, true);
  }

  const stopReopen = Application.on("reopen", () => {
    relaunch.handleReopen();
  });

  const stopSecondInstance = Application.on("secondInstance", ({ args, cwd }) => {
    relaunch.handleSecondInstance(parseLaunchTarget(args, cwd));
  });

  const stopQuitRequest = Application.on("quitRequest", () => {
    requestAppQuit();
  });

  Application.setQuitRequestOptions({ system: true });

  const stopQuit = Application.on("quit", () => {
    clearIdleTrimTimer();
    relaunch.dispose();
    Tray.set(null);
    flushTabSession();
    stopDirWatchers();
    stopGitWatchers();
    cleanupQuickSearchTimers();
    cleanupActionResources();
    cleanupDiskTreeScans();
    cleanupGitStatusJobs();
    cleanupUpdaterTimers();
    try {
      OsShell.releaseAllShellMenus?.();
    } catch {
      // ignore on non-desktop runtimes or minimal test stand-ins
    }
  });

  cleanup(() => {
    clearIdleTrimTimer();
    relaunch.dispose();
    Tray.set(null);
    stopTabSessionTimer();
    stopDirWatchers();
    stopGitWatchers();
    cleanupQuickSearchTimers();
    cleanupDiskTreeScans();
    cleanupGitStatusJobs();
    cleanupUpdaterTimers();
    stopReopen();
    stopSecondInstance();
    stopQuitRequest();
    stopQuit();
  });

  return (
    <>
      <Each of={openWindows()} key={(w) => w.id}>
        {(spec) => <ExplorerWindow spec={spec()} onQuitRequested={requestAppQuit} />}
      </Each>

      <Window
        id="launcher"
        title={t("app.quickLauncherTitle")}
        open={desktopAvailable && quickSearchEnabled() && floatingLauncher() && launcherOpen()}
        kind="popup"
        frame="none"
        level="floating"
        movable
        maximizable={false}
        resizable={false}
        taskbar={false}
        transparent
        backdrop="none"
        shadow={false}
        closeOnEscape
        closeOnBlur
        defaultSize={{ width: 712, height: 562 }}
        defaultPosition="center"
        restoreBounds
        onOpenChange={(e) => {
          if (!e.open) closeLauncher();
        }}
        onFocusChange={(e) => {
          if (e.focused) notifyLauncherWindowFocused();
        }}
      >
        <QuickLauncherPanel standalone />
      </Window>
    </>
  );
}

mount(() => <Root />);
