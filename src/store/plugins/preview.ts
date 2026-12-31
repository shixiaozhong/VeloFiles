import { featureFor, findPreviewPluginForExt } from "./extensions/kernel";
export { findPreviewPluginForExt };
import { FilePreview, type FilePreviewResult } from "file-preview";
import type { FileEntry } from "explorer-fs";
import { parseArchiveViewPath } from "../../archivePath";
import { archivePasswordsVersion, classifyArchivePasswordError, getArchivePassword } from "../archivePasswords";
import { locale } from "../../i18n";
import { logWarn } from "../../logger";
import { officialCatalog } from "./catalog";
import { getInstalledPlugin, installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings, onPluginDisabled } from "./settings";
import { clearImageRequests, type ImageRequest } from "./imageCache";
import {
  matchesExtList, normalizeExt,
  type InstalledPlugin, type OfficialPluginCatalogItem, type PluginPreviewerContribution,
} from "./types";

export type RecommendedPluginMatch =
  | { kind: "disabled"; plugin: InstalledPlugin }
  | { kind: "official"; item: OfficialPluginCatalogItem };

/** Offer a disabled or catalog provider when the file type has no active previewer. */
export function findRecommendedPluginForExt(ext: string): RecommendedPluginMatch | null {
  const clean = normalizeExt(ext);
  if (!clean || findPreviewPluginForExt(clean)) return null;

  for (const plugin of installedPlugins()) {
    if (plugin.enabled) continue;
    for (const previewer of plugin.manifest.contributes?.previewers ?? []) {
      if (
        matchesExtList(previewer.extensions, clean, {
          emptyMatchesAll: false,
          allowWildcard: false,
        })
      ) {
        return { kind: "disabled", plugin };
      }
    }
  }

  for (const item of officialCatalog()) {
    if (getInstalledPlugin(item.id)) continue;
    if (
      matchesExtList(item.extensions, clean, {
        emptyMatchesAll: false,
        allowWildcard: false,
      })
    ) {
      return { kind: "official", item };
    }
  }
  return null;
}

const MAX_PLUGIN_PREVIEW_CACHE_ENTRIES = 24;
const MAX_PLUGIN_PREVIEW_CACHE_BYTES = 64 * 1024 * 1024;

interface CachedPluginPreview {
  pluginId: string;
  data: FilePreviewResult;
  bytes: number;
}

type PreviewResult = { source: "builtin" | "plugin" | "archive"; data: FilePreviewResult };
const pendingPreviews = new Map<string, { pluginId: string; promise: Promise<PreviewResult> }>();
const pluginPreviewCache = new Map<string, CachedPluginPreview>();
let pluginPreviewCacheBytes = 0;

function estimatePreviewBytes(data: FilePreviewResult): number {
  let bytes = 512 + 2 * (data.fileUrl.length + data.content.length + data.kvTitle.length + data.language.length);
  for (const { label, value } of data.kvItems ?? []) bytes += 128 + 2 * (label.length + value.length);
  if (data.table) {
    for (const header of data.table.headers) bytes += 32 + header.length * 2;
    for (const row of data.table.rows) {
      bytes += 32;
      for (const cell of row) bytes += 32 + cell.length * 2;
    }
  }
  return bytes;
}

function getCachedPluginPreview(key: string): FilePreviewResult | null {
  const hit = pluginPreviewCache.get(key);
  if (!hit) return null;
  // Refresh LRU recency.
  pluginPreviewCache.delete(key);
  pluginPreviewCache.set(key, hit);
  return hit.data;
}

function putCachedPluginPreview(key: string, pluginId: string, data: FilePreviewResult): void {
  // 3D meshes carry an ephemeral Rust-side `meshId` managed by its own LRU cache; skip JS caching.
  if (data.mode === "model3d") return;
  const bytes = estimatePreviewBytes(data) + key.length * 2;
  if (bytes > MAX_PLUGIN_PREVIEW_CACHE_BYTES) return;

  const existing = pluginPreviewCache.get(key);
  if (existing) {
    pluginPreviewCacheBytes -= existing.bytes;
    pluginPreviewCache.delete(key);
  }
  pluginPreviewCache.set(key, { pluginId, data, bytes });
  pluginPreviewCacheBytes += bytes;

  while (
    pluginPreviewCache.size > MAX_PLUGIN_PREVIEW_CACHE_ENTRIES ||
    pluginPreviewCacheBytes > MAX_PLUGIN_PREVIEW_CACHE_BYTES
  ) {
    const oldestKey = pluginPreviewCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const oldest = pluginPreviewCache.get(oldestKey);
    if (oldest) pluginPreviewCacheBytes -= oldest.bytes;
    pluginPreviewCache.delete(oldestKey);
  }
}

export function clearPluginPreviewCache(pluginId: string): void {
  clearImageRequests(pluginId);
  if (prefetchQueue[0]?.pluginId === pluginId) prefetchQueue = [];
  for (const [key, request] of pendingPreviews) {
    if (request.pluginId === pluginId) pendingPreviews.delete(key);
  }
  for (const [key, entry] of pluginPreviewCache) {
    if (entry.pluginId === pluginId) {
      pluginPreviewCacheBytes = Math.max(0, pluginPreviewCacheBytes - entry.bytes);
      pluginPreviewCache.delete(key);
    }
  }
}

onPluginDisabled((pluginId) => clearPluginPreviewCache(pluginId));

interface PreparedPluginRequest {
  plugin: InstalledPlugin;
  previewer: PluginPreviewerContribution;
  reqJson: string;
  key: string;
}

type ImageSurface = "thumbnail" | "detailsImage";

function preparePluginRequest(
  entry: FileEntry, maxBytes: number, image?: { surface: ImageSurface; maxEdge: number },
): PreparedPluginRequest | null {
  if (entry.isDir) return null;
  const match = findPreviewPluginForExt(entry.extension);
  if (!match) return null;
  const { plugin, previewer } = match;
  if (image && (plugin.manifest.runtime !== "sidecar" || previewer[image.surface] !== true)) return null;
  const settings = getResolvedPluginSettings(plugin);
  const provider = featureFor(plugin.id)?.preview;
  const reqJson = JSON.stringify({
    op: image?.surface === "thumbnail" ? "thumbnail" : "preview",
    previewerId: previewer.id,
    path: parseArchiveViewPath(entry.path) ? entry.name : entry.path,
    name: entry.name,
    extension: normalizeExt(entry.extension),
    size: entry.size,
    maxBytes,
    ...(image ? { maxEdge: image.maxEdge } : provider?.matches(entry) ? provider.options() : {}),
    settings,
    locale: locale(),
  });
  const key = JSON.stringify([
    plugin.id,
    plugin.installDir,
    plugin.manifest.version,
    entry.modifiedMs,
    reqJson,
  ]);
  return { plugin, previewer, reqJson, key };
}

type ArchiveMember = NonNullable<ReturnType<typeof parseArchiveViewPath>>;

// Keep passwords outside the worker JSON and decrypted results outside the local file LRU.
function runArchivePlugin(member: ArchiveMember, prepared: PreparedPluginRequest) {
  const { plugin, reqJson } = prepared;
  return FilePreview.runArchivePreviewSidecar(
    plugin.id, plugin.manifest.entry, member.archivePath, member.innerPath,
    reqJson, getArchivePassword(member.archivePath),
  );
}

async function inspectArchiveMember(
  member: ArchiveMember, prepared: PreparedPluginRequest | null, maxBytes: number,
): Promise<PreviewResult> {
  void archivePasswordsVersion();
  const password = getArchivePassword(member.archivePath);
  const builtin = () => FilePreview.inspectArchiveEntry(member.archivePath, member.innerPath, maxBytes, password);
  if (!prepared) return { source: "archive", data: await builtin() };
  try {
    return { source: "archive", data: await runArchivePlugin(member, prepared) };
  } catch (err) {
    if (classifyArchivePasswordError(err)) throw err;
    // Preserve useful built-in previews (e.g. CSV). A generic binary card would hide a retryable failure.
    const data = await builtin();
    if (data.mode === "binary") throw err;
    return { source: "archive", data };
  }
}

/** Automatic image reads require explicit consent from the selected previewer. */
export function preparePluginImage(entry: FileEntry, surface: ImageSurface, maxEdge: number): ImageRequest | null {
  if (!entry.path || !entry.extension || entry.isDir) return null;
  const member = parseArchiveViewPath(entry.path);
  // Never decompress an entire grid in the background.
  if (entry.path.includes("://") && (!member?.innerPath || surface !== "detailsImage")) return null;
  const maxBytes = surface === "thumbnail" ? 512 * 1024 : 2 * 1024 * 1024;
  const prepared = preparePluginRequest(entry, maxBytes, { surface, maxEdge });
  if (!prepared) return null;
  const { plugin, key, reqJson } = prepared;
  return {
    key: member ? JSON.stringify([key, entry.path, archivePasswordsVersion()]) : key,
    transient: !!member, pluginId: plugin.id, details: surface === "detailsImage",
    async load() {
      if (!isPluginActive(plugin.id)) return "";
      const result = member ? await runArchivePlugin(member, prepared) : await FilePreview.runPreviewSidecar(
        plugin.id, plugin.manifest.entry, entry.path, reqJson, 10000,
      );
      // Automatic previews must be self-contained and bounded. Never follow a returned path.
      const url = result.fileUrl;
      return result.mode === "image" && url.length <= maxBytes &&
        /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]/i.test(url) ? url : "";
    },
  };
}

async function executePreparedPluginRequest(
  entry: FileEntry,
  prepared: PreparedPluginRequest,
  maxBytes: number,
): Promise<PreviewResult> {
  const { plugin, key, reqJson } = prepared;
  if (!isPluginActive(plugin.id)) throw new Error("Preview plugin disabled");
  const existing = pendingPreviews.get(key);
  if (existing) return existing.promise;

  // Details and Quick Look share both the plugin attempt and the CSV/TSV fallback.
  const inspect = async (): Promise<PreviewResult> => {
    try {
      const data = await FilePreview.runPreviewSidecar(
        plugin.id, plugin.manifest.entry, entry.path, reqJson, 20000,
      );
      return { source: "plugin", data };
    } catch (err) {
      const ext = normalizeExt(entry.extension);
      if (ext !== "csv" && ext !== "tsv") throw err;
      logWarn("preview", `Using the built-in table reader after ${plugin.id} failed`, err);
      return { source: "builtin", data: await FilePreview.inspect(entry.path, maxBytes) };
    }
  };
  const request = { pluginId: plugin.id, promise: inspect() };
  pendingPreviews.set(key, request);
  try {
    const result = await request.promise;
    // A disabled or uninstalled plugin may have been re-enabled before this request finished.
    if (result.source === "plugin" && pendingPreviews.get(key) === request && isPluginActive(plugin.id)) {
      putCachedPluginPreview(key, plugin.id, result.data);
    }
    return result;
  } finally {
    if (pendingPreviews.get(key) === request) pendingPreviews.delete(key);
  }
}

// Start at most one background request and yield between files to foreground reads.
let foregroundInFlightCount = 0;
let prefetchRunning = false;
let prefetchQueue: Array<{ entry: FileEntry; maxBytes: number; pluginId: string; previewerId: string }> = [];

function pumpPluginPrefetchQueue(): void {
  if (prefetchRunning || foregroundInFlightCount > 0) return;
  while (prefetchQueue.length > 0) {
    const next = prefetchQueue.shift()!;
    const prepared = preparePluginRequest(next.entry, next.maxBytes);
    if (prepared?.plugin.id !== next.pluginId || prepared.previewer.id !== next.previewerId) continue;
    if (getCachedPluginPreview(prepared.key) || pendingPreviews.has(prepared.key)) continue;

    prefetchRunning = true;
    void executePreparedPluginRequest(next.entry, prepared, next.maxBytes)
      .catch(() => {})
      .finally(() => {
        prefetchRunning = false;
        pumpPluginPrefetchQueue();
      });
    return;
  }
}

export function prewarmPluginPreviews(current: FileEntry, entries: FileEntry[], maxBytes: number): () => void {
  const match = findPreviewPluginForExt(current.extension);
  if (!match) return () => {};
  const queue = entries.map((entry) => ({
    entry, maxBytes, pluginId: match.plugin.id, previewerId: match.previewer.id,
  }));
  prefetchQueue = queue;
  pumpPluginPrefetchQueue();
  return () => {
    if (prefetchQueue === queue) prefetchQueue = [];
  };
}

/**
 * Inspects a file entry, routing through the highest-priority enabled previewer plugin if one
 * matches the file's extension, and falling back to VeloFiles' built-in [`FilePreview.inspect`].
 */
export async function inspectFileWithPlugins(
  entry: FileEntry,
  maxBytes: number,
): Promise<PreviewResult> {
  const prepared = preparePluginRequest(entry, maxBytes);
  const member = parseArchiveViewPath(entry.path);
  if (member?.innerPath) return inspectArchiveMember(member, prepared, maxBytes);
  if (prepared) {
    if (!isPluginActive(prepared.plugin.id)) throw new Error("Preview plugin disabled");
    const cached = getCachedPluginPreview(prepared.key);
    if (cached) {
      return { source: "plugin", data: cached };
    }
    foregroundInFlightCount++;
    try {
      return await executePreparedPluginRequest(entry, prepared, maxBytes);
    } finally {
      foregroundInFlightCount = Math.max(0, foregroundInFlightCount - 1);
      pumpPluginPrefetchQueue();
    }
  }
  return { source: "builtin", data: await FilePreview.inspect(entry.path, maxBytes) };
}
