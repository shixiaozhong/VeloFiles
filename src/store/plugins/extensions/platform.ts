import { Storage, colorScheme, effect, locale, untracked } from "nsh";
import { capabilities, controls } from "./capabilities";
import { getSavedPluginSettingValue } from "../settings";
import { registerTask } from "../../backgroundTasks";
import { PluginHost } from "plugin-host";
import type { Events, Json, Platform, View } from "../../../../sdk";
import { VIEW_SLOTS } from "../../../../sdk/platform";
import { logWarn } from "../../../logger";
import { activeTabId, currentPath, openNewTab, selectedEntries } from "../../tabs";
import { focusedWindowId } from "../../windows";
import { localizedPluginText } from "../registry";
import type { InstalledPlugin } from "../types";

type Handler = (data: never) => unknown;
type Capability = { name: string; version: string; implementation: object };
type Requirement = { name: string; range: string };
export interface Resources {
  id: string;
  generation: number;
  cleanup: Set<() => void>;
  views: View[];
  listeners: Map<keyof Events, Set<Handler>>;
  provides: Capability[];
  requires: Requirement[];
}
export function resources(id: string, generation: number): Resources {
  return { id, generation, cleanup: new Set(), views: [], listeners: new Map(), provides: [], requires: [] };
}

const validName = (s: string) => /^[a-zA-Z][a-zA-Z0-9._-]{0,79}$/.test(s);
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
function matches(version: string, range: string) {
  if (!range.startsWith("^")) return version === range;
  const min = range.slice(1);
  const [major, minor] = min.split(".");
  return version.startsWith(major === "0" ? "0." + minor + "." : major + ".")
    && (major !== "0" || minor !== "0" || version === min)
    && (PluginHost.compareVersions(version, min) ?? -1) >= 0;
}
export function resolveProvider<T extends Resources>(active: T[], name: string, range: string) {
  return active.flatMap((owner) => owner.provides.filter((c) => c.name === name && matches(c.version, range))
    .map((service) => ({ owner, service })))
    .sort((a, b) => PluginHost.compareVersions(b.service.version, a.service.version) ||
      a.owner.id.localeCompare(b.owner.id))[0];
}

// Resolve required dependencies in waves. A cycle cannot activate itself.
export function satisfied<T extends Resources>(candidates: T[]): T[] {
  const resolved: T[] = [];
  const missing = new Set(candidates);
  for (;;) {
    const next = [...missing].filter((owner) => owner.requires.every((r) =>
      resolveProvider(resolved, r.name, r.range)));
    if (!next.length) return resolved;
    for (const owner of next) {
      missing.delete(owner);
      resolved.push(owner);
    }
  }
}

export function dispatch<K extends keyof Events>(owners: Resources[], name: K, data: Events[K]) {
  for (const owner of owners) {
    for (const fn of [...(owner.listeners.get(name) ?? [])]) {
      const failed = (error: unknown) => logWarn(owner.id, "Event handler failed: " + name, error);
      try { Promise.resolve(fn(data as never)).catch(failed); }
      catch (error) { failed(error); }
    }
  }
}

export function observeWorkspace(active: () => Resources[], emit: <K extends keyof Events>(name: K, data: Events[K]) => void) {
  function watch<K extends keyof Events>(name: K, read: () => Events[K]) {
    let previous: string | undefined;
    effect(() => {
      if (!active().some((o) => o.listeners.get(name)?.size)) {
        previous = undefined;
        return;
      }
      const data = read();
      const key = JSON.stringify(data);
      if (previous === key) return;
      const changed = previous !== undefined;
      previous = key;
      if (changed) untracked(() => emit(name, data));
    });
  }
  watch("workspace.directoryChanged", currentPath);
  watch("workspace.selectionChanged", () => selectedEntries().map((e) => ({ ...e })));
  watch("tab.activated", activeTabId);
  watch("window.focused", focusedWindowId);
  watch("theme.changed", colorScheme);
  watch("locale.changed", locale);
}

export interface ContributionsAPI extends Pick<Platform["settings"], "schema" | "read" | "set"> {
  ui: Omit<Platform["ui"], "controls" | "registerView">;
  command: Platform["commands"]["register"];
  getSelection: Platform["workspace"]["getSelection"];
  runAction: Platform["native"]["runAction"];
}

export function platform(
  owner: Resources, requireActive: () => InstalledPlugin, active: () => Resources[],
  api: ContributionsAPI, execute: (id: string) => Promise<void>, isCurrent: () => boolean,
): Platform {
  const scoped = capabilities(owner.id, requireActive, isCurrent, owner.cleanup);
  const imports = () => {
    const { manifest } = requireActive();
    return manifest.official ? manifest.migration : undefined;
  };
  const keyFor = (key: string) => {
    requireActive();
    if (!key.length || key.length > 128) throw new Error("Invalid storage key");
    return "velofiles.data.v1/" + owner.id + "/" + encodeURIComponent(key);
  };
  const current = (name: string, range: string) => resolveProvider(active(), name, range);
  return {
    ...scoped,
    id: owner.id,
    ui: {
      ...api.ui, controls,
      registerView(view) {
        if (!validName(view.id) || !VIEW_SLOTS.includes(view.slot) || !Number.isFinite(view.priority ?? 0)
          || owner.views.some((v) => v.id === view.id)) throw new Error("Invalid or duplicate view: " + view.id);
        owner.views.push({ ...view });
      },
    },
    workspace: {
      ...scoped.workspace,
      getSelection: api.getSelection,
      currentDirectory() { requireActive(); return currentPath(); },
      openTab(path, selected) { requireActive(); openNewTab(path, selected); },
    },
    tasks: {
      ...scoped.tasks,
      async run(label, work) {
        requireActive();
        const cancel = () => task.dispose();
        const task = registerTask("extension", {
          label, priority: "maintenance", release: () => { owner.cleanup.delete(cancel); },
        });
        owner.cleanup.add(cancel);
        try {
          if (!await task.ready) throw new Error("Task cancelled");
          requireActive();
          const result = await work();
          requireActive();
          task.finish("completed");
          return result;
        } catch (error) {
          task.finish("failed");
          throw error;
        }
      },
    },
    i18n: { locale, text: localizedPluginText },
    commands: { register: api.command, execute },
    settings: {
      read: api.read, set: api.set, schema: api.schema,
      saved(key) { return isCurrent() ? getSavedPluginSettingValue(owner.id, key) : undefined; },
    },
    storage: {
      async get(key) {
        const scopedKey = keyFor(key);
        let raw = await Storage.getItem(scopedKey);
        const previous = imports()?.storage?.find((item) => item.key === key);
        if (raw == null && previous && /^explorer\.[a-zA-Z0-9]+\.v\d+$/.test(previous.source)) {
          raw = await Storage.getItem(previous.source);
          requireActive();
          if (raw != null) await Storage.setItem(scopedKey, raw);
        }
        requireActive();
        return raw == null ? undefined : JSON.parse(raw) as Json;
      },
      async set(key, value) {
        const raw = JSON.stringify(value);
        if (!raw || raw.length > 1_048_576) throw new Error("Invalid or oversized storage value");
        await Storage.setItem(keyFor(key), raw);
      },
      async remove(key) {
        if (imports()?.storage?.some((item) => item.key === key)) await Storage.setItem(keyFor(key), "null");
        else await Storage.removeItem(keyFor(key));
      },
    },
    events: {
      on(name, handler) {
        const handlers = owner.listeners.get(name) ?? new Set<Handler>();
        handlers.add(handler);
        owner.listeners.set(name, handlers);
        return () => { handlers.delete(handler); };
      },
    },
    native: {
      ...scoped.native, runAction: api.runAction,
      async invoke(method, params = null, timeout = 5000) {
        const plugin = requireActive();
        const manifest = plugin.manifest;
        if ((manifest.sandbox !== "rpc-v1" && !manifest.capabilities?.includes("rpc-v1")) || !manifest.contributes?.rpc?.includes(method)) {
          throw new Error("Undeclared RPC method: " + method);
        }
        const raw = await PluginHost.invokePluginRpc(owner.id, manifest.entry,
          JSON.stringify({ method, params }), Math.max(100, Math.min(30000, Math.round(timeout))));
        if (requireActive().approval !== plugin.approval) throw new Error("Plugin changed during RPC");
        return JSON.parse(raw) as Json;
      },
    },
    services: {
      provide(name, version, implementation) {
        if (!validName(name) || !versionPattern.test(version) || !implementation ||
            owner.provides.some((c) => c.name === name)) throw new Error("Invalid or duplicate service: " + name);
        owner.provides.push({ name, version, implementation });
      },
      require(name, range) {
        if (!validName(name) || !versionPattern.test(range.replace(/^\^/, ""))) {
          throw new Error("Invalid service dependency");
        }
        owner.requires.push({ name, range });
      },
      resolve<T extends object>(name: string, range: string) {
        requireActive();
        const match = current(name, range);
        if (!match) return undefined;
        const service = match.service;
        const verify = () => {
          requireActive();
          if (current(name, range)?.service !== service) throw new Error("Service unavailable: " + name);
        };
        return new Proxy({} as T, {
          get(_, key) {
            verify();
            const value = Reflect.get(service.implementation, key);
            if (typeof value !== "function") return value;
            return (...args: unknown[]) => { verify(); return value.apply(service.implementation, args); };
          },
        });
      },
    },
  };
}
