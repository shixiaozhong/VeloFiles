import { batch, Clipboard } from "nsh";
import type { FileEntry } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { locale } from "../../i18n";
import { showNotice } from "../actionsCore";
import { batchRenameEntries } from "../actionsHistory";
import { refresh } from "../tabs";
import { organizeSelectedFiles } from "../tidyRules";
import { activeOrganizerPlugin, installedPlugins, isPluginActive } from "./registry";
import { getResolvedPluginSettings, setPluginSettingValue } from "./settings";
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
    if (!plugin.enabled) continue;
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

// Only prefixes can cross this boundary. The selection and destination folder
// stay with the host, as do conflict handling, tag migration, undo and redo.
function applyNumbering(entries: FileEntry[], prefixes: unknown) {
  if (!Array.isArray(prefixes) || prefixes.length !== entries.length ||
      !prefixes.every((prefix) => typeof prefix === "string" && /^\d{2,20}(?: - |_|\. )$/.test(prefix))) {
    throw new Error("Invalid numbering response");
  }
  const error = batchRenameEntries(entries.map((entry, i) => ({
    entry, newName: entry.name.startsWith(prefixes[i]) ? entry.name : prefixes[i] + entry.name,
  })));
  if (error) throw new Error(error);
}

export async function invokePluginAction(
  match: MatchedPluginAction,
  contextKind: PluginActionContext,
  entries: FileEntry[],
  currentDir: string,
): Promise<void> {
  const { plugin, action } = match;
  const settings = getResolvedPluginSettings(plugin);
  const numbering = action.effect === "prefix-names";
  if (numbering) entries = [...entries].sort((a, b) => a.name.localeCompare(b.name));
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
    if (action.effect === "organize") {
      if (activeOrganizerPlugin()?.id === plugin.id) await organizeSelectedFiles(entries, currentDir, String(settings.mode));
      return;
    }
    let clipboardText = "";
    if (plugin.manifest.permissions?.includes("clipboard:read") && action.id.includes("clipboard")) {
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
        prefixes?: unknown;
        wallpaperMode?: "folder" | "image";
      };
      if (parsed.ok === false) {
        throw new Error(parsed.error || "Plugin action failed.");
      }
      if (!isPluginActive(plugin.id)) return;
      if (numbering && plugin.manifest.permissions?.includes("fs:write")) {
        applyNumbering(entries, parsed.prefixes);
      }
      const mode = parsed.wallpaperMode;
      if (action.effect === "wallpaper" && entries.length === 1 &&
          ((mode === "folder" && entries[0].isDir) || (mode === "image" && !entries[0].isDir))) {
        batch(() => {
          setPluginSettingValue(plugin.id, mode === "folder" ? "folderPath" : "imagePath",
            entries[0].path, { persist: false });
          setPluginSettingValue(plugin.id, "sourceMode", mode);
        });
      }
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
