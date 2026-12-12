// Window-scoped keyboard shortcut bindings for the Explorer shell and file list.
import type { InputRef } from "nsh";
import { keymap } from "nsh";
import { is3mfPath } from "../archivePath";
import {
  activeDialog,
  activeFileDrag,
  activePane,
  activePaneDrag,
  activeTabDrag,
  activeTabId,
  cancelConflictPrompt,
  cancelFileDrag,
  cancelInlineRename,
  cancelPaneDrag,
  cancelTabDrag,
  clearSelection,
  closeDialog,
  closeLauncher,
  closeProperties,
  closeQuickLook,
  closeTab,
  confirmDelete,
  conflictPrompt,
  copyPathsToClipboard,
  copySelected,
  currentPath,
  cutSelected,
  dualPaneEnabled,
  editingPath,
  goBack,
  goForward,
  goUp,
  gridColumnCount,
  inlineRename,
  isBrowsableArchivePath,
  isVirtualView,
  keyboardZone,
  launcherOpen,
  moveSelection,
  openEntry,
  openExplorerWindow,
  openInTerminal,
  openNewFolderDialog,
  openNewTab,
  openProperties,
  openRenameDialog,
  openSettings,
  openWindowCount,
  paneIsGlobalSearch,
  pasteHere,
  previewSpaceQuickLook,
  primarySelectedEntry,
  propertiesEntry,
  quickLookEntry,
  quickSearchEnabled,
  redoLastAction,
  refresh,
  removeExplorerWindow,
  reopenClosedTab,
  searchQuery,
  selectAll,
  selectEdge,
  setEditingPath,
  setSearchQuery,
  setSearchScope,
  settingsOpen,
  stepQuickLook,
  switchActivePane,
  tabs,
  toggleDualPane,
  toggleLauncher,
  toggleQuickLook,
  toggleShelf,
  undoLastAction,
  viewMode,
} from "../store";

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

/** Active only while browsing a real folder; auto-unbinds when dialogs, Settings, Home, or Quick Look open. */
export function FileListKeymap() {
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

/** Active only while Quick Look can toggle (open or an entry is selected). */
export function QuickLookSpaceKey() {
  keymap.bind(
    "space",
    () => toggleQuickLook(),
    { when: "notEditing", forFocus: true, overFocused: true },
  );
  return null;
}

export function canNavigateFileList(): boolean {
  return (
    !activeDialog() &&
    !inlineRename() &&
    !conflictPrompt() &&
    !editingPath() &&
    !settingsOpen() &&
    !quickLookEntry() &&
    !propertiesEntry() &&
    !launcherOpen() &&
    (!isVirtualView(currentPath()) || paneIsGlobalSearch(activePane())) &&
    keyboardZone() === "files"
  );
}

export function canToggleQuickLook(): boolean {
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
  if (!previewSpaceQuickLook()) return false;
  const selected = primarySelectedEntry();
  return (
    selected !== null &&
    (selected.isDir || is3mfPath(selected.path) || !isBrowsableArchivePath(selected.path))
  );
}

export function bindExplorerWindowKeymaps(options: {
  windowId: string;
  getPathInput: () => InputRef | undefined;
  getSearchInput: () => InputRef | undefined;
  onCloseWindow: () => void;
}) {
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
      const list = tabs();
      const curId = activeTabId();
      const curTab = list.find((item) => item.id === curId);
      if (curTab?.pinned) return;
      if (list.length > 1) {
        closeTab(curId);
      } else {
        options.onCloseWindow();
      }
    },
    "mod+k": () => {
      if (quickSearchEnabled()) {
        setSearchScope("global");
        const searchInput = options.getSearchInput();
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
          const pathInput = options.getPathInput();
          pathInput?.focus();
          pathInput?.setSelection(0, 99999);
        } else {
          setEditingPath(true);
        }
      },
      "mod+f": () => options.getSearchInput()?.focus(),
    },
    { when: "always" },
  );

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
}
