import { EXTENSION_API } from "../../../../sdk/contracts";
import { logWarn } from "../../../logger";
import { isOfficialId } from "../official";
import { isBuiltinTable } from "../selectPreviewer";
import { dispatch, platform, resources, satisfied, type Resources } from "./platform";
import type { Events, ViewContext, ViewSlot } from "../../../../sdk";
import type { Features } from "../../../../sdk/features";
import { computed, signal, type JSX } from "nsh";
import type { FileEntry } from "explorer-fs";
import type { Command, PluginAPI, SettingsPanel, VeloFilesAPI } from "../../../../sdk/velofiles";
import { currentPath, selectedEntries } from "../../tabs";
import { currentWindowId } from "../../windows";
import { getMatchingPluginActions, invokePluginAction } from "../actions";
import { getInstalledPlugin } from "../registry";
import { getResolvedPluginSettings, getSavedPluginSettingValue, importPluginPreferences, setPluginSettingValue } from "../settings";
import type { PluginActionContext } from "../types";

export type Slot = "toolbar" | "sidebar" | "command" | "context";
interface Contributions extends Resources {
  disposed?: boolean;
  features: Features;
  commands: (Command & { slot: Slot; contexts?: PluginActionContext[] })[];
  previews: { extensions: string[]; render: (file: FileEntry) => JSX.Element }[];
  settings?: SettingsPanel & { generation: number };
}
let generation = 0;
const registered = signal<Contributions[]>([]);
const ready = signal<Record<string, number>>({});
export const extensionDialog = signal<{
  owner: Contributions;
  window: string;
  title: () => string;
  render: (close: () => void) => JSX.Element;
} | null>(null);
export const closeExtensionDialog = () => extensionDialog.set(null);

export function setReady(id: string, build?: number, verified = getInstalledPlugin(id)?.manifest) {
  // An install activates the signed UI before the new inventory is published.
  if (build && verified?.official && verified.id === id && verified.ui?.build === build) {
    importPluginPreferences(id, verified.migration?.preferences);
  }
  ready.update((old) => {
    const next = { ...old };
    if (build) next[id] = build;
    else delete next[id];
    return next;
  });
}
export function isReady(id: string) {
  return !!registration(id) && !!ready()[id] && ready()[id] === getInstalledPlugin(id)?.manifest.ui?.build;
}

export const activeExtensions = computed(() => satisfied(registered().filter((owner) => {
  const plugin = getInstalledPlugin(owner.id);
  return plugin?.enabled && plugin.manifest.official && plugin.manifest.ui?.build === ready()[owner.id]
    && !!ready()[owner.id] && (owner.features.available?.() ?? true);
})));

export function emit<K extends keyof Events>(name: K, data: Events[K]) {
  dispatch(activeExtensions(), name, data);
}

export function viewsFor(slot: ViewSlot, context: ViewContext = {}) {
  return activeExtensions().flatMap((owner) => owner.views
    .filter((view) => view.slot === slot && (view.when?.(context) ?? true))
    .map((view) => ({ ...view, key: owner.generation + ":" + view.id, ownerId: owner.id })))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.ownerId.localeCompare(b.ownerId)
      || a.id.localeCompare(b.id));
}

export function visibleCommands(slot: Slot, context?: PluginActionContext) {
  return activeExtensions().flatMap((owner) => owner.commands.filter((item) =>
    item.slot === slot && (!context || item.contexts?.includes(context)) && (item.when?.() ?? true))
    .map((item) => ({ ...item, key: owner.generation + ":" + item.id, owner })));
}

export function previewFor(extension: string) {
  if (isBuiltinTable(extension)) return null;
  const ext = extension.replace(/^\./, "").toLowerCase();
  for (const owner of activeExtensions()) {
    const preview = owner.previews.find((p) => p.extensions.includes(ext));
    if (preview) return { ...preview, generation: owner.generation };
  }
  return null;
}

export function settingsPanel(id: string) {
  return activeExtensions().find((item) => item.id === id)?.settings;
}

export function registration(id: string) {
  return registered().find((item) => item.id === id);
}
export function restoreRegistration(id: string, previous?: Contributions) {
  registered.update((items) => [...items.filter((item) => item.id !== id), ...(previous ? [previous] : [])]);
}

export function drainCleanup(owner: Contributions) {
  if (extensionDialog()?.owner === owner) closeExtensionDialog();
  for (const cancel of owner.cleanup) {
    try { cancel(); } catch (err) { logWarn(owner.id, "Task cleanup failed", err); }
  }
  owner.cleanup.clear();
}

export function disposeRegistration(owner: Contributions) {
  dispose(owner);
}

export function unregister(id: string) {
  const owner = registration(id);
  if (owner) dispose(owner);
}

function dispose(owner: Contributions) {
  owner.disposed = true;
  if (registration(owner.id) === owner) restoreRegistration(owner.id);
  drainCleanup(owner);
  owner.listeners.clear();
  owner.provides.length = 0;
}

function register(id: string, setup: (api: PluginAPI) => void) {
  if (!isOfficialId(id)) throw new Error("Invalid extension owner");
  const owner: Contributions = { ...resources(id, ++generation), features: {}, commands: [], previews: [] };
  const requireActive = () => {
    const plugin = getInstalledPlugin(id);
    if (!plugin || !activeExtensions().includes(owner)) throw new Error("Inactive extension: " + id);
    return plugin;
  };
  function add(slot: Slot, command: Command, contexts?: PluginActionContext[]) {
    if (!command.id || owner.commands.some((c) => c.slot === slot && c.id === command.id)) {
      throw new Error("Invalid or duplicate command");
    }
    owner.commands.push({ ...command, slot, contexts, run: () => {
      requireActive();
      return command.run();
    } });
  }
  const contributions = {
    ui: {
      registerSettings(render, replaces) { owner.settings = { render, replaces, generation: owner.generation }; },
      registerToolbar: (c) => add("toolbar", c),
      registerSidebar: (c) => add("sidebar", c),
      registerContextMenu: (c, contexts) => add("context", c, contexts),
      registerPreview(extensions, render) {
        owner.previews.push({ extensions: extensions.map((ext) => ext.replace(/^\./, "").toLowerCase()), render });
      },
      openDialog(title, render) {
        requireActive();
        extensionDialog.set({ owner, title, render, window: currentWindowId() });
      },
    },
    command: (c) => add("command", c),
    getSelection() {
      if (!activeExtensions().includes(owner)) return [];
      return selectedEntries().map((entry) => ({ ...entry }));
    },
    read() {
      const plugin = requireActive();
      const values = getResolvedPluginSettings(plugin);
      for (const key of Object.keys(plugin.manifest.contributes?.privateSettings ?? {})) {
        const value = getSavedPluginSettingValue(id, key);
        if (value !== undefined) values[key] = value;
      }
      return values;
    },
    schema: () => activeExtensions().includes(owner) ? requireActive().manifest.contributes?.settings ?? [] : [],
    set(key, value, options) {
      const definitions = requireActive().manifest.contributes;
      const row = definitions?.settings?.find((s) => s.key === key);
      const type = row?.type ?? definitions?.privateSettings?.[key];
      if (!type || (type === "select" ? !row?.options?.some((o) => o.value === value) : typeof value !== type)
          || (typeof value === "number" && !Number.isFinite(value))) throw new Error("Invalid plugin setting: " + key);
      setPluginSettingValue(id, key, value, options);
    },
    async runAction(actionId) {
      requireActive();
      const entries = selectedEntries();
      const context = !entries.length ? "background" : entries.every((e) => e.isDir) ? "dir" : "file";
      const match = getMatchingPluginActions(context, entries)
        .find((m) => m.plugin.id === id && m.action.id === actionId);
      if (!match) throw new Error("Action unavailable for this selection");
      await invokePluginAction(match, context, entries, currentPath());
    },
  } satisfies import("./platform").ContributionsAPI;
  const execute = async (key: string) => {
    requireActive();
    const [idPart, commandId] = key.includes(":") ? key.split(":") : [id, key];
    const target = activeExtensions().find((item) => item.id === idPart);
    const command = target?.commands.find((item) => item.slot === "command" && item.id === commandId);
    if (!command || !(command.when?.() ?? true)) throw new Error("Command unavailable: " + key);
    await command.run();
  };
  setup({
    contribute(features) { owner.features = features; },
    ...platform(owner, requireActive, activeExtensions, contributions, execute, () => registration(id) === owner),
  });
  restoreRegistration(id, owner);
  return () => dispose(owner);
}

export function createAPI(): VeloFilesAPI {
  return { version: EXTENSION_API, register };
}
