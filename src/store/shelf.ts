// Cross-folder File Shelf (staging area) for collecting files before moving or copying them together.
import { batch, computed, LayoutAnimation, reduceMotion, signal } from "nsh";
import { FileSystem, type FileEntry, type TransferKind } from "explorer-fs";
import { isArchiveView } from "../archivePath";
import { folderTitleFromPath } from "../format";
import { t } from "../i18n";
import { captureActionOrigin, showNotice, type ActionOrigin } from "./actionsCore";
import { transferEntries } from "./actionsTransfer";
import { currentPath, isNonDirectoryPath, isVirtualView, selectedEntries } from "./tabs";
import { currentWindowId } from "./windows";

export const SHELF_DROP_SENTINEL = "__shelf__";

export interface ShelfItem {
  entry: FileEntry;
  parentPath: string;
}

const _shelfItems = signal<ShelfItem[]>([]);
const _shelfOpenByWindow = signal<Record<string, boolean>>({});

function normalizeShelfKey(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) return `${clean.toLowerCase()}\\`;
  return clean.toLowerCase();
}

function isStageablePath(path: string): boolean {
  return Boolean(path) && !isVirtualView(path) && !isArchiveView(path);
}

function animateShelfLayout() {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext({ duration: 200 });
  }
}

export const shelfItems = () => _shelfItems();
export const shelfCount = computed(() => _shelfItems().length);
export const shelfTotalBytes = computed(() =>
  _shelfItems().reduce((acc, item) => acc + (item.entry.isDir ? 0 : item.entry.size), 0),
);
export const shelfOpen = (windowId?: string) =>
  Boolean(_shelfOpenByWindow()[windowId ?? currentWindowId()]);

export function isInShelf(path: string): boolean {
  const key = normalizeShelfKey(path);
  return _shelfItems().some((item) => normalizeShelfKey(item.entry.path) === key);
}

export function openShelf(windowId?: string) {
  const winId = windowId ?? currentWindowId();
  if (!_shelfOpenByWindow()[winId]) {
    animateShelfLayout();
    _shelfOpenByWindow.update((cur) => ({ ...cur, [winId]: true }));
  }
}

export function closeShelf(windowId?: string) {
  const winId = windowId ?? currentWindowId();
  if (_shelfOpenByWindow()[winId]) {
    animateShelfLayout();
    _shelfOpenByWindow.update((cur) => {
      if (!cur[winId]) return cur;
      const next = { ...cur };
      delete next[winId];
      return next;
    });
  }
}

export function toggleShelf(windowId?: string) {
  const winId = windowId ?? currentWindowId();
  animateShelfLayout();
  _shelfOpenByWindow.update((cur) => {
    const next = { ...cur };
    if (next[winId]) {
      delete next[winId];
    } else {
      next[winId] = true;
    }
    return next;
  });
}

export function cleanupWindowShelf(windowId: string) {
  _shelfOpenByWindow.update((cur) => {
    if (!cur[windowId]) return cur;
    const next = { ...cur };
    delete next[windowId];
    return next;
  });
}

export function addEntriesToShelf(
  entries: FileEntry[],
  origin: ActionOrigin = captureActionOrigin(),
): number {
  const valid = entries.filter((e) => isStageablePath(e.path));
  if (valid.length === 0) return 0;

  const existingKeys = new Set(_shelfItems().map((item) => normalizeShelfKey(item.entry.path)));
  const additions: ShelfItem[] = [];
  for (const entry of valid) {
    const key = normalizeShelfKey(entry.path);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    additions.push({
      entry,
      parentPath: FileSystem.parentDir(entry.path) ?? "",
    });
  }

  if (additions.length === 0) {
    openShelf(origin.windowId);
    showNotice(t("shelf.alreadyInShelf"), false, origin.ui);
    return 0;
  }

  if (!_shelfOpenByWindow()[origin.windowId]) {
    animateShelfLayout();
  }
  batch(() => {
    _shelfItems.update((cur) => [...cur, ...additions]);
    _shelfOpenByWindow.update((cur) => ({ ...cur, [origin.windowId]: true }));
  });
  showNotice(
    additions.length === 1
      ? t("shelf.addedOne", { name: additions[0].entry.name })
      : t("shelf.addedMany", { count: additions.length }),
    false,
    origin.ui,
  );
  return additions.length;
}

export function addSelectedToShelf(): number {
  return addEntriesToShelf(selectedEntries(), captureActionOrigin());
}

export async function addPathsToShelf(
  paths: string[],
  origin: ActionOrigin = captureActionOrigin(),
): Promise<number> {
  const stageable = paths.filter(isStageablePath);
  if (stageable.length === 0) return 0;

  const existingKeys = new Set(_shelfItems().map((item) => normalizeShelfKey(item.entry.path)));
  const missing = stageable.filter((p) => !existingKeys.has(normalizeShelfKey(p)));
  if (missing.length === 0) {
    openShelf(origin.windowId);
    showNotice(t("shelf.alreadyInShelf"), false, origin.ui);
    return 0;
  }

  let entries: FileEntry[] = [];
  try {
    entries = await FileSystem.statEntries(missing);
  } catch {
    entries = [];
  }

  const statMap = new Map(entries.map((e) => [normalizeShelfKey(e.path), e]));
  const resolved: FileEntry[] = missing.map((p) => {
    const found = statMap.get(normalizeShelfKey(p));
    if (found) return found;
    const name = folderTitleFromPath(p);
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    return {
      name,
      path: p,
      isDir: false,
      isHidden: false,
      size: 0,
      modifiedMs: 0,
      extension: ext,
      kind: "file",
    };
  });

  return addEntriesToShelf(resolved, origin);
}

export function removeFromShelf(path: string) {
  const key = normalizeShelfKey(path);
  _shelfItems.update((cur) => cur.filter((item) => normalizeShelfKey(item.entry.path) !== key));
}

export function clearShelf() {
  _shelfItems.set([]);
}

export async function transferShelfToCurrentDir(kind: TransferKind): Promise<void> {
  const items = _shelfItems();
  if (items.length === 0) return;
  const origin = captureActionOrigin();
  const dest = currentPath();
  if (!dest || isNonDirectoryPath(dest)) {
    showNotice(t("shelf.openFolderToTransfer"), true, origin.ui);
    return;
  }

  const paths = items.map((item) => item.entry.path);
  const result = await transferEntries(kind, paths, dest, origin);
  if (kind === "move" && result.completed.length > 0) {
    const movedKeys = new Set(result.completed.map((pair) => normalizeShelfKey(pair.from)));
    const remaining = _shelfItems().filter(
      (item) => !movedKeys.has(normalizeShelfKey(item.entry.path)),
    );
    batch(() => {
      _shelfItems.set(remaining);
      if (remaining.length === 0) {
        _shelfOpenByWindow.set({});
      }
    });
  }
}
