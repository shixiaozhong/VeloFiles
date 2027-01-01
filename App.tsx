import { PluginViews } from "./src/components/ExtensionSlots";
import { features, extensionTint } from "./src/store/plugins/extensions/kernel";
import { ExtensionDialog } from "./src/components/ExtensionSlots";
import { startExtensions } from "./src/store/plugins/extensions/runtime";
import { containerShape, panelStyle } from "./src/ui/chrome";
import type { InputRef, MouseEvent } from "nsh";
import { cleanup, effect, Image, mount, signal, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Application, isAvailable as desktopAvailable, Window } from "nsh/desktop";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import nshManifest from "./nsh.json";
import appUpdateIcon from "./assets/icon-update.png";
import { t } from "./src/i18n";
import { installGlobalErrorLogging, logInfo, logWarn } from "./src/logger";
import {
  bindExplorerWindowKeymaps,
  type TrashCommands,
  canNavigateFileList,
  canToggleQuickLook,
  FileListKeymap,
  QuickLookSpaceKey,
} from "./src/app/ExplorerKeymaps";
import { prepareLaunchTarget, setupAppRuntime } from "./src/app/AppRuntime";
import { explorerWindowTitle } from "./src/store/externalNavigation";
import { AddressBar } from "./src/components/AddressBar";
import { AppErrorBoundary } from "./src/components/AppErrorBoundary";
import { BatchRenameDialog } from "./src/components/BatchRenameDialog";
import { DeleteFailuresDialog } from "./src/components/DeleteFailuresDialog";
import { CommandBar } from "./src/components/CommandBar";
import { DetailsPane } from "./src/components/DetailsPane";
import { DiskTreeView } from "./src/components/DiskTreeView";
import { ExplorerDialogs } from "./src/components/ExplorerDialogs";
import { PathPickerDialog } from "./src/components/PathPickerDialog";
import { PaneDropSurface } from "./src/components/PaneDrag";
import { prewarmCommonSystemIcons } from "./src/components/FileEntryIcon";
import { FileListView } from "./src/components/FileListView";
import { createWindowTabDrop, workspaceTabDrop } from "./src/components/tabDrag";
import { fileDragWindow } from "./src/components/fileDrag";
import { createFileDragPointer, FileDragPreview } from "./src/components/FileDragGhost";
import { resolveMouseNavigationAction } from "./src/components/explorerMouseInteractions";
import { PropertiesDialog } from "./src/components/PropertiesDialog";
import { OnboardingModal } from "./src/components/OnboardingModal";
import { QuickLauncherModal, QuickLauncherPanel } from "./src/components/QuickLauncherModal";
import { QuickLookModal } from "./src/components/QuickLookModal";
import { ReleaseNotesView } from "./src/components/ReleaseNotesView";
import { ServiceUpdateBanner } from "./src/components/ServiceUpdateBanner";
import { SettingsView } from "./src/components/SettingsView";
import { ShelfPanel } from "./src/components/ShelfPanel";
import { Sidebar } from "./src/components/Sidebar";
import { StatusBar } from "./src/components/StatusBar";
import { ToastStack } from "./src/components/ToastStack";
import { TopTabTitleBar } from "./src/components/TopTabTitleBar";
import { TransferConflictDialog } from "./src/components/TransferConflictDialog";
import { TransferProgressBanner } from "./src/components/TransferProgressBanner";
import { TrashView } from "./src/components/TrashView";
import {
  activeDialog,
  activeTabId,
  activeTaskCount,
  applyCurrentAppearance,
  chromeTranslucent,
  cancelFileDrag,
  cancelInlineRename,
  cancelUpdateDownload,
  cleanupWindowDrags,
  cleanupWindowShelf,
  closeLauncher,
  closeOnboardingModal,
  confirmQuitIfBusy,
  conflictPrompt,
  createTabsStore,
  createWindowActionUi,
  currentPath,
  detailsOpen,
  detailsWidth,
  diskTreeTargetFromPath,
  dualPaneEnabled,
  enterSilentBackgroundStartup,
  floatingLauncher,
  focusExplorerWindow,
  goBack,
  goForward,
  handleFileDragWindowBlur,
  handoffActiveFileDrag,
  HOME_VIEW_PATH,
  isAutostartLaunchArgs,
  isAppPage,
  isReleaseNotesView,
  isTrashView,
  isUpdaterPackaged,
  isVirtualView,
  launcherOpen,
  maybeOpenFirstRunOnboarding,
  minimizeToTray,
  nativeWindowBackdrop,
  navigate,
  notifyLauncherWindowBlurred,
  notifyLauncherWindowFocused,
  onboardingModalOpen,
  openWindowCount,
  openWindows,
  parseVirtualShellNamespaceArg,
  propertiesEntry,
  quickLookEntry,
  quickSearchEnabled,
  refreshKnownFolderShortcuts,
  registerTabsStore,
  registerWindowActionUi,
  removeExplorerWindow,
  scheduleStartupUpdateCheck,
  setDetailsWidth,
  setFileDragCopyMode,
  setTabDragShift,
  setFocusedWindowId,
  setSidebarWidth,
  shortcutRecording,
  sidebarOpen,
  sidebarWidth,
  smoothScrolling,
  surfaceBackdropTranslucent,
  windowBackdrop,
  TabsStoreProvider,
  unregisterTabsStore,
  unregisterWindowActionUi,
  updateStatus,
  WindowActionUiProvider,
  WindowIdProvider,
  workspaceSplitDropSide,
  type ExplorerWindowSpec,
  type PaneId,
} from "./src/store";
import { dismissOpenContextMenus, Icon, notePrimaryPointerPress, Text } from "./src/ui";

import { PluginAccessDialog } from "./src/components/settings/PluginAccessDialog";

function App(props: { windowId: string; onCloseWindow: () => void }) {
  const transferHeight = signal(0);
  let pathInput: InputRef | undefined;
  let searchInput: InputRef | undefined;
  let trashCommands: TrashCommands | undefined;
  let hoveredPane: PaneId | null = null;

  bindExplorerWindowKeymaps({
    windowId: props.windowId,
    getPathInput: () => pathInput,
    getSearchInput: () => searchInput,
    getTrashCommands: () => trashCommands,
    onCloseWindow: props.onCloseWindow,
  });

  let lastRenameRoute = "";
  effect(() => {
    const route = `${activeTabId()}|${currentPath()}`;
    if (lastRenameRoute && route !== lastRenameRoute) {
      queueMicrotask(() => cancelInlineRename());
    }
    lastRenameRoute = route;
  });

  const hasBackdrop = () => surfaceBackdropTranslucent();
  const isAcrylic = () => hasBackdrop() && windowBackdrop() === "popover";
  const windowTabDrop = createWindowTabDrop();
  const filePointer = createFileDragPointer();

  effect(() => {
    if (typeof OsShell.enableInactiveDragThrough !== "function") return;
    OsShell.enableInactiveDragThrough();
    const timer = setTimeout(() => {
      OsShell.enableInactiveDragThrough?.();
    }, 150);
    cleanup(() => clearTimeout(timer));
  });

  // Use onMouseUp rather than onAuxClick for window-level Back/Forward side buttons:
  // pressing thumb side buttons (XButton1/XButton2) frequently nudges the pointer past
  // onAuxClick's press slop, and rapid consecutive presses send WM_XBUTTONDBLCLK on Windows.
  const handleWindowMouseUp = (e: MouseEvent) => {
    fileDragWindow.mouseUp(e);
    windowTabDrop.mouseUp(e);
    const allowed =
      shortcutRecording() === null &&
      activeDialog() === null &&
      conflictPrompt() === null &&
      propertiesEntry() === null &&
      quickLookEntry() === null &&
      !onboardingModalOpen() &&
      !launcherOpen();
    const action = resolveMouseNavigationAction(e, allowed);
    if (!action) return;
    dismissOpenContextMenus();
    const targetPane = dualPaneEnabled() && hoveredPane ? hoveredPane : undefined;
    if (action === "back") {
      goBack(targetPane);
    } else {
      goForward(targetPane);
    }
  };

  return (
    <View
      testID={`explorer-window-${props.windowId}`}
      onTouchStartCapture={(e) => {
        setFocusedWindowId(props.windowId);
        filePointer.track(e);
        fileDragWindow.start(e);
        windowTabDrop.start(e);
        notePrimaryPointerPress();
      }}
      onTouchMoveCapture={(e) => {
        filePointer.track(e);
        fileDragWindow.move(e);
        setTabDragShift(e.modifiers.shift);
      }}
      onTouchEndCapture={(e) => {
        fileDragWindow.end(e);
        windowTabDrop.end(e);
      }}
      onTouchCancelCapture={cancelFileDrag}
      canDrop={fileDragWindow.canDrop}
      onDragEnter={fileDragWindow.enter}
      onDragLeave={fileDragWindow.leave}
      onDrop={fileDragWindow.drop}
      onContextMenu={() => dismissOpenContextMenus()}
      onMouseUp={handleWindowMouseUp}
      onKeyDown={(e) => {
        if (e.key === "Control") setFileDragCopyMode(true);
        if (e.key === "Shift") setTabDragShift(true);
        if (
          e.key !== "Escape" &&
          (e.key === "Alt" || e.key === "Meta" || e.modifiers.alt || e.modifiers.platform)
        ) {
          handoffActiveFileDrag();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === "Control") setFileDragCopyMode(false);
        if (e.key === "Shift") setTabDragShift(false);
      }}
      class={
        !hasBackdrop()
          ? "relative flex-1 bg-background"
          : isAcrylic()
            ? "relative flex-1 bg-background/60"
            : "relative flex-1 bg-transparent"
      }
    >
      <PaneDropSurface zone={null} />
      <PaneDropSurface zone="tabbar" />
      <View
        style={windowTabDrop.style()}
        canDrop={windowTabDrop.canDrop}
        onDragOver={windowTabDrop.over}
        onDragLeave={windowTabDrop.leave}
        onDrop={windowTabDrop.drop}
      />
      <PluginViews slot="window.background" />

      {/* One continuous tint over the wallpaper or DWM material. A separate
          workspace tint creates a seam at the sidebar and below the toolbar. */}
      <If when={chromeTranslucent()}>
        <View
          testID="explorer-surface-tint"
          class="pointer-events-none absolute inset-0 bg-background"
          style={{
            opacity: extensionTint() ?? (isAcrylic() ? 0.65 : 0.7),
          }}
        />
      </If>

      <If when={canNavigateFileList()}>
        <FileListKeymap />
      </If>
      <If when={canToggleQuickLook()}>
        <QuickLookSpaceKey />
      </If>
      {/* Row 1: Custom TitleBar with Sidebar toggle + Horizontal Tabs + circular New Tab */}
      <TopTabTitleBar onCloseLastTab={props.onCloseWindow} />

      {/* Row 2: Back/Forward/Up/Refresh + Full-width Pill Breadcrumb/Search Bar + Pane Toggles */}
      <AddressBar
        onPathInputRef={(r) => (pathInput = r)}
        onSearchInputRef={(r) => (searchInput = r)}
      />

      {/* Main Shell: Sidebar | Content Canvas */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1 min-h-0"
        handleClass={`${isAppPage(currentPath()) ? "my-3 rounded-full bg-border/60" : "bg-border"} group-hover:bg-primary/50 group-active:bg-primary transition-colors`}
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
          <View
            class={
              chromeTranslucent()
                ? "relative flex-1 min-w-0 bg-transparent"
                : "relative flex-1 min-w-0 bg-card"
            }
          >
            <AppErrorBoundary scope="workspace" onGoHome={() => navigate(HOME_VIEW_PATH)}>
              <If
                when={isAppPage(currentPath())}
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
                              canDrop={workspaceTabDrop.canDrop}
                              onDragOver={workspaceTabDrop.over}
                              onDragLeave={workspaceTabDrop.leave}
                              onDrop={workspaceTabDrop.drop}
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
                                  <FileListView
                                    pane="left"
                                    onHoverChange={(hovered) => {
                                      if (hovered) hoveredPane = "left";
                                      else if (hoveredPane === "left") hoveredPane = null;
                                    }}
                                  />
                                </ResizablePanel>

                                <ResizablePanel visible={dualPaneEnabled()} minSize={260}>
                                  <If when={dualPaneEnabled()}>
                                    <FileListView
                                      pane="right"
                                      onHoverChange={(hovered) => {
                                        if (hovered) hoveredPane = "right";
                                        else if (hoveredPane === "right") hoveredPane = null;
                                      }}
                                    />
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

                              <If when={workspaceSplitDropSide()}>
                                {(side) => (
                                  <View
                                    testID="tab-split-drop-preview"
                                    style={{ ...containerShape(), pointerEvents: "none" }}
                                    class={`absolute inset-y-2 z-20 items-center justify-center border-2 border-dashed border-primary bg-primary/10 ${
                                      side() === "left"
                                        ? "left-2 right-1/2 mr-1"
                                        : "left-1/2 right-2 ml-1"
                                    }`}
                                  >
                                    <View style={panelStyle("popover", true)} class="flex-row items-center gap-2 border border-primary/40 bg-popover px-4 py-2.5">
                                      <Icon name="columns-2" size={16} tone="primary" />
                                      <Text variant="control" class="font-semibold text-foreground">
                                        {side() === "left" ? t("app.dropSplitLeft") : t("app.dropSplitRight")}
                                      </Text>
                                    </View>
                                  </View>
                                )}
                              </If>
                            </View>

                            <ShelfPanel />
                            <ServiceUpdateBanner />
                          </View>
                        }
                      >
                        {(root) => (
                          <View class="flex-1 min-h-0">
                            <DiskTreeView tabId={activeTabId()} rootPath={root()} />
                          </View>
                        )}
                      </If>
                    }
                  >
                    <TrashView onCommands={(commands) => { trashCommands = commands; }} />
                  </If>
                }
              >
                <If when={isReleaseNotesView(currentPath())} else={<SettingsView />}>
                  <ReleaseNotesView />
                </If>
              </If>
              <TransferProgressBanner onHeightChange={(height) => transferHeight.set(height)} />
              <If
                when={
                  !isAppPage(currentPath()) &&
                  !isTrashView(currentPath()) &&
                  !diskTreeTargetFromPath(currentPath())
                }
              >
                <StatusBar />
              </If>
            </AppErrorBoundary>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>

      <ExplorerDialogs />
      <BatchRenameDialog />
      <DeleteFailuresDialog />
      <PluginViews slot="window.dialogs" />
      <TransferConflictDialog />
      <PropertiesDialog />
      <AppErrorBoundary scope="quick-look">
        <QuickLookModal />
      </AppErrorBoundary>
      <AppErrorBoundary scope="launcher">
        <QuickLauncherModal />
      </AppErrorBoundary>
      <OnboardingModal />
      <ExtensionDialog windowId={props.windowId} />
      <PluginAccessDialog windowId={props.windowId} />
      <PathPickerDialog />
      <ToastStack transferHeight={transferHeight()} />
      <FileDragPreview pointer={filePointer} />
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
    cleanupWindowDrags(spec.id);
    cleanupWindowShelf(spec.id);
    closeOnboardingModal(spec.id);
  });

  const isSoleWindow = () => openWindowCount() <= 1;

  const handleCloseWindow = () => {
    if (!isSoleWindow()) {
      removeExplorerWindow(spec.id);
      return;
    }
    if (minimizeToTray()) {
      Window.get(spec.id)?.hide();
      return;
    }
    if (activeTaskCount() <= 0) {
      cancelUpdateDownload();
      Window.get(spec.id)?.close();
      return;
    }
    props.onQuitRequested();
  };

  return (
    <Window
      id={spec.id}
      title={explorerWindowTitle(spec.id)}
      titleBar={{ style: "hidden", height: 40 }}
      defaultSize={{ width: 1220, height: 780 }}
      minSize={{ width: 820, height: 520 }}
      defaultPosition={spec.defaultPosition}
      restoreBounds={Boolean(spec.isPrimary)}
      backdrop={nativeWindowBackdrop()}
      smoothWheel={smoothScrolling()}
      closeOnPress={
        !isSoleWindow() ||
        (!minimizeToTray() && activeTaskCount() === 0 && updateStatus() !== "downloading")
      }
      onFocusChange={(e) => {
        if (e.focused) {
          setFocusedWindowId(spec.id);
          OsShell.enableInactiveDragThrough?.();
          refreshKnownFolderShortcuts();
          for (const f of features()) {
            try { f.focus?.(); }
            catch (err) { logWarn("extensions", "Extension focus hook failed", err); }
          }
        } else {
          dismissOpenContextMenus();
          handleFileDragWindowBlur(spec.id);
        }
      }}
      onOpenChange={(e) => {
        if (!e.open && !isSoleWindow()) {
          removeExplorerWindow(spec.id);
        }
      }}
      onClosePress={handleCloseWindow}
    >
      <WindowIdProvider value={spec.id}>
        <TabsStoreProvider value={tabsStore}>
          <WindowActionUiProvider value={actionUi}>
            <AppErrorBoundary scope="window">
              <App windowId={spec.id} onCloseWindow={handleCloseWindow} />
            </AppErrorBoundary>
          </WindowActionUiProvider>
        </TabsStoreProvider>
      </WindowIdProvider>
    </Window>
  );
}

function Root() {
  installGlobalErrorLogging(nshManifest.version);

  // If Windows invoked VeloFiles via Folder\shell\open\command for a virtual Shell namespace
  // (e.g. Control Panel `::{26EE0668-A00A-44D7-9371-BEB064C98683}`), forward directly to native
  // Windows Explorer and exit without mounting any VeloFiles window.
  const coldLaunchArgs = (() => {
    try {
      return OsShell.launchArgs?.() ?? [];
    } catch (err) {
      logWarn("shell", "Could not read cold launch arguments", err);
      return [];
    }
  })();
  const coldVirtualShellTarget = parseVirtualShellNamespaceArg(coldLaunchArgs);
  if (coldVirtualShellTarget) {
    logInfo("app", `Forwarding Windows shell target "${coldVirtualShellTarget}" to Explorer`);
    try {
      OsShell.openInSystemExplorer?.(coldVirtualShellTarget);
    } catch (err) {
      logWarn("app", `Failed to forward "${coldVirtualShellTarget}" to Explorer`, err);
    }
    Application.quit();
    return null;
  }

  // Start listening before icon warmup, onboarding and tray setup. The Shell caller is waiting.
  const coldLaunchTarget = prepareLaunchTarget("cold", coldLaunchArgs, FileSystem.currentDir());
  const silentStartupCandidate =
    desktopAvailable && isAutostartLaunchArgs(coldLaunchArgs) && !coldLaunchTarget;
  if (silentStartupCandidate) {
    enterSilentBackgroundStartup();
  }

  prewarmCommonSystemIcons();
  scheduleStartupUpdateCheck();

  const isPackagedApp = (() => {
    try {
      return isUpdaterPackaged() || Boolean(OsShell.shellIntegrationStatus().available);
    } catch {
      return isUpdaterPackaged();
    }
  })();
  maybeOpenFirstRunOnboarding({
    windowId: "main",
    isPackaged: isPackagedApp,
    skipAutoOpen: silentStartupCandidate || Boolean(coldLaunchTarget),
  });

  const showActiveWindow = () => {
    focusExplorerWindow();
  };

  const requestAppQuit = () => {
    if (activeTaskCount() <= 0) {
      cancelUpdateDownload();
      Application.quit();
      return;
    }
    showActiveWindow();
    void confirmQuitIfBusy().then((allowQuit) => {
      if (allowQuit) {
        cancelUpdateDownload();
        Application.quit();
      } else {
        Application.cancelQuitRequest();
      }
    });
  };

  setupAppRuntime({
    showActiveWindow,
    requestAppQuit,
    updateBadgeIcon: appUpdateIcon,
    initialLaunchTarget: coldLaunchTarget,
    silentStartupCandidate,
  });

  // Keep controlled `launcherOpen` in sync if native `closeOnBlur` / OS closes or hides the
  // floating popup window without emitting `onOpenChange`.
  let sawVisibleLauncherWin = false;
  effect(() => {
    const wantOpen = desktopAvailable && quickSearchEnabled() && floatingLauncher() && launcherOpen();
    if (!wantOpen) {
      sawVisibleLauncherWin = false;
      return;
    }
    const win = Window.get("launcher");
    const visible = Boolean(win?.state()?.visible);
    if (visible) {
      sawVisibleLauncherWin = true;
    } else if (sawVisibleLauncherWin) {
      sawVisibleLauncherWin = false;
      queueMicrotask(() => {
        if (launcherOpen() && !Window.get("launcher")?.state()?.visible) {
          closeLauncher();
        }
      });
    }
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
        focusable
        activate
        movable
        maximizable={false}
        resizable={false}
        taskbar={false}
        transparent
        backdrop="none"
        smoothWheel={smoothScrolling()}
        shadow={false}
        closeOnEscape
        closeOnBlur
        defaultSize={{ width: 712, height: 562 }}
        defaultPosition="center"
        restoreBounds
        ref={(win) => {
          win.on("close", () => {
            if (launcherOpen()) closeLauncher();
          });
        }}
        onOpenChange={(e) => {
          if (!e.open) closeLauncher();
        }}
        onFocusChange={(e) => {
          if (e.focused) {
            notifyLauncherWindowFocused();
          } else {
            notifyLauncherWindowBlurred();
          }
        }}
      >
        <QuickLauncherPanel standalone />
      </Window>
    </>
  );
}

applyCurrentAppearance();
mount(() => <Root />);
void startExtensions().catch((err) => console.warn("Extension startup failed", err));
