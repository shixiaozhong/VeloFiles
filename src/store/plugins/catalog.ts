import * as fsPromises from "fs/promises";
import { signal } from "nsh";
import { PluginHost } from "plugin-host";
import { logWarn } from "../../logger";
import { BUILTIN_UPDATE_PROXIES, updateCustomProxyUrl, updateProxyPreset, updateRouteMode } from "../prefs";
import { normalizeUpdateProxyBase } from "../updater";
import { PLUGIN_SANDBOXES, inferPluginCategory, type OfficialPluginCatalogItem, type OfficialPluginPackageAsset } from "./types";

const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";
const GITHUB_PLUGINS_REGISTRY_URL = `${GITHUB_REPO_URL}/releases/latest/download/plugins-registry.json`;

export const seedCatalog: OfficialPluginCatalogItem[] = JSON.parse(PluginHost.bundledCatalog());
const _officialCatalog = signal<OfficialPluginCatalogItem[]>(seedCatalog);
const _catalogRefreshing = signal(false);
export const officialCatalog = () => _officialCatalog();
export const catalogRefreshing = () => _catalogRefreshing();

export function getCatalogPackageForCurrentPlatform(
  item: OfficialPluginCatalogItem,
): OfficialPluginPackageAsset | null {
  const archKey = PluginHost.platformArchKey();
  return item.packages?.[archKey] ?? null;
}

/** True when a prebuilt `.vfplugin` package for `item` already exists locally (no network download needed). */
export function hasLocalOfficialPluginPackage(item: OfficialPluginCatalogItem): boolean {
  const pkg = getCatalogPackageForCurrentPlatform(item);
  if (!pkg) return false;
  try {
    return Boolean(PluginHost.findLocalPluginAsset(pkg.assetName));
  } catch {
    return false;
  }
}

/** Builds ordered download URLs honoring VeloFiles' GitHub / gh-proxy acceleration settings. */
export function buildPluginDownloadUrls(rawGithubUrl: string): string[] {
  const route = updateRouteMode();
  const preset = updateProxyPreset();
  const custom = updateCustomProxyUrl();

  if (route === "github" || !rawGithubUrl.startsWith("https://github.com/")) {
    return [rawGithubUrl];
  }

  const bases: string[] = [];
  const pushBase = (raw: string) => {
    const norm = normalizeUpdateProxyBase(raw);
    if (norm && !bases.includes(norm)) {
      bases.push(norm);
    }
  };
  if (preset === "custom") {
    pushBase(custom);
  } else {
    pushBase(preset);
  }
  for (const b of BUILTIN_UPDATE_PROXIES) {
    pushBase(b);
  }

  const proxied = bases.map((base) => `${base}${rawGithubUrl}`);
  return route === "proxy" ? proxied : [rawGithubUrl, ...proxied];
}

export async function fetchAcrossRoutes(rawGithubUrl: string): Promise<Response> {
  const urls = buildPluginDownloadUrls(rawGithubUrl);
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        return resp;
      }
      lastErr = new Error(`HTTP ${resp.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "Download failed"));
}

export async function refreshOfficialPluginCatalog(): Promise<OfficialPluginCatalogItem[]> {
  if (_catalogRefreshing()) return _officialCatalog();
  _catalogRefreshing.set(true);
  try {
    // Fall back to the local registry in `.nsh/plugins/plugins-registry.json` when developing locally if remote isn't live yet.
    const localRegistryPath = PluginHost.findLocalPluginAsset("plugins-registry.json");
    let parsedPlugins: OfficialPluginCatalogItem[] | null = null;

    try {
      const resp = await fetchAcrossRoutes(GITHUB_PLUGINS_REGISTRY_URL);
      const json = (await resp.json()) as { plugins?: OfficialPluginCatalogItem[] };
      if (Array.isArray(json?.plugins) && json.plugins.length > 0) {
        parsedPlugins = json.plugins;
      }
    } catch {
      if (localRegistryPath) {
        const text = await fsPromises.readFile(localRegistryPath, "utf8");
        const json = JSON.parse(text) as { plugins?: OfficialPluginCatalogItem[] };
        if (Array.isArray(json?.plugins) && json.plugins.length > 0) {
          parsedPlugins = json.plugins;
        }
      }
    }

    if (parsedPlugins) {
      const merged = new Map<string, OfficialPluginCatalogItem>();
      for (const seed of seedCatalog) {
        merged.set(seed.id, seed);
      }
      for (const item of parsedPlugins) {
        if (item?.runtime === "sidecar" && typeof item.id === "string" && item.id.startsWith("official.") &&
            item.sandbox && PLUGIN_SANDBOXES.includes(item.sandbox) && getCatalogPackageForCurrentPlatform(item)) {
          merged.set(item.id, {
            ...item,
            category: inferPluginCategory(item),
            extensions: Array.isArray(item.extensions) ? item.extensions : [],
            permissions: Array.isArray(item.permissions) ? item.permissions : [],
            tags: Array.isArray(item.tags) ? item.tags : [],
          });
        }
      }
      _officialCatalog.set(Array.from(merged.values()));
    }
  } catch (err) {
    logWarn("plugins", "Failed refreshing official plugin catalog", err);
  } finally {
    _catalogRefreshing.set(false);
  }
  return _officialCatalog();
}
