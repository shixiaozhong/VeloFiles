import type { InputRef } from "nsh";
import { cleanup, keymap, mount, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Application, Window } from "nsh/desktop";
import { FileSystem } from "explorer-fs";
import { AddressBar } from "./src/components/AddressBar";
import { CommandBar } from "./src/components/CommandBar";
import { DetailsPane } from "./src/components/DetailsPane";
import { ExplorerDialogs } from "./src/components/ExplorerDialogs";
import { FileListView } from "./src/components/FileListView";
import { PropertiesDialog } from "./src/components/PropertiesDialog";
import { QuickLauncherModal } from "./src/components/QuickLauncherModal";
import { QuickLookModal } from "./src/components/QuickLookModal";
import { SettingsView } from "./src/components/SettingsView";
import { Sidebar } from "./src/components/Sidebar";
import { StatusBar } from "./src/components/StatusBar";
import { TopTabTitleBar } from "./src/components/TopTabTitleBar";
import {
  activeDialog,
  activeTabId,
  activeTaskCount,
  cleanupActionResources,
  cleanupQuickSearchTimers,
  clearSelection,
  closeDialog,
  closeLauncher,
  closeProperties,
  closeQuickLook,
  closeTab,
  confirmDelete,
  confirmQuitIfBusy,
  copySelected,
  currentPath,
  cutSelected,
  detailsOpen,
  detailsWidth,
  dualPaneEnabled,
  editingPath,
  goBack,
  goForward,
  goUp,
  isSettingsView,
  isVirtualView,
  launcherOpen,
  navigateAndSelect,
  openEntry,
  openNewFolderDialog,
  openNewTab,
  openProperties,
  openRenameDialog,
  openSettings,
  pasteHere,
  primarySelectedEntry,
  propertiesEntry,
  quickLookEntry,
  quickSearchEnabled,
  refresh,
  refreshSystemClipboard,
  searchQuery,
  selectAll,
  setDetailsWidth,
  setEditingPath,
  setSearchQuery,
  setSidebarWidth,
  settingsOpen,
  sidebarOpen,
  sidebarWidth,
  stepQuickLook,
  stopQuickAccessWatcher,
  toggleDualPane,
  toggleLauncher,
  toggleQuickLook,
  windowBackdrop,
} from "./src/store";

function resolveLaunchTarget(rawArg: string, cwd: string): string {
  const trimmed = rawArg.trim().replace(/^"(.*)"$/, "$1");
  if (!trimmed) return "";
  if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(trimmed)) return trimmed;
  if (!cwd) return trimmed;
  return `${cwd.replace(/[\\/]+$/, "")}\\${trimmed}`;
}

function App() {
  let pathInput: InputRef | undefined;
  let searchInput: InputRef | undefined;

  const stopReopen = Application.on("reopen", () => {
    Window.get("main")?.focus();
  });

  const stopSecondInstance = Application.on("secondInstance", ({ args, cwd }) => {
    Window.get("main")?.focus();
    const rawTarget = args.find((arg) => arg.trim().length > 0 && !arg.startsWith("-"));
    if (!rawTarget) return;
    const candidate = resolveLaunchTarget(rawTarget, cwd);
    if (!candidate) return;
    void FileSystem.inspectProperties(candidate)
      .then((info) => {
        if (info.isDir) {
          openNewTab(info.path);
        } else if (info.parentPath) {
          openNewTab(info.parentPath);
          navigateAndSelect(info.parentPath, info.path);
        }
      })
      .catch(() => {});
  });

  const stopQuitRequest = Application.on("quitRequest", () => {
    if (activeTaskCount() <= 0) {
      Application.quit();
      return;
    }
    void confirmQuitIfBusy().then((allowQuit) => {
      if (allowQuit) {
        Application.quit();
      } else {
        Application.cancelQuitRequest();
      }
    });
  });

  Application.setQuitRequestOptions({ system: true });

  const stopQuit = Application.on("quit", () => {
    cleanupQuickSearchTimers();
    stopQuickAccessWatcher();
    cleanupActionResources();
  });

  cleanup(() => {
    stopReopen();
    stopSecondInstance();
    stopQuitRequest();
    stopQuit();
  });

  keymap.bind({
    "alt+left": () => goBack(),
    "alt+right": () => goForward(),
    "alt+up": () => goUp(),
    f5: () => refresh(),
    "mod+r": () => refresh(),
    "mod+t": () => openNewTab(),
    "mod+w": () => closeTab(activeTabId()),
    "mod+l": () => {
      setEditingPath(true);
      setTimeout(() => pathInput?.focus(), 0);
    },
    "mod+f": () => searchInput?.focus(),
    "mod+k": () => {
      if (quickSearchEnabled()) toggleLauncher();
    },
    "alt+space": () => {
      if (quickSearchEnabled()) toggleLauncher();
    },
    "mod+shift+n": () => openNewFolderDialog(),
    "mod+,": () => openSettings(),
    "alt+shift+p": () => toggleDualPane(),
  });

  keymap.bind(
    {
      f2: () => openRenameDialog(),
      "mod+c": () => copySelected(),
      "mod+x": () => cutSelected(),
      "mod+v": () => void pasteHere(),
      "mod+a": () => selectAll(),
      delete: () => void confirmDelete(undefined, false),
      "shift+delete": () => void confirmDelete(undefined, true),
      left: () => {
        if (quickLookEntry()) stepQuickLook(-1);
      },
      right: () => {
        if (quickLookEntry()) stepQuickLook(1);
      },
      enter: () => {
        if (
          activeDialog() ||
          settingsOpen() ||
          quickLookEntry() ||
          propertiesEntry() ||
          launcherOpen()
        ) {
          return;
        }
        const entry = primarySelectedEntry();
        if (entry) openEntry(entry);
      },
      "alt+enter": () => {
        if (activeDialog() || settingsOpen() || quickLookEntry() || launcherOpen()) return;
        openProperties();
      },
      escape: () => {
        if (launcherOpen()) {
          closeLauncher();
        } else if (quickLookEntry()) {
          closeQuickLook();
        } else if (propertiesEntry()) {
          closeProperties();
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

  // Space must take precedence over focused file-row Button activation so pressing Space
  // toggles Quick Look instead of triggering row onPress / double-click openExternal.
  keymap.bind(
    "space",
    () => {
      if (activeDialog() || settingsOpen() || launcherOpen()) return;
      if (quickLookEntry() || primarySelectedEntry()) {
        toggleQuickLook();
      }
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );

  const hasBackdrop = () => windowBackdrop() !== "none";

  return (
    <View class={hasBackdrop() ? "flex-1 bg-background/65" : "flex-1 bg-background"}>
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
        handleAccessibilityLabel="Resize sidebar"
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
            <If
              when={isSettingsView(currentPath())}
              else={
                <View class="flex-1 min-h-0">
                  <If when={!isVirtualView(currentPath())}>
                    <CommandBar />
                  </If>

                  <ResizablePanelGroup
                    axis="horizontal"
                    class="flex-1 min-h-0"
                    handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary transition-colors"
                    handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50 transition"
                    handleAccessibilityLabel="Resize pane"
                  >
                    <ResizablePanel minSize={260}>
                      <FileListView pane="left" />
                    </ResizablePanel>

                    <ResizablePanel visible={dualPaneEnabled()} minSize={260}>
                      <FileListView pane="right" />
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

                  <StatusBar />
                </View>
              }
            >
              <SettingsView />
            </If>
          </View>
        </ResizablePanel>
      </ResizablePanelGroup>

      <ExplorerDialogs />
      <PropertiesDialog />
      <QuickLookModal />
      <QuickLauncherModal />
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="VeloFiles"
    titleBar={{ style: "hidden", height: 40 }}
    defaultSize={{ width: 1220, height: 780 }}
    minSize={{ width: 820, height: 520 }}
    restoreBounds
    backdrop={windowBackdrop()}
    closeOnPress={activeTaskCount() === 0}
    onClosePress={() => {
      if (activeTaskCount() <= 0) {
        Window.get("main")?.close();
        return;
      }
      void confirmQuitIfBusy().then((allowQuit) => {
        if (allowQuit) Application.quit();
      });
    }}
    onFocusChange={({ focused }) => {
      if (focused) void refreshSystemClipboard();
    }}
  >
    <App />
  </Window>
));
