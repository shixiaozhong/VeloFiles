import { computed } from "nsh";
import type { PluginHost } from "plugin-host";
import type { InstalledPlugin, PluginManifest } from "./types";
import { seedCatalog, officialCatalog } from "./catalog";
import { getInstalledPlugin, legacyOfficialIds, refreshInstalledPlugins } from "./registry";
import {
  disabledPluginIds, importPluginPreferences, wasReplaced, markReplaced,
  setPluginPreference,
} from "./settings";

function replacementsFor(item: Pick<PluginManifest, "migration">, ids = new Set(legacyOfficialIds())) {
  return (item.migration?.replaces ?? []).filter((m) =>
    m.from.startsWith("official.") && ids.has(m.from) && !wasReplaced(m.from, m.legacyFlag));
}

// Only IDs shipped in the built-in catalog can offer a replacement. Never use
// a name, URL, permission list or any executable contribution from an old manifest.
export const pendingPluginMigrations = computed(() => {
  const ids = new Set(legacyOfficialIds());
  const disabled = new Set(disabledPluginIds());
  const pending = [];
  for (const seed of seedCatalog) {
    if (getInstalledPlugin(seed.id)) continue;
    const sourceId = ids.has(seed.id) ? seed.id : replacementsFor(seed)[0]?.from;
    if (!sourceId) continue;
    const item = officialCatalog().find((entry) => entry.id === seed.id) ?? seed;
    pending.push({ item, sourceId, wasEnabled: !disabled.has(sourceId) });
  }
  return pending;
});

export function needsPluginMigration(id: string): boolean {
  return pendingPluginMigrations().some(({ item }) => item.id === id);
}

export async function commitPluginInstall(
  manifest: PluginManifest,
  commit: (enableUI: boolean) => ReturnType<typeof PluginHost.installPluginArchive>,
): Promise<InstalledPlugin> {
  // Capture the source before the host swaps directories. A concurrent refresh
  // may already see the signed replacement by the time commit returns.
  const oldIds = new Set(legacyOfficialIds());
  const disabled = new Set(disabledPluginIds());
  const id = manifest.id;
  const existing = getInstalledPlugin(id);
  const from = existing || oldIds.has(id) ? id : replacementsFor(manifest, oldIds)[0]?.from;
  const rec = await commit(!from || !disabled.has(from));
  const signed: PluginManifest = JSON.parse(rec.manifestJson);
  // Capture host-owned preferences before publishing the new inventory, even
  // when a disabled plugin will only start on a later launch.
  if (rec.verifiedOfficial && signed.ui && existing && !existing.manifest.ui) {
    importPluginPreferences(signed, existing.manifest);
  }
  const entries = rec.verifiedOfficial ? replacementsFor(signed, oldIds) : [];
  const aliases = entries.map((m) => m.from);
  if (aliases.length) {
    // A local signed package can replace a retired ID even in a host with no bundled index.
    const source = aliases[0];
    markReplaced(id, aliases, entries.flatMap((m) => m.legacyFlag ? [m.legacyFlag] : []),
      existing || oldIds.has(id) ? undefined : { id: source, enabled: !disabled.has(source) });
  } else if (!oldIds.has(id) && !existing) {
    setPluginPreference(id, true);
  }
  await refreshInstalledPlugins();
  const installed = getInstalledPlugin(id);
  if (!installed) throw new Error(`Plugin “${id}” installed but failed manifest verification.`);
  return installed;
}
