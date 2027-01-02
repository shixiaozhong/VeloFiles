// Compose independent per-window stores. Keep internal signals private to this window.
import { createTabState, type CreateTabsStoreOptions } from "./tabs/state";
import { createPaneSorting } from "./tabs/sorting";
import { createTabSession } from "./tabs/session";
import { createPaneSearch } from "./tabs/search";
import { createPaneListings } from "./tabs/listing";
import { createPaneViewport } from "./tabs/viewport";
import { createNavigation } from "./tabs/navigation";
import { createDualPaneActions } from "./tabs/dualPane";
import { createTabActions } from "./tabs/management";
import { createSelection } from "./tabs/selection";
import { createTypeAhead } from "./tabs/typeAhead";

export type { CreateTabsStoreOptions };

export function createTabsStore(options: CreateTabsStoreOptions) {
  const state = createTabState(options);
  const sorting = createPaneSorting(state);
  const session = createTabSession(options, state);
  const search = createPaneSearch(state);
  const listing = createPaneListings(state, search);
  const viewport = createPaneViewport(state, sorting);
  const navigation = createNavigation(state, session);
  const dualPane = createDualPaneActions(state, session, navigation);
  const tabs = createTabActions(state, session, navigation);
  const selection = createSelection(state, listing);
  const typeAhead = createTypeAhead(state, listing, selection);

  function dispose() {
    typeAhead.dispose();
    session.dispose();
    search.dispose();
    state.clearOwnDiskTreeSessions();
  }

  return {
    windowId: state.windowId,
    isPrimary: state.isPrimary,
    getDiskTreeSession: state.getDiskTreeSession,
    setDiskTreeSession: state.setDiskTreeSession,
    updateDiskTreeSession: state.updateDiskTreeSession,
    releaseDiskTreeSession: state.releaseDiskTreeSession,
    clearOwnDiskTreeSessions: state.clearOwnDiskTreeSessions,
    canReopenClosedTab: state.canReopenClosedTab,
    closedTabCount: state.closedTabCount,
    tabs: state.tabs,
    activeTabId: state.activeTabId,
    activeTab: state.activeTab,
    dualPaneEnabled: state.dualPaneEnabled,
    activePane: state.activePane,
    paneState: state.paneState,
    currentPaneState: state.currentPaneState,
    currentPath: state.currentPath,
    searchQuery: state.searchQuery,
    paneSearchScope: state.paneSearchScope,
    searchScope: state.searchScope,
    paneIsGlobalSearch: state.paneIsGlobalSearch,
    paneFlatView: state.paneFlatView,
    flatView: state.flatView,
    setFlatView: state.setFlatView,
    selectedPaths: state.selectedPaths,
    paneCanGoBack: state.paneCanGoBack,
    paneCanGoForward: state.paneCanGoForward,
    paneCanGoUp: state.paneCanGoUp,
    canGoBack: state.canGoBack,
    canGoForward: state.canGoForward,
    canGoUp: state.canGoUp,
    settingsOpen: state.settingsOpen,
    recentPaths: state.recentPaths,
    editingPath: state.editingPath,
    panePathSegments: state.panePathSegments,
    pathSegments: state.pathSegments,
    selectionScrollSeq: state.selectionScrollSeq,
    focusPaneSeq: state.focusPaneSeq,
    keyboardZone: state.keyboardZone,
    paneTextFocus: state.paneTextFocus,
    setKeyboardZone: state.setKeyboardZone,
    requestPaneFocus: state.requestPaneFocus,
    updateActiveTab: state.updateActiveTab,
    updatePane: state.updatePane,
    bumpRefreshTick: state.bumpRefreshTick,
    setEditingPath: state.setEditingPath,
    ...sorting,
    sessionReady: session.sessionReady,
    stopTabSessionTimer: session.stopTabSessionTimer,
    flushTabSession: session.flushTabSession,
    paneGlobalSearchMeta: search.paneGlobalSearchMeta,
    bumpGlobalSearchTick: search.bumpGlobalSearchTick,
    setSearchQuery: search.setSearchQuery,
    setSearchScope: search.setSearchScope,
    toggleSearchScope: search.toggleSearchScope,
    clearSearch: search.clearSearch,
    ...listing,
    ...viewport,
    ...navigation,
    ...dualPane,
    ...tabs,
    ...selection,
    typeAheadState: typeAhead.typeAheadState,
    typeAheadChar: typeAhead.typeAheadChar,
    typeAheadBackspace: typeAhead.typeAheadBackspace,
    clearTypeAhead: typeAhead.clearTypeAhead,
    dispose,
  };
}

export type TabsStore = ReturnType<typeof createTabsStore>;
