import type { PathSegment } from "explorer-fs";

export const ARCHIVE_VIEW_PREFIX = "archive://";
export const ARCHIVE_PATH_SEP = "|";

const BROWSABLE_ARCHIVE_EXTENSIONS = [
  ".tar.gz",
  ".tar.bz2",
  ".tar.xz",
  ".tar.zst",
  ".zip",
  ".7z",
  ".3mf",
  ".tar",
  ".tgz",
  ".tbz2",
  ".txz",
  ".tzst",
  ".rar",
] as const;

/**
 * Returns `true` when `path` is a container archive that can be opened as a virtual folder
 * (`.zip`, `.7z`, `.3mf`, `.tar`, `.tar.gz`/`.tgz`, `.tar.bz2`/`.tbz2`, `.tar.xz`/`.txz`,
 * `.tar.zst`/`.tzst`, `.rar`).
 */
export function isBrowsableArchivePath(path: string): boolean {
  const lower = path.trim().toLowerCase();
  return BROWSABLE_ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Returns `true` when `path` ends with `.3mf`. */
export function is3mfPath(path: string): boolean {
  return path.trim().toLowerCase().endsWith(".3mf");
}

const EXTRACT_STEM_EXTENSIONS = [
  ...BROWSABLE_ARCHIVE_EXTENSIONS,
  ".gz",
  ".bz2",
  ".xz",
] as const;

/** Strips compound archive extensions (`.tar.gz`, `.zip`, `.7z`, etc.) without truncating. */
export function archiveStemName(fileName: string): string {
  const trimmed = fileName.trim();
  const lower = trimmed.toLowerCase();
  for (const ext of EXTRACT_STEM_EXTENSIONS) {
    if (lower.endsWith(ext) && trimmed.length > ext.length) {
      return trimmed.slice(0, trimmed.length - ext.length).trim() || trimmed;
    }
  }
  return trimmed;
}

/**
 * Computes the concise target subfolder name for "Extract to “<name>\”" menu labels
 * (stripping compound archive extensions like `.tar.gz` and clamping overly long stems).
 */
export function archiveExtractFolderName(fileName: string, maxChars = 24): string {
  const clean = archiveStemName(fileName);
  return clean.length > maxChars ? `${clean.slice(0, Math.max(1, maxChars - 1))}…` : clean;
}

/** Returns `true` when `path` points inside a virtual archive directory (`archive://...`). */
export function isArchiveView(path: string): boolean {
  return path.startsWith(ARCHIVE_VIEW_PREFIX);
}

/** Normalizes an inner archive subpath (`\` -> `/`, trims leading/trailing `/`). */
export function normalizeArchiveInnerPath(innerPath?: string): string {
  return (innerPath ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** Builds a canonical `archive://` path for `archivePath` and optional `innerPath`. */
export function archiveViewPath(archivePath: string, innerPath?: string): string {
  const cleanArchive = archivePath.trim();
  const cleanInner = normalizeArchiveInnerPath(innerPath);
  return cleanInner
    ? `${ARCHIVE_VIEW_PREFIX}${cleanArchive}${ARCHIVE_PATH_SEP}${cleanInner}`
    : `${ARCHIVE_VIEW_PREFIX}${cleanArchive}`;
}

/** Parses an `archive://` virtual path into `{ archivePath, innerPath }`. */
export function parseArchiveViewPath(
  path: string,
): { archivePath: string; innerPath: string } | null {
  if (!isArchiveView(path)) return null;
  const rest = path.slice(ARCHIVE_VIEW_PREFIX.length);
  if (!rest) return null;
  const sepIdx = rest.indexOf(ARCHIVE_PATH_SEP);
  if (sepIdx === -1) {
    return { archivePath: rest, innerPath: "" };
  }
  const archivePath = rest.slice(0, sepIdx);
  if (!archivePath) return null;
  const innerPath = normalizeArchiveInnerPath(rest.slice(sepIdx + 1));
  return { archivePath, innerPath };
}

/** Returns the parent path when pressing Up inside an `archive://` view (inner -> archive root -> host parent dir). */
export function parentArchiveViewPath(path: string, hostParentDir: string | null): string | null {
  const parsed = parseArchiveViewPath(path);
  if (!parsed) return null;
  if (parsed.innerPath) {
    const slashIdx = parsed.innerPath.lastIndexOf("/");
    const parentInner = slashIdx === -1 ? "" : parsed.innerPath.slice(0, slashIdx);
    return archiveViewPath(parsed.archivePath, parentInner);
  }
  return hostParentDir;
}

/** Builds breadcrumb segments combining host filesystem folders, the archive root, and inner subfolders. */
export function buildArchiveBreadcrumbs(
  archivePath: string,
  innerPath: string,
  hostParentSegments: PathSegment[],
): PathSegment[] {
  const cleanArchive = archivePath.trim();
  const lastSep = Math.max(cleanArchive.lastIndexOf("\\"), cleanArchive.lastIndexOf("/"));
  const archiveName = lastSep === -1 ? cleanArchive : cleanArchive.slice(lastSep + 1) || cleanArchive;
  const segments: PathSegment[] = [
    ...hostParentSegments,
    { label: archiveName, path: archiveViewPath(cleanArchive, "") },
  ];

  const cleanInner = normalizeArchiveInnerPath(innerPath);
  if (cleanInner) {
    const parts = cleanInner.split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      segments.push({
        label: part,
        path: archiveViewPath(cleanArchive, acc),
      });
    }
  }
  return segments;
}
