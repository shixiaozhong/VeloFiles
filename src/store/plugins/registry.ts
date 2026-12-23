import { batch, computed, signal } from "nsh";
import { PluginHost } from "plugin-host";
import { locale } from "../../i18n";
import { logWarn } from "../../logger";
import { disabledPluginIds, settingsHydrated } from "./settings";
import {
  OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID, OFFICIAL_SMART_ORGANIZE_PLUGIN_ID,
  OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, OFFICIAL_GIT_PLUGIN_ID,
  type InstalledPlugin, type PluginManifest,
} from "./types";

const _rawRecords = signal<{ id: string; installDir: string; manifest: PluginManifest }[]>([]);
export const legacyOfficialIds = signal<string[]>([]);
const _pluginsLoaded = signal(false);

export const pluginsLoaded = () => _pluginsLoaded();

export const installedPlugins = computed((): InstalledPlugin[] => {
  const disabled = new Set(disabledPluginIds());
  return _rawRecords().map((rec) => ({
    id: rec.id,
    installDir: rec.installDir,
    manifest: rec.manifest,
    enabled: !disabled.has(rec.id),
  }));
});

export function getInstalledPlugin(pluginId: string): InstalledPlugin | null {
  return installedPlugins().find((p) => p.id === pluginId) ?? null;
}

/** Only verified providers can own a built-in scheme or receive file metadata. */
export function activeVirtualFolderProvider(id: string, scheme: string, protocol: string) {
  const plugin = getInstalledPlugin(id);
  if (!plugin?.enabled || !plugin.manifest.official ||
      !plugin.manifest.permissions?.includes("fs:read")) return null;
  const providers = plugin.manifest.contributes?.virtualFolders;
  return Array.isArray(providers) && providers.some((v) => v?.scheme === scheme && v.protocol === protocol)
    ? plugin : null;
}

export const activeSmartCollectionsPlugin = () =>
  activeVirtualFolderProvider(OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID, "smart", "collections-v1");
export const smartCollectionsEnabled = () => activeSmartCollectionsPlugin() !== null;

export function activeOrganizerPlugin() {
  const plugin = getInstalledPlugin(OFFICIAL_SMART_ORGANIZE_PLUGIN_ID);
  if (!plugin?.enabled || !plugin.manifest.official ||
      !plugin.manifest.permissions?.includes("fs:read") ||
      !plugin.manifest.permissions.includes("fs:write")) return null;
  return plugin;
}

export const tidyEnabled = () => activeOrganizerPlugin() !== null;

export function isPluginActive(pluginId: string): boolean {
  const found = getInstalledPlugin(pluginId);
  return Boolean(found && found.enabled);
}

/** Returns the active `official.git-integration` plugin record when installed and enabled. */
export function getActiveGitPlugin(): InstalledPlugin | null {
  const found = getInstalledPlugin(OFFICIAL_GIT_PLUGIN_ID);
  return found && found.enabled ? found : null;
}

/** True when the optional `official.git-integration` plugin is installed and enabled. */
export function isGitPluginActive(): boolean {
  return getActiveGitPlugin() !== null;
}

/** Returns the active `official.ambient-wallpaper` plugin record when installed and enabled. */
export function getActiveAmbientWallpaperPlugin(): InstalledPlugin | null {
  const found = getInstalledPlugin(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID);
  return found && found.enabled ? found : null;
}

/** True when the optional `official.ambient-wallpaper` plugin is installed and enabled. */
export function isAmbientWallpaperPluginEnabled(): boolean {
  return getActiveAmbientWallpaperPlugin() !== null;
}

export function localizedPluginText(enText?: string, zhText?: string): string {
  const isZh = locale().toLowerCase().startsWith("zh");
  if (isZh && zhText && zhText.trim().length > 0) {
    return zhText;
  }
  return enText ?? zhText ?? "";
}

export function parseManifestJson(raw: string): PluginManifest | null {
  try {
    const obj = JSON.parse(raw) as PluginManifest;
    if (
      !obj ||
      typeof obj.id !== "string" ||
      typeof obj.name !== "string" ||
      typeof obj.version !== "string" ||
      obj.runtime !== "sidecar" ||
      typeof obj.entry !== "string"
    ) {
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

export async function refreshInstalledPlugins(): Promise<InstalledPlugin[]> {
  try {
    const inventory = await PluginHost.scanPluginInventory();
    const parsed: { id: string; installDir: string; manifest: PluginManifest }[] = [];
    for (const rec of inventory.installed) {
      if (!rec.verifiedOfficial) continue;
      const manifest = parseManifestJson(rec.manifestJson);
      if (manifest) {
        manifest.official = rec.verifiedOfficial;
        manifest.verifiedPublisher = rec.publisher;
        parsed.push({
          id: rec.id,
          installDir: rec.installDir,
          manifest,
        });
      }
    }
    batch(() => {
      _rawRecords.set(parsed);
      legacyOfficialIds.set(inventory.legacyOfficialIds);
      _pluginsLoaded.set(true);
    });
  } catch (err) {
    logWarn("plugins", "Failed scanning installed plugins", err);
    _pluginsLoaded.set(true);
  }
  return installedPlugins();
}

export const pluginsHydrated = settingsHydrated.then(async () => {
  await refreshInstalledPlugins();
});
