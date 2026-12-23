import * as fsPromises from "fs/promises";
import { signal } from "nsh";
import { PluginHost } from "plugin-host";
import { logWarn } from "../../logger";
import { BUILTIN_UPDATE_PROXIES, updateCustomProxyUrl, updateProxyPreset, updateRouteMode } from "../prefs";
import { normalizeUpdateProxyBase } from "../updater";
import { isCompatiblePlugin, isRegistryEntry, mergePluginCatalog, PLUGIN_INDEX_URL, pluginRepo } from "./updates";
import type { OfficialPluginCatalogItem, OfficialPluginPackageAsset } from "./types";

const appRegistryUrl = `${pluginRepo}/releases/latest/download/plugins-registry.json`;
export const seedCatalog = (JSON.parse(PluginHost.bundledCatalog()) as OfficialPluginCatalogItem[])
  .filter((item) => isCompatiblePlugin(item));
const remotePackages = new WeakSet<OfficialPluginCatalogItem>();
const _catalogUnavailable = signal(false);
export const catalogUnavailable = () => _catalogUnavailable();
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

// Asset names are reused across releases. A development build must never shadow a remote update.
export function localPluginPackage(item: OfficialPluginCatalogItem): string | null {
  const pkg = getCatalogPackageForCurrentPlatform(item);
  if (!pkg || remotePackages.has(item)) return null;
  try {
    return PluginHost.findLocalPluginAsset(pkg.assetName);
  } catch {
    return null;
  }
}

export const hasLocalOfficialPluginPackage = (item: OfficialPluginCatalogItem) => !!localPluginPackage(item);

/** Builds ordered download URLs honoring VeloFiles' GitHub / gh-proxy acceleration settings. */
export function buildPluginDownloadUrls(rawGithubUrl: string): string[] {
  const route = updateRouteMode();
  const preset = updateProxyPreset();
  const custom = updateCustomProxyUrl();

  if (route === "github" || (!rawGithubUrl.startsWith("https://github.com/") && rawGithubUrl !== PLUGIN_INDEX_URL)) {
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

async function readAcrossRoutes<T>(url: string, timeout: number, read: (response: Response) => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (const route of buildPluginDownloadUrls(url)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const resp = await fetch(route, { signal: controller.signal });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await read(resp);
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Download failed");
}

export function downloadPlugin(url: string) {
  return readAcrossRoutes(url, 120_000, (response) => response.arrayBuffer());
}

function registryEntries(text: string, platform: string): OfficialPluginCatalogItem[] {
  const data = JSON.parse(text);
  if (data?.schemaVersion !== 1 || !Array.isArray(data.plugins) ||
    !data.plugins.some((item: OfficialPluginCatalogItem) => isRegistryEntry(item, platform))) {
    throw new Error("Invalid plugin registry");
  }
  return data.plugins;
}

async function loadCatalog() {
  const platform = PluginHost.platformArchKey();
  const current = _officialCatalog();
  // The application release is a fallback for installations before the first standalone release.
  for (const url of [PLUGIN_INDEX_URL, appRegistryUrl]) {
    try {
      const entries = await readAcrossRoutes(url, 6000, async (res) => registryEntries(await res.text(), platform));
      const merged = mergePluginCatalog(current, entries, platform);
      for (const item of merged) {
        if (!current.includes(item)) remotePackages.add(item);
      }
      _officialCatalog.set(merged);
      _catalogUnavailable.set(false);
      return;
    } catch (err) {
      logWarn("plugins", "Plugin registry unavailable", err);
    }
  }
  _catalogUnavailable.set(true);
  try {
    const local = PluginHost.findLocalPluginAsset("plugins-registry.json");
    if (local) {
      const entries = registryEntries(await fsPromises.readFile(local, "utf8"), platform);
      _officialCatalog.set(mergePluginCatalog(current, entries, platform));
    }
  } catch (err) {
    logWarn("plugins", "Local plugin registry unavailable", err);
  }
}

let pending: Promise<OfficialPluginCatalogItem[]> | undefined;
let nextCheck = 0;

export function refreshOfficialPluginCatalog(automatic = false): Promise<OfficialPluginCatalogItem[]> {
  if (pending) return pending;
  if (automatic && Date.now() < nextCheck) return Promise.resolve(_officialCatalog());
  _catalogRefreshing.set(true);
  pending = loadCatalog().then(() => _officialCatalog()).finally(() => {
    nextCheck = Date.now() + (_catalogUnavailable() ? 60_000 : 15 * 60_000);
    pending = undefined;
    _catalogRefreshing.set(false);
  });
  return pending;
}
