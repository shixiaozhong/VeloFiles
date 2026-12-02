import type { InputRef } from "nsh";
import { keymap, mount, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window } from "nsh/desktop";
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
  clearSelection,
  closeDialog,
  closeLauncher,
  closeProperties,
  closeQuickLook,
  closeTab,
  confirmDelete,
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
  toggleDualPane,
  toggleLauncher,
  toggleQuickLook,
} from "./src/store";

function App() {
  let pathInput: InputRef | undefined;
  let searchInput: InputRef | undefined;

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
      "mod+v": () => pasteHere(),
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

  return (
    <View class="flex-1 bg-background">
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
          <View class="flex-1 min-w-0 bg-card">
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
    title="NSH File Explorer"
    titleBar={{ style: "hidden", height: 40 }}
    minSize={{ width: 820, height: 520 }}
  >
    <App />
  </Window>
));
