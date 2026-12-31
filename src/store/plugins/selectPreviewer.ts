import { matchesExtList, normalizeExt, type InstalledPlugin, type PluginPreviewerContribution } from "./types";

/** Older signed packs still advertise these formats, including in offline catalogs. */
export function isBuiltinTable(ext: string): boolean {
  const clean = normalizeExt(ext);
  return clean === "csv" || clean === "tsv";
}

export function selectPreviewer(
  ext: string, providers: readonly InstalledPlugin[],
): { plugin: InstalledPlugin; previewer: PluginPreviewerContribution } | null {
  const clean = normalizeExt(ext);
  if (!clean || isBuiltinTable(clean)) return null;
  let best: {
    plugin: InstalledPlugin;
    previewer: PluginPreviewerContribution;
    priority: number;
  } | null = null;

  for (const plugin of providers) {
    if (!plugin.enabled) continue;
    for (const previewer of plugin.manifest.contributes?.previewers ?? []) {
      if (matchesExtList(previewer.extensions, clean, { emptyMatchesAll: false })) {
        const prio = previewer.priority ?? 10;
        if (!best || prio > best.priority || (prio === best.priority && plugin.id < best.plugin.id)) {
          best = { plugin, previewer, priority: prio };
        }
      }
    }
  }
  return best ? { plugin: best.plugin, previewer: best.previewer } : null;
}
