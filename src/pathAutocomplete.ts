import type { FileEntry } from "explorer-fs";
import type { DriveInfo } from "os-shell";
import { folderTitleFromPath } from "./format";

export type ParsedPathDraft =
  | { kind: "drives"; prefix: string }
  | { kind: "dir"; dir: string; prefix: string };

export interface PathSuggestion {
  label: string;
  path: string;
  kind: "folder" | "drive" | "recent";
  detail?: string;
}

/** Appends a single backslash separator so typing or Tab-completing can continue into children. */
export function ensureTrailingSep(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean) return "\\";
  return `${clean}\\`;
}

/** Parses the user's current address-bar draft into parent directory + typed child prefix. */
export function parsePathDraft(rawDraft: string): ParsedPathDraft {
  const normalized = rawDraft.trimStart().replace(/\//g, "\\");
  const lastSep = normalized.lastIndexOf("\\");
  if (lastSep === -1) {
    return { kind: "drives", prefix: normalized.toLowerCase() };
  }
  const rawDir = normalized.slice(0, lastSep);
  const prefix = normalized.slice(lastSep + 1);
  const dir = /^[a-zA-Z]:$/.test(rawDir)
    ? `${rawDir}\\`
    : rawDir === ""
      ? "\\"
      : rawDir;
  return { kind: "dir", dir, prefix };
}

/** Filters directory entries to matching subfolders (prefix matches ranked before substring matches). */
export function filterDirSuggestions(
  entries: readonly FileEntry[],
  prefix: string,
  limit = 10,
): PathSuggestion[] {
  const dirs = entries.filter((e) => e.isDir);
  const p = prefix.trim().toLowerCase();
  const byName = (a: FileEntry, b: FileEntry) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

  let ranked: FileEntry[];
  if (!p) {
    ranked = dirs.slice().sort(byName);
  } else {
    const starts: FileEntry[] = [];
    const contains: FileEntry[] = [];
    for (const d of dirs) {
      const lower = d.name.toLowerCase();
      if (lower.startsWith(p)) {
        starts.push(d);
      } else if (lower.includes(p)) {
        contains.push(d);
      }
    }
    starts.sort(byName);
    contains.sort(byName);
    ranked = [...starts, ...contains];
  }

  return ranked.slice(0, limit).map((d) => ({
    label: d.name,
    path: d.path,
    kind: "folder",
  }));
}

/** Filters mounted drives and recent locations when no backslash has been entered yet. */
export function filterDriveAndRecentSuggestions(
  driveList: readonly DriveInfo[],
  recentList: readonly string[],
  prefix: string,
  limit = 10,
): PathSuggestion[] {
  const p = prefix.trim().toLowerCase();
  const seen = new Set<string>();
  const out: PathSuggestion[] = [];

  const pushUnique = (item: PathSuggestion) => {
    const key = item.path.replace(/[\\/]+$/, "").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const d of driveList) {
    const mount = d.path;
    const label = d.label || mount;
    if (!p || mount.toLowerCase().includes(p) || label.toLowerCase().includes(p)) {
      pushUnique({ label, path: mount, kind: "drive", detail: mount });
    }
    if (out.length >= limit) return out;
  }

  for (const r of recentList) {
    const title = folderTitleFromPath(r);
    if (!p || r.toLowerCase().includes(p) || title.toLowerCase().includes(p)) {
      pushUnique({ label: title, path: r, kind: "recent", detail: r });
    }
    if (out.length >= limit) return out;
  }

  return out;
}

/** Computes the next address-bar draft string when the user presses Tab. */
export function computeTabCompletion(
  rawDraft: string,
  suggestions: readonly PathSuggestion[],
  selectedIndex: number,
): string | null {
  if (suggestions.length === 0) return null;
  if (selectedIndex >= 0 && selectedIndex < suggestions.length) {
    return ensureTrailingSep(suggestions[selectedIndex].path);
  }
  if (suggestions.length === 1) {
    return ensureTrailingSep(suggestions[0].path);
  }

  const parsed = parsePathDraft(rawDraft);
  if (parsed.kind === "dir") {
    const prefixLower = parsed.prefix.toLowerCase();
    const matching = suggestions.filter(
      (s) => s.kind === "folder" && s.label.toLowerCase().startsWith(prefixLower),
    );
    if (matching.length > 1) {
      const first = matching[0].label;
      let len = first.length;
      for (let i = 1; i < matching.length; i++) {
        const cur = matching[i].label;
        len = Math.min(len, cur.length);
        while (len > 0 && first.slice(0, len).toLowerCase() !== cur.slice(0, len).toLowerCase()) {
          len -= 1;
        }
      }
      if (len > parsed.prefix.length) {
        return `${ensureTrailingSep(parsed.dir)}${first.slice(0, len)}`;
      }
    }
  }

  return ensureTrailingSep(suggestions[0].path);
}
