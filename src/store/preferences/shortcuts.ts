import { batch } from "nsh";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { folderTitleFromPath } from "../../format";
import { t } from "../../i18n";
import type { FavoriteFolder, ShortcutZone } from "./model";
import {
  _quickGridItems,
  _quickGridCustomized,
  _customFavorites,
  _quickAccessSyncStatus,
  _quickAccessSyncing,
} from "./state";
import { persistPrefs } from "./persistence";
import { invalidateDownloadsLayoutKey } from "./fileView";

const KNOWN_USER_FOLDER_IDS = new Set([
  "desktop",
  "downloads",
  "documents",
  "pictures",
  "music",
  "videos",
]);

/**
 * Keeps persisted sidebar known-folder shortcuts (`desktop`, `downloads`, `documents`,
 * `pictures`, `music`, `videos`) aligned with Windows' current Known Folder locations
 * (e.g. after relocating folders to D:\ or OneDrive). Also performs a one-time backfill
 * for legacy un-customized configs that missed relocated folders before Known Folder support.
 */
export function reconcileKnownFolderShortcuts(
  grid: readonly FavoriteFolder[],
  favorites: readonly FavoriteFolder[],
  quickAccess: readonly { id: string; label: string; path: string }[],
  options: { quickGridCustomized: boolean; knownFoldersMigrated: boolean },
): {
  grid: FavoriteFolder[];
  favorites: FavoriteFolder[];
  changed: boolean;
  knownFoldersMigrated: boolean;
} {
  const knownById = new Map<string, { id: string; label: string; path: string }>();
  const orderedKnown: { id: string; label: string; path: string }[] = [];
  for (const item of quickAccess) {
    if (KNOWN_USER_FOLDER_IDS.has(item.id) && item.path) {
      knownById.set(item.id, item);
      orderedKnown.push(item);
    }
  }

  let changed = false;
  const syncList = (items: readonly FavoriteFolder[]): FavoriteFolder[] =>
    items.map((item) => {
      if (!item.id) return item;
      const latest = knownById.get(item.id);
      if (!latest) return item;
      if (normalizeFavPath(item.path) !== normalizeFavPath(latest.path)) {
        changed = true;
        return { ...item, path: latest.path };
      }
      return item;
    });

  const nextGrid = syncList(grid);
  const nextFavorites = syncList(favorites);
  let migrated = options.knownFoldersMigrated;

  if (!options.quickGridCustomized && !migrated && orderedKnown.length > 0) {
    migrated = true;
    changed = true;
    const existingIds = new Set<string>();
    const existingPaths = new Set<string>();
    for (const item of [...nextGrid, ...nextFavorites]) {
      if (item.id) existingIds.add(item.id);
      existingPaths.add(normalizeFavPath(item.path));
    }
    const missing = orderedKnown.filter(
      (item) => !existingIds.has(item.id) && !existingPaths.has(normalizeFavPath(item.path)),
    );
    for (const item of missing) {
      if (nextGrid.length >= 6) break;
      nextGrid.push({ id: item.id, label: item.label, path: item.path });
    }
  }

  return {
    grid: nextGrid,
    favorites: nextFavorites,
    changed,
    knownFoldersMigrated: migrated,
  };
}

function normalizeFavPath(path: string): string {
  return path.replace(/[\\/]+$/, "").toLowerCase();
}

/** Reads Windows Quick Access pinned folders and imports them into local Storage favorites. */
export async function syncWindowsQuickAccessNow(): Promise<number> {
  if (_quickAccessSyncing()) return 0;
  _quickAccessSyncing.set(true);
  _quickAccessSyncStatus.set(t("settings.quickAccess.syncing"));
  try {
    const items = await OsShell.windowsQuickAccess();
    const standardKeys = new Set(FileSystem.quickAccess().map((i) => normalizeFavPath(i.path)));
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
        toAdd.length === 1
          ? t("settings.quickAccess.syncedOne")
          : t("settings.quickAccess.syncedMany", { count: toAdd.length }),
      );
    } else {
      _quickAccessSyncStatus.set(t("settings.quickAccess.upToDate"));
    }
    return toAdd.length;
  } catch (err) {
    _quickAccessSyncStatus.set(t("settings.quickAccess.syncFailed", { error: String(err) }));
    return 0;
  } finally {
    _quickAccessSyncing.set(false);
  }
}

export const quickGridItems = () => _quickGridItems();
export const customFavorites = () => _customFavorites();
export const quickAccessSyncStatus = () => _quickAccessSyncStatus();
export const quickAccessSyncing = () => _quickAccessSyncing();

/**
 * Re-queries Windows Known Folders (`FileSystem.quickAccess()`) at runtime and updates any
 * relocated system folder paths in the Sidebar quick grid and Favorites without requiring restart.
 */
export function refreshKnownFolderShortcuts(): boolean {
  try {
    const latest = FileSystem.quickAccess();
    invalidateDownloadsLayoutKey();
    const reconciled = reconcileKnownFolderShortcuts(
      _quickGridItems(),
      _customFavorites(),
      latest,
      {
        quickGridCustomized: true,
        knownFoldersMigrated: true,
      },
    );
    if (!reconciled.changed) return false;
    batch(() => {
      _quickGridItems.set(reconciled.grid);
      _customFavorites.set(reconciled.favorites);
    });
    persistPrefs();
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the latest target path when clicking a Sidebar/Home shortcut. For Windows known user
 * folders (`desktop`, `downloads`, `documents`, `pictures`, `music`, `videos`), refreshes live
 * from the OS first so relocating or restoring defaults takes effect immediately without restart.
 */
export function resolveShortcutNavigationPath(item: FavoriteFolder): string {
  if (!item.id || !KNOWN_USER_FOLDER_IDS.has(item.id)) {
    return item.path;
  }
  refreshKnownFolderShortcuts();
  const match =
    _quickGridItems().find((f) => f.id === item.id) ??
    _customFavorites().find((f) => f.id === item.id);
  return match?.path || item.path;
}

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
      _quickGridCustomized.set(true);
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
      _quickGridCustomized.set(true);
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
