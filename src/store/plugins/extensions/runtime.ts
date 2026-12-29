import { showNotice } from "../../actionsCore";
import { setPluginPreference } from "../settings";
import { isOfficialId } from "../official";
import app from "../../../../nsh.json";
import { prefsHydrated } from "../../prefs";
import { appInfo } from "nsh";
import { Extensions } from "nsh/extensions";
import { PluginHost } from "plugin-host";
import { logWarn } from "../../../logger";
import { getInstalledPlugin, installedPlugins, pluginsHydrated, pluginsLoaded, refreshInstalledPlugins } from "../registry";
import type { PluginManifest } from "../types";
import {
  createAPI, disposeRegistration, isReady, registration, restoreRegistration, setReady, unregister,
} from "./registry";

type Factory = (api: ReturnType<typeof createAPI>) => () => void;
let testSources: Record<string, Factory> = {};
export function provideTestSources(sources: Record<string, Factory>) {
  if (!appInfo().development) return;
  testSources = sources;
}

const testDisposers = new Map<string, () => void>();
const prefix = app.id + ".";
const extensionId = (id: string) => prefix + id;
let starting: Promise<void> | undefined;

async function load(manifest: PluginManifest, approval: string, wanted = () => true): Promise<boolean> {
  const { id, ui } = manifest;
  if (!ui) return false;
  const previous = registration(id);
  const bytes = await PluginHost.readPluginUi(id, approval);
  if (!wanted()) return false;
  try {
    const result = await Extensions.install(bytes);
    if (!result.ok || result.id !== extensionId(id) || !registration(id) || registration(id) === previous) {
      throw new Error(String(result.error ?? "Extension did not register: " + id));
    }
    if (!wanted()) return false;
    setReady(id, ui.build, manifest);
    return true;
  } catch (err) {
    const current = registration(id);
    const running = Extensions.list().find((e) => e.id === extensionId(id));
    // If NSH rolled back a failed upgrade and re-activated the previous build,
    // keep that live registration instead of overwriting it with the disposed owner.
    const nshRestoredPrevious =
      !!current && current !== previous && !current.disposed && !!running && running.build !== ui.build;
    if (!nshRestoredPrevious) {
      if (current && current !== previous) disposeRegistration(current);
      if (previous && !previous.disposed) restoreRegistration(id, previous);
      else if (registration(id) === previous) restoreRegistration(id);
    }
    // Only the headless test entry provides source factories.
    if (appInfo().development && String(err).includes("the app has no valid host extension configuration")) {
      const activate = testSources[id];
      if (!activate) throw err;
      if (!wanted()) return false;
      testDisposers.get(id)?.();
      testDisposers.set(id, activate(createAPI()));
      setReady(id, ui.build, manifest);
      return true;
    }
    throw err;
  }
}

async function remove(id: string) {
  setReady(id);
  const target = extensionId(id);
  try {
    if (Extensions.list().some((e) => e.id === target)) await Extensions.uninstall(target);
  } finally {
    testDisposers.get(id)?.();
    testDisposers.delete(id);
    unregister(id);
  }
}

const changes = new Map<string, object>();

async function activateInstalled(id: string, cached = false) {
  const change = changes.get(id);
  const plugin = getInstalledPlugin(id);
  if (!plugin?.enabled || !plugin.manifest.ui || !plugin.approval) return;
  const { manifest, approval } = plugin;
  const build = plugin.manifest.ui.build;
  const wanted = () => {
    const current = getInstalledPlugin(id);
    return change === changes.get(id) && !!current?.enabled && current.approval === approval;
  };
  try {
    const activated = cached && !!registration(id)
      ? (setReady(id, build), true)
      : await load(manifest, approval, wanted);
    if (activated && wanted()) await PluginHost.finishPluginUi(id, approval, true);
  } catch (err) {
    if (!wanted()) return;
    // A disabled update keeps its previous package until the first successful activation.
    await PluginHost.finishPluginUi(id, approval, null);
    await refreshInstalledPlugins();
    const restored = getInstalledPlugin(id);
    if (change !== changes.get(id)) return;
    if (!restored?.enabled || !restored.approval || restored.approval === approval) throw err;
    const restoredWanted = () => {
      const current = getInstalledPlugin(id);
      return change === changes.get(id) && !!current?.enabled && current.approval === restored.approval;
    };
    if (!restored.manifest.ui) {
      await remove(id);
    } else {
      const running = Extensions.list().find((e) => e.id === extensionId(id));
      if (running?.build === restored.manifest.ui.build && registration(id)) setReady(id, running.build);
      else await load(restored.manifest, restored.approval, restoredWanted);
    }
    logWarn(id, "Rolled back an extension that failed to activate", err);
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

async function start(): Promise<boolean> {
  await Promise.all([pluginsHydrated, prefsHydrated]);
  if (!pluginsLoaded()) return false;
  // NSH activates every remaining runtime package. Remove disabled copies first,
  // retaining the signed archive in VeloFiles for re-enable and offline use.
  for (const entry of Extensions.list()) {
    if (!entry.id.startsWith(prefix)) continue;
    const id = entry.id.slice(prefix.length);
    const plugin = getInstalledPlugin(id);
    if (!isOfficialId(id) || !plugin?.enabled || !plugin.manifest.ui) await remove(id);
  }
  const results = await Extensions.activate(createAPI());
  for (const { id, enabled, manifest } of installedPlugins()) {
    if (!enabled || !manifest.ui) continue;
    const match = Extensions.list().find((e) => e.id === extensionId(id));
    const cached = match?.build === manifest.ui.build && match.version === manifest.version &&
      results.some((r) => r.id === match.id && r.ok);
    try {
      await activateInstalled(id, cached);
    } catch (err) {
      logWarn("plugins", "Failed to activate " + id, err);
      setPluginPreference(id, false);
      await remove(id);
    }
  }
  return true;
}

export function startExtensions() {
  if (starting) return starting;
  const pending = start().then(
    (started) => { if (!started) starting = undefined; },
    (err) => { starting = undefined; throw err; },
  );
  starting = pending;
  return pending;
}

// Serialize the two stores, including installs from Quick Look and settings.
let tail: Promise<unknown> = Promise.resolve();
export function withPluginLock<T>(work: () => Promise<T>): Promise<T> {
  const task = tail.then(work);
  tail = task.catch(() => {});
  return task;
}

// Apply the switch immediately. Serialize package operations with install and
// uninstall, and ignore superseded enable requests after asynchronous reads.
export function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  const plugin = getInstalledPlugin(id);
  if (!plugin || plugin.enabled === enabled) return Promise.resolve();
  if (!enabled && plugin.manifest.ui) setReady(id);
  setPluginPreference(id, enabled);
  if (!plugin.manifest.ui) return Promise.resolve();
  const change = {};
  changes.set(id, change);
  return withPluginLock(async () => {
    try {
      await startExtensions();
      if (!enabled) {
        await remove(id);
      } else if (changes.get(id) === change && getInstalledPlugin(id)?.enabled && !isReady(id)) {
        await activateInstalled(id);
      }
    } catch (err) {
      if (enabled && changes.get(id) === change && getInstalledPlugin(id)?.enabled) {
        setPluginPreference(id, false);
        await remove(id).catch((error) => logWarn(id, "Cleanup failed", error));
      }
      logWarn(id, "Plugin activation change failed", err);
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      if (changes.get(id) === change) changes.delete(id);
    }
  });
}

export async function installWithUI(
  manifest: PluginManifest, enableUI: boolean, commit: () => ReturnType<typeof PluginHost.installPluginArchive>,
) {
  const { id, ui } = manifest;
  const old = getInstalledPlugin(id)?.manifest.ui;
  if (ui || old) await startExtensions();
  const record = await commit();
  if (ui && enableUI && getInstalledPlugin(id)?.enabled !== false) {
    let loaded = false;
    try {
      loaded = await load(manifest, record.approval, () => getInstalledPlugin(id)?.enabled !== false);
      if (!loaded || getInstalledPlugin(id)?.enabled === false) return record;
    } catch (err) {
      await PluginHost.finishPluginUi(id, record.approval, false);
      await refreshInstalledPlugins();
      throw err;
    }
    await PluginHost.finishPluginUi(id, record.approval, true);
  } else if (old) {
    await remove(id);
  }
  return record;
}

export async function uninstallWithUI(id: string) {
  const plugin = getInstalledPlugin(id);
  if (plugin?.manifest.ui) {
    try {
      await startExtensions();
    } catch (err) {
      logWarn(id, "Extension runtime startup failed during uninstall", err);
    }
    await remove(id).catch((err) => logWarn(id, "Failed to unload UI during uninstall", err));
  }
  try {
    await PluginHost.uninstallPlugin(id);
  } catch (err) {
    if (plugin?.enabled && plugin.manifest.ui && plugin.approval) {
      await load(plugin.manifest, plugin.approval, () => !!getInstalledPlugin(id)?.enabled)
        .catch((restoreErr) => logWarn(id, "Failed to reload UI after uninstall error", restoreErr));
    }
    throw err;
  } finally {
    await refreshInstalledPlugins();
  }
}
