import { Clipboard } from "nsh";
import type { FileEntry } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { locale } from "../../i18n";
import { showNotice } from "../actionsCore";
import { refresh } from "../tabs";
import { featureFor } from "./extensions/kernel";
import { installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings } from "./settings";
import {
  matchesExtList,
  type InstalledPlugin, type PluginActionContext, type PluginActionContribution,
} from "./types";

export interface MatchedPluginAction {
  plugin: InstalledPlugin;
  action: PluginActionContribution;
}

export function getMatchingPluginActions(
  contextKind: PluginActionContext,
  entries: FileEntry[],
): MatchedPluginAction[] {
  const out: MatchedPluginAction[] = [];
  for (const plugin of installedPlugins()) {
    if (!plugin.enabled || (plugin.manifest.ui && !featureFor(plugin.id))) continue;
    for (const action of plugin.manifest.contributes?.actions ?? []) {
      const contexts = action.contexts ?? ["file", "dir"];
      if (!contexts.includes(contextKind)) continue;

      if (contextKind !== "background") {
        const sel = action.selection ?? "any";
        if (sel === "single" && entries.length !== 1) continue;
        if (sel === "multiple" && entries.length < 2) continue;

        if (
          contextKind === "file" &&
          action.extensions &&
          action.extensions.length > 0 &&
          !entries.every(
            (e) =>
              !e.isDir &&
              matchesExtList(action.extensions, e.extension, { emptyMatchesAll: true }),
          )
        ) {
          continue;
        }
      }
      out.push({ plugin, action });
    }
  }
  return out;
}

export async function invokePluginAction(
  match: MatchedPluginAction,
  contextKind: PluginActionContext,
  entries: FileEntry[],
  currentDir: string,
): Promise<void> {
  const { plugin, action } = match;
  const settings = getResolvedPluginSettings(plugin);
  const handler = featureFor(plugin.id);
  if (plugin.manifest.ui && !handler) return;
  if (handler?.compareEntries) entries = [...entries].sort(handler.compareEntries);
  const ctx = {
    actionId: action.id,
    paths: entries.map((e) => e.path),
    entries: entries.map((e) => ({
      path: e.path,
      name: e.name,
      extension: e.extension,
      isDir: e.isDir,
      size: e.size,
    })),
    currentDir,
    contextKind,
    settings,
    locale: locale(),
  };

  try {
    const request = { action, entries, currentDir, settings };
    if (await handler?.onAction?.(request)) return;
    if (!isPluginActive(plugin.id) || handler !== featureFor(plugin.id)) return;
    let clipboardText = "";
    if (plugin.manifest.permissions?.includes("clipboard:read") && action.readClipboard === true) {
      try {
        clipboardText =
          (await Promise.race([
            Clipboard.readText(),
            new Promise<string>((resolve) => setTimeout(() => resolve(""), 500)),
          ])) ?? "";
      } catch {
        clipboardText = "";
      }
    }
    if (!isPluginActive(plugin.id) || handler !== featureFor(plugin.id)) return;
    const raw = await PluginHost.runSidecarAction(
      plugin.id,
      plugin.manifest.entry,
      JSON.stringify({ op: "action", ...ctx, clipboardText }),
      30000,
    );
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as {
        ok?: boolean;
        error?: string;
        message?: string;
        isError?: boolean;
        clipboardText?: string | null;
        refresh?: boolean;
      [key: string]: unknown;
      };
      if (parsed.ok === false) {
        throw new Error(parsed.error || "Plugin action failed.");
      }
      if (!isPluginActive(plugin.id) || handler !== featureFor(plugin.id)) return;
      handler?.onResult?.(request, parsed);
      if (typeof parsed.clipboardText === "string" && plugin.manifest.permissions?.includes("clipboard:write")) {
        await Clipboard.writeText(parsed.clipboardText);
      }
      if (parsed.message) {
        showNotice(parsed.message, Boolean(parsed.isError));
      }
      if (parsed.refresh) {
        refresh();
      }
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}
