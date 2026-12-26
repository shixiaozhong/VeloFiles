import { computed, resource } from "nsh";
import type { FileEntry } from "explorer-fs";
import { archivePasswordsVersion } from "../archivePasswords";
import { isSmartView, smartCollectionForPath, smartCollectionsVersion, smartCollectionUsesTags } from "../smartCollections";
import { showHidden } from "../prefs";
import { isTagView, tagsVersion } from "../tags";
import {
  isArchiveView,
  isLinuxView,
  isVirtualView,
  loadPaneListing,
  orderPaneEntries,
  wslVersion,
  type PaneId,
} from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createPaneSearch } from "./search";

export function createPaneListings(
  stateStore: ReturnType<typeof createTabState>,
  searchStore: ReturnType<typeof createPaneSearch>,
) {
  const { _leftRefreshTick, _rightRefreshTick, activeTab, activePane, paneIsGlobalSearch } =
    stateStore;
  const { _leftGlobalSearch, _rightGlobalSearch } = searchStore;

  const _leftListingKey = computed<string | undefined>(() => {
    const path = activeTab().left.path;
    if (isVirtualView(path)) return undefined;
    const hidden = showHidden() ? 1 : 0;
    const tick = _leftRefreshTick();
    const tagVer =
      isTagView(path) || (isSmartView(path) && smartCollectionUsesTags(smartCollectionForPath(path)))
        ? tagsVersion()
        : 0;
    const smartVer = isSmartView(path) ? smartCollectionsVersion() : 0;
    const pwVer = isArchiveView(path) ? archivePasswordsVersion() : 0;
    const wslVer = isLinuxView(path) ? wslVersion() : 0;
    return `${path}\0${hidden}\0${tick}\0${tagVer}\0${pwVer}\0${wslVer}\0${smartVer}`;
  });

  const _leftListing = resource(
    () => _leftListingKey(),
    async (key) => {
      const [path, hiddenFlag] = key.split("\0");
      return loadPaneListing(path, hiddenFlag === "1", () => _leftListingKey() === key);
    },
  );

  const _rightListingKey = computed<string | undefined>(() => {
    const tab = activeTab();
    if (!tab.dualPane) return undefined;
    const path = tab.right.path;
    if (isVirtualView(path)) return undefined;
    const hidden = showHidden() ? 1 : 0;
    const tick = _rightRefreshTick();
    const tagVer =
      isTagView(path) || (isSmartView(path) && smartCollectionUsesTags(smartCollectionForPath(path)))
        ? tagsVersion()
        : 0;
    const smartVer = isSmartView(path) ? smartCollectionsVersion() : 0;
    const pwVer = isArchiveView(path) ? archivePasswordsVersion() : 0;
    const wslVer = isLinuxView(path) ? wslVersion() : 0;
    return `${path}\0${hidden}\0${tick}\0${tagVer}\0${pwVer}\0${wslVer}\0${smartVer}`;
  });

  const _rightListing = resource(
    () => _rightListingKey(),
    async (key) => {
      const [path, hiddenFlag] = key.split("\0");
      return loadPaneListing(path, hiddenFlag === "1", () => _rightListingKey() === key);
    },
  );

  function paneListingState(pane: PaneId) {
    if (paneIsGlobalSearch(pane)) {
      return pane === "left" ? _leftGlobalSearch.state() : _rightGlobalSearch.state();
    }
    return pane === "left" ? _leftListing.state() : _rightListing.state();
  }

  function paneListingLoading(pane: PaneId): boolean {
    const st = paneListingState(pane);
    return st === "pending" || st === "refreshing";
  }

  function paneListingPath(pane: PaneId): string | null {
    const listing = pane === "left" ? _leftListing() : _rightListing();
    return listing?.path ?? null;
  }

  function paneListingError(pane: PaneId): string | null {
    const err = pane === "left" ? _leftListing.error() : _rightListing.error();
    if (!err) return null;
    return err instanceof Error ? err.message : String(err);
  }

  const _leftRawEntries = computed<FileEntry[]>(() => _leftListing()?.entries ?? []);
  const _rightRawEntries = computed<FileEntry[]>(() => _rightListing()?.entries ?? []);

  // Selection and focus live on the active tab, so every click gives `activeTab()` a new
  // object. Derive the pane path, query and search-mode through computed primitives: they
  // re-evaluate to the same value and do not notify, so the visible-entry array keeps its
  // identity across selection changes while still tracking listing, sort and view settings.
  const _leftTabPath = computed(() => activeTab().left.path);
  const _leftTabQuery = computed(() => activeTab().left.searchQuery);
  const _leftIsGlobalSearch = computed(() => paneIsGlobalSearch("left"));
  const _rightTabPath = computed(() => activeTab().right.path);
  const _rightTabQuery = computed(() => activeTab().right.searchQuery);
  const _rightIsGlobalSearch = computed(() => paneIsGlobalSearch("right"));

  const _leftVisibleEntries = computed<FileEntry[]>(() => {
    if (_leftIsGlobalSearch()) {
      return _leftGlobalSearch()?.entries ?? [];
    }
    return orderPaneEntries(_leftTabPath(), _leftRawEntries(), _leftTabQuery());
  });

  const _rightVisibleEntries = computed<FileEntry[]>(() => {
    if (_rightIsGlobalSearch()) {
      return _rightGlobalSearch()?.entries ?? [];
    }
    return orderPaneEntries(_rightTabPath(), _rightRawEntries(), _rightTabQuery());
  });

  function paneVisibleEntries(pane: PaneId): FileEntry[] {
    return pane === "left" ? _leftVisibleEntries() : _rightVisibleEntries();
  }

  const listingState = () => paneListingState(activePane());
  const listingError = () => paneListingError(activePane());
  const rawEntries = () => (activePane() === "left" ? _leftRawEntries() : _rightRawEntries());
  const visibleEntries = () => paneVisibleEntries(activePane());

  return {
    paneListingState,
    paneListingLoading,
    paneListingPath,
    paneListingError,
    paneVisibleEntries,
    listingState,
    listingError,
    rawEntries,
    visibleEntries,
  };
}
