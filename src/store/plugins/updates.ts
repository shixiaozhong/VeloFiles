import { PluginHost } from "plugin-host";
import app from "../../../nsh.json";
import { PLUGIN_SANDBOXES, inferPluginCategory, type OfficialPluginCatalogItem } from "./types";

export const pluginRepo = "https://github.com/shixiaozhong/VeloFiles";
export const PLUGIN_INDEX_URL = "https://raw.githubusercontent.com/shixiaozhong/VeloFiles/plugin-registry/plugins-registry.json";

export function isCompatiblePlugin(plugin: { version: string; minAppVersion?: string }, current = app.version) {
  if (typeof plugin.version !== "string" || PluginHost.compareVersions(plugin.version, plugin.version) !== 0) return false;
  if (plugin.minAppVersion === undefined) return true;
  if (typeof plugin.minAppVersion !== "string") return false;
  const order = PluginHost.compareVersions(current, plugin.minAppVersion);
  return order === 0 || order === 1;
}

export function hasNewerPlugin(installed: string, candidate: OfficialPluginCatalogItem) {
  return isCompatiblePlugin(candidate) && PluginHost.compareVersions(candidate.version, installed) === 1;
}

// Never pass an arbitrary registry URL or asset path to the downloader.
export function isRegistryEntry(item: OfficialPluginCatalogItem, platform: string) {
  if (!item || typeof item.version !== "string" || typeof item.id !== "string" || !/^official\.[a-z0-9]+(-[a-z0-9]+)*$/.test(item.id)
    || item.official !== true || item.runtime !== "sidecar" || !item.sandbox || !PLUGIN_SANDBOXES.includes(item.sandbox)
    || (item.beta !== undefined && typeof item.beta !== "boolean")
    || ![item.name, item.description, item.author].every((s) => typeof s === "string")
    || ![item.icon, item.nameZh, item.descriptionZh].every((s) => s === undefined || typeof s === "string")
    || ![item.tags, item.extensions, item.permissions].every((a) =>
      a === undefined || (Array.isArray(a) && a.every((s) => typeof s === "string")))) return false;

  const pkg = item.packages?.[platform];
  const asset = `${item.id}-${platform}.vfplugin`;
  if (!pkg || pkg.assetName !== asset || typeof pkg.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(pkg.sha256)
    || typeof pkg.url !== "string" || !pkg.url.startsWith(pluginRepo + "/releases/download/")) return false;
  const [tag, file, ...extra] = pkg.url.slice((pluginRepo + "/releases/download/").length).split("/");
  return !extra.length && file === asset && (/^v[0-9][a-zA-Z0-9.+-]*$/.test(tag)
    || tag === `plugin-${item.id.slice("official.".length)}-v${item.version}`);
}

// The published index may contain several releases per ID for older app versions.
export function mergePluginCatalog(base: OfficialPluginCatalogItem[], entries: OfficialPluginCatalogItem[],
  platform: string, current = app.version): OfficialPluginCatalogItem[] {
  const merged = new Map(base.map((item) => [item.id, item]));
  for (const item of entries) {
    if (!isRegistryEntry(item, platform) || !isCompatiblePlugin(item, current)) continue;
    const old = merged.get(item.id);
    if (old) {
      const order = PluginHost.compareVersions(item.version, old.version);
      if (order !== 1 && !(order === 0 && !old.packages[platform]?.sha256)) continue;
    }
    merged.set(item.id, {
      ...item, category: inferPluginCategory(item),
      extensions: item.extensions ?? [], permissions: item.permissions ?? [], tags: item.tags ?? [],
    });
  }
  return Array.from(merged.values());
}

// Release builds bundle the complete published history. Source builds contain
// one local manifest per plugin without a digest until the package is signed.
export function initialPluginCatalog(entries: OfficialPluginCatalogItem[], platform: string, current = app.version) {
  if (entries.some((item) => item.packages?.[platform]?.sha256)) {
    return mergePluginCatalog([], entries, platform, current);
  }
  return entries.filter((item) => isCompatiblePlugin(item, current));
}
