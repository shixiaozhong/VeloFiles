import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import { cleanupFolderSizeJobs, clearFolderSizeCache } from "../folderSizes";
import type { GroupByKey, SortDir, SortKey } from "../../format";
import {
  type ViewMode,
  type GridIconSize,
  type IconStyle,
  type DetailsColumnKey,
  DEFAULT_DETAILS_COLUMN_WIDTHS,
  clampColumnWidth,
  type FolderLayoutPref,
} from "./model";
import {
  DEFAULT_VIEW_MODE,
  DEFAULT_GRID_SIZE,
  DEFAULT_SORT_KEY,
  DEFAULT_SORT_DIR,
  DEFAULT_GROUP_BY,
  _folderLayouts,
  _rememberFolderView,
  _globalViewMode,
  _globalGridSize,
  _showHidden,
  _showFileExtensions,
  _compactView,
  _iconStyle,
  _smoothScrolling,
  _fileTagsEnabled,
  _autoCalculateFolderSizes,
  _autoFitNameColumn,
  _detailsColumnWidths,
} from "./state";
import { MAX_FOLDER_LAYOUTS, persistFolderLayouts, persistPrefs } from "./persistence";

/** Normalizes a folder path into a stable storage key for per-folder view/sort memory. */
export function folderLayoutKey(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (
    lower === "home://" ||
    lower === "settings://" ||
    lower === "release-notes://" ||
    lower === "trash://" ||
    lower.startsWith("disktree://")
  ) {
    return "";
  }
  if (lower.startsWith("tag://") || lower.startsWith("archive://")) {
    return lower.replace(/[\\/]+$/, "");
  }
  const clean = trimmed.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) {
    return `${clean.toLowerCase()}\\`;
  }
  return clean ? clean.toLowerCase() : trimmed.toLowerCase();
}

export function isPerFolderViewMode(v: unknown): v is "details" | "list" | "grid" {
  return v === "details" || v === "list" || v === "grid";
}

/** Returns true when `path` represents a hierarchical filesystem directory supporting Columns view. */
export function supportsColumnsViewForPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower === "home://" ||
    lower === "settings://" ||
    lower === "release-notes://" ||
    lower === "trash://" ||
    lower === "linux://" ||
    lower.startsWith("disktree://") ||
    lower.startsWith("tag://") ||
    lower.startsWith("archive://")
  ) {
    return false;
  }
  return true;
}

export function isValidViewMode(v: unknown): v is ViewMode {
  return v === "details" || v === "list" || v === "grid" || v === "columns";
}

export function isValidGridSize(v: unknown): v is GridIconSize {
  return v === "xl" || v === "lg" || v === "md" || v === "sm";
}

export function isValidSortKey(v: unknown): v is SortKey {
  return v === "name" || v === "modified" || v === "kind" || v === "size";
}

export function isValidSortDir(v: unknown): v is SortDir {
  return v === "asc" || v === "desc";
}

export function isValidGroupBy(v: unknown): v is GroupByKey {
  return v === "none" || v === "name" || v === "modified" || v === "kind" || v === "size";
}

export function hasFolderLayoutOverride(
  pref: FolderLayoutPref | null | undefined,
): pref is FolderLayoutPref {
  return Boolean(
    pref && (pref.viewMode || pref.gridSize || pref.sortKey || pref.sortDir || pref.groupBy),
  );
}

function updateFolderLayoutEntry(
  path: string,
  updater: (prev: FolderLayoutPref | undefined) => FolderLayoutPref | null,
) {
  const key = folderLayoutKey(path);
  if (!key) return;
  _folderLayouts.update((prevMap) => {
    const nextMap: Record<string, FolderLayoutPref> = { ...prevMap };
    const existing = nextMap[key];
    delete nextMap[key];
    const updated = updater(existing);
    if (hasFolderLayoutOverride(updated)) {
      nextMap[key] = updated;
    }
    const keys = Object.keys(nextMap);
    if (keys.length > MAX_FOLDER_LAYOUTS) {
      for (let i = 0; i < keys.length - MAX_FOLDER_LAYOUTS; i++) {
        delete nextMap[keys[i]];
      }
    }
    return nextMap;
  });
  persistFolderLayouts();
}

let _cachedDownloadsKey: string | null = null;
export function invalidateDownloadsLayoutKey() {
  _cachedDownloadsKey = null;
}

function downloadsLayoutKey(): string {
  if (_cachedDownloadsKey !== null) return _cachedDownloadsKey;
  try {
    const qa = FileSystem.quickAccess().find((item) => item.id === "downloads");
    if (qa?.path) {
      _cachedDownloadsKey = folderLayoutKey(qa.path);
      return _cachedDownloadsKey;
    }
  } catch {
    // Fall back below when quickAccess is unavailable.
  }
  try {
    const home = FileSystem.homeDir();
    _cachedDownloadsKey = home ? folderLayoutKey(`${home}\\Downloads`) : "";
  } catch {
    _cachedDownloadsKey = "";
  }
  return _cachedDownloadsKey;
}

function isDownloadsLayoutKey(key: string): boolean {
  if (!key) return false;
  const dlKey = downloadsLayoutKey();
  return Boolean(dlKey && key === dlKey);
}

function defaultSortKeyForKey(key: string): SortKey {
  return isDownloadsLayoutKey(key) ? "modified" : DEFAULT_SORT_KEY;
}

function defaultSortDirForKey(key: string): SortDir {
  return isDownloadsLayoutKey(key) ? "desc" : DEFAULT_SORT_DIR;
}

export function defaultGroupByForKey(key: string): GroupByKey {
  return isDownloadsLayoutKey(key) ? "modified" : DEFAULT_GROUP_BY;
}

/** Resolves the non-columns fallback view (`details`, `list`, or `grid`) for a folder path. */
export function fallbackViewModeForPath(path: string): "details" | "list" | "grid" {
  if (!_rememberFolderView()) {
    const globalMode = _globalViewMode();
    return isPerFolderViewMode(globalMode) ? globalMode : DEFAULT_VIEW_MODE;
  }
  const key = folderLayoutKey(path);
  const saved = key ? _folderLayouts()[key]?.viewMode : undefined;
  return isPerFolderViewMode(saved) ? saved : DEFAULT_VIEW_MODE;
}

export function viewModeForPath(path: string): ViewMode {
  const allowColumns = supportsColumnsViewForPath(path);
  if (!_rememberFolderView()) {
    const mode = _globalViewMode();
    return mode === "columns" && !allowColumns ? DEFAULT_VIEW_MODE : mode;
  }
  if (_globalViewMode() === "columns" && allowColumns) {
    return "columns";
  }
  return fallbackViewModeForPath(path);
}

export function gridSizeForPath(path: string): GridIconSize {
  if (!_rememberFolderView()) {
    return _globalGridSize();
  }
  const key = folderLayoutKey(path);
  return (key ? _folderLayouts()[key]?.gridSize : undefined) ?? DEFAULT_GRID_SIZE;
}

export const rememberFolderView = () => _rememberFolderView();
export const globalViewMode = () => _globalViewMode();
export const globalGridSize = () => _globalGridSize();

export function sortKeyForPath(path: string): SortKey {
  const key = folderLayoutKey(path);
  return (key ? _folderLayouts()[key]?.sortKey : undefined) ?? defaultSortKeyForKey(key);
}

export function sortDirForPath(path: string): SortDir {
  const key = folderLayoutKey(path);
  return (key ? _folderLayouts()[key]?.sortDir : undefined) ?? defaultSortDirForKey(key);
}

export function groupByForPath(path: string): GroupByKey {
  const key = folderLayoutKey(path);
  return (key ? _folderLayouts()[key]?.groupBy : undefined) ?? defaultGroupByForKey(key);
}
export const showHidden = () => _showHidden();
export const showFileExtensions = () => _showFileExtensions();
export const compactView = () => _compactView();
export const iconStyle = () => _iconStyle();

export const smoothScrolling = () => _smoothScrolling();

export const fileTagsEnabled = () => _fileTagsEnabled();
export const autoCalculateFolderSizes = () => _autoCalculateFolderSizes();

export function setRememberFolderView(enabled: boolean, syncFromPath?: string) {
  if (_rememberFolderView() === enabled) return;
  const syncKey = syncFromPath ? folderLayoutKey(syncFromPath) : "";
  batch(() => {
    if (!enabled) {
      if (_globalViewMode() !== "columns" && syncKey) {
        _globalViewMode.set(fallbackViewModeForPath(syncFromPath!));
        _globalGridSize.set(_folderLayouts()[syncKey]?.gridSize ?? DEFAULT_GRID_SIZE);
      }
      _rememberFolderView.set(false);
    } else {
      const curMode = _globalViewMode();
      const curSize = _globalGridSize();
      _rememberFolderView.set(true);
      if (syncKey && curMode !== "columns") {
        updateFolderLayoutEntry(syncFromPath!, (prev) => ({
          ...prev,
          viewMode: curMode,
          ...(curMode === "grid" ? { gridSize: curSize } : {}),
        }));
      }
    }
  });
  persistPrefs();
}

export function toggleRememberFolderView(syncFromPath?: string) {
  setRememberFolderView(!_rememberFolderView(), syncFromPath);
}

export function setFolderViewMode(path: string, mode: ViewMode) {
  if (mode === "columns") {
    if (!supportsColumnsViewForPath(path)) return;
    if (_globalViewMode() !== "columns") {
      _globalViewMode.set("columns");
      persistPrefs();
    }
    return;
  }
  if (!_rememberFolderView()) {
    if (_globalViewMode() !== mode) {
      _globalViewMode.set(mode);
      persistPrefs();
    }
    return;
  }
  if (_globalViewMode() === "columns") {
    _globalViewMode.set("details");
    persistPrefs();
  }
  if (!folderLayoutKey(path)) return;
  updateFolderLayoutEntry(path, (prev) => ({ ...prev, viewMode: mode }));
}

export function setFolderGridSize(path: string, size: GridIconSize) {
  if (!_rememberFolderView()) {
    const changed = _globalViewMode() !== "grid" || _globalGridSize() !== size;
    batch(() => {
      _globalViewMode.set("grid");
      _globalGridSize.set(size);
    });
    if (changed) persistPrefs();
    return;
  }
  if (_globalViewMode() === "columns") {
    _globalViewMode.set("details");
    persistPrefs();
  }
  if (!folderLayoutKey(path)) return;
  updateFolderLayoutEntry(path, (prev) => ({ ...prev, viewMode: "grid", gridSize: size }));
}

export function setFolderSort(path: string, key: SortKey) {
  if (!folderLayoutKey(path)) return;
  const curKey = sortKeyForPath(path);
  const curDir = sortDirForPath(path);
  const initialDir: SortDir = key === "modified" || key === "size" ? "desc" : "asc";
  const nextDir: SortDir = curKey === key ? (curDir === "asc" ? "desc" : "asc") : initialDir;
  updateFolderLayoutEntry(path, (prev) => ({ ...prev, sortKey: key, sortDir: nextDir }));
}

export function setFolderSortDirection(path: string, dir: SortDir) {
  if (!folderLayoutKey(path)) return;
  const curKey = sortKeyForPath(path);
  updateFolderLayoutEntry(path, (prev) => ({ ...prev, sortKey: curKey, sortDir: dir }));
}

export function setFolderGroupBy(path: string, groupBy: GroupByKey) {
  const key = folderLayoutKey(path);
  if (!key) return;
  const defaultGroup = defaultGroupByForKey(key);
  updateFolderLayoutEntry(path, (prev) => {
    const next: FolderLayoutPref = { ...prev };
    if (groupBy === defaultGroup) {
      delete next.groupBy;
    } else {
      next.groupBy = groupBy;
    }
    return next;
  });
}

export function toggleShowHidden() {
  _showHidden.update((v) => !v);
  persistPrefs();
}

export function setShowFileExtensions(enabled: boolean) {
  _showFileExtensions.set(enabled);
  persistPrefs();
}

export function toggleShowFileExtensions() {
  _showFileExtensions.update((v) => !v);
  persistPrefs();
}

export function setCompactView(enabled: boolean) {
  _compactView.set(enabled);
  persistPrefs();
}

export function toggleCompactView() {
  _compactView.update((v) => !v);
  persistPrefs();
}

export function setIconStyle(style: IconStyle) {
  _iconStyle.set(style);
  persistPrefs();
}

export function setSmoothScrolling(enabled: boolean) {
  if (_smoothScrolling() === enabled) return;
  _smoothScrolling.set(enabled);
  persistPrefs();
}

export function setFileTagsEnabled(enabled: boolean) {
  _fileTagsEnabled.set(enabled);
  persistPrefs();
}

export function setAutoCalculateFolderSizes(enabled: boolean) {
  if (enabled === _autoCalculateFolderSizes()) return;
  batch(() => {
    // Deep edits while hidden may leave the listed directory's mtime unchanged.
    // Reset the list and scan caches, keeping the service's on-disk snapshots.
    if (!enabled) cleanupFolderSizeJobs();
    clearFolderSizeCache();
    _autoCalculateFolderSizes.set(enabled);
  });
  persistPrefs();
}

export function toggleAutoCalculateFolderSizes() {
  setAutoCalculateFolderSizes(!_autoCalculateFolderSizes());
}

export const autoFitNameColumn = () => _autoFitNameColumn();
export const detailsColumnWidths = () => _detailsColumnWidths();

export function setDetailsColumnWidth(col: DetailsColumnKey, width: number, persist = true) {
  if (col === "name") _autoFitNameColumn.set(false);
  const clamped = clampColumnWidth(col, width);
  _detailsColumnWidths.update((prev) =>
    prev[col] === clamped ? prev : { ...prev, [col]: clamped },
  );
  if (persist) {
    persistPrefs();
  }
}

export function resetDetailsColumnWidth(col: DetailsColumnKey) {
  batch(() => {
    setDetailsColumnWidth(col, DEFAULT_DETAILS_COLUMN_WIDTHS[col], false);
    if (col === "name") _autoFitNameColumn.set(true);
  });
  persistPrefs();
}

export function setGlobalViewMode(mode: "details" | "list" | "grid") {
  if (_globalViewMode() === mode) return;
  _globalViewMode.set(mode);
  persistPrefs();
}
