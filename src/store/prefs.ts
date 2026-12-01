// Persistent user preferences & UI layout toggles backed by NSH Storage.
import { batch, LayoutAnimation, reduceMotion, setColorScheme, signal, Storage } from "nsh";
import type { SortDir, SortKey } from "../format";

export type ViewMode = "details" | "grid";
export type IconStyle = "lucide" | "system";
export type ThemePreference = "system" | "light" | "dark";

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
}

const _viewMode = signal<ViewMode>("details");
const _sortKey = signal<SortKey>("name");
const _sortDir = signal<SortDir>("asc");
const _showHidden = signal(false);
const _iconStyle = signal<IconStyle>("lucide");
const _settingsOpen = signal(false);
const _sidebarOpen = signal(true);
const _detailsOpen = signal(false);
const _sidebarWidth = signal(224);
const _detailsWidth = signal(268);
const _themePref = signal<ThemePreference>("system");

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
  };
  void Storage.setItem(PREFS_KEY, JSON.stringify(payload)).catch(() => {});
}

// Hydrate preferences once on startup.
void Storage.getItem(PREFS_KEY)
  .then((raw) => {
    if (!raw) return;
    const saved = JSON.parse(raw) as SavedPrefs;
    batch(() => {
      if (saved.viewMode === "details" || saved.viewMode === "grid") _viewMode.set(saved.viewMode);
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
      if (saved.theme === "light" || saved.theme === "dark" || saved.theme === "system") {
        _themePref.set(saved.theme);
        if (saved.theme !== "system") setColorScheme(saved.theme);
      }
    });
  })
  .catch(() => {});

export const viewMode = () => _viewMode();
export const sortKey = () => _sortKey();
export const sortDir = () => _sortDir();
export const showHidden = () => _showHidden();
export const iconStyle = () => _iconStyle();
export const settingsOpen = () => _settingsOpen();
export const sidebarOpen = () => _sidebarOpen();
export const detailsOpen = () => _detailsOpen();
export const sidebarWidth = () => _sidebarWidth();
export const detailsWidth = () => _detailsWidth();
export const themePref = () => _themePref();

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
  setColorScheme(pref);
  persistPrefs();
}

export function openSettings() {
  _settingsOpen.set(true);
}

export function closeSettings() {
  _settingsOpen.set(false);
}

export function toggleSidebar() {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }
  _sidebarOpen.update((v) => !v);
  persistPrefs();
}

export function toggleDetailsPane() {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }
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
