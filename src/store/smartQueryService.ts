import type { DirListing } from "explorer-fs";
import { PluginHost } from "plugin-host";
import { t } from "../i18n";
import type { InstalledPlugin } from "./plugins";

type Provider = () => InstalledPlugin | null;

interface ProviderReply {
  writable?: boolean;
  groups?: string[];
  error?: string | null;
  id?: number;
  pending?: boolean;
  more?: boolean;
  entries?: DirListing["entries"];
  scannedCount?: number;
  elapsedMs?: number;
  truncated?: boolean;
  missingRoots?: string[];
}

export async function callProvider(active: Provider, request: object): Promise<ProviderReply> {
  const plugin = active();
  if (!plugin) throw new Error(t("smartCollections.errors.unavailable"));
  const raw = await PluginHost.serviceCallAsync(plugin.id, plugin.manifest.entry, JSON.stringify(request));
  if (!active()) throw new Error(t("smartCollections.errors.unavailable"));
  return JSON.parse(raw);
}

export async function queryCollection(active: Provider, query: object) {
  const deadline = Date.now() + 120_000;
  const { id, error } = await callProvider(active, { op: "start", query });
  if (error || !id) throw new Error(error || "Invalid collection job");
  const entries: DirListing["entries"] = [];
  for (;;) {
    const page = await callProvider(active, { op: "poll", id });
    if (page.error) throw new Error(page.error);
    if (page.pending) {
      if (Date.now() >= deadline) throw new Error(t("smartCollections.errors.timeout"));
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      continue;
    }
    if (!Array.isArray(page.entries)) throw new Error("Invalid collection page");
    entries.push(...page.entries);
    if (!page.more) {
      return {
        entries,
        scannedCount: page.scannedCount ?? 0,
        elapsedMs: page.elapsedMs ?? 0,
        truncated: !!page.truncated,
        missingRoots: page.missingRoots ?? [],
      };
    }
  }
}
