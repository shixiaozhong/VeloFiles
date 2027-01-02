import { folderInfo } from "../plugins/extensions/kernel";
import { computed, resource } from "nsh";
import { FileSystem, type DirListing, type FileEntry } from "explorer-fs";
import {
  buildGroupedFlatEntries,
  DEFAULT_FLAT_VIEW_MAX_ENTRIES,
} from "../../components/file-list/flatView";
import { archivePasswordsVersion } from "../archivePasswords";
import { folderSizeFor, folderSizesVersion } from "../folderSizes";
import { showHidden, sortDirForPath, sortKeyForPath } from "../prefs";
import { isTagView, tagsVersion } from "../tags";
import {
  isArchiveView,
  isLinuxView,
  isVirtualView,
  loadPaneListing,
  orderPaneEntries,
  supportsFlatViewForPath,
  wslVersion,
  type FlatViewMode,
  type PaneId,
} from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createPaneSearch } from "./search";

interface PaneListingResult extends DirListing {
  truncated?: boolean;
}

const EMPTY_DEPTHS: ReadonlyMap<string, number> = new Map();

async function fetchPaneListing(
  path: string,
  hidden: boolean,
  flatMode: FlatViewMode,
  current: () => boolean,
): Promise<PaneListingResult> {
  if (flatMode !== "off" && supportsFlatViewForPath(path)) {
    return FileSystem.listDirRecursive(
      path,
      hidden,
      flatMode !== "mixed-no-folders",
      DEFAULT_FLAT_VIEW_MAX_ENTRIES,
    );
  }
  return loadPaneListing(path, hidden, current);
}

function orderGroupedFlat(
  path: string,
  list: FileEntry[],
  searchQuery: string,
): { entries: FileEntry[]; depths: Map<string, number> } {
  const key = sortKeyForPath(path);
  const dir = sortDirForPath(path);
  let sizeLookup: ((entry: FileEntry) => number | null) | undefined;
  if (key === "size") {
    void folderSizesVersion();
    sizeLookup = (e) => folderSizeFor(e.path, e.modifiedMs)?.bytes ?? null;
  }
  return buildGroupedFlatEntries(path, list, key, dir, searchQuery, sizeLookup);
}

export function createPaneListings(
  stateStore: ReturnType<typeof createTabState>,
  searchStore: ReturnType<typeof createPaneSearch>,
) {
  const {
    _leftRefreshTick,
    _rightRefreshTick,
    activeTab,
    activePane,
    paneIsGlobalSearch,
    paneFlatView,
  } = stateStore;
  const { _leftGlobalSearch, _rightGlobalSearch } = searchStore;

  const _leftListingKey = computed<string | undefined>(() => {
    const path = activeTab().left.path;
    if (isVirtualView(path)) return undefined;
    const hidden = showHidden() ? 1 : 0;
    const tick = _leftRefreshTick();
    const tagVer =
      isTagView(path) || (folderInfo(path)?.usesTags)
        ? tagsVersion()
        : 0;
    const providerVersion = folderInfo(path)?.version ?? 0;
    const pwVer = isArchiveView(path) ? archivePasswordsVersion() : 0;
    const wslVer = isLinuxView(path) ? wslVersion() : 0;
    const flat = paneFlatView("left");
    return `${path}\0${hidden}\0${tick}\0${tagVer}\0${pwVer}\0${wslVer}\0${providerVersion}\0${flat}`;
  });

  const _leftListing = resource(
    () => _leftListingKey(),
    async (key) => {
      const parts = key.split("\0");
      const path = parts[0];
      const hidden = parts[1] === "1";
      const flat = (parts[7] as FlatViewMode) || "off";
      return fetchPaneListing(path, hidden, flat, () => _leftListingKey() === key);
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
      isTagView(path) || (folderInfo(path)?.usesTags)
        ? tagsVersion()
        : 0;
    const providerVersion = folderInfo(path)?.version ?? 0;
    const pwVer = isArchiveView(path) ? archivePasswordsVersion() : 0;
    const wslVer = isLinuxView(path) ? wslVersion() : 0;
    const flat = paneFlatView("right");
    return `${path}\0${hidden}\0${tick}\0${tagVer}\0${pwVer}\0${wslVer}\0${providerVersion}\0${flat}`;
  });

  const _rightListing = resource(
    () => _rightListingKey(),
    async (key) => {
      const parts = key.split("\0");
      const path = parts[0];
      const hidden = parts[1] === "1";
      const flat = (parts[7] as FlatViewMode) || "off";
      return fetchPaneListing(path, hidden, flat, () => _rightListingKey() === key);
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

  function paneFlatViewTruncated(pane: PaneId): boolean {
    if (paneFlatView(pane) === "off") return false;
    const listing = pane === "left" ? _leftListing() : _rightListing();
    return Boolean(listing?.truncated);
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
  const _leftFlatView = computed(() => paneFlatView("left"));
  const _rightTabPath = computed(() => activeTab().right.path);
  const _rightTabQuery = computed(() => activeTab().right.searchQuery);
  const _rightIsGlobalSearch = computed(() => paneIsGlobalSearch("right"));
  const _rightFlatView = computed(() => paneFlatView("right"));

  const _leftGroupedFlat = computed(() => {
    if (_leftIsGlobalSearch() || _leftFlatView() !== "grouped") return null;
    return orderGroupedFlat(_leftTabPath(), _leftRawEntries(), _leftTabQuery());
  });

  const _rightGroupedFlat = computed(() => {
    if (_rightIsGlobalSearch() || _rightFlatView() !== "grouped") return null;
    return orderGroupedFlat(_rightTabPath(), _rightRawEntries(), _rightTabQuery());
  });

  const _leftVisibleEntries = computed<FileEntry[]>(() => {
    if (_leftIsGlobalSearch()) {
      return _leftGlobalSearch()?.entries ?? [];
    }
    const grouped = _leftGroupedFlat();
    if (grouped) return grouped.entries;
    return orderPaneEntries(_leftTabPath(), _leftRawEntries(), _leftTabQuery());
  });

  const _rightVisibleEntries = computed<FileEntry[]>(() => {
    if (_rightIsGlobalSearch()) {
      return _rightGlobalSearch()?.entries ?? [];
    }
    const grouped = _rightGroupedFlat();
    if (grouped) return grouped.entries;
    return orderPaneEntries(_rightTabPath(), _rightRawEntries(), _rightTabQuery());
  });

  function paneVisibleEntries(pane: PaneId): FileEntry[] {
    return pane === "left" ? _leftVisibleEntries() : _rightVisibleEntries();
  }

  function paneFlatViewDepths(pane: PaneId): ReadonlyMap<string, number> {
    const grouped = pane === "left" ? _leftGroupedFlat() : _rightGroupedFlat();
    return grouped?.depths ?? EMPTY_DEPTHS;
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
    paneFlatViewTruncated,
    paneFlatViewDepths,
    paneVisibleEntries,
    listingState,
    listingError,
    rawEntries,
    visibleEntries,
  };
}
