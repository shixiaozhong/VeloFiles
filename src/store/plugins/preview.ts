import { FilePreview, type FilePreviewResult } from "file-preview";
import type { FileEntry } from "explorer-fs";
import { locale } from "../../i18n";
import { model3dMaxTrisForDetail, previewModel3dDetail, type PreviewModel3dDetail } from "../prefs";
import { officialCatalog } from "./catalog";
import { getInstalledPlugin, installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings, onPluginDisabled } from "./settings";
import {
  isOfficialPreviewPackId, matchesExtList, normalizeExt,
  type InstalledPlugin, type OfficialPluginCatalogItem, type PluginPreviewerContribution,
} from "./types";

/** True when an enabled plugin provides 3D model preview (e.g. `official.model3d-preview`). */
export function isModel3dPluginActive(): boolean {
  return findPreviewPluginForExt("stl") !== null;
}

export function findPreviewPluginForExt(
  ext: string,
): { plugin: InstalledPlugin; previewer: PluginPreviewerContribution } | null {
  const clean = normalizeExt(ext);
  if (!clean) return null;
  let best: {
    plugin: InstalledPlugin;
    previewer: PluginPreviewerContribution;
    priority: number;
  } | null = null;

  for (const plugin of installedPlugins()) {
    if (!plugin.enabled) continue;
    for (const previewer of plugin.manifest.contributes?.previewers ?? []) {
      if (matchesExtList(previewer.extensions, clean, { emptyMatchesAll: false })) {
        const prio = previewer.priority ?? 10;
        if (!best || prio > best.priority) {
          best = { plugin, previewer, priority: prio };
        }
      }
    }
  }
  return best ? { plugin: best.plugin, previewer: best.previewer } : null;
}

export type RecommendedPluginMatch =
  | { kind: "disabled"; plugin: InstalledPlugin }
  | { kind: "official"; item: OfficialPluginCatalogItem };

/**
 * When no active plugin handles `ext`, checks whether an installed-but-disabled plugin or an
 * official catalog plugin (such as `official.model3d-preview` for `.stl`/`.obj`/`.glb`/`.gltf`)
 * supports `ext` so Quick Look & Details Pane can offer a one-click Enable / Install button.
 */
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

const pendingPreviews = new Map<string, Promise<FilePreviewResult>>();
const pluginPreviewCache = new Map<string, CachedPluginPreview>();
let pluginPreviewCacheBytes = 0;

function estimatePreviewBytes(data: FilePreviewResult): number {
  let bytes = (data.fileUrl?.length ?? 0) * 2 + (data.content?.length ?? 0) * 2 + 512;
  if (data.kvItems) {
    bytes += data.kvItems.length * 128;
  }
  if (data.table) {
    bytes += (data.table.headers.length + data.table.rows.length * Math.max(1, data.table.headers.length)) * 32;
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
  const bytes = estimatePreviewBytes(data);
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

export function clearPluginPreviewCache(pluginId?: string): void {
  if (!pluginId) {
    pluginPreviewCache.clear();
    pluginPreviewCacheBytes = 0;
    return;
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

function preparePluginRequest(entry: FileEntry, maxBytes: number): PreparedPluginRequest | null {
  if (entry.isDir) return null;
  const match = findPreviewPluginForExt(entry.extension);
  if (!match) return null;
  const { plugin, previewer } = match;
  const settings = getResolvedPluginSettings(plugin);
  const detail = (settings.detail as PreviewModel3dDetail | undefined) ?? previewModel3dDetail();
  const maxTris =
    isOfficialPreviewPackId(plugin.id)
      ? model3dMaxTrisForDetail(detail)
      : undefined;
  const reqJson = JSON.stringify({
    op: "preview",
    previewerId: previewer.id,
    path: entry.path,
    name: entry.name,
    extension: normalizeExt(entry.extension),
    size: entry.size,
    // The official 3D decoder uses maxTris. Text limits vary between
    // panels and must not split an otherwise identical mesh request.
    maxBytes: isOfficialPreviewPackId(plugin.id) && previewer.id === "model3d" ? undefined : maxBytes,
    maxTris,
    settings,
    locale: locale(),
  });
  const key = JSON.stringify([
    plugin.id,
    plugin.installDir,
    plugin.manifest.version,
    entry.modifiedMs,
    entry.size,
    reqJson,
  ]);
  return { plugin, previewer, reqJson, key };
}

function executePreparedPluginRequest(
  entry: FileEntry,
  prepared: PreparedPluginRequest,
): Promise<FilePreviewResult> {
  const existing = pendingPreviews.get(prepared.key);
  if (existing) return existing;
  if (!isPluginActive(prepared.plugin.id)) {
    return Promise.reject(new Error("Preview plugin disabled"));
  }
  const pending = FilePreview.runPreviewSidecar(
    prepared.plugin.id,
    prepared.plugin.manifest.entry,
    entry.path,
    prepared.reqJson,
    20000,
  ).then((data) => {
    if (isPluginActive(prepared.plugin.id)) {
      putCachedPluginPreview(prepared.key, prepared.plugin.id, data);
    }
    return data;
  });
  pendingPreviews.set(prepared.key, pending);
  void pending.finally(() => {
    pendingPreviews.delete(prepared.key);
  });
  return pending;
}

// Low-priority serialized background prefetch queue that yields whenever a foreground
// Quick Look request is in flight so arrow-stepping is never blocked behind prefetch work.
let foregroundInFlightCount = 0;
let prefetchRunning = false;
let prefetchQueue: Array<{ entry: FileEntry; maxBytes: number }> = [];

function pumpPluginPrefetchQueue(): void {
  if (prefetchRunning || foregroundInFlightCount > 0) return;
  while (prefetchQueue.length > 0) {
    const next = prefetchQueue.shift()!;
    const prepared = preparePluginRequest(next.entry, next.maxBytes);
    if (!prepared) continue;
    // Skip heavy 3D mesh pre-decoding in the background.
    if (prepared.previewer.id === "model3d") continue;
    if (getCachedPluginPreview(prepared.key) || pendingPreviews.has(prepared.key)) continue;

    prefetchRunning = true;
    void executePreparedPluginRequest(next.entry, prepared)
      .catch(() => {})
      .finally(() => {
        prefetchRunning = false;
        pumpPluginPrefetchQueue();
      });
    return;
  }
}

/**
 * Replaces the background prefetch queue with ordered adjacent entries (e.g. `[+1, +2, -1]`)
 * so Quick Look arrow navigation hits the in-memory LRU cache instantaneously.
 */
export function prewarmPluginPreviews(entries: FileEntry[], maxBytes: number): void {
  prefetchQueue = entries.slice(0, 4).map((entry) => ({ entry, maxBytes }));
  pumpPluginPrefetchQueue();
}

/**
 * Inspects a file entry, routing through the highest-priority enabled previewer plugin if one
 * matches the file's extension, and falling back to VeloFiles' built-in [`FilePreview.inspect`].
 */
export async function inspectFileWithPlugins(
  entry: FileEntry,
  maxBytes: number,
): Promise<{ source: "builtin" | "plugin"; data: FilePreviewResult }> {
  const prepared = preparePluginRequest(entry, maxBytes);
  if (prepared) {
    if (!isPluginActive(prepared.plugin.id)) throw new Error("Preview plugin disabled");
    const cached = getCachedPluginPreview(prepared.key);
    if (cached) {
      return { source: "plugin", data: cached };
    }
    foregroundInFlightCount++;
    try {
      const data = await executePreparedPluginRequest(entry, prepared);
      return { source: "plugin", data };
    } finally {
      foregroundInFlightCount = Math.max(0, foregroundInFlightCount - 1);
      pumpPluginPrefetchQueue();
    }
  }
  return { source: "builtin", data: await FilePreview.inspect(entry.path, maxBytes) };
}
