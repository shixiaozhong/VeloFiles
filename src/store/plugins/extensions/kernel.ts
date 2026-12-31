import { FilePreview } from "file-preview";
import { installedPlugins } from "../registry";
import { isBuiltinTable, selectPreviewer } from "../selectPreviewer";
import { effect, untracked } from "nsh";
import type { FileEntry } from "explorer-fs";
import { logWarn } from "../../../logger";
import { surfaceBackdropTranslucent } from "../../prefs";
import { discardPluginHistory } from "../../actionsHistory";
import { activeExtensions, closeExtensionDialog, drainCleanup, extensionDialog } from "./registry";

export const features = () => activeExtensions().map((owner) => owner.features);
export const featureFor = (id: string) => activeExtensions().find((owner) => owner.id === id)?.features;
export const chromeTranslucent = () => surfaceBackdropTranslucent() || features().some((f) => f.translucent?.());
export const extensionTint = () => features().find((f) => f.tint)?.tint?.();
export const activeModal = (): [() => unknown, () => void] | undefined => {
  const dialog = extensionDialog();
  if (dialog && activeExtensions().includes(dialog.owner)) {
    return [() => !!extensionDialog(), closeExtensionDialog];
  }
  return features().flatMap((f) => f.modals ?? []).find(([open]) => open());
};
export const folderProviders = () => features().flatMap((f) => f.folder ? [f.folder] : []);
export const folderFor = (path: string) => folderProviders().find((f) => path.startsWith(f.prefix));
export const folderInfo = (path: string) => folderFor(path)?.describe(path);
export const isProviderPath = (path: string) => !!folderFor(path);
// Native inspection and UI rendering must agree even when plugins claim the same file type.
export function findPreviewPluginForExt(ext: string) {
  const providers = installedPlugins().filter((p) => !p.manifest.ui || featureFor(p.id));
  return selectPreviewer(ext, providers);
}
export function rendererFor(entry?: FileEntry | null) {
  if (!entry || entry.isDir || isBuiltinTable(entry.extension)) return;
  const selected = findPreviewPluginForExt(entry.extension);
  if (!selected) return features().find((f) => f.preview?.matches(entry))?.preview;
  const preview = featureFor(selected.plugin.id)?.preview;
  return preview?.matches(entry) ? preview : undefined;
}
export const beforeDelete = async (paths: string[]) => {
  for (const f of features()) {
    try {
      await f.beforeDelete?.(paths);
    } catch (err) {
      logWarn("extensions", "Extension beforeDelete hook failed", err);
    }
  }
};

type Owner = ReturnType<typeof activeExtensions>[number];
const running = new Map<Owner, Promise<void>>();
function stop(owner: Owner) {
  running.delete(owner);
  discardPluginHistory(owner.id);
  if (owner.features.preview) {
    try { FilePreview.clearMeshCache(); }
    catch (err) { logWarn(owner.id, "Mesh cache cleanup failed", err); }
  }
  try { owner.features.stop?.(); }
  catch (err) { logWarn(owner.id, "Extension cleanup failed", err); }
  drainCleanup(owner);
}
export function stopFeatures() {
  for (const owner of running.keys()) stop(owner);
}

export function reconcileFeatures(closeTabs?: (prefix: string) => void) {
  const active = activeExtensions();
  untracked(() => {
    for (const owner of running.keys()) {
      if (active.includes(owner)) continue;
      stop(owner);
      const prefix = owner.features.folder?.prefix;
      if (prefix && !active.some((o) => o.features.folder?.prefix === prefix)) closeTabs?.(prefix);
    }
    for (const owner of active) {
      if (running.has(owner)) continue;
      try {
        const started = owner.features.start?.();
        running.set(owner, Promise.resolve(started).catch((err) => logWarn(owner.id, "Extension startup failed", err)));
      } catch (err) { logWarn(owner.id, "Extension startup failed", err); }
    }
  });
  return Promise.all(running.values());
}

export function observeDirectory(channel: () => string, path: () => string, entries: () => FileEntry[]) {
  effect(() => {
    const dispose: (() => void)[] = [];
    for (const f of features()) {
      if (!f.observeDirectory) continue;
      const dir = path();
      if (dir && !dir.includes("://")) {
        try {
          dispose.push(f.observeDirectory(dir, entries(), channel()));
        } catch (err) {
          logWarn("extensions", "Extension observeDirectory hook failed", err);
        }
      }
    }
    return () => {
      for (const fn of dispose) {
        try { fn(); } catch (err) { logWarn("extensions", "Extension directory cleanup failed", err); }
      }
    };
  });
}
