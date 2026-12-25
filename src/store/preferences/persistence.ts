import * as state from "./state";
import { Storage } from "nsh";
import type { SortDir, SortKey } from "../../format";
import type { LanguagePreference } from "../../i18n";
import { logWarn } from "../../logger";
import type {
  AccentColor,
  ColorStyle,
  FontFamilyPreference,
  FontSizePreference,
  ThemePreference,
  DesignTheme,
} from "../../ui";
import type {
  ViewMode,
  GridIconSize,
  IconStyle,
  GlobalHotkeyCombo,
  DefaultOpenLocation,
  TerminalAppPreference,
  WindowBackdropPreference,
  DiskTreeMetric,
  DiskTreeSort,
  DiskTreeWorkerPreset,
  PreviewMarkdownMode,
  PreviewTextLimitKb,
  PreviewModel3dCamera,
  PreviewModel3dBackground,
  PreviewModel3dColor,
  PreviewModel3dProjection,
  PreviewModel3dDetail,
  UpdateRouteMode,
  UpdateProxyPreset,
  FavoriteFolder,
  PinnedShellVerb,
  DetailsColumnWidths,
} from "./model";

export const PREFS_KEY = "explorer.prefs.v1";
export const FOLDER_LAYOUTS_KEY = "explorer.folderLayouts.v1";
export const MAX_FOLDER_LAYOUTS = 500;

export interface SavedPrefs {
  viewMode?: ViewMode;
  globalViewMode?: ViewMode;
  globalGridSize?: GridIconSize;
  rememberFolderView?: boolean;
  sortKey?: SortKey;
  sortDir?: SortDir;
  showHidden?: boolean;
  showFileExtensions?: boolean;
  compactView?: boolean;
  iconStyle?: IconStyle;
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  detailsWidth?: number;
  designTheme?: DesignTheme;
  theme?: ThemePreference;
  accentColor?: AccentColor;
  customAccentColor?: string;
  colorStyle?: ColorStyle;
  language?: LanguagePreference;
  fontFamily?: FontFamilyPreference;
  fontSize?: FontSizePreference;
  windowBackdrop?: WindowBackdropPreference;
  smoothScrolling?: boolean;
  quickGrid?: FavoriteFolder[];
  quickGridCustomized?: boolean;
  knownFoldersMigrated?: boolean;
  favorites?: FavoriteFolder[];
  quickSearchEnabled?: boolean;
  globalHotkeyEnabled?: boolean;
  globalHotkeyCombo?: GlobalHotkeyCombo;
  floatingLauncher?: boolean;
  minimizeToTray?: boolean;
  autostartOpenWindow?: boolean;
  singleWindowMode?: boolean;
  defaultOpenLocation?: DefaultOpenLocation;
  terminalApp?: TerminalAppPreference;
  terminalCustomPath?: string;
  restoreTabsOnStartup?: boolean;
  autoCheckUpdates?: boolean;
  autoDownloadUpdates?: boolean;
  notifyOnUpdate?: boolean;
  showReleaseNotesAfterUpdate?: boolean;
  updateRouteMode?: UpdateRouteMode;
  updateProxyPreset?: UpdateProxyPreset;
  updateCustomProxyUrl?: string;
  fileTagsEnabled?: boolean;
  autoCalculateFolderSizes?: boolean;
  previewSpaceQuickLook?: boolean;
  previewMediaAutoPlay?: boolean;
  previewMediaMuted?: boolean;
  previewMediaLoop?: boolean;
  previewCodeWrap?: boolean;
  previewMarkdownMode?: PreviewMarkdownMode;
  previewTextMaxKb?: PreviewTextLimitKb;
  previewDetailsPane3d?: boolean;
  previewDetailsPaneText?: boolean;
  previewModel3dCamera?: PreviewModel3dCamera;
  previewModel3dBackground?: PreviewModel3dBackground;
  previewModel3dColor?: PreviewModel3dColor;
  previewModel3dProjection?: PreviewModel3dProjection;
  previewModel3dDetail?: PreviewModel3dDetail;
  previewModel3dGrid?: boolean;
  previewModel3dWireframe?: boolean;
  previewModel3dAutoRotate?: boolean;
  diskTreeEnabled?: boolean;
  diskTreeMetric?: DiskTreeMetric | "age";
  diskTreeSort?: DiskTreeSort;
  diskTreeShowHidden?: boolean;
  diskTreeApparentSize?: boolean;
  diskTreeDepth?: number;
  diskTreeWorkerPreset?: DiskTreeWorkerPreset;
  gitStatusEnabled?: boolean;
  gitLiveWatchEnabled?: boolean;
  gitExecutablePath?: string;
  gitShowCleanBadge?: boolean;
  gitShowIgnoredBadge?: boolean;
  gitShowStatusBarBranch?: boolean;
  gitScanChildRepos?: boolean;
  gitLocalDrivesOnly?: boolean;
  gitTimeoutSecs?: number;
  gitMaxChildRepos?: number;
  gitMaxConcurrency?: number;
  pinnedShellVerbs?: PinnedShellVerb[];
  detailsColumns?: Partial<DetailsColumnWidths>;
  autoFitNameColumn?: boolean;
  onboardingCompleted?: boolean;
}

export function persistFolderLayouts() {
  void Storage.setItem(FOLDER_LAYOUTS_KEY, JSON.stringify(state._folderLayouts())).catch(() => {});
}

export function persistPrefs() {
  const payload: SavedPrefs = {
    globalViewMode: state._globalViewMode(),
    globalGridSize: state._globalGridSize(),
    rememberFolderView: state._rememberFolderView(),
    showHidden: state._showHidden(),
    showFileExtensions: state._showFileExtensions(),
    compactView: state._compactView(),
    iconStyle: state._iconStyle(),
    sidebarOpen: state._sidebarOpen(),
    sidebarWidth: state._sidebarWidth(),
    detailsWidth: state._detailsWidth(),
    designTheme: state._designTheme(),
    theme: state._themePref(),
    accentColor: state._accentColor(),
    customAccentColor: state._customAccentColor(),
    colorStyle: state._colorStyle(),
    language: state._languagePref(),
    fontFamily: state._fontFamilyPref(),
    fontSize: state._fontSizePref(),
    windowBackdrop: state._windowBackdrop(),
    smoothScrolling: state._smoothScrolling(),
    quickGrid: state._quickGridItems(),
    quickGridCustomized: state._quickGridCustomized(),
    knownFoldersMigrated: state._knownFoldersMigrated(),
    favorites: state._customFavorites(),
    quickSearchEnabled: state._quickSearchEnabled(),
    globalHotkeyEnabled: state._globalHotkeyEnabled(),
    globalHotkeyCombo: state._globalHotkeyCombo(),
    floatingLauncher: state._floatingLauncher(),
    minimizeToTray: state._minimizeToTray(),
    autostartOpenWindow: state._autostartOpenWindow(),
    singleWindowMode: state._singleWindowMode(),
    defaultOpenLocation: state._defaultOpenLocation(),
    terminalApp: state._terminalApp(),
    terminalCustomPath: state._terminalCustomPath(),
    restoreTabsOnStartup: state._restoreTabsOnStartup(),
    autoCheckUpdates: state._autoCheckUpdates(),
    autoDownloadUpdates: state._autoDownloadUpdates(),
    notifyOnUpdate: state._notifyOnUpdate(),
    showReleaseNotesAfterUpdate: state._showReleaseNotesAfterUpdate(),
    updateRouteMode: state._updateRouteMode(),
    updateProxyPreset: state._updateProxyPreset(),
    updateCustomProxyUrl: state._updateCustomProxyUrl(),
    fileTagsEnabled: state._fileTagsEnabled(),
    autoCalculateFolderSizes: state._autoCalculateFolderSizes(),
    previewSpaceQuickLook: state._previewSpaceQuickLook(),
    previewMediaAutoPlay: state._previewMediaAutoPlay(),
    previewMediaMuted: state._previewMediaMuted(),
    previewMediaLoop: state._previewMediaLoop(),
    previewCodeWrap: state._previewCodeWrap(),
    previewMarkdownMode: state._previewMarkdownMode(),
    previewTextMaxKb: state._previewTextMaxKb(),
    previewDetailsPane3d: state._previewDetailsPane3d(),
    previewDetailsPaneText: state._previewDetailsPaneText(),
    previewModel3dCamera: state._previewModel3dCamera(),
    previewModel3dBackground: state._previewModel3dBackground(),
    previewModel3dColor: state._previewModel3dColor(),
    previewModel3dProjection: state._previewModel3dProjection(),
    previewModel3dDetail: state._previewModel3dDetail(),
    previewModel3dGrid: state._previewModel3dGrid(),
    previewModel3dWireframe: state._previewModel3dWireframe(),
    previewModel3dAutoRotate: state._previewModel3dAutoRotate(),
    diskTreeEnabled: state._diskTreeEnabled(),
    diskTreeMetric: state._diskTreeMetric(),
    diskTreeSort: state._diskTreeSort(),
    diskTreeShowHidden: state._diskTreeShowHidden(),
    diskTreeApparentSize: state._diskTreeApparentSize(),
    diskTreeDepth: state._diskTreeDepth(),
    diskTreeWorkerPreset: state._diskTreeWorkerPreset(),
    gitStatusEnabled: state._gitStatusEnabled(),
    gitLiveWatchEnabled: state._gitLiveWatchEnabled(),
    gitExecutablePath: state._gitExecutablePath(),
    gitShowCleanBadge: state._gitShowCleanBadge(),
    gitShowIgnoredBadge: state._gitShowIgnoredBadge(),
    gitShowStatusBarBranch: state._gitShowStatusBarBranch(),
    gitScanChildRepos: state._gitScanChildRepos(),
    gitLocalDrivesOnly: state._gitLocalDrivesOnly(),
    gitTimeoutSecs: state._gitTimeoutSecs(),
    gitMaxChildRepos: state._gitMaxChildRepos(),
    gitMaxConcurrency: state._gitMaxConcurrency(),
    pinnedShellVerbs: state._pinnedShellVerbs(),
    detailsColumns: state._detailsColumnWidths(),
    autoFitNameColumn: state._autoFitNameColumn(),
    onboardingCompleted: state._onboardingCompleted(),
  };
  void Storage.setItem(PREFS_KEY, JSON.stringify(payload)).catch((err) => {
    logWarn("prefs", "Failed to persist preferences", err);
  });
}
