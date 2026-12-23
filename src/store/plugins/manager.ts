import * as fsPromises from "fs/promises";
import * as nodePath from "path";
import { signal } from "nsh";
import { PluginHost } from "plugin-host";
import { t } from "../../i18n";
import { currentWindowId, openWindows } from "../windows";
import { fetchAcrossRoutes, getCatalogPackageForCurrentPlatform } from "./catalog";
import { commitPluginInstall } from "./migration";
import { parseManifestJson, pluginsHydrated, refreshInstalledPlugins } from "./registry";
import type { InstalledPlugin, OfficialPluginCatalogItem, PluginManifest } from "./types";

const _installingPluginIds = signal<Record<string, boolean>>({});
export const isInstallingPlugin = (pluginId: string): boolean =>
  Boolean(_installingPluginIds()[pluginId]);

interface PluginReview {
  windowId: string;
  manifest: PluginManifest;
  resolve: (approved: boolean) => void;
}

export const pluginReview = signal<PluginReview | null>(null);

export function finishPluginReview(approved: boolean) {
  const review = pluginReview();
  pluginReview.set(null);
  review?.resolve(approved);
}

async function reviewInstall(rec: Awaited<ReturnType<typeof PluginHost.installPluginArchive>>, windowId: string) {
  const manifest = parseManifestJson(rec.manifestJson);
  if (!manifest || pluginReview() || !openWindows().some((w) => w.id === windowId)) throw new Error(t("settings.plugins.reviewUnavailable"));
  manifest.official = rec.verifiedOfficial;
  manifest.verifiedPublisher = rec.publisher;
  const approved = await new Promise<boolean>((resolve) => pluginReview.set({ windowId, manifest, resolve }));
  if (!approved) throw new PluginReviewCancelled();
}

export class PluginReviewCancelled extends Error {
  constructor() { super(t("settings.plugins.reviewCancelled")); }
}

export async function installPluginFromArchive(
  archivePath: string,
  expectedSha256?: string | null,
  reviewWindow?: string,
  expectedId?: string,
): Promise<InstalledPlugin> {
  await pluginsHydrated;
  const preview = await PluginHost.installPluginArchive(archivePath, expectedSha256 ?? null, null);
  if (expectedId && preview.id !== expectedId) throw new Error(t("settings.plugins.reviewMismatch"));
  if (!preview.verifiedOfficial) {
    throw new Error(t("settings.plugins.officialRequired"));
  }
  if (reviewWindow) await reviewInstall(preview, reviewWindow);
  return commitPluginInstall(preview.id, () =>
    PluginHost.installPluginArchive(archivePath, expectedSha256 ?? null, preview.approval));
}

export async function uninstallPluginById(pluginId: string): Promise<void> {
  await PluginHost.uninstallPlugin(pluginId);
  await refreshInstalledPlugins();
}

export async function installOfficialPlugin(
  item: OfficialPluginCatalogItem,
): Promise<InstalledPlugin> {
  const reviewWindow = currentWindowId();
  if (isInstallingPlugin(item.id)) {
    throw new Error("Plugin installation is already in progress.");
  }
  _installingPluginIds.update((m) => ({ ...m, [item.id]: true }));
  let tempFile: string | null = null;
  try {
    const archKey = PluginHost.platformArchKey();
    const pkg = getCatalogPackageForCurrentPlatform(item);
    if (!pkg) {
      throw new Error(t("settings.plugins.unsupportedPlatform", { platform: archKey }));
    }

    // Check locally built `.nsh/plugins/<assetName>` first for offline dev & CI E2E testing.
    const localAsset = PluginHost.findLocalPluginAsset(pkg.assetName);
    if (localAsset) {
      return await installPluginFromArchive(localAsset, pkg.sha256 ?? null, reviewWindow, item.id);
    }

    const resp = await fetchAcrossRoutes(pkg.url);
    const buf = await resp.arrayBuffer();
    const pluginsRoot = PluginHost.pluginsDir();
    await fsPromises.mkdir(pluginsRoot, { recursive: true });
    tempFile = nodePath.join(
      pluginsRoot,
      `._dl-${Date.now()}-${pkg.assetName.replace(/[^A-Za-z0-9._-]/g, "_")}`,
    );
    await fsPromises.writeFile(tempFile, new Uint8Array(buf));
    return await installPluginFromArchive(tempFile, pkg.sha256 ?? null, reviewWindow, item.id);
  } finally {
    if (tempFile) {
      void fsPromises.unlink(tempFile).catch(() => {});
    }
    _installingPluginIds.update((m) => {
      const next = { ...m };
      delete next[item.id];
      return next;
    });
  }
}
