// Window-scoped keyboard shortcut bindings for the Explorer shell and file list.
import type { InputRef, KeyBindingOptions } from "nsh";
import { cleanup, effect, keymap } from "nsh";
import { is3mfPath } from "../archivePath";
import { fileDragWindow } from "../components/fileDrag";
import { abortTabGesture } from "../components/tabDrag";
import { cancelPendingRename } from "../components/file-list/fileListInteractions";
import {
  activeDialog,
  activeFileDrag,
  activePane,
  activePaneDrag,
  activeTabDrag,
  activeTabId,
  cancelConflictPrompt,
  cancelInlineRename,
  cancelPaneDrag,
  clearSelection,
  clearTypeAhead,
  closeDialog,
  closeLauncher,
  closeProperties,
  closeQuickLook,
  cancelDeleteTidyRule,
  closeTidyRuleDialog,
  closeTidyDryRunDialog,
  closeSmartRulesTransferDialog,
  pendingDeleteTidyRule,
  tidyRuleDialog,
  tidyDryRunDialog,
  smartRulesTransferDialog,
  closeSmartCollectionDialog,
  cancelDeleteSmartCollection,
  pendingDeleteSmartCollection,
  closeTab,
  completeOnboarding,
  confirmDelete,
  conflictPrompt,
  copyPathsToClipboard,
  copySelected,
  currentPath,
  cutSelected,
  dualPaneEnabled,
  editingPath,
  globalHotkeyCombo,
  goBack,
  goForward,
  goUp,
  gridColumnCount,
  groupBy,
  inlineRename,
  isBrowsableArchivePath,
  isKeystrokeBound,
  isShortcutCustomized,
  isVirtualView,
  keyboardZone,
  launcherOpen,
  paneTextFocus,
  listRowCount,
  moveSelection,
  onboardingModalOpen,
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
  shortcutKey,
  shortcutRecording,
  smartCollectionDialog,
  stepQuickLook,
  switchActivePane,
  tabs,
  toggleDualPane,
  toggleLauncher,
  toggleQuickLook,
  toggleShelf,
  typeAheadBackspace,
  typeAheadChar,
  typeAheadState,
  undoLastAction,
  viewMode,
  type ShortcutActionId,
} from "../store";

const TYPE_AHEAD_KEYSTROKES: readonly [string, string][] = [
  ..."abcdefghijklmnopqrstuvwxyz".split("").map((ch): [string, string] => [ch, ch]),
  ..."abcdefghijklmnopqrstuvwxyz"
    .split("")
    .map((ch): [string, string] => [`shift+${ch}`, ch.toUpperCase()]),
  ..."0123456789".split("").map((ch): [string, string] => [ch, ch]),
  ["minus", "-"],
  ["shift+minus", "_"],
  ["plus", "="],
  ["shift+plus", "+"],
  [".", "."],
  [",", ","],
  [";", ";"],
  ["'", "'"],
  ["[", "["],
  ["]", "]"],
  ["`", "`"],
  ["shift+`", "~"],
  ["shift+1", "!"],
  ["shift+2", "@"],
  ["shift+3", "#"],
  ["shift+4", "$"],
  ["shift+5", "%"],
  ["shift+6", "^"],
  ["shift+7", "&"],
  ["shift+9", "("],
  ["shift+0", ")"],
];

// A focused onTextInput view counts as editing in NSH. Restore file commands
// only for that exact focus, leaving text fields and IME candidates alone.
function fileKeyWhen() {
  return paneTextFocus() ? "always" : "notEditing";
}

function bindFileKeys(bindings: Record<string, () => void>, options: KeyBindingOptions = {}) {
  effect(() => {
    if (paneTextFocus()?.composing) return;
    const keys = { ...bindings };
    for (const stroke of Object.keys(keys)) {
      if (stroke === "space" || (stroke === "backspace" && typeAheadState())) continue;
      if (isKeystrokeBound(stroke)) delete keys[stroke];
    }
    return keymap.bind(keys, { when: fileKeyWhen(), overFocused: true, ...options });
  });
}

/** Active while an incremental type-ahead prefix is in progress so Space extends multi-word filenames instead of opening Quick Look. */
function TypeAheadSpaceKey() {
  bindFileKeys(
    {
      space: () => {
        cancelPendingRename();
        typeAheadChar(" ");
      },
    },
    { forFocus: true },
  );
  return null;
}

/** Active only when at least one file/folder is selected in the file list so Enter opens it instead of re-clicking a focused row. */
function SelectedEntryOpenKey() {
  bindFileKeys(
    {
      enter: () => {
        clearTypeAhead();
        const entry = primarySelectedEntry();
        if (entry) openEntry(entry);
      },
    },
    { forFocus: true },
  );
  return null;
}

/** Active only while browsing a real folder; auto-unbinds when dialogs, Settings, Home, or Quick Look open. */
export function FileListKeymap() {
  cleanup(clearTypeAhead);

  const isGridMode = () => viewMode() === "grid";
  const isListMode = () => viewMode() === "list";
  const isGroupedListMode = () =>
    isListMode() && groupBy() !== "none" && !paneIsGlobalSearch(activePane());
  const isFlatListMode = () => isListMode() && !isGroupedListMode();
  const isColumnsMode = () => viewMode() === "columns" && !dualPaneEnabled();
  const verticalStep = () =>
    isGridMode() || isGroupedListMode() ? gridColumnCount() : 1;

  effect(() => {
    if (shortcutRecording() !== null) return;
    const unbinds: (() => void)[] = [];
    for (const [stroke, ch] of TYPE_AHEAD_KEYSTROKES) {
      if (isKeystrokeBound(stroke)) continue;
      try {
        unbinds.push(
          keymap.bind(
            stroke,
            () => {
              cancelPendingRename();
              typeAheadChar(ch);
            },
            { when: "notEditing", overFocused: true },
          ),
        );
      } catch {
        // Ignore platform-reserved keystrokes safely.
      }
    }
    cleanup(() => {
      for (const unbind of unbinds) unbind();
    });
  });

  bindFileKeys(
    {
      up: () => {
        clearTypeAhead();
        moveSelection(-verticalStep(), false);
      },
      down: () => {
        clearTypeAhead();
        moveSelection(verticalStep(), false);
      },
      "shift+up": () => {
        clearTypeAhead();
        moveSelection(-verticalStep(), true);
      },
      "shift+down": () => {
        clearTypeAhead();
        moveSelection(verticalStep(), true);
      },
    },
    { repeat: true },
  );

  bindFileKeys(
    {
      left: () => {
        clearTypeAhead();
        if (isGridMode() || isGroupedListMode()) {
          moveSelection(-1, false);
        } else if (isFlatListMode()) {
          moveSelection(-listRowCount(), false);
        } else if (isColumnsMode()) {
          goUp();
        }
      },
      right: () => {
        clearTypeAhead();
        if (isGridMode() || isGroupedListMode()) {
          moveSelection(1, false);
        } else if (isFlatListMode()) {
          moveSelection(listRowCount(), false);
        } else if (isColumnsMode()) {
          const entry = primarySelectedEntry();
          if (entry?.isDir) openEntry(entry);
        }
      },
      "shift+left": () => {
        clearTypeAhead();
        if (isGridMode() || isGroupedListMode()) {
          moveSelection(-1, true);
        } else if (isFlatListMode()) {
          moveSelection(-listRowCount(), true);
        }
      },
      "shift+right": () => {
        clearTypeAhead();
        if (isGridMode() || isGroupedListMode()) {
          moveSelection(1, true);
        } else if (isFlatListMode()) {
          moveSelection(listRowCount(), true);
        }
      },
      home: () => {
        clearTypeAhead();
        selectEdge("first", false);
      },
      end: () => {
        clearTypeAhead();
        selectEdge("last", false);
      },
      "shift+home": () => {
        clearTypeAhead();
        selectEdge("first", true);
      },
      "shift+end": () => {
        clearTypeAhead();
        selectEdge("last", true);
      },
      backspace: () => {
        if (!typeAheadBackspace()) {
          clearTypeAhead();
          goUp();
        }
      },
      tab: () => {
        clearTypeAhead();
        if (dualPaneEnabled()) switchActivePane();
      },
    },
  );

  return (
    <>
      <If when={typeAheadState() !== null}>
        <TypeAheadSpaceKey />
      </If>
      <If when={primarySelectedEntry() !== null}>
        <SelectedEntryOpenKey />
      </If>
    </>
  );
}

/** Active only while Quick Look can toggle (open or an entry is selected). */
export function QuickLookSpaceKey() {
  effect(() => {
    if (shortcutRecording() !== null) return;
    if (paneTextFocus()?.composing) return;
    const stroke = shortcutKey("quickLook");
    if (!stroke) return;
    try {
      const unbind = keymap.bind(stroke, () => toggleQuickLook(), {
        when: fileKeyWhen(),
        forFocus: true,
        overFocused: true,
      });
      cleanup(unbind);
    } catch {
      // Ignore invalid/reserved keystrokes safely.
    }
  });
  return null;
}

export function canNavigateFileList(): boolean {
  return (
    shortcutRecording() === null &&
    !activeDialog() &&
    !pendingDeleteTidyRule() &&
    !tidyRuleDialog() &&
    !tidyDryRunDialog() &&
    !smartRulesTransferDialog() &&
    !smartCollectionDialog() &&
    !pendingDeleteSmartCollection() &&
    !inlineRename() &&
    !conflictPrompt() &&
    !editingPath() &&
    !settingsOpen() &&
    !quickLookEntry() &&
    !propertiesEntry() &&
    !onboardingModalOpen() &&
    !launcherOpen() &&
    (!isVirtualView(currentPath()) || paneIsGlobalSearch(activePane())) &&
    keyboardZone() === "files"
  );
}

export function canToggleQuickLook(): boolean {
  if (
    shortcutRecording() !== null ||
    activeDialog() ||
    pendingDeleteTidyRule() ||
    tidyRuleDialog() ||
    tidyDryRunDialog() ||
    smartRulesTransferDialog() ||
    smartCollectionDialog() ||
    pendingDeleteSmartCollection() ||
    inlineRename() ||
    conflictPrompt() ||
    settingsOpen() ||
    onboardingModalOpen() ||
    launcherOpen()
  ) {
    return false;
  }
  const stroke = shortcutKey("quickLook");
  if (!stroke) return false;
  if (quickLookEntry() !== null) return true;
  if (stroke === "space" && (!previewSpaceQuickLook() || typeAheadState() !== null)) return false;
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
  // Windows dispatches Escape with the copy/split modifier as a separate
  // shortcut. NSH already cancels the unmodified gesture.
  effect(() => {
    if (activeFileDrag()) return keymap.bind("ctrl+escape", fileDragWindow.cancel, { when: "always" });
    if (activeTabDrag()) return keymap.bind("shift+escape", abortTabGesture, { when: "always" });
  });

  effect(() => {
    // Suspend all Explorer shortcuts while the user is recording a new keybinding in Settings.
    if (shortcutRecording() !== null) return;

    const unbinds: (() => void)[] = [];
    if (paneTextFocus()?.composing) return;
    const when = fileKeyWhen();
    const bindOne = (
      stroke: string | null | undefined,
      handler: () => void,
      opts?: KeyBindingOptions,
    ) => {
      if (!stroke) return;
      try {
        unbinds.push(
          keymap.bind(
            stroke,
            () => {
              cancelPendingRename();
              handler();
            },
            when === "always" ? { ...opts, when } : opts,
          ),
        );
      } catch {
        // Ignore platform-reserved or malformed bindings so other shortcuts remain active.
      }
    };
    const bindAction = (
      id: ShortcutActionId,
      handler: () => void,
      opts?: KeyBindingOptions,
    ) => {
      bindOne(shortcutKey(id), handler, opts);
    };

    // Core navigation, tab, and workspace shortcuts
    bindAction("goBack", () => goBack());
    bindAction("goForward", () => goForward());
    bindAction("goUp", () => goUp());
    bindAction("refresh", () => refresh());
    if (!isShortcutCustomized("refresh") && !isKeystrokeBound("mod+r")) {
      bindOne("mod+r", () => refresh());
    }
    bindAction("newWindow", () => openExplorerWindow());
    bindAction("newTab", () => openNewTab());
    bindAction("reopenTab", () => reopenClosedTab());
    bindAction("closeTab", () => {
      const list = tabs();
      const curId = activeTabId();
      const curTab = list.find((item) => item.id === curId);
      if (curTab?.pinned) return;
      if (list.length > 1) {
        closeTab(curId);
      } else {
        options.onCloseWindow();
      }
    });
    bindAction("fullDiskSearch", () => {
      if (quickSearchEnabled()) {
        setSearchScope("global");
        const searchInput = options.getSearchInput();
        searchInput?.focus();
        searchInput?.setSelection(0, 99999);
      }
    });
    const launcherCombo = globalHotkeyCombo();
    if (!isKeystrokeBound(launcherCombo)) {
      bindOne(launcherCombo, () => {
        if (quickSearchEnabled()) toggleLauncher();
      });
    }
    bindAction("newFolder", () => openNewFolderDialog());
    bindAction("openSettings", () => openSettings());
    bindAction("openTerminal", () => openInTerminal());
    bindAction("dualPane", () => toggleDualPane());
    bindAction("fileShelf", () => toggleShelf());

    // Always-active focus shortcuts (work even inside text inputs)
    bindAction(
      "editAddress",
      () => {
        if (editingPath()) {
          const pathInput = options.getPathInput();
          pathInput?.focus();
          pathInput?.setSelection(0, 99999);
        } else {
          setEditingPath(true);
        }
      },
      { when: "always" },
    );
    bindAction("focusFilter", () => options.getSearchInput()?.focus(), { when: "always" });

    // File operations (disabled while typing inside text inputs)
    bindAction("rename", () => openRenameDialog(), { when: "notEditing" });
    bindAction("copy", () => copySelected(), { when: "notEditing" });
    bindAction("copyPath", () => void copyPathsToClipboard(), { when: "notEditing" });
    bindAction("cut", () => cutSelected(), { when: "notEditing" });
    bindAction("paste", () => void pasteHere(), { when: "notEditing" });
    bindAction("undo", () => undoLastAction(), { when: "notEditing" });
    bindAction("redo", () => redoLastAction(), { when: "notEditing" });
    if (!isShortcutCustomized("redo") && !isKeystrokeBound("mod+shift+z")) {
      bindOne("mod+shift+z", () => redoLastAction(), { when: "notEditing" });
    }
    bindAction("selectAll", () => selectAll(), { when: "notEditing" });
    bindAction("deleteToTrash", () => void confirmDelete(undefined, false), { when: "notEditing" });
    if (!isShortcutCustomized("deleteToTrash") && !isKeystrokeBound("mod+d")) {
      bindOne("mod+d", () => void confirmDelete(undefined, false), { when: "notEditing" });
    }
    bindAction("permanentDelete", () => void confirmDelete(undefined, true), {
      when: "notEditing",
    });
    bindAction(
      "properties",
      () => {
        if (
          activeDialog() ||
          pendingDeleteTidyRule() ||
          tidyRuleDialog() ||
          tidyDryRunDialog() ||
          smartRulesTransferDialog() ||
          smartCollectionDialog() ||
          pendingDeleteSmartCollection() ||
          conflictPrompt() ||
          settingsOpen() ||
          quickLookEntry() ||
          onboardingModalOpen() ||
          launcherOpen()
        ) {
          return;
        }
        openProperties();
      },
      { when: "notEditing" },
    );

    // Fixed built-in Quick Look stepping and Escape dismissal
    if (quickLookEntry()) {
      bindOne("left", () => stepQuickLook(-1), { when: "notEditing" });
      bindOne("right", () => stepQuickLook(1), { when: "notEditing" });
    }
    bindOne(
      "escape",
      () => {
        if (launcherOpen()) {
          closeLauncher();
        } else if (onboardingModalOpen()) {
          completeOnboarding();
        } else if (inlineRename()) {
          cancelInlineRename();
        } else if (activeFileDrag()) {
          fileDragWindow.cancel();
        } else if (activeTabDrag()) {
          abortTabGesture();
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
        } else if (pendingDeleteTidyRule()) {
          cancelDeleteTidyRule();
        } else if (tidyRuleDialog()) {
          closeTidyRuleDialog();
        } else if (tidyDryRunDialog()) {
          closeTidyDryRunDialog();
        } else if (smartRulesTransferDialog()) {
          closeSmartRulesTransferDialog();
        } else if (pendingDeleteSmartCollection()) {
          cancelDeleteSmartCollection();
        } else if (smartCollectionDialog()) {
          closeSmartCollectionDialog();
        } else if (editingPath()) {
          setEditingPath(false);
        } else if (searchQuery()) {
          setSearchQuery("");
        } else if (typeAheadState()) {
          clearTypeAhead();
        } else {
          clearSelection();
        }
      },
      { when: "notEditing" },
    );

    cleanup(() => {
      for (const unbind of unbinds) {
        unbind();
      }
    });
  });
}
