// Persistent user preferences & UI layout toggles backed by NSH Storage.
import { batch, setColorScheme, setTheme, signal, Storage } from "nsh";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { folderTitleFromPath, type SortDir, type SortKey } from "../format";
import {
  buildExplorerTheme,
  isAccentColor,
  isThemePreference,
  type AccentColor,
  type ThemePreference,
} from "../ui";

export type ViewMode = "details" | "grid" | "columns";
export type IconStyle = "lucide" | "system";
export type QuickAccessSyncMode = "off" | "auto";
export type GlobalHotkeyCombo = "alt+space" | "ctrl+shift+space" | "ctrl+alt+space" | "alt+q";
export type WindowBackdropPreference = "none" | "window" | "sidebar";
export type DiskTreeMetric = "size" | "files";
export type DiskTreeSort = "metric" | "oldest" | "newest";
export type DiskTreeWorkerPreset = "miser" | "balanced" | "aggressive" | "max";
export type { AccentColor, ThemePreference };

export function resolveDiskTreeWorkers(preset: DiskTreeWorkerPreset, cpus: number): number {
  const c = Math.max(1, Math.floor(cpus));
  switch (preset) {
    case "miser":
      return c >= 4 ? Math.max(2, Math.min(4, Math.floor(c / 8))) : 1;
    case "balanced":
      return Math.max(2, Math.min(c, Math.floor(c / 4)));
    case "aggressive":
      return Math.max(2, Math.min(c, Math.floor(c / 2)));
    case "max":
      return c;
  }
}

export interface FavoriteFolder {
  id?: string;
  path: string;
  label: string;
}

export type ShortcutZone = "grid" | "favorites";

const PREFS_KEY = "explorer.prefs.v1";

interface SavedPrefs {
  viewMode?: ViewMode;
  sortKey?: SortKey;
  sortDir?: SortDir;
  showHidden?: boolean;
  iconStyle?: IconStyle;
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  detailsWidth?: number;
  theme?: ThemePreference;
  accentColor?: AccentColor;
  windowBackdrop?: WindowBackdropPreference;
  quickGrid?: FavoriteFolder[];
  favorites?: FavoriteFolder[];
  quickAccessSyncMode?: QuickAccessSyncMode;
  quickSearchEnabled?: boolean;
  globalHotkeyEnabled?: boolean;
  globalHotkeyCombo?: GlobalHotkeyCombo;
  floatingLauncher?: boolean;
  minimizeToTray?: boolean;
  restoreTabsOnStartup?: boolean;
  fileTagsEnabled?: boolean;
  autoCalculateFolderSizes?: boolean;
  diskTreeEnabled?: boolean;
  diskTreeMetric?: DiskTreeMetric | "age";
  diskTreeSort?: DiskTreeSort;
  diskTreeShowHidden?: boolean;
  diskTreeApparentSize?: boolean;
  diskTreeDepth?: number;
  diskTreeWorkerPreset?: DiskTreeWorkerPreset;
}

function defaultQuickGrid(): FavoriteFolder[] {
  return FileSystem.quickAccess()
    .filter((i) => i.id !== "home")
    .slice(0, 6)
    .map((i) => ({ id: i.id, label: i.label, path: i.path }));
}

const _viewMode = signal<ViewMode>("details");
const _sortKey = signal<SortKey>("name");
const _sortDir = signal<SortDir>("asc");
const _showHidden = signal(false);
const _iconStyle = signal<IconStyle>("lucide");
const _sidebarOpen = signal(true);
const _detailsOpen = signal(false);
const _sidebarWidth = signal(224);
const _detailsWidth = signal(268);
const _themePref = signal<ThemePreference>("system");
const _accentColor = signal<AccentColor>("blue");
const _windowBackdrop = signal<WindowBackdropPreference>("window");
const _quickGridItems = signal<FavoriteFolder[]>(defaultQuickGrid());
const _customFavorites = signal<FavoriteFolder[]>([]);
const _quickAccessSyncMode = signal<QuickAccessSyncMode>("off");
const _quickAccessSyncStatus = signal<string>("");
const _quickAccessSyncing = signal(false);
const _quickSearchEnabled = signal(true);
const _globalHotkeyEnabled = signal(false);
const _globalHotkeyCombo = signal<GlobalHotkeyCombo>("alt+space");
const _floatingLauncher = signal(true);
const _minimizeToTray = signal(false);
const _restoreTabsOnStartup = signal(true);
const _fileTagsEnabled = signal(true);
const _autoCalculateFolderSizes = signal(false);
const _diskTreeEnabled = signal(false);
const _diskTreeMetric = signal<DiskTreeMetric>("size");
const _diskTreeSort = signal<DiskTreeSort>("metric");
const _diskTreeShowHidden = signal(true);
const _diskTreeApparentSize = signal(false);
const _diskTreeDepth = signal(2);
const _diskTreeWorkerPreset = signal<DiskTreeWorkerPreset>("balanced");

let qaWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastQaMtime = 0;

function normalizeFavPath(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

export function stopQuickAccessWatcher() {
  if (qaWatchTimer !== null) {
    clearInterval(qaWatchTimer);
    qaWatchTimer = null;
  }
}

function startQuickAccessWatcher() {
  stopQuickAccessWatcher();
  lastQaMtime = OsShell.windowsQuickAccessMtime();
  qaWatchTimer = setInterval(() => {
    if (_quickAccessSyncMode() !== "auto") {
      stopQuickAccessWatcher();
      return;
    }
    const nextMtime = OsShell.windowsQuickAccessMtime();
    if (nextMtime > 0 && nextMtime !== lastQaMtime) {
      lastQaMtime = nextMtime;
      void syncWindowsQuickAccessNow();
    }
  }, 3000);
}

/** Reads Windows Quick Access pinned folders and imports them into local Storage favorites. */
export async function syncWindowsQuickAccessNow(): Promise<number> {
  if (_quickAccessSyncing()) return 0;
  _quickAccessSyncing.set(true);
  _quickAccessSyncStatus.set("Syncing…");
  try {
    const items = await OsShell.windowsQuickAccess();
    const standardKeys = new Set(
      FileSystem.quickAccess().map((i) => normalizeFavPath(i.path)),
    );
    const existingKeys = new Set([
      ..._quickGridItems().map((f) => normalizeFavPath(f.path)),
      ..._customFavorites().map((f) => normalizeFavPath(f.path)),
    ]);

    const toAdd: FavoriteFolder[] = [];
    for (const item of items) {
      const key = normalizeFavPath(item.path);
      if (standardKeys.has(key) || existingKeys.has(key)) continue;
      existingKeys.add(key);
      toAdd.push({ path: item.path, label: item.label });
    }

    if (toAdd.length > 0) {
      _customFavorites.update((list) => [...list, ...toAdd]);
      persistPrefs();
      _quickAccessSyncStatus.set(
        `Synced ${toAdd.length} new ${toAdd.length === 1 ? "folder" : "folders"}`,
      );
    } else {
      _quickAccessSyncStatus.set("Up to date");
    }
    lastQaMtime = OsShell.windowsQuickAccessMtime();
    return toAdd.length;
  } catch (err) {
    _quickAccessSyncStatus.set(`Sync failed: ${String(err)}`);
    return 0;
  } finally {
    _quickAccessSyncing.set(false);
  }
}

function applyAppearance(pref: ThemePreference, accent: AccentColor) {
  setTheme(buildExplorerTheme(pref, accent));
  setColorScheme(pref === "dark-gray" ? "dark" : pref);
}

function persistPrefs() {
  const payload: SavedPrefs = {
    viewMode: _viewMode(),
    sortKey: _sortKey(),
    sortDir: _sortDir(),
    showHidden: _showHidden(),
    iconStyle: _iconStyle(),
    sidebarOpen: _sidebarOpen(),
    sidebarWidth: _sidebarWidth(),
    detailsWidth: _detailsWidth(),
    theme: _themePref(),
    accentColor: _accentColor(),
    windowBackdrop: _windowBackdrop(),
    quickGrid: _quickGridItems(),
    favorites: _customFavorites(),
    quickAccessSyncMode: _quickAccessSyncMode(),
    quickSearchEnabled: _quickSearchEnabled(),
    globalHotkeyEnabled: _globalHotkeyEnabled(),
    globalHotkeyCombo: _globalHotkeyCombo(),
    floatingLauncher: _floatingLauncher(),
    minimizeToTray: _minimizeToTray(),
    restoreTabsOnStartup: _restoreTabsOnStartup(),
    fileTagsEnabled: _fileTagsEnabled(),
    autoCalculateFolderSizes: _autoCalculateFolderSizes(),
    diskTreeEnabled: _diskTreeEnabled(),
    diskTreeMetric: _diskTreeMetric(),
    diskTreeSort: _diskTreeSort(),
    diskTreeShowHidden: _diskTreeShowHidden(),
    diskTreeApparentSize: _diskTreeApparentSize(),
    diskTreeDepth: _diskTreeDepth(),
    diskTreeWorkerPreset: _diskTreeWorkerPreset(),
  };
  void Storage.setItem(PREFS_KEY, JSON.stringify(payload)).catch(() => {});
}

// Hydrate preferences once on startup.
export const prefsHydrated: Promise<void> = Storage.getItem(PREFS_KEY)
  .then((raw) => {
    if (!raw) return;
    const saved = JSON.parse(raw) as SavedPrefs;
    batch(() => {
      if (saved.viewMode === "details" || saved.viewMode === "grid" || saved.viewMode === "columns") {
        _viewMode.set(saved.viewMode);
      }
      if (
        saved.sortKey === "name" ||
        saved.sortKey === "modified" ||
        saved.sortKey === "kind" ||
        saved.sortKey === "size"
      ) {
        _sortKey.set(saved.sortKey);
      }
      if (saved.sortDir === "asc" || saved.sortDir === "desc") _sortDir.set(saved.sortDir);
      if (typeof saved.showHidden === "boolean") _showHidden.set(saved.showHidden);
      if (saved.iconStyle === "lucide" || saved.iconStyle === "system") _iconStyle.set(saved.iconStyle);
      if (typeof saved.sidebarOpen === "boolean") _sidebarOpen.set(saved.sidebarOpen);
      if (typeof saved.sidebarWidth === "number" && saved.sidebarWidth >= 180 && saved.sidebarWidth <= 360) {
        _sidebarWidth.set(saved.sidebarWidth);
      }
      if (typeof saved.detailsWidth === "number" && saved.detailsWidth >= 200 && saved.detailsWidth <= 420) {
        _detailsWidth.set(saved.detailsWidth);
      }
      if (isThemePreference(saved.theme)) {
        _themePref.set(saved.theme);
      }
      if (isAccentColor(saved.accentColor)) {
        _accentColor.set(saved.accentColor);
      }
      if (
        saved.windowBackdrop === "none" ||
        saved.windowBackdrop === "window" ||
        saved.windowBackdrop === "sidebar"
      ) {
        _windowBackdrop.set(saved.windowBackdrop);
      }
      if (Array.isArray(saved.quickGrid)) {
        const cleanGrid = saved.quickGrid.filter(
          (f): f is FavoriteFolder =>
            typeof f?.path === "string" &&
            f.path.length > 0 &&
            typeof f?.label === "string" &&
            f.label.length > 0,
        );
        _quickGridItems.set(cleanGrid);
      }
      if (Array.isArray(saved.favorites)) {
        const clean = saved.favorites.filter(
          (f): f is FavoriteFolder =>
            typeof f?.path === "string" &&
            f.path.length > 0 &&
            typeof f?.label === "string" &&
            f.label.length > 0,
        );
        _customFavorites.set(clean);
      }
      if (saved.quickAccessSyncMode === "off" || saved.quickAccessSyncMode === "auto") {
        _quickAccessSyncMode.set(saved.quickAccessSyncMode);
      }
      if (typeof saved.quickSearchEnabled === "boolean") {
        _quickSearchEnabled.set(saved.quickSearchEnabled);
      }
      if (typeof saved.globalHotkeyEnabled === "boolean") {
        _globalHotkeyEnabled.set(saved.globalHotkeyEnabled);
      }
      if (
        saved.globalHotkeyCombo === "alt+space" ||
        saved.globalHotkeyCombo === "ctrl+shift+space" ||
        saved.globalHotkeyCombo === "ctrl+alt+space" ||
        saved.globalHotkeyCombo === "alt+q"
      ) {
        _globalHotkeyCombo.set(saved.globalHotkeyCombo);
      }
      if (typeof saved.floatingLauncher === "boolean") {
        _floatingLauncher.set(saved.floatingLauncher);
      }
      if (typeof saved.minimizeToTray === "boolean") {
        _minimizeToTray.set(saved.minimizeToTray);
      }
      if (typeof saved.restoreTabsOnStartup === "boolean") {
        _restoreTabsOnStartup.set(saved.restoreTabsOnStartup);
      }
      if (typeof saved.fileTagsEnabled === "boolean") {
        _fileTagsEnabled.set(saved.fileTagsEnabled);
      }
      if (typeof saved.autoCalculateFolderSizes === "boolean") {
        _autoCalculateFolderSizes.set(saved.autoCalculateFolderSizes);
      }
      if (typeof saved.diskTreeEnabled === "boolean") {
        _diskTreeEnabled.set(saved.diskTreeEnabled);
      }
      if (saved.diskTreeMetric === "size" || saved.diskTreeMetric === "files") {
        _diskTreeMetric.set(saved.diskTreeMetric);
      } else if (saved.diskTreeMetric === "age") {
        _diskTreeMetric.set("size");
        _diskTreeSort.set("oldest");
      }
      if (
        saved.diskTreeSort === "metric" ||
        saved.diskTreeSort === "oldest" ||
        saved.diskTreeSort === "newest"
      ) {
        _diskTreeSort.set(saved.diskTreeSort);
      }
      if (typeof saved.diskTreeShowHidden === "boolean") {
        _diskTreeShowHidden.set(saved.diskTreeShowHidden);
      }
      if (typeof saved.diskTreeApparentSize === "boolean") {
        _diskTreeApparentSize.set(saved.diskTreeApparentSize);
      }
      if (typeof saved.diskTreeDepth === "number" && saved.diskTreeDepth >= 1 && saved.diskTreeDepth <= 3) {
        _diskTreeDepth.set(Math.round(saved.diskTreeDepth));
      }
      if (
        saved.diskTreeWorkerPreset === "miser" ||
        saved.diskTreeWorkerPreset === "balanced" ||
        saved.diskTreeWorkerPreset === "aggressive" ||
        saved.diskTreeWorkerPreset === "max"
      ) {
        _diskTreeWorkerPreset.set(saved.diskTreeWorkerPreset);
      }
    });
    if (isThemePreference(saved.theme) || isAccentColor(saved.accentColor)) {
      applyAppearance(_themePref(), _accentColor());
    }
    if (_quickAccessSyncMode() === "auto") {
      void syncWindowsQuickAccessNow();
      startQuickAccessWatcher();
    }
  })
  .catch(() => {});

export const viewMode = () => _viewMode();
export const sortKey = () => _sortKey();
export const sortDir = () => _sortDir();
export const showHidden = () => _showHidden();
export const iconStyle = () => _iconStyle();
export const sidebarOpen = () => _sidebarOpen();
export const detailsOpen = () => _detailsOpen();
export const sidebarWidth = () => _sidebarWidth();
export const detailsWidth = () => _detailsWidth();
export const themePref = () => _themePref();
export const accentColor = () => _accentColor();
export const windowBackdrop = () => _windowBackdrop();
export const quickGridItems = () => _quickGridItems();
export const customFavorites = () => _customFavorites();
export const quickAccessSyncMode = () => _quickAccessSyncMode();
export const quickAccessSyncStatus = () => _quickAccessSyncStatus();
export const quickAccessSyncing = () => _quickAccessSyncing();
export const quickSearchEnabled = () => _quickSearchEnabled();
export const globalHotkeyEnabled = () => _globalHotkeyEnabled();
export const globalHotkeyCombo = () => _globalHotkeyCombo();
export const floatingLauncher = () => _floatingLauncher();
export const minimizeToTray = () => _minimizeToTray();
export const restoreTabsOnStartup = () => _restoreTabsOnStartup();
export const fileTagsEnabled = () => _fileTagsEnabled();
export const autoCalculateFolderSizes = () => _autoCalculateFolderSizes();
export const diskTreeEnabled = () => _diskTreeEnabled();
export const diskTreeMetric = () => _diskTreeMetric();
export const diskTreeSort = () => _diskTreeSort();
export const diskTreeShowHidden = () => _diskTreeShowHidden();
export const diskTreeApparentSize = () => _diskTreeApparentSize();
export const diskTreeDepth = () => _diskTreeDepth();
export const diskTreeWorkerPreset = () => _diskTreeWorkerPreset();

/** Moves or reorders a shortcut within or between the top Icon Grid and the Favorites list. */
export function moveSidebarShortcut(
  sourceZone: ShortcutZone,
  sourcePath: string,
  targetZone: ShortcutZone,
  targetIndex: number,
) {
  const key = normalizeFavPath(sourcePath);
  const srcList = sourceZone === "grid" ? [..._quickGridItems()] : [..._customFavorites()];
  const srcIdx = srcList.findIndex((item) => normalizeFavPath(item.path) === key);
  if (srcIdx === -1) return;

  const [moved] = srcList.splice(srcIdx, 1);

  if (sourceZone === targetZone) {
    const clamped = Math.max(0, Math.min(targetIndex, srcList.length));
    if (clamped === srcIdx) return;
    srcList.splice(clamped, 0, moved);
    if (sourceZone === "grid") {
      _quickGridItems.set(srcList);
    } else {
      _customFavorites.set(srcList);
    }
  } else {
    const dstList = targetZone === "grid" ? [..._quickGridItems()] : [..._customFavorites()];
    const existingIdx = dstList.findIndex((item) => normalizeFavPath(item.path) === key);
    if (existingIdx !== -1) dstList.splice(existingIdx, 1);
    const clamped = Math.max(0, Math.min(targetIndex, dstList.length));
    dstList.splice(clamped, 0, moved);
    batch(() => {
      if (sourceZone === "grid") {
        _quickGridItems.set(srcList);
        _customFavorites.set(dstList);
      } else {
        _customFavorites.set(srcList);
        _quickGridItems.set(dstList);
      }
    });
  }
  persistPrefs();
}

export function setQuickAccessSyncMode(mode: QuickAccessSyncMode) {
  _quickAccessSyncMode.set(mode);
  persistPrefs();
  if (mode === "auto") {
    void syncWindowsQuickAccessNow();
    startQuickAccessWatcher();
  } else {
    stopQuickAccessWatcher();
    _quickAccessSyncStatus.set("");
  }
}

export function isFavorite(path: string): boolean {
  const key = normalizeFavPath(path);
  return _customFavorites().some((f) => normalizeFavPath(f.path) === key);
}

export function toggleFavorite(path: string, label?: string): boolean {
  const key = normalizeFavPath(path);
  const exists = _customFavorites().some((f) => normalizeFavPath(f.path) === key);
  if (exists) {
    _customFavorites.update((list) => list.filter((f) => normalizeFavPath(f.path) !== key));
  } else {
    const title = label?.trim() || folderTitleFromPath(path);
    _customFavorites.update((list) => [...list, { path, label: title }]);
  }
  persistPrefs();
  return !exists;
}

export function removeFavorite(path: string) {
  const key = normalizeFavPath(path);
  _customFavorites.update((list) => list.filter((f) => normalizeFavPath(f.path) !== key));
  persistPrefs();
}

export function setViewMode(mode: ViewMode) {
  _viewMode.set(mode);
  persistPrefs();
}

export function setSort(key: SortKey) {
  batch(() => {
    if (_sortKey() === key) {
      _sortDir.update((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      _sortKey.set(key);
      _sortDir.set("asc");
    }
  });
  persistPrefs();
}

export function setSortDirection(dir: SortDir) {
  _sortDir.set(dir);
  persistPrefs();
}

export function toggleShowHidden() {
  _showHidden.update((v) => !v);
  persistPrefs();
}

export function setIconStyle(style: IconStyle) {
  _iconStyle.set(style);
  persistPrefs();
}

export function setThemePreference(pref: ThemePreference) {
  _themePref.set(pref);
  applyAppearance(pref, _accentColor());
  persistPrefs();
}

export function setAccentColor(accent: AccentColor) {
  _accentColor.set(accent);
  applyAppearance(_themePref(), accent);
  persistPrefs();
}

export function setWindowBackdrop(backdrop: WindowBackdropPreference) {
  _windowBackdrop.set(backdrop);
  persistPrefs();
}

export function toggleSidebar() {
  _sidebarOpen.update((v) => !v);
  persistPrefs();
}

export function toggleDetailsPane() {
  _detailsOpen.update((v) => !v);
}

export function setSidebarWidth(w: number) {
  _sidebarWidth.set(w);
  persistPrefs();
}

export function setDetailsWidth(w: number) {
  _detailsWidth.set(w);
  persistPrefs();
}

export function setQuickSearchEnabled(enabled: boolean) {
  _quickSearchEnabled.set(enabled);
  persistPrefs();
}

export function setGlobalHotkeyEnabled(enabled: boolean) {
  _globalHotkeyEnabled.set(enabled);
  persistPrefs();
}

export function setGlobalHotkeyCombo(combo: GlobalHotkeyCombo) {
  _globalHotkeyCombo.set(combo);
  persistPrefs();
}

export function setFloatingLauncher(enabled: boolean) {
  _floatingLauncher.set(enabled);
  persistPrefs();
}

export function setMinimizeToTray(enabled: boolean) {
  _minimizeToTray.set(enabled);
  persistPrefs();
}

export function setRestoreTabsOnStartup(enabled: boolean) {
  _restoreTabsOnStartup.set(enabled);
  persistPrefs();
}

export function setFileTagsEnabled(enabled: boolean) {
  _fileTagsEnabled.set(enabled);
  persistPrefs();
}

export function setAutoCalculateFolderSizes(enabled: boolean) {
  _autoCalculateFolderSizes.set(enabled);
  persistPrefs();
}

export function toggleAutoCalculateFolderSizes() {
  setAutoCalculateFolderSizes(!_autoCalculateFolderSizes());
}

export function setDiskTreeEnabled(enabled: boolean) {
  _diskTreeEnabled.set(enabled);
  persistPrefs();
}

export function setDiskTreeMetric(metric: DiskTreeMetric) {
  _diskTreeMetric.set(metric);
  persistPrefs();
}

export function setDiskTreeSort(sort: DiskTreeSort) {
  _diskTreeSort.set(sort);
  persistPrefs();
}

export function setDiskTreeShowHidden(showHidden: boolean) {
  _diskTreeShowHidden.set(showHidden);
  persistPrefs();
}

export function setDiskTreeApparentSize(apparentSize: boolean) {
  _diskTreeApparentSize.set(apparentSize);
  persistPrefs();
}

export function setDiskTreeDepth(depth: number) {
  _diskTreeDepth.set(Math.max(1, Math.min(3, Math.round(depth))));
  persistPrefs();
}

export function setDiskTreeWorkerPreset(preset: DiskTreeWorkerPreset) {
  _diskTreeWorkerPreset.set(preset);
  persistPrefs();
}
