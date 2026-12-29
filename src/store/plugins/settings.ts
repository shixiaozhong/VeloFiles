import { legacyPreference } from "../preferences/persistence";
import { batch, signal, Storage } from "nsh";
import { PluginHost } from "plugin-host";
import { logWarn } from "../../logger";
import { type InstalledPlugin, type PluginManifest } from "./types";

const legacyFlags: Record<string, true> = {};
interface PersistedPluginPrefs {
  disabledIds?: string[];
  settings?: Record<string, Record<string, string | number | boolean>>;
  migratedIds?: string[];
}

const PLUGINS_STORAGE_KEY = "explorer.plugins.v1";
const _disabledPluginIds = signal<string[]>([]);
const _pluginSettings = signal<Record<string, Record<string, string | number | boolean>>>({});
const _migratedIds = signal<string[]>([]);
const _pluginDisabledListeners = new Set<(pluginId: string) => void>();

export function onPluginDisabled(listener: (pluginId: string) => void): () => void {
  _pluginDisabledListeners.add(listener);
  return () => {
    _pluginDisabledListeners.delete(listener);
  };
}

export const disabledPluginIds = () => _disabledPluginIds();
export const migratedIds = () => _migratedIds();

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
    ...legacyFlags,
  };
  void Storage.setItem(PLUGINS_STORAGE_KEY, JSON.stringify(payload)).catch((err) => {
    logWarn("plugins", "Failed to persist plugin preferences", err);
  });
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

export function importPluginPreferences(id: string, mapping?: Record<string, string>) {
  if (!mapping) return;
  const values: Record<string, string | number | boolean> = {};
  for (const [source, key] of Object.entries(mapping)) {
    if (!key || getSavedPluginSettingValue(id, key) !== undefined) continue;
    const value = legacyPreference(source);
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
      values[key] = value;
    }
  }
  if (!Object.keys(values).length) return;
  _pluginSettings.update((prev) => ({ ...prev, [id]: { ...values, ...prev[id] } }));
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
