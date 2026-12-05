import type { FileEntry, FileKind } from "explorer-fs";
import { OsShell } from "os-shell";
import type { IconName, IconTone } from "./ui";

export type SortKey = "name" | "modified" | "kind" | "size";
export type SortDir = "asc" | "desc";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatDate(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function kindLabel(entry: FileEntry): string {
  if (entry.isDir) return "Folder";
  if (entry.extension) return `${entry.extension.toUpperCase()} File`;
  switch (entry.kind) {
    case "image":
      return "Image";
    case "code":
      return "Source File";
    case "document":
      return "Document";
    case "archive":
      return "Archive";
    case "audio":
      return "Audio";
    case "video":
      return "Video";
    case "executable":
      return "Application";
    default:
      return "File";
  }
}

export function fileIconFor(kind: FileKind): { name: IconName; tone: IconTone } {
  switch (kind) {
    case "folder":
      return { name: "folder", tone: "folder" };
    case "image":
      return { name: "file-image", tone: "media" };
    case "code":
      return { name: "file-code", tone: "code" };
    case "document":
      return { name: "file-text", tone: "default" };
    case "archive":
      return { name: "file-archive", tone: "archive" };
    case "audio":
      return { name: "file-audio", tone: "media" };
    case "video":
      return { name: "file-video", tone: "media" };
    case "executable":
      return { name: "terminal", tone: "muted" };
    default:
      return { name: "file", tone: "muted" };
  }
}

/** Picks a specific Lucide file icon based on filename, extension, and semantic kind. */
export function fileIconForEntry(entry: FileEntry): { name: IconName; tone: IconTone } {
  if (entry.isDir) return { name: "folder", tone: "folder" };

  const lowerName = entry.name.toLowerCase();
  const ext = entry.extension.toLowerCase();

  if (lowerName.startsWith(".git")) {
    return { name: "git-branch", tone: "archive" };
  }
  if (ext === "lock" || lowerName.endsWith("-lock.json") || lowerName.endsWith("-lock.yaml")) {
    return { name: "file-lock", tone: "muted" };
  }
  if (ext === "3mf") {
    return { name: "file-archive", tone: "archive" };
  }
  switch (ext) {
    case "json":
    case "jsonc":
      return { name: "file-braces", tone: "warning" };
    case "toml":
    case "yaml":
    case "yml":
    case "ini":
    case "cfg":
    case "conf":
    case "env":
      return { name: "file-cog", tone: "muted" };
    case "sh":
    case "bash":
    case "zsh":
    case "ps1":
    case "bat":
    case "cmd":
      return { name: "file-terminal", tone: "success" };
    case "md":
    case "mdx":
      return { name: "book-open", tone: "primary" };
    case "sql":
    case "db":
    case "sqlite":
    case "sqlite3":
      return { name: "database", tone: "code" };
    case "csv":
    case "tsv":
    case "xls":
    case "xlsx":
      return { name: "file-spreadsheet", tone: "success" };
    case "diff":
    case "patch":
      return { name: "file-diff", tone: "warning" };
    case "ttf":
    case "otf":
    case "woff":
    case "woff2":
      return { name: "file-type", tone: "media" };
    default:
      return fileIconFor(entry.kind);
  }
}

export function quickAccessIcon(id: string): IconName {
  switch (id) {
    case "home":
      return "home";
    case "desktop":
      return "monitor";
    case "downloads":
      return "download";
    case "documents":
      return "file-text";
    case "pictures":
      return "image";
    case "music":
      return "music";
    case "videos":
      return "film";
    default:
      return "folder";
  }
}

export function folderTitleFromPath(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean) return path || "/";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

const PREVIEWABLE_IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
]);

export function isPreviewableImage(entry: FileEntry): boolean {
  return !entry.isDir && PREVIEWABLE_IMAGE_EXTS.has(entry.extension.toLowerCase());
}

export function pathToFileUrl(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const encoded = normalized
    .split("/")
    .map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

/** Converts a `file:` URL (from `Clipboard.readFiles()` or `onFileDrop`) to a local filesystem path. */
export function fileUrlToPath(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (!/^file:/i.test(trimmed)) {
    return trimmed;
  }

  let rest = trimmed.replace(/^file:/i, "");
  let uncHost = "";

  if (rest.startsWith("///")) {
    rest = rest.slice(3);
  } else if (rest.startsWith("//")) {
    const withoutSlashes = rest.slice(2);
    const slashIdx = withoutSlashes.indexOf("/");
    if (slashIdx === -1) return null;
    const host = withoutSlashes.slice(0, slashIdx);
    const pathPart = withoutSlashes.slice(slashIdx + 1);
    if (host.toLowerCase() === "localhost") {
      rest = pathPart;
    } else {
      uncHost = host;
      rest = pathPart;
    }
  } else {
    rest = rest.replace(/^\/+/, "");
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    decoded = rest;
  }

  if (uncHost) {
    return `\\\\${uncHost}\\${decoded.replace(/\//g, "\\")}`;
  }
  if (/^[A-Za-z]:/.test(decoded)) {
    return decoded.replace(/\//g, "\\");
  }
  return decoded.startsWith("/") ? decoded : `/${decoded}`;
}

/** Deduplicates and converts a list of `file:` URLs into valid local paths. */
export function fileUrlsToPaths(uris: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const uri of uris) {
    const p = fileUrlToPath(uri);
    if (!p) continue;
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export function sortEntries(
  entries: FileEntry[],
  key: SortKey,
  dir: SortDir,
  folderSizeLookup?: (entry: FileEntry) => number | null,
): FileEntry[] {
  if (entries.length <= 1) return [...entries];
  const factor = dir === "asc" ? 1 : -1;
  // Single native call computes Windows Explorer logical + locale (pinyin) filename order.
  const nameRanks = OsShell.nameSortRanks(entries.map((e) => e.name));
  const decorated = entries.map((entry, idx) => ({
    entry,
    rank: nameRanks[idx] ?? idx,
  }));
  decorated.sort((a, b) => {
    // Keep folders grouped above files (Files App / Windows Explorer convention).
    if (a.entry.isDir !== b.entry.isDir) return a.entry.isDir ? -1 : 1;
    let cmp = 0;
    switch (key) {
      case "name":
        cmp = a.rank - b.rank;
        break;
      case "modified":
        cmp = a.entry.modifiedMs - b.entry.modifiedMs;
        break;
      case "size": {
        const aSize = a.entry.isDir ? (folderSizeLookup?.(a.entry) ?? -1) : a.entry.size;
        const bSize = b.entry.isDir ? (folderSizeLookup?.(b.entry) ?? -1) : b.entry.size;
        cmp = aSize - bSize;
        break;
      }
      case "kind":
        cmp = kindLabel(a.entry).localeCompare(kindLabel(b.entry));
        break;
    }
    if (cmp !== 0) return cmp * factor;
    return a.rank - b.rank;
  });
  return decorated.map((d) => d.entry);
}
