import { supportsExtensionApi } from "../../../sdk/manifest";
import { PluginHost } from "plugin-host";
import { PLUGIN_SANDBOXES, inferPluginCategory, type OfficialPluginCatalogItem } from "./types";
import registry from "../../../plugin-registry.json";
import { isOfficialId } from "./official";
export const pluginRepo = "https://github.com/" + registry.repository;
export const PLUGIN_INDEX_URL = "https://raw.githubusercontent.com/" + registry.repository + "/" + registry.branch + "/plugins-registry.json";

export function isCompatiblePlugin(plugin: Pick<OfficialPluginCatalogItem, "version" | "runtime" | "ui" | "extensionApi">) {
  return typeof plugin?.version === "string" && PluginHost.compareVersions(plugin.version, plugin.version) === 0
    && supportsExtensionApi(plugin);
}

export function hasNewerPlugin(installed: string, candidate: OfficialPluginCatalogItem) {
  return isCompatiblePlugin(candidate) && PluginHost.compareVersions(candidate.version, installed) === 1;
}

// Never pass an arbitrary registry URL or asset path to the downloader.
export function isRegistryEntry(item: OfficialPluginCatalogItem, platform: string) {
  if (!isOfficialEntry(item) || (item.runtime === "nsh-extension"
      ? !item.ui || !!item.sandbox || item.permissions?.length !== 0
      : item.runtime !== "sidecar" || !item.sandbox || !PLUGIN_SANDBOXES.includes(item.sandbox))
    || (item.ui !== undefined && (item.ui?.runtime !== "nsh-extension" || item.ui.entry !== "ui.nshpkg"
      || !Number.isSafeInteger(item.ui.build) || item.ui.build < 1))
    || (item.beta !== undefined && typeof item.beta !== "boolean")
    || ![item.name, item.description, item.author].every((s) => typeof s === "string")
    || ![item.icon, item.nameZh, item.descriptionZh].every((s) => s === undefined || typeof s === "string")
    || ![item.tags, item.extensions, item.permissions].every((a) =>
      a === undefined || (Array.isArray(a) && a.every((s) => typeof s === "string")))) return false;

  const digest = item.packages?.[platform]?.sha256;
  return typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest) && hasOfficialAsset(item, platform);
}

// Local development catalogs may predate signing. Restrict their download
// fallback to the same repository, tag and filename as published packages.
export function hasOfficialAsset(item: OfficialPluginCatalogItem, platform: string) {
  if (!isOfficialId(item?.id) || item.official !== true) return false;
  const pkg = item.packages?.[platform];
  const asset = `${item.id}-${platform}.vfplugin`;
  if (!pkg || pkg.assetName !== asset
    || typeof pkg.url !== "string" || !pkg.url.startsWith(pluginRepo + "/releases/download/")) return false;
  const [tag, file, ...extra] = pkg.url.slice((pluginRepo + "/releases/download/").length).split("/");
  return !extra.length && file === asset && (/^v[0-9][a-zA-Z0-9.+-]*$/.test(tag)
    || tag === `plugin-${item.id.split(".")[1]}-v${item.version}`);
}

function isOfficialEntry(item: OfficialPluginCatalogItem) {
  return isOfficialId(item?.id) && item.official === true && isCompatiblePlugin(item);
}

// The published index may contain several releases per ID for different extension APIs.
export function mergePluginCatalog(base: OfficialPluginCatalogItem[], entries: OfficialPluginCatalogItem[],
  platform: string): OfficialPluginCatalogItem[] {
  const merged = new Map(base.filter(isOfficialEntry).map((item) => [item.id, item]));
  for (const item of entries) {
    if (!isRegistryEntry(item, platform)) continue;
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
export function initialPluginCatalog(entries: OfficialPluginCatalogItem[], platform: string) {
  if (entries.some((item) => item?.packages?.[platform]?.sha256)) {
    return mergePluginCatalog([], entries, platform);
  }
  return entries.filter(isOfficialEntry);
}
