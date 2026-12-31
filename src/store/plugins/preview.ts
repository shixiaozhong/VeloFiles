import { findPreviewPluginForExt } from "./extensions/kernel";
export { findPreviewPluginForExt };
import { FilePreview, type FilePreviewResult } from "file-preview";
import type { FileEntry } from "explorer-fs";
import { locale } from "../../i18n";
import { featureFor } from "./extensions/kernel";
import { officialCatalog } from "./catalog";
import { getInstalledPlugin, installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings } from "./settings";
import {
  matchesExtList, normalizeExt,
  type InstalledPlugin, type OfficialPluginCatalogItem,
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

const pendingPreviews = new Map<string, Promise<FilePreviewResult>>();

/**
 * Inspects a file entry, routing through the highest-priority enabled previewer plugin if one
 * matches the file's extension, and falling back to VeloFiles' built-in [`FilePreview.inspect`].
 */
export async function inspectFileWithPlugins(
  entry: FileEntry,
  maxBytes: number,
): Promise<{ source: "builtin" | "plugin"; data: FilePreviewResult }> {
  if (!entry.isDir) {
    const match = findPreviewPluginForExt(entry.extension);
    if (match) {
      const { plugin, previewer } = match;
      const settings = getResolvedPluginSettings(plugin);
      const provider = featureFor(plugin.id)?.preview;
      const reqJson = JSON.stringify({
        op: "preview",
        previewerId: previewer.id,
        path: entry.path,
        name: entry.name,
        extension: normalizeExt(entry.extension),
        size: entry.size,
        maxBytes,
        ...(provider?.matches(entry) ? provider.options() : {}),
        settings,
        locale: locale(),
      });
      const key = JSON.stringify([plugin.id, plugin.installDir, plugin.manifest.version, entry.modifiedMs, reqJson]);
      const existing = pendingPreviews.get(key);
      if (existing) return { source: "plugin", data: await existing };
      if (!isPluginActive(plugin.id)) throw new Error("Preview plugin disabled");
      const pending = FilePreview.runPreviewSidecar(
        plugin.id, plugin.manifest.entry, entry.path, reqJson, 20000,
      );
      pendingPreviews.set(key, pending);
      try {
        return { source: "plugin", data: await pending };
      } finally {
        pendingPreviews.delete(key);
      }
    }
  }
  return { source: "builtin", data: await FilePreview.inspect(entry.path, maxBytes) };
}
