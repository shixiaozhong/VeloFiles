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

// Bound each service separately. Leave capacity for cleanup and short requests.
const queues = new Map<string, { active: number; waiting: (() => void)[] }>();
let nextQuery = 0;

export async function withQuerySlot<T>(pluginId: string, work: () => Promise<T>): Promise<T> {
  const queue = queues.get(pluginId) ?? { active: 0, waiting: [] as (() => void)[] };
  queues.set(pluginId, queue);
  if (queue.active >= 4) await new Promise<void>((resolve) => queue.waiting.push(resolve));
  else queue.active++;
  try {
    return await work();
  } finally {
    const next = queue.waiting.shift();
    if (next) next();
    else if (--queue.active === 0) queues.delete(pluginId);
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function cancelQuery(active: Provider, id: number, pluginId: string) {
  // A network drive may block inside an OS call past the cooperative deadline.
  // Never kill another service for an unknown (already released) job.
  for (const pause of [0, 50, 200, 500]) {
    if (pause) await delay(pause);
    if (!active()) return;
    const reply = await callProvider(active, { op: "cancel", id });
    if (!reply.pending) return;
  }
  if (active()) PluginHost.stopService(pluginId);
}

export async function queryCollection(active: Provider, query: object, current = () => true) {
  const plugin = active();
  if (!plugin) throw new Error(t("smartCollections.errors.unavailable"));
  return withQuerySlot(plugin.id, async () => {
    if (!current()) throw new Error(t("smartCollections.errors.unavailable"));
    const deadline = Date.now() + 120_000;
    const id = ++nextQuery;
    const started = await callProvider(active, { op: "start", id, query });
    if (started.error || started.id !== id) throw new Error(started.error || "Invalid collection job");
    const entries: DirListing["entries"] = [];
    let complete = false;
    try {
      for (;;) {
        if (!current()) throw new Error(t("smartCollections.errors.unavailable"));
        if (Date.now() >= deadline) throw new Error(t("smartCollections.errors.timeout"));
        const page = await callProvider(active, { op: "poll", id });
        if (page.error) throw new Error(page.error);
        if (page.pending) {
          await delay(100);
          continue;
        }
        if (!Array.isArray(page.entries)) throw new Error("Invalid collection page");
        entries.push(...page.entries);
        if (!page.more) {
          complete = true;
          return {
            entries,
            scannedCount: page.scannedCount ?? 0,
            elapsedMs: page.elapsedMs ?? 0,
            truncated: !!page.truncated,
            missingRoots: page.missingRoots ?? [],
          };
        }
      }
    } finally {
      if (!complete) await cancelQuery(active, id, plugin.id).catch(() => {});
    }
  });
}
