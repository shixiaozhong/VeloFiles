import type { FileEntry, FileKind } from "nsh-file-explorer-native";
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
      return { name: "image", tone: "media" };
    case "code":
      return { name: "file-code", tone: "code" };
    case "document":
      return { name: "file-text", tone: "default" };
    case "archive":
      return { name: "file-archive", tone: "archive" };
    case "audio":
      return { name: "music", tone: "media" };
    case "video":
      return { name: "film", tone: "media" };
    case "executable":
      return { name: "terminal", tone: "muted" };
    default:
      return { name: "file", tone: "muted" };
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

export function sortEntries(entries: FileEntry[], key: SortKey, dir: SortDir): FileEntry[] {
  const factor = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    // Keep folders grouped above files (Files App / Windows Explorer convention).
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    switch (key) {
      case "name":
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "modified":
        cmp = a.modifiedMs - b.modifiedMs;
        break;
      case "size":
        cmp = a.size - b.size;
        break;
      case "kind":
        cmp = kindLabel(a).localeCompare(kindLabel(b));
        break;
    }
    if (cmp !== 0) return cmp * factor;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}
