import type { InputRef } from "nsh";
import { keymap, mount, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window } from "nsh/desktop";
import { DetailsPane } from "./src/components/DetailsPane";
import { ExplorerDialogs } from "./src/components/ExplorerDialogs";
import { FileListView } from "./src/components/FileListView";
import { NavBar } from "./src/components/NavBar";
import { Sidebar } from "./src/components/Sidebar";
import { StatusBar } from "./src/components/StatusBar";
import { TabTitleBar } from "./src/components/TabTitleBar";
import {
  activeDialog,
  activeTabId,
  clearSelection,
  closeTab,
  confirmDelete,
  copySelected,
  cutSelected,
  detailsOpen,
  detailsWidth,
  dualPaneEnabled,
  editingPath,
  goBack,
  goForward,
  goUp,
  openEntry,
  openNewFolderDialog,
  openNewTab,
  openRenameDialog,
  pasteHere,
  primarySelectedEntry,
  refresh,
  searchQuery,
  selectAll,
  setDetailsWidth,
  setEditingPath,
  setSearchQuery,
  setSidebarWidth,
  sidebarWidth,
  toggleDualPane,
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
    "mod+shift+n": () => openNewFolderDialog(),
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
      enter: () => {
        if (activeDialog()) return;
        const entry = primarySelectedEntry();
        if (entry) openEntry(entry);
      },
      escape: () => {
        if (editingPath()) {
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

  return (
    <View class="flex-1 bg-background">
      <TabTitleBar />
      <NavBar
        onPathInputRef={(r) => (pathInput = r)}
        onSearchInputRef={(r) => (searchInput = r)}
      />

      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1 min-h-0"
        handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary transition-colors"
        handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50 transition"
        handleAccessibilityLabel="Resize pane"
      >
        <ResizablePanel
          fixed
          size={sidebarWidth()}
          minSize={180}
          maxSize={340}
          onResize={({ size }) => setSidebarWidth(size)}
        >
          <Sidebar />
        </ResizablePanel>

        <ResizablePanel minSize={280}>
          <FileListView pane="left" />
        </ResizablePanel>

        <ResizablePanel visible={dualPaneEnabled()} minSize={280}>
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
          <DetailsPane />
        </ResizablePanel>
      </ResizablePanelGroup>

      <StatusBar />
      <ExplorerDialogs />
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
