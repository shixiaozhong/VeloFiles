import { legacyPreference } from "../preferences/persistence";
import { batch, signal, Storage } from "nsh";
import { PluginHost } from "plugin-host";
import { saveLocalSetting } from "../localSettings";
import { isOfficialId } from "./official";
import { type InstalledPlugin, type PluginManifest } from "./types";

const legacyFlags: Record<string, true> = {};
interface PersistedPluginPrefs {
  disabledIds?: string[];
  settings?: Record<string, Record<string, string | number | boolean>>;
  migratedIds?: string[];
  seenUpdates?: Record<string, string>;
}

const PLUGINS_STORAGE_KEY = "explorer.plugins.v1";
const _disabledPluginIds = signal<string[]>([]);
const _pluginSettings = signal<Record<string, Record<string, string | number | boolean>>>({});
const _migratedIds = signal<string[]>([]);
const _seenUpdates = signal<Record<string, string>>({});
const _pluginDisabledListeners = new Set<(pluginId: string) => void>();

export function onPluginDisabled(listener: (pluginId: string) => void): () => void {
  _pluginDisabledListeners.add(listener);
  return () => {
    _pluginDisabledListeners.delete(listener);
  };
}

export const disabledPluginIds = () => _disabledPluginIds();
export const migratedIds = () => _migratedIds();
export const seenPluginUpdates = () => _seenUpdates();

export function recordSeenUpdates(updates: { id: string; version: string }[]) {
  if (!updates.length) return;
  const seen = { ..._seenUpdates() };
  for (const { id, version } of updates) seen[id] = version;
  _seenUpdates.set(seen);
  persistPluginPrefs();
}

export function wasReplaced(id: string, flag?: string) {
  return migratedIds().includes(id) || (!!flag && legacyFlags[flag] === true);
}
export function markReplaced(replacement: string, sources: string[], flags: string[], previous?: { id: string; enabled: boolean }) {
  for (const flag of flags) if (/^legacy[A-Z][A-Za-z0-9]+$/.test(flag)) legacyFlags[flag] = true;
  _migratedIds.update((old) => [...new Set([...old, ...sources])]);
  if (previous) {
    _pluginSettings.update((prev) => ({
      ...prev,
      [replacement]: { ...prev[previous.id], ...prev[replacement] },
    }));
    setPluginPreference(replacement, previous.enabled);
  } else {
    persistPluginPrefs();
  }
}

function persistPluginPrefs(): void {
  const payload: PersistedPluginPrefs = {
    disabledIds: _disabledPluginIds(),
    settings: _pluginSettings(),
    migratedIds: migratedIds(),
    seenUpdates: _seenUpdates(),
    ...legacyFlags,
  };
  void saveLocalSetting(PLUGINS_STORAGE_KEY, payload);
}

export const settingsHydrated: Promise<void> = Storage.getItem(PLUGINS_STORAGE_KEY)
  .then((raw) => {
    if (raw) {
      try {
        const saved = JSON.parse(raw) as PersistedPluginPrefs;
        batch(() => {
          for (const [flag, value] of Object.entries(saved)) {
            if (/^legacy[A-Z][A-Za-z0-9]+$/.test(flag) && value === true) legacyFlags[flag] = true;
          }
          _migratedIds.set(Array.isArray(saved.migratedIds) ? saved.migratedIds.filter((id) => typeof id === "string") : []);
          if (saved.seenUpdates && typeof saved.seenUpdates === "object") {
            const seen: Record<string, string> = {};
            for (const [id, version] of Object.entries(saved.seenUpdates)) {
              if (isOfficialId(id) && typeof version === "string" && PluginHost.compareVersions(version, version) === 0) {
                seen[id] = version;
              }
            }
            _seenUpdates.set(seen);
          }
          if (Array.isArray(saved.disabledIds)) {
            _disabledPluginIds.set(
              saved.disabledIds.filter((id): id is string => typeof id === "string"),
            );
          }
          if (saved.settings && typeof saved.settings === "object") {
            _pluginSettings.set(saved.settings);
          }
        });
      } catch {
        // Ignore corrupt saved plugin prefs.
      }
    }
  })
  .catch(() => {});

// Installation and migration already hold the runtime lock.
export function setPluginPreference(pluginId: string, enabled: boolean): void {
  const cur = new Set(_disabledPluginIds());
  PluginHost.setPluginDisabled(pluginId, !enabled);
  if (enabled) {
    cur.delete(pluginId);
  } else {
    cur.add(pluginId);
    for (const listener of _pluginDisabledListeners) {
      listener(pluginId);
    }
  }
  _disabledPluginIds.set(Array.from(cur));
  persistPluginPrefs();
}

export function isValidPluginSetting(
  manifest: PluginManifest, key: string, value: unknown,
): value is string | number | boolean {
  const row = manifest.contributes?.settings?.find((s) => s.key === key);
  const type = row?.type ?? manifest.contributes?.privateSettings?.[key];
  if (type === "select") return !!row?.options?.some((o) => o.value === value);
  return !!type && typeof value === type && (typeof value !== "number" || Number.isFinite(value));
}

export function importPluginPreferences(manifest: PluginManifest, previous?: PluginManifest) {
  const { id } = manifest;
  const mapping = manifest.migration?.preferences;
  if (!mapping) return;
  // The native-only host read mapped settings from app preferences, even if the
  // old plugin also had a stale copy. Only that first UI upgrade may replace it.
  const nativeSettings = previous?.id === id && !previous.ui ? previous.contributes?.settings : undefined;
  const values: Record<string, string | number | boolean> = {};
  for (const [source, key] of Object.entries(mapping)) {
    const saved = getSavedPluginSettingValue(id, key);
    if (!key || (saved !== undefined && !nativeSettings?.some((row) => row.key === key))) continue;
    const value = legacyPreference(source);
    if (value !== saved && isValidPluginSetting(manifest, key, value)) values[key] = value;
  }
  if (!Object.keys(values).length) return;
  _pluginSettings.update((prev) => ({ ...prev, [id]: { ...prev[id], ...values } }));
  persistPluginPrefs();
}

export function getSavedPluginSettingValue(
  pluginId: string,
  key: string,
): string | number | boolean | undefined {
  return _pluginSettings()[pluginId]?.[key];
}

export function getPluginSettingValue(
  plugin: InstalledPlugin | PluginManifest,
  key: string,
): string | number | boolean | undefined {
  const manifest = "manifest" in plugin ? plugin.manifest : plugin;
  const saved = _pluginSettings()[manifest.id]?.[key];
  if (saved !== undefined) return saved;
  const schema = manifest.contributes?.settings?.find((s) => s.key === key);
  return schema?.default;
}

export function getResolvedPluginSettings(
  plugin: InstalledPlugin | PluginManifest,
): Record<string, string | number | boolean> {
  const manifest = "manifest" in plugin ? plugin.manifest : plugin;
  const out: Record<string, string | number | boolean> = {};
  for (const s of manifest.contributes?.settings ?? []) {
    const v = getPluginSettingValue(manifest, s.key);
    if (v !== undefined) {
      out[s.key] = v;
    }
  }
  return out;
}

export function setPluginSettingValue(
  pluginId: string,
  key: string,
  value: string | number | boolean,
  options: { persist?: boolean } = {},
): void {
  _pluginSettings.update((prev) => ({
    ...prev,
    [pluginId]: {
      ...(prev[pluginId] ?? {}),
      [key]: value,
    },
  }));
  if (options.persist !== false) {
    persistPluginPrefs();
  }
}
