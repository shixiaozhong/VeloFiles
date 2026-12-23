import { FilePreview, type FilePreviewResult } from "file-preview";
import type { FileEntry } from "explorer-fs";
import { locale } from "../../i18n";
import { model3dMaxTrisForDetail, previewModel3dDetail, type PreviewModel3dDetail } from "../prefs";
import { officialCatalog } from "./catalog";
import { getInstalledPlugin, installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings } from "./settings";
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

const pendingPreviews = new Map<string, Promise<FilePreviewResult>>();

/**
 * Inspects a file entry, routing through the highest-priority enabled previewer plugin if one
 * matches the file's extension, and falling back to VeloFiles' built-in [`FilePreview.inspect`].
 */
export async function inspectFileWithPlugins(
  entry: FileEntry,
  maxBytes: number,
): Promise<FilePreviewResult> {
  if (!entry.isDir) {
    const match = findPreviewPluginForExt(entry.extension);
    if (match) {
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
      const key = JSON.stringify([plugin.id, plugin.installDir, plugin.manifest.version, entry.modifiedMs, reqJson]);
      const existing = pendingPreviews.get(key);
      if (existing) return existing;
      if (!isPluginActive(plugin.id)) throw new Error("Preview plugin disabled");
      const pending = FilePreview.runPreviewSidecar(
        plugin.id, plugin.manifest.entry, entry.path, reqJson, 20000,
      );
      pendingPreviews.set(key, pending);
      try {
        return await pending;
      } finally {
        pendingPreviews.delete(key);
      }
    }
  }
  return FilePreview.inspect(entry.path, maxBytes);
}
