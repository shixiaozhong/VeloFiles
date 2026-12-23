import { computed, Storage } from "nsh";
import type { PluginHost } from "plugin-host";
import { logWarn } from "../../logger";
import { PREFS_KEY } from "../preferences/persistence";
import { seedCatalog, officialCatalog } from "./catalog";
import { getInstalledPlugin, legacyOfficialIds, refreshInstalledPlugins } from "./registry";
import {
  disabledPluginIds, legacyPreviewReplaced, markPreviewReplaced,
  getSavedPluginSettingValue, setPluginEnabled, setPluginSettingValue,
} from "./settings";
import { LEGACY_MODEL3D_ID, OFFICIAL_PREVIEW_PACK_PLUGIN_ID, type InstalledPlugin } from "./types";

// Only IDs shipped in the built-in catalog can offer a replacement. Never use
// a name, URL, permission list or any executable contribution from an old manifest.
export const pendingPluginMigrations = computed(() => {
  const ids = new Set(legacyOfficialIds());
  const disabled = new Set(disabledPluginIds());
  const pending = [];
  for (const seed of seedCatalog) {
    if (getInstalledPlugin(seed.id)) continue;
    const replaces3d = seed.id === OFFICIAL_PREVIEW_PACK_PLUGIN_ID &&
      ids.has(LEGACY_MODEL3D_ID) && !legacyPreviewReplaced();
    if (!ids.has(seed.id) && !replaces3d) continue;
    const sourceId = ids.has(seed.id) ? seed.id : LEGACY_MODEL3D_ID;
    const item = officialCatalog().find((entry) => entry.id === seed.id) ?? seed;
    pending.push({ item, sourceId, wasEnabled: !disabled.has(sourceId) });
  }
  return pending;
});

export function needsPluginMigration(id: string): boolean {
  return pendingPluginMigrations().some(({ item }) => item.id === id);
}

async function restoreLegacyPreviewDetail() {
  // Newer builds store detail globally. Only fill the gap in older profiles.
  const detail = getSavedPluginSettingValue(OFFICIAL_PREVIEW_PACK_PLUGIN_ID, "detail");
  if (detail === undefined) return;
  try {
    const raw = await Storage.getItem(PREFS_KEY);
    if (!raw || JSON.parse(raw)?.previewModel3dDetail === undefined) {
      setPluginSettingValue(OFFICIAL_PREVIEW_PACK_PLUGIN_ID, "detail", detail, { persist: false });
    }
  } catch (err) {
    logWarn("plugins", "Failed to read the existing 3D preview preference", err);
  }
}

export async function commitPluginInstall(
  id: string,
  commit: () => ReturnType<typeof PluginHost.installPluginArchive>,
): Promise<InstalledPlugin> {
  // Capture the source before the host swaps directories. A concurrent refresh
  // may already see the signed replacement by the time commit returns.
  const migration = pendingPluginMigrations().find(({ item }) => item.id === id);
  const replaces3d = id === OFFICIAL_PREVIEW_PACK_PLUGIN_ID && legacyOfficialIds().includes(LEGACY_MODEL3D_ID);
  const existing = getInstalledPlugin(id);
  const rec = await commit();
  if (rec.verifiedOfficial && replaces3d) {
    if (migration?.sourceId === LEGACY_MODEL3D_ID) {
      markPreviewReplaced(id, { id: migration.sourceId, enabled: migration.wasEnabled });
      await restoreLegacyPreviewDetail();
    } else {
      markPreviewReplaced(id);
    }
  } else if (!migration && !existing) {
    setPluginEnabled(id, true);
  }
  await refreshInstalledPlugins();
  const installed = getInstalledPlugin(id);
  if (!installed) throw new Error(`Plugin “${id}” installed but failed manifest verification.`);
  return installed;
}
