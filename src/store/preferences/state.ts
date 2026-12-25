// Shared signals are internal. Changes go through domain setters so they persist.
import { signal } from "nsh";
import { FileSystem } from "explorer-fs";
import type { GroupByKey, SortDir, SortKey } from "../../format";
import type { LanguagePreference } from "../../i18n";
import {
  DEFAULT_CUSTOM_ACCENT_HEX,
  DEFAULT_FONT_SIZE,
  type AccentColor,
  type ColorStyle,
  type FontFamilyPreference,
  type FontSizePreference,
  type ThemePreference,
  type DesignTheme,
  DEFAULT_DESIGN,
} from "../../ui";
import {
  type ViewMode,
  type GridIconSize,
  type IconStyle,
  type GlobalHotkeyCombo,
  type DefaultOpenLocation,
  type TerminalAppPreference,
  type DetectedTerminalApp,
  type WindowBackdropPreference,
  type DiskTreeMetric,
  type DiskTreeSort,
  type DiskTreeWorkerPreset,
  type PreviewMarkdownMode,
  type PreviewTextLimitKb,
  type PreviewModel3dCamera,
  type PreviewModel3dBackground,
  type PreviewModel3dColor,
  type PreviewModel3dProjection,
  type PreviewModel3dDetail,
  type UpdateRouteMode,
  type UpdateProxyPreset,
  type FavoriteFolder,
  type PinnedShellVerb,
  type DetailsColumnWidths,
  DEFAULT_DETAILS_COLUMN_WIDTHS,
  type FolderLayoutPref,
} from "./model";

function defaultQuickGrid(): FavoriteFolder[] {
  return FileSystem.quickAccess()
    .filter((i) => i.id !== "home")
    .slice(0, 6)
    .map((i) => ({ id: i.id, label: i.label, path: i.path }));
}

export const DEFAULT_VIEW_MODE: "details" = "details";
export const DEFAULT_GRID_SIZE: GridIconSize = "md";
export const DEFAULT_SORT_KEY: SortKey = "name";
export const DEFAULT_SORT_DIR: SortDir = "asc";
export const DEFAULT_GROUP_BY: GroupByKey = "none";
export const _folderLayouts = signal<Record<string, FolderLayoutPref>>({});
export const _rememberFolderView = signal(true);
export const _globalViewMode = signal<ViewMode>(DEFAULT_VIEW_MODE);
export const _globalGridSize = signal<GridIconSize>(DEFAULT_GRID_SIZE);
export const _showHidden = signal(false);
export const _showFileExtensions = signal(true);
export const _compactView = signal(false);
export const _iconStyle = signal<IconStyle>("system");
export const _sidebarOpen = signal(true);
export const _detailsOpen = signal(false);
export const _sidebarWidth = signal(224);
export const _detailsWidth = signal(268);
export const _designTheme = signal<DesignTheme>(DEFAULT_DESIGN);
export const _themePref = signal<ThemePreference>("system");
export const _accentColor = signal<AccentColor>("theme");
export const _customAccentColor = signal<string>(DEFAULT_CUSTOM_ACCENT_HEX);
export const _colorStyle = signal<ColorStyle>("vibrant");
export const _languagePref = signal<LanguagePreference>("system");
export const _fontFamilyPref = signal<FontFamilyPreference>("bundled");
export const _fontSizePref = signal<FontSizePreference>(DEFAULT_FONT_SIZE);
export const _systemFonts = signal<string[]>([]);
export const _systemFontsLoading = signal(false);
export const _systemFontsLoaded = signal(false);
export const _windowBackdrop = signal<WindowBackdropPreference>("window");
export const _nativeWindowBackdrop = signal<WindowBackdropPreference>("window");
export const _surfaceBackdropTranslucent = signal(true);

export const _smoothScrolling = signal(false);
export const _quickGridItems = signal<FavoriteFolder[]>(defaultQuickGrid());
export const _quickGridCustomized = signal(false);
export const _knownFoldersMigrated = signal(true);
export const _customFavorites = signal<FavoriteFolder[]>([]);
export const _quickAccessSyncStatus = signal<string>("");
export const _quickAccessSyncing = signal(false);
export const _quickSearchEnabled = signal(true);
export const _globalHotkeyEnabled = signal(false);
export const _globalHotkeyCombo = signal<GlobalHotkeyCombo>("alt+space");
export const _floatingLauncher = signal(true);
export const _minimizeToTray = signal(false);
export const _autostartOpenWindow = signal(false);
export const _singleWindowMode = signal(false);
export const _defaultOpenLocation = signal<DefaultOpenLocation>("home");
export const _terminalApp = signal<TerminalAppPreference>("system");
export const _terminalCustomPath = signal("");
export const _detectedTerminals = signal<DetectedTerminalApp[]>([]);
export const _detectedTerminalsLoading = signal(false);
export const _detectedTerminalsLoaded = signal(false);
export const _restoreTabsOnStartup = signal(true);
export const _launchAtLogin = signal<boolean | null>(null);
export const _launchAtLoginBusy = signal(false);

export const _autoCheckUpdates = signal(true);
export const _autoDownloadUpdates = signal(true);
export const _notifyOnUpdate = signal(true);
export const _showReleaseNotesAfterUpdate = signal(true);
export const _updateRouteMode = signal<UpdateRouteMode>("auto");
export const _updateProxyPreset = signal<UpdateProxyPreset>("gh-proxy.com");
export const _updateCustomProxyUrl = signal("");
export const _fileTagsEnabled = signal(true);
export const _autoCalculateFolderSizes = signal(false);
export const _previewSpaceQuickLook = signal(true);
export const _previewMediaAutoPlay = signal(true);
export const _previewMediaMuted = signal(true);
export const _previewMediaLoop = signal(true);
export const _previewCodeWrap = signal(false);
export const _previewMarkdownMode = signal<PreviewMarkdownMode>("rendered");
export const _previewTextMaxKb = signal<PreviewTextLimitKb>(512);
export const _previewDetailsPane3d = signal(false);
export const _previewDetailsPaneText = signal(false);
export const _previewModel3dCamera = signal<PreviewModel3dCamera>("iso");
export const _previewModel3dBackground = signal<PreviewModel3dBackground>("theme");
export const _previewModel3dColor = signal<PreviewModel3dColor>("blue");
export const _previewModel3dProjection = signal<PreviewModel3dProjection>("perspective");
export const _previewModel3dDetail = signal<PreviewModel3dDetail>("balanced");
export const _previewModel3dGrid = signal(true);
export const _previewModel3dWireframe = signal(false);
export const _previewModel3dAutoRotate = signal(false);
export const _diskTreeEnabled = signal(false);
export const _diskTreeMetric = signal<DiskTreeMetric>("size");
export const _diskTreeSort = signal<DiskTreeSort>("metric");
export const _diskTreeShowHidden = signal(true);
export const _diskTreeApparentSize = signal(false);
export const _diskTreeDepth = signal(2);
export const _diskTreeWorkerPreset = signal<DiskTreeWorkerPreset>("balanced");
export const _gitStatusEnabled = signal(true);
export const _gitLiveWatchEnabled = signal(true);
export const _gitExecutablePath = signal("");
export const _gitShowCleanBadge = signal(true);
export const _gitShowIgnoredBadge = signal(false);
export const _gitShowStatusBarBranch = signal(true);
export const _gitScanChildRepos = signal(true);
export const _gitLocalDrivesOnly = signal(true);
export const _gitTimeoutSecs = signal(5);
export const _gitMaxChildRepos = signal(64);
export const _gitMaxConcurrency = signal(2);
export const _pinnedShellVerbs = signal<PinnedShellVerb[]>([]);
export const _autoFitNameColumn = signal(true);
export const _detailsColumnWidths = signal<DetailsColumnWidths>({
  ...DEFAULT_DETAILS_COLUMN_WIDTHS,
});
export const _onboardingCompleted = signal(false);
export const _onboardingModalWindowId = signal<string | null>(null);
