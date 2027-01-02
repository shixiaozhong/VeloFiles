import * as state from "./state";
import { saveLocalSetting } from "../localSettings";
import type { SortDir, SortKey } from "../../format";
import type { LanguagePreference } from "../../i18n";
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
  PreviewTableRows,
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
  externalNavigationEnabled?: boolean;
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
  previewTableRows?: PreviewTableRows;
  previewDetailsPaneText?: boolean;
  diskTreeEnabled?: boolean;
  diskTreeMetric?: DiskTreeMetric | "age";
  diskTreeSort?: DiskTreeSort;
  diskTreeShowHidden?: boolean;
  diskTreeApparentSize?: boolean;
  diskTreeDepth?: number;
  diskTreeWorkerPreset?: DiskTreeWorkerPreset;
  pinnedShellVerbs?: PinnedShellVerb[];
  detailsColumns?: Partial<DetailsColumnWidths>;
  autoFitNameColumn?: boolean;
  onboardingCompleted?: boolean;
}

export function persistFolderLayouts() {
  void saveLocalSetting(FOLDER_LAYOUTS_KEY, state._folderLayouts());
}

// Preserve keys owned by extensions until each one has migrated its data.
let previous: Record<string, unknown> = {};
export function retainLegacyPreferences(value: SavedPrefs) {
  previous = { ...value };
}
export function legacyPreference(key: string) {
  return previous[key];
}

export function persistPrefs() {
  const payload: SavedPrefs = {
    ...previous,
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
    quickSearchEnabled: state._legacySearchOptOut() ? false : undefined,
    globalHotkeyEnabled: state._globalHotkeyEnabled(),
    globalHotkeyCombo: state._globalHotkeyCombo(),
    floatingLauncher: state._floatingLauncher(),
    minimizeToTray: state._minimizeToTray(),
    autostartOpenWindow: state._autostartOpenWindow(),
    singleWindowMode: state._singleWindowMode(),
    externalNavigationEnabled: state._externalNavigationEnabled(),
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
    previewTableRows: state._previewTableRows(),
    previewDetailsPaneText: state._previewDetailsPaneText(),
    diskTreeEnabled: state._diskTreeEnabled(),
    diskTreeMetric: state._diskTreeMetric(),
    diskTreeSort: state._diskTreeSort(),
    diskTreeShowHidden: state._diskTreeShowHidden(),
    diskTreeApparentSize: state._diskTreeApparentSize(),
    diskTreeDepth: state._diskTreeDepth(),
    diskTreeWorkerPreset: state._diskTreeWorkerPreset(),
    pinnedShellVerbs: state._pinnedShellVerbs(),
    detailsColumns: state._detailsColumnWidths(),
    autoFitNameColumn: state._autoFitNameColumn(),
    onboardingCompleted: state._onboardingCompleted(),
  };
  void saveLocalSetting(PREFS_KEY, payload);
}
