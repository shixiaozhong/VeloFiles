import * as state from "./state";
import { batch, Storage } from "nsh";
import { FileSystem } from "explorer-fs";
import { applyLanguagePreference, isLanguagePreference } from "../../i18n";
import { logWarn } from "../../logger";
import {
  applyUiFontSize,
  isAccentColor,
  isColorStyle,
  isThemePreference,
  isDesignTheme,
  normalizeFontSizePreference,
  normalizeHexColor,
} from "../../ui";
import {
  type FavoriteFolder,
  type ShellMenuContextKind,
  type PinnedShellVerb,
  type DetailsColumnWidths,
  DEFAULT_DETAILS_COLUMN_WIDTHS,
  clampColumnWidth,
  type FolderLayoutPref,
} from "./model";
import { PREFS_KEY, FOLDER_LAYOUTS_KEY, type SavedPrefs, persistPrefs } from "./persistence";
import {
  folderLayoutKey,
  isPerFolderViewMode,
  isValidViewMode,
  isValidGridSize,
  isValidSortKey,
  isValidSortDir,
  isValidGroupBy,
  hasFolderLayoutOverride,
  defaultGroupByForKey,
} from "./fileView";
import { applyWindowBackdropTransition, applyAppearance } from "./appearance";
import { reconcileKnownFolderShortcuts } from "./shortcuts";

export let _onboardingFreshInstall = false;
export let _onboardingExplicitPending = false;

// Hydrate preferences once on startup.
export const prefsHydrated: Promise<void> = Promise.all([
  Storage.getItem(PREFS_KEY),
  Storage.getItem("explorer.updater.lastSeenVersion.v1"),
  Storage.getItem("explorer.updater.pendingReleaseNotes.v1"),
])
  .then(([raw, lastSeenVersion, pendingReleaseNotes]) => {
    if (!raw) {
      if (lastSeenVersion || pendingReleaseNotes) {
        // Existing user upgrading from a release prior to onboarding (even if they never edited prefs).
        state._onboardingCompleted.set(true);
      } else {
        _onboardingFreshInstall = true;
      }
      return;
    }
    const saved = JSON.parse(raw) as SavedPrefs;
    batch(() => {
      if (typeof saved.onboardingCompleted === "boolean") {
        state._onboardingCompleted.set(saved.onboardingCompleted);
        if (!saved.onboardingCompleted) {
          _onboardingExplicitPending = true;
        }
      } else {
        // Existing prefs created before the onboarding guide existed: do not interrupt upgraders.
        state._onboardingCompleted.set(true);
      }
      if (typeof saved.rememberFolderView === "boolean") {
        state._rememberFolderView.set(saved.rememberFolderView);
      }
      if (isValidViewMode(saved.globalViewMode)) {
        state._globalViewMode.set(saved.globalViewMode);
      }
      if (isValidGridSize(saved.globalGridSize)) {
        state._globalGridSize.set(saved.globalGridSize);
      }
      if (typeof saved.showHidden === "boolean") state._showHidden.set(saved.showHidden);
      if (typeof saved.showFileExtensions === "boolean") {
        state._showFileExtensions.set(saved.showFileExtensions);
      }
      if (typeof saved.compactView === "boolean") state._compactView.set(saved.compactView);
      if (saved.iconStyle === "lucide" || saved.iconStyle === "system")
        state._iconStyle.set(saved.iconStyle);
      if (typeof saved.sidebarOpen === "boolean") state._sidebarOpen.set(saved.sidebarOpen);
      if (
        typeof saved.sidebarWidth === "number" &&
        saved.sidebarWidth >= 180 &&
        saved.sidebarWidth <= 360
      ) {
        state._sidebarWidth.set(saved.sidebarWidth);
      }
      if (
        typeof saved.detailsWidth === "number" &&
        saved.detailsWidth >= 200 &&
        saved.detailsWidth <= 420
      ) {
        state._detailsWidth.set(saved.detailsWidth);
      }
      if (isDesignTheme(saved.designTheme)) {
        state._designTheme.set(saved.designTheme);
      }
      if (isThemePreference(saved.theme)) {
        state._themePref.set(saved.theme);
      }
      if (isAccentColor(saved.accentColor)) {
        state._accentColor.set(saved.accentColor);
      }
      const savedCustomAccent = normalizeHexColor(saved.customAccentColor);
      if (savedCustomAccent) {
        state._customAccentColor.set(savedCustomAccent);
      }
      if (isColorStyle(saved.colorStyle)) {
        state._colorStyle.set(saved.colorStyle);
      }
      if (isLanguagePreference(saved.language)) {
        state._languagePref.set(saved.language);
      }
      if (typeof saved.fontFamily === "string" && saved.fontFamily.trim().length > 0) {
        state._fontFamilyPref.set(saved.fontFamily.trim());
      }
      if (
        saved.fontSize === "system" ||
        (typeof saved.fontSize === "number" && Number.isFinite(saved.fontSize))
      ) {
        const normalized = normalizeFontSizePreference(saved.fontSize);
        state._fontSizePref.set(normalized);
        applyUiFontSize(normalized);
      }
      if (
        saved.windowBackdrop === "none" ||
        saved.windowBackdrop === "window" ||
        saved.windowBackdrop === "sidebar" ||
        saved.windowBackdrop === "popover"
      ) {
        applyWindowBackdropTransition(saved.windowBackdrop);
      }
      if (typeof saved.smoothScrolling === "boolean") {
        state._smoothScrolling.set(saved.smoothScrolling);
      }
      let hydratedGrid: FavoriteFolder[] | null = null;
      let hydratedFavorites: FavoriteFolder[] | null = null;
      if (typeof saved.quickGridCustomized === "boolean") {
        state._quickGridCustomized.set(saved.quickGridCustomized);
      }
      if (typeof saved.knownFoldersMigrated === "boolean") {
        state._knownFoldersMigrated.set(saved.knownFoldersMigrated);
      } else if (Array.isArray(saved.quickGrid)) {
        // Legacy prefs file created before Windows Known Folder resolution.
        state._knownFoldersMigrated.set(false);
      }
      if (Array.isArray(saved.quickGrid)) {
        hydratedGrid = saved.quickGrid.filter(
          (f): f is FavoriteFolder =>
            typeof f?.path === "string" &&
            f.path.length > 0 &&
            typeof f?.label === "string" &&
            f.label.length > 0,
        );
      }
      if (Array.isArray(saved.favorites)) {
        hydratedFavorites = saved.favorites.filter(
          (f): f is FavoriteFolder =>
            typeof f?.path === "string" &&
            f.path.length > 0 &&
            typeof f?.label === "string" &&
            f.label.length > 0,
        );
      }
      if (hydratedGrid !== null || hydratedFavorites !== null) {
        const reconciled = reconcileKnownFolderShortcuts(
          hydratedGrid ?? state._quickGridItems(),
          hydratedFavorites ?? state._customFavorites(),
          FileSystem.quickAccess(),
          {
            quickGridCustomized: state._quickGridCustomized(),
            knownFoldersMigrated: state._knownFoldersMigrated(),
          },
        );
        if (hydratedGrid !== null || reconciled.changed) {
          state._quickGridItems.set(reconciled.grid);
        }
        if (hydratedFavorites !== null || reconciled.changed) {
          state._customFavorites.set(reconciled.favorites);
        }
        state._knownFoldersMigrated.set(reconciled.knownFoldersMigrated);
        if (reconciled.changed) {
          persistPrefs();
        }
      }
      if (typeof saved.quickSearchEnabled === "boolean") {
        state._quickSearchEnabled.set(saved.quickSearchEnabled);
      }
      if (typeof saved.globalHotkeyEnabled === "boolean") {
        state._globalHotkeyEnabled.set(saved.globalHotkeyEnabled);
      }
      if (
        saved.globalHotkeyCombo === "alt+space" ||
        saved.globalHotkeyCombo === "ctrl+shift+space" ||
        saved.globalHotkeyCombo === "ctrl+alt+space" ||
        saved.globalHotkeyCombo === "alt+q"
      ) {
        state._globalHotkeyCombo.set(saved.globalHotkeyCombo);
      }
      if (typeof saved.floatingLauncher === "boolean") {
        state._floatingLauncher.set(saved.floatingLauncher);
      }
      if (typeof saved.minimizeToTray === "boolean") {
        state._minimizeToTray.set(saved.minimizeToTray);
      }
      if (typeof saved.autostartOpenWindow === "boolean") {
        state._autostartOpenWindow.set(saved.autostartOpenWindow);
      }
      if (typeof saved.singleWindowMode === "boolean") {
        state._singleWindowMode.set(saved.singleWindowMode);
      }
      if (
        saved.defaultOpenLocation === "home" ||
        saved.defaultOpenLocation === "desktop" ||
        saved.defaultOpenLocation === "downloads" ||
        saved.defaultOpenLocation === "documents" ||
        saved.defaultOpenLocation === "user"
      ) {
        state._defaultOpenLocation.set(saved.defaultOpenLocation);
      }
      if (typeof saved.terminalApp === "string" && saved.terminalApp.trim().length > 0) {
        state._terminalApp.set(saved.terminalApp.trim());
      }
      if (typeof saved.terminalCustomPath === "string") {
        state._terminalCustomPath.set(saved.terminalCustomPath.trim());
      }
      if (typeof saved.restoreTabsOnStartup === "boolean") {
        state._restoreTabsOnStartup.set(saved.restoreTabsOnStartup);
      }
      if (typeof saved.autoCheckUpdates === "boolean") {
        state._autoCheckUpdates.set(saved.autoCheckUpdates);
      }
      if (typeof saved.autoDownloadUpdates === "boolean") {
        state._autoDownloadUpdates.set(saved.autoDownloadUpdates);
      }
      if (typeof saved.notifyOnUpdate === "boolean") {
        state._notifyOnUpdate.set(saved.notifyOnUpdate);
      }
      if (typeof saved.showReleaseNotesAfterUpdate === "boolean") {
        state._showReleaseNotesAfterUpdate.set(saved.showReleaseNotesAfterUpdate);
      }
      if (
        saved.updateRouteMode === "auto" ||
        saved.updateRouteMode === "github" ||
        saved.updateRouteMode === "proxy"
      ) {
        state._updateRouteMode.set(saved.updateRouteMode);
      }
      if (
        saved.updateProxyPreset === "gh-proxy.com" ||
        saved.updateProxyPreset === "gh-proxy.org" ||
        saved.updateProxyPreset === "ghfast.top" ||
        saved.updateProxyPreset === "custom"
      ) {
        state._updateProxyPreset.set(saved.updateProxyPreset);
      }
      if (typeof saved.updateCustomProxyUrl === "string") {
        state._updateCustomProxyUrl.set(saved.updateCustomProxyUrl.trim());
      }
      if (typeof saved.fileTagsEnabled === "boolean") {
        state._fileTagsEnabled.set(saved.fileTagsEnabled);
      }
      if (typeof saved.autoCalculateFolderSizes === "boolean") {
        state._autoCalculateFolderSizes.set(saved.autoCalculateFolderSizes);
      }
      if (typeof saved.previewSpaceQuickLook === "boolean") {
        state._previewSpaceQuickLook.set(saved.previewSpaceQuickLook);
      }
      if (typeof saved.previewMediaAutoPlay === "boolean") {
        state._previewMediaAutoPlay.set(saved.previewMediaAutoPlay);
      }
      if (typeof saved.previewMediaMuted === "boolean") {
        state._previewMediaMuted.set(saved.previewMediaMuted);
      }
      if (typeof saved.previewMediaLoop === "boolean") {
        state._previewMediaLoop.set(saved.previewMediaLoop);
      }
      if (typeof saved.previewCodeWrap === "boolean") {
        state._previewCodeWrap.set(saved.previewCodeWrap);
      }
      if (saved.previewMarkdownMode === "rendered" || saved.previewMarkdownMode === "source") {
        state._previewMarkdownMode.set(saved.previewMarkdownMode);
      }
      if (
        saved.previewTextMaxKb === 256 ||
        saved.previewTextMaxKb === 512 ||
        saved.previewTextMaxKb === 1024 ||
        saved.previewTextMaxKb === 2048
      ) {
        state._previewTextMaxKb.set(saved.previewTextMaxKb);
      }
      if (typeof saved.previewDetailsPane3d === "boolean") {
        state._previewDetailsPane3d.set(saved.previewDetailsPane3d);
      }
      if (typeof saved.previewDetailsPaneText === "boolean") {
        state._previewDetailsPaneText.set(saved.previewDetailsPaneText);
      }
      if (
        saved.previewModel3dCamera === "iso" ||
        saved.previewModel3dCamera === "front" ||
        saved.previewModel3dCamera === "top" ||
        saved.previewModel3dCamera === "right"
      ) {
        state._previewModel3dCamera.set(saved.previewModel3dCamera);
      }
      if (
        saved.previewModel3dBackground === "theme" ||
        saved.previewModel3dBackground === "light" ||
        saved.previewModel3dBackground === "dark"
      ) {
        state._previewModel3dBackground.set(saved.previewModel3dBackground);
      }
      if (
        saved.previewModel3dColor === "blue" ||
        saved.previewModel3dColor === "clay" ||
        saved.previewModel3dColor === "amber" ||
        saved.previewModel3dColor === "teal" ||
        saved.previewModel3dColor === "silver"
      ) {
        state._previewModel3dColor.set(saved.previewModel3dColor);
      }
      if (
        saved.previewModel3dProjection === "perspective" ||
        saved.previewModel3dProjection === "orthographic"
      ) {
        state._previewModel3dProjection.set(saved.previewModel3dProjection);
      }
      if (
        saved.previewModel3dDetail === "fast" ||
        saved.previewModel3dDetail === "balanced" ||
        saved.previewModel3dDetail === "high" ||
        saved.previewModel3dDetail === "original"
      ) {
        state._previewModel3dDetail.set(saved.previewModel3dDetail);
      }
      if (typeof saved.previewModel3dGrid === "boolean") {
        state._previewModel3dGrid.set(saved.previewModel3dGrid);
      }
      if (typeof saved.previewModel3dWireframe === "boolean") {
        state._previewModel3dWireframe.set(saved.previewModel3dWireframe);
      }
      if (typeof saved.previewModel3dAutoRotate === "boolean") {
        state._previewModel3dAutoRotate.set(saved.previewModel3dAutoRotate);
      }
      if (typeof saved.diskTreeEnabled === "boolean") {
        state._diskTreeEnabled.set(saved.diskTreeEnabled);
      }
      if (saved.diskTreeMetric === "size" || saved.diskTreeMetric === "files") {
        state._diskTreeMetric.set(saved.diskTreeMetric);
      } else if (saved.diskTreeMetric === "age") {
        state._diskTreeMetric.set("size");
        state._diskTreeSort.set("oldest");
      }
      if (
        saved.diskTreeSort === "metric" ||
        saved.diskTreeSort === "oldest" ||
        saved.diskTreeSort === "newest"
      ) {
        state._diskTreeSort.set(saved.diskTreeSort);
      }
      if (typeof saved.diskTreeShowHidden === "boolean") {
        state._diskTreeShowHidden.set(saved.diskTreeShowHidden);
      }
      if (typeof saved.diskTreeApparentSize === "boolean") {
        state._diskTreeApparentSize.set(saved.diskTreeApparentSize);
      }
      if (
        typeof saved.diskTreeDepth === "number" &&
        saved.diskTreeDepth >= 1 &&
        saved.diskTreeDepth <= 3
      ) {
        state._diskTreeDepth.set(Math.round(saved.diskTreeDepth));
      }
      if (
        saved.diskTreeWorkerPreset === "miser" ||
        saved.diskTreeWorkerPreset === "balanced" ||
        saved.diskTreeWorkerPreset === "aggressive" ||
        saved.diskTreeWorkerPreset === "max"
      ) {
        state._diskTreeWorkerPreset.set(saved.diskTreeWorkerPreset);
      }
      if (typeof saved.gitStatusEnabled === "boolean") {
        state._gitStatusEnabled.set(saved.gitStatusEnabled);
      }
      if (typeof saved.gitLiveWatchEnabled === "boolean") {
        state._gitLiveWatchEnabled.set(saved.gitLiveWatchEnabled);
      }
      if (typeof saved.gitExecutablePath === "string") {
        state._gitExecutablePath.set(saved.gitExecutablePath.trim());
      }
      if (typeof saved.gitShowCleanBadge === "boolean") {
        state._gitShowCleanBadge.set(saved.gitShowCleanBadge);
      }
      if (typeof saved.gitShowIgnoredBadge === "boolean") {
        state._gitShowIgnoredBadge.set(saved.gitShowIgnoredBadge);
      }
      if (typeof saved.gitShowStatusBarBranch === "boolean") {
        state._gitShowStatusBarBranch.set(saved.gitShowStatusBarBranch);
      }
      if (typeof saved.gitScanChildRepos === "boolean") {
        state._gitScanChildRepos.set(saved.gitScanChildRepos);
      }
      if (typeof saved.gitLocalDrivesOnly === "boolean") {
        state._gitLocalDrivesOnly.set(saved.gitLocalDrivesOnly);
      }
      if (typeof saved.gitTimeoutSecs === "number" && Number.isFinite(saved.gitTimeoutSecs)) {
        state._gitTimeoutSecs.set(Math.max(1, Math.min(60, Math.round(saved.gitTimeoutSecs))));
      }
      if (typeof saved.gitMaxChildRepos === "number" && Number.isFinite(saved.gitMaxChildRepos)) {
        state._gitMaxChildRepos.set(Math.max(8, Math.min(256, Math.round(saved.gitMaxChildRepos))));
      }
      if (typeof saved.gitMaxConcurrency === "number" && Number.isFinite(saved.gitMaxConcurrency)) {
        state._gitMaxConcurrency.set(Math.max(1, Math.min(4, Math.round(saved.gitMaxConcurrency))));
      }
      if (Array.isArray(saved.pinnedShellVerbs)) {
        const cleanVerbs = saved.pinnedShellVerbs
          .filter(
            (v): v is PinnedShellVerb =>
              typeof v?.key === "string" &&
              v.key.length > 0 &&
              typeof v?.label === "string" &&
              v.label.length > 0,
          )
          .map((v) => ({
            key: v.key,
            label: v.label,
            iconUri: typeof v.iconUri === "string" && v.iconUri.length > 0 ? v.iconUri : undefined,
            shortcut:
              typeof v.shortcut === "string" && v.shortcut.length > 0 ? v.shortcut : undefined,
            hasSubmenu: typeof v.hasSubmenu === "boolean" ? v.hasSubmenu : undefined,
            absentContexts: Array.isArray(v.absentContexts)
              ? v.absentContexts.filter(
                  (c): c is ShellMenuContextKind =>
                    c === "file" || c === "dir" || c === "background",
                )
              : undefined,
          }));
        state._pinnedShellVerbs.set(cleanVerbs);
      }
      if (saved.detailsColumns && typeof saved.detailsColumns === "object") {
        const next: DetailsColumnWidths = { ...DEFAULT_DETAILS_COLUMN_WIDTHS };
        for (const col of ["name", "modified", "kind", "size"] as const) {
          const val = saved.detailsColumns[col];
          if (typeof val === "number" && Number.isFinite(val)) {
            next[col] = clampColumnWidth(col, val);
          }
        }
        state._detailsColumnWidths.set(next);
        state._autoFitNameColumn.set(
          saved.autoFitNameColumn ?? next.name === DEFAULT_DETAILS_COLUMN_WIDTHS.name,
        );
      }
    });
    applyAppearance(state._themePref(), state._accentColor(), state._fontFamilyPref());
    if (isLanguagePreference(saved.language)) {
      applyLanguagePreference(saved.language);
    }
  })
  .catch((err) => {
    logWarn("prefs", "Failed to hydrate preferences", err);
  });

void Storage.getItem(FOLDER_LAYOUTS_KEY)
  .then((raw) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, FolderLayoutPref>;
    if (!parsed || typeof parsed !== "object") return;
    const clean: Record<string, FolderLayoutPref> = {};
    for (const [rawKey, pref] of Object.entries(parsed)) {
      const key = folderLayoutKey(rawKey);
      if (!key || !pref || typeof pref !== "object") continue;
      const entry: FolderLayoutPref = {};
      if (isPerFolderViewMode(pref.viewMode)) entry.viewMode = pref.viewMode;
      if (isValidGridSize(pref.gridSize)) entry.gridSize = pref.gridSize;
      if (isValidSortKey(pref.sortKey)) entry.sortKey = pref.sortKey;
      if (isValidSortDir(pref.sortDir)) entry.sortDir = pref.sortDir;
      if (isValidGroupBy(pref.groupBy) && pref.groupBy !== defaultGroupByForKey(key)) {
        entry.groupBy = pref.groupBy;
      }
      if (hasFolderLayoutOverride(entry)) {
        clean[key] = entry;
      }
    }
    // Preserve any overrides modified before hydration finished.
    state._folderLayouts.update((current) => ({ ...clean, ...current }));
  })
  .catch((err) => {
    logWarn("prefs", "Failed to hydrate folder layouts", err);
  });
