import {
  fallbackViewModeForPath,
  gridSizeForPath,
  groupByForPath,
  setFolderGridSize,
  setFolderGroupBy,
  setFolderSort,
  setFolderSortDirection,
  setFolderViewMode,
  sortDirForPath,
  sortKeyForPath,
  viewModeForPath,
  type GridIconSize,
  type GroupByKey,
  type ViewMode,
} from "../prefs";
import type { SortDir, SortKey } from "../../format";
import type { PaneId } from "../tabsHelpers";
import type { createTabState } from "./state";

export function createPaneSorting(stateStore: ReturnType<typeof createTabState>) {
  const {
    dualPaneEnabled,
    activePane,
    paneState,
    currentPath,
    paneIsGlobalSearch,
    paneFlatView,
  } = stateStore;

  const paneViewMode = (pane: PaneId): ViewMode => {
    if (paneIsGlobalSearch(pane)) return "details";
    const path = paneState(pane).path;
    const mode = viewModeForPath(path);
    if (mode === "columns" && (dualPaneEnabled() || paneFlatView(pane) !== "off")) {
      return fallbackViewModeForPath(path);
    }
    return mode;
  };
  const paneGridSize = (pane: PaneId): GridIconSize => gridSizeForPath(paneState(pane).path);
  const paneSortKey = (pane: PaneId): SortKey => sortKeyForPath(paneState(pane).path);
  const paneSortDir = (pane: PaneId): SortDir => sortDirForPath(paneState(pane).path);
  const paneGroupBy = (pane: PaneId): GroupByKey => groupByForPath(paneState(pane).path);

  const viewMode = (): ViewMode => paneViewMode(activePane());
  const gridSize = (): GridIconSize => gridSizeForPath(currentPath());
  const sortKey = (): SortKey => sortKeyForPath(currentPath());
  const sortDir = (): SortDir => sortDirForPath(currentPath());
  const groupBy = (): GroupByKey => groupByForPath(currentPath());

  function setViewMode(mode: ViewMode, pane?: PaneId) {
    setFolderViewMode(pane ? paneState(pane).path : currentPath(), mode);
  }
  function setGridSize(size: GridIconSize, pane?: PaneId) {
    setFolderGridSize(pane ? paneState(pane).path : currentPath(), size);
  }
  function setSort(key: SortKey, pane?: PaneId) {
    setFolderSort(pane ? paneState(pane).path : currentPath(), key);
  }
  function setSortDirection(dir: SortDir, pane?: PaneId) {
    setFolderSortDirection(pane ? paneState(pane).path : currentPath(), dir);
  }
  function setGroupBy(key: GroupByKey, pane?: PaneId) {
    setFolderGroupBy(pane ? paneState(pane).path : currentPath(), key);
  }

  return {
    paneViewMode,
    paneGridSize,
    paneSortKey,
    paneSortDir,
    paneGroupBy,
    viewMode,
    gridSize,
    sortKey,
    sortDir,
    groupBy,
    setViewMode,
    setGridSize,
    setSort,
    setSortDirection,
    setGroupBy,
  };
}
