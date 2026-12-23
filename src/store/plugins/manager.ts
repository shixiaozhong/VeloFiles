import * as fsPromises from "fs/promises";
import * as nodePath from "path";
import { signal } from "nsh";
import { PluginHost } from "plugin-host";
import { t } from "../../i18n";
import { currentWindowId, openWindows } from "../windows";
import { downloadPlugin, getCatalogPackageForCurrentPlatform, localPluginPackage } from "./catalog";
import { isCompatiblePlugin } from "./updates";
import { commitPluginInstall } from "./migration";
import { getInstalledPlugin, parseManifestJson, pluginsHydrated, refreshInstalledPlugins } from "./registry";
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

async function reviewInstall(manifest: PluginManifest, windowId: string) {
  if (pluginReview() || !openWindows().some((w) => w.id === windowId)) throw new Error(t("settings.plugins.reviewUnavailable"));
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
  expected?: string | OfficialPluginCatalogItem,
): Promise<InstalledPlugin> {
  await pluginsHydrated;
  const preview = await PluginHost.installPluginArchive(archivePath, expectedSha256 ?? null, null);
  const expectedId = typeof expected === "string" ? expected : expected?.id;
  if (expectedId && preview.id !== expectedId) throw new Error(t("settings.plugins.reviewMismatch"));
  if (!preview.verifiedOfficial) {
    throw new Error(t("settings.plugins.officialRequired"));
  }
  const manifest = parseManifestJson(preview.manifestJson);
  if (!manifest || manifest.id !== preview.id || (typeof expected === "object" && (
    manifest.version !== expected.version || (manifest.beta === true) !== (expected.beta === true)
  ))) throw new Error(t("settings.plugins.releaseMismatch"));
  if (!isCompatiblePlugin(manifest)) throw new Error(t("settings.plugins.incompatible"));
  const installed = getInstalledPlugin(manifest.id);
  if (installed && PluginHost.compareVersions(manifest.version, installed.manifest.version) === -1) {
    throw new Error(t("settings.plugins.newerInstalled"));
  }
  manifest.official = true;
  manifest.verifiedPublisher = preview.publisher;
  if (reviewWindow) await reviewInstall(manifest, reviewWindow);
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
  if (!isCompatiblePlugin(item)) throw new Error(t("settings.plugins.incompatible"));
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
    const localAsset = localPluginPackage(item);
    if (localAsset) {
      return await installPluginFromArchive(localAsset, pkg.sha256 ?? null, reviewWindow, item);
    }

    const buf = await downloadPlugin(pkg.url);
    const pluginsRoot = PluginHost.pluginsDir();
    await fsPromises.mkdir(pluginsRoot, { recursive: true });
    tempFile = nodePath.join(
      pluginsRoot,
      `._dl-${Date.now()}-${pkg.assetName.replace(/[^A-Za-z0-9._-]/g, "_")}`,
    );
    await fsPromises.writeFile(tempFile, new Uint8Array(buf));
    return await installPluginFromArchive(tempFile, pkg.sha256 ?? null, reviewWindow, item);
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
