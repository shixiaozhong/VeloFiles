import { supportsExtensionApi } from "../../../sdk/manifest";
import { trustedRecord } from "./official";
import { batch, computed, signal } from "nsh";
import { PluginHost } from "plugin-host";
import { locale } from "../../i18n";
import { logWarn } from "../../logger";
import { disabledPluginIds, settingsHydrated } from "./settings";
import {
  type InstalledPlugin, type PluginManifest,
} from "./types";

const _rawRecords = signal<{ id: string; installDir: string; approval: string; manifest: PluginManifest }[]>([]);
export const legacyOfficialIds = signal<string[]>([]);
const _pluginsLoaded = signal(false);

export const pluginsLoaded = () => _pluginsLoaded();

export const installedPlugins = computed((): InstalledPlugin[] => {
  const disabled = new Set(disabledPluginIds());
  return _rawRecords().map((rec) => ({
    id: rec.id,
    installDir: rec.installDir,
    approval: rec.approval,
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

export function isPluginActive(pluginId: string): boolean {
  const found = getInstalledPlugin(pluginId);
  return Boolean(found && found.enabled);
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
      !supportsExtensionApi(obj) ||
      (obj.runtime !== "sidecar" && obj.runtime !== "nsh-extension") ||
      (obj.runtime === "nsh-extension" && (!obj.ui || obj.entry !== "ui.nshpkg")) ||
      (obj.ui !== undefined && (obj.ui?.runtime !== "nsh-extension" || obj.ui.entry !== "ui.nshpkg" ||
        !Number.isSafeInteger(obj.ui.build) || obj.ui.build < 1)) ||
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
    const parsed: { id: string; installDir: string; approval: string; manifest: PluginManifest }[] = [];
    for (const rec of inventory.installed) {
      if (!trustedRecord(rec)) continue;
      const manifest = parseManifestJson(rec.manifestJson);
      if (manifest?.id === rec.id) {
        manifest.official = rec.verifiedOfficial;
        manifest.verifiedPublisher = rec.publisher;
        parsed.push({
          id: rec.id,
          installDir: rec.installDir,
          approval: rec.approval,
          manifest,
        });
      }
    }
    const disabled = new Set(disabledPluginIds());
    for (const plugin of parsed) PluginHost.setPluginDisabled(plugin.id, disabled.has(plugin.id));
    batch(() => {
      _rawRecords.set(parsed);
      legacyOfficialIds.set(inventory.legacyOfficialIds);
      _pluginsLoaded.set(true);
    });
  } catch (err) {
    logWarn("plugins", "Failed scanning installed plugins", err);
  }
  return installedPlugins();
}

export const pluginsHydrated = settingsHydrated.then(async () => {
  await refreshInstalledPlugins();
});
