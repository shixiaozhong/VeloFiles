// Pure helpers for Directory Opus–style Flat View (relative paths, grouped DFS ordering, folder grouping).
import type { FileEntry } from "explorer-fs";
import { folderTitleFromPath, sortEntries, type EntryGroup, type SortDir, type SortKey } from "../../format";

export const DEFAULT_FLAT_VIEW_MAX_ENTRIES = 20_000;

function normalizeKey(path: string): string {
  return path.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function parentKeyOf(path: string): string {
  const norm = normalizeKey(path);
  const idx = norm.lastIndexOf("\\");
  if (idx <= 0) return "";
  return norm.slice(0, idx);
}

/**
 * Returns the relative parent folder path of `entryPath` under `rootPath` (e.g. `""` for direct
 * children of `rootPath`, `"PSD"` for `<root>\PSD\a.psd`, `"a\\b"` for `<root>\a\b\c.png`).
 */
export function relativeParentPath(rootPath: string, entryPath: string): string {
  const rootNorm = rootPath.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  const rootLower = rootNorm.toLowerCase();
  const entryClean = entryPath.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  const lastSlash = entryClean.lastIndexOf("\\");
  if (lastSlash < 0) return "";
  const parent = entryClean.slice(0, lastSlash);
  const parentLower = parent.toLowerCase();
  if (parentLower === rootLower) return "";
  const prefix = `${rootLower}\\`;
  if (parentLower.startsWith(prefix)) {
    return parent.slice(prefix.length);
  }
  return parent;
}

/** Returns 0-based indentation depth beneath `rootPath` (0 for direct children, 1 for grandchildren, ...). */
export function flatViewEntryDepth(rootPath: string, entryPath: string): number {
  const rel = relativeParentPath(rootPath, entryPath);
  if (!rel) return 0;
  return rel.split("\\").filter(Boolean).length;
}

/**
 * Orders Flat View entries in Directory Opus "Grouped" DFS order:
 * each folder is immediately followed by its sorted descendants at `depth + 1` (pure indentation,
 * no disclosure triangles). When `searchQuery` is non-empty, keeps matching entries plus any
 * ancestor directory entries present in `entries` so matches stay visually nested under their parent.
 */
export function buildGroupedFlatEntries(
  rootPath: string,
  entries: readonly FileEntry[],
  sortKey: SortKey,
  sortDir: SortDir,
  searchQuery: string,
  sizeLookup?: (entry: FileEntry) => number | null,
): { entries: FileEntry[]; depths: Map<string, number> } {
  const rootKey = normalizeKey(rootPath);
  const q = searchQuery.trim().toLowerCase();

  let filtered: readonly FileEntry[] = entries;
  if (q) {
    const dirByKey = new Map<string, FileEntry>();
    for (const e of entries) {
      if (e.isDir) dirByKey.set(normalizeKey(e.path), e);
    }
    const keep = new Set<string>();
    for (const e of entries) {
      if (!e.name.toLowerCase().includes(q)) continue;
      const key = normalizeKey(e.path);
      keep.add(key);
      // Retain ancestor folders present in the listing so matched files keep their context.
      let pKey = parentKeyOf(e.path);
      while (pKey && pKey !== rootKey) {
        if (keep.has(pKey)) break;
        if (dirByKey.has(pKey)) keep.add(pKey);
        const next = parentKeyOf(pKey);
        if (next === pKey) break;
        pKey = next;
      }
    }
    filtered = entries.filter((e) => keep.has(normalizeKey(e.path)));
  }

  const childrenByParent = new Map<string, FileEntry[]>();
  const dirKeys = new Set<string>();
  for (const e of filtered) {
    const key = normalizeKey(e.path);
    if (e.isDir) dirKeys.add(key);
    const pKey = parentKeyOf(e.path);
    let bucket = childrenByParent.get(pKey);
    if (!bucket) {
      bucket = [];
      childrenByParent.set(pKey, bucket);
    }
    bucket.push(e);
  }

  const ordered: FileEntry[] = [];
  const depths = new Map<string, number>();
  const visited = new Set<string>();

  function emitChildren(parentKey: string, depth: number): void {
    const raw = childrenByParent.get(parentKey);
    if (!raw || raw.length === 0) return;
    const sorted = sortEntries(raw, sortKey, sortDir, sizeLookup);
    for (const item of sorted) {
      const itemKey = normalizeKey(item.path);
      if (visited.has(itemKey)) continue;
      visited.add(itemKey);
      ordered.push(item);
      depths.set(itemKey, depth);
      if (item.isDir) {
        emitChildren(itemKey, depth + 1);
      }
    }
  }

  emitChildren(rootKey, 0);

  // Gracefully append any orphan entries (e.g. if a parent dir was excluded or truncated).
  if (ordered.length < filtered.length) {
    const orphans = filtered.filter((e) => !visited.has(normalizeKey(e.path)));
    for (const item of sortEntries(orphans, sortKey, sortDir, sizeLookup)) {
      const itemKey = normalizeKey(item.path);
      if (visited.has(itemKey)) continue;
      visited.add(itemKey);
      ordered.push(item);
      depths.set(itemKey, flatViewEntryDepth(rootPath, item.path));
    }
  }

  return { entries: ordered, depths };
}

/**
 * Groups Flat View entries by relative parent folder for Grid and Compact List views
 * when `flatView === "grouped"`.
 */
export function groupFlatEntriesByFolder(
  rootPath: string,
  entries: readonly FileEntry[],
): EntryGroup[] {
  const nonEmptyDirs = new Set<string>();
  for (const e of entries) {
    const rel = relativeParentPath(rootPath, e.path);
    if (rel) nonEmptyDirs.add(rel.toLowerCase());
  }

  const buckets = new Map<string, { label: string; items: FileEntry[] }>();
  for (const e of entries) {
    if (e.isDir) {
      // Skip folders that already appear as group headers for child items.
      const relSelf = (() => {
        const rootLower = rootPath.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
        const selfClean = e.path.trim().replace(/\//g, "\\").replace(/\\+$/, "");
        const prefix = `${rootLower}\\`;
        return selfClean.toLowerCase().startsWith(prefix)
          ? selfClean.slice(prefix.length).toLowerCase()
          : selfClean.toLowerCase();
      })();
      if (nonEmptyDirs.has(relSelf)) continue;
    }
    const rel = relativeParentPath(rootPath, e.path);
    const id = rel.toLowerCase();
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = {
        label: rel || folderTitleFromPath(rootPath),
        items: [],
      };
      buckets.set(id, bucket);
    }
    bucket.items.push(e);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => {
      if (a === "" && b !== "") return -1;
      if (b === "" && a !== "") return 1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    })
    .map(([id, bucket]) => ({
      id: id || "__root__",
      label: bucket.label,
      items: bucket.items,
    }));
}
