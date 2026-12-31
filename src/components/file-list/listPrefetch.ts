// Scroll lookahead prefetch helpers wired to NSH 0.10.0 `<List onPrefetch>`.
// Warms raster images, SVG thumbnails, Windows Shell video/media posters, and batched system icons
// a few rows ahead of the viewport to eliminate placeholder flicker during fast scrolling.
import { Image } from "nsh";
import type { FileEntry } from "explorer-fs";
import {
  canShowShellThumbnail,
  isPreviewableImage,
  isSvgEntry,
  pathToFileUrl,
} from "../../format";
import { iconStyle, isArchiveView } from "../../store";
import { prewarmSystemIconPaths } from "../FileEntryIcon";
import { checkRaster, imageRevision } from "../preview/rasterSource";
import { prefetchPluginThumbnail } from "../preview/pluginImage";
import { clearImageRequests } from "../../store/plugins/imageCache";
import {
  getCachedShellThumbnail,
  GRID_THUMBNAIL_EDGE,
  requestShellThumbnail,
  shellThumbCacheKey,
} from "./shellThumbnailCache";
import {
  getCachedSvgThumbnail,
  requestSvgThumbnail,
  svgThumbCacheKey,
} from "./svgThumbnailCache";

const MAX_PREFETCH_ENTRIES_PER_BATCH = 48;
const MAX_PREFETCHED_IMAGE_URLS = 384;
const prefetchedImageUrls = new Set<string>();

function rememberPrefetchedImage(url: string): boolean {
  if (prefetchedImageUrls.has(url)) return false;
  if (prefetchedImageUrls.size >= MAX_PREFETCHED_IMAGE_URLS) {
    const oldest = prefetchedImageUrls.keys().next().value;
    if (oldest !== undefined) prefetchedImageUrls.delete(oldest);
  }
  prefetchedImageUrls.add(url);
  return true;
}

/** Releases tracked raster image prefetch URLs when trimming idle memory. */
export function trimListPrefetchCache(): void {
  prefetchedImageUrls.clear();
  clearImageRequests();
}

export interface IndexedRangeSource<T> {
  readonly length: number;
  at(index: number): T;
}

/**
 * Safely extracts up to `maxEntries` file entries from an indexed virtual list source
 * over the inclusive range `[first, last]` reported by `<List onPrefetch>`.
 */
export function collectEntriesInRange<T>(
  source: IndexedRangeSource<T>,
  first: number,
  last: number,
  extract: (row: T) => readonly FileEntry[] | FileEntry | null | undefined,
  maxEntries = MAX_PREFETCH_ENTRIES_PER_BATCH,
): FileEntry[] {
  const len = source.length;
  if (len <= 0 || maxEntries <= 0) return [];
  const start = Math.max(0, Math.min(len - 1, Math.floor(first)));
  const end = Math.max(start, Math.min(len - 1, Math.floor(last)));
  const out: FileEntry[] = [];
  for (let i = start; i <= end && out.length < maxEntries; i++) {
    const value = extract(source.at(i));
    if (!value) continue;
    if (Array.isArray(value)) {
      for (let j = 0; j < value.length && out.length < maxEntries; j++) {
        out.push(value[j]);
      }
    } else {
      out.push(value as FileEntry);
    }
  }
  return out;
}

/** Warms system shell icons for upcoming rows in Details, Compact List, or Columns views. */
export function prefetchListEntryIcons(entries: readonly FileEntry[], iconSize = 16): void {
  if (entries.length === 0 || iconStyle() !== "system") return;
  prewarmSystemIconPaths(entries.slice(0, MAX_PREFETCH_ENTRIES_PER_BATCH), iconSize);
}

/**
 * Warms Grid view media assets for upcoming rows:
 * - SVG files -> resvg thumbnail cache
 * - Video / shell-thumb files -> Windows Shell thumbnail queue
 * - Raster images -> native `Image.prefetch`
 * - Other files & folders -> batched Windows Shell icons (when system icon style is active)
 */
export function prefetchGridEntries(entries: readonly FileEntry[], iconSize: number): void {
  if (entries.length === 0) return;
  const useSystemIcons = iconStyle() === "system";
  const iconBatch: FileEntry[] = [];
  const limit = Math.min(entries.length, MAX_PREFETCH_ENTRIES_PER_BATCH);

  for (let i = 0; i < limit; i++) {
    const entry = entries[i];
    const inArchive = isArchiveView(entry.path);
    if (!inArchive && prefetchPluginThumbnail(entry)) continue;
    if (!inArchive && isSvgEntry(entry)) {
      const key = svgThumbCacheKey(entry.path, entry.modifiedMs, entry.size);
      if (!getCachedSvgThumbnail(key)) {
        requestSvgThumbnail(entry.path, entry.modifiedMs, entry.size, 256);
      }
      continue;
    }
    if (!inArchive && canShowShellThumbnail(entry)) {
      const key = shellThumbCacheKey(
        entry.path,
        entry.modifiedMs,
        entry.size,
        GRID_THUMBNAIL_EDGE,
      );
      if (!getCachedShellThumbnail(key)) {
        requestShellThumbnail(entry.path, entry.modifiedMs, entry.size, GRID_THUMBNAIL_EDGE);
      }
      continue;
    }
    if (!inArchive && isPreviewableImage(entry)) {
      const key = imageRevision(entry);
      if (typeof Image.prefetch === "function" && rememberPrefetchedImage(key)) {
        void checkRaster(entry)
          .then((stamp) => {
            if (stamp) return Image.prefetch(pathToFileUrl(entry.path));
            prefetchedImageUrls.delete(key);
          })
          .catch(() => prefetchedImageUrls.delete(key));
      }
      continue;
    }
    if (useSystemIcons) {
      iconBatch.push(entry);
    }
  }

  if (iconBatch.length > 0) {
    prewarmSystemIconPaths(iconBatch, iconSize);
  }
}
