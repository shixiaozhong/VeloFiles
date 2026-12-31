import { trustedRecord } from "./official";
import { installWithUI, uninstallWithUI, withPluginLock } from "./extensions/runtime";
import { signal } from "nsh";
import { PluginHost } from "plugin-host";
import { t } from "../../i18n";
import { currentWindowId, openWindows } from "../windows";
import { downloadPlugin, getCatalogPackageForCurrentPlatform, localPluginPackage } from "./catalog";
import { isCompatiblePlugin, hasOfficialAsset } from "./updates";
import { commitPluginInstall } from "./migration";
import { clearPluginPreviewCache } from "./preview";
import { getInstalledPlugin, parseManifestJson, pluginsHydrated } from "./registry";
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
  archive: string | Uint8Array,
  expectedSha256?: string | null,
  reviewWindow?: string,
  expected?: string | OfficialPluginCatalogItem,
): Promise<InstalledPlugin> {
  await pluginsHydrated;
  const install = (approval: string | null) => typeof archive === "string"
    ? PluginHost.installPluginArchive(archive, expectedSha256 ?? null, approval)
    : PluginHost.installPluginBytes(archive, expectedSha256 ?? null, approval);
  const preview = await install(null);
  const expectedId = typeof expected === "string" ? expected : expected?.id;
  if (expectedId && preview.id !== expectedId) throw new Error(t("settings.plugins.reviewMismatch"));
  if (!trustedRecord(preview)) {
    throw new Error(t("settings.plugins.officialRequired"));
  }
  const manifest = parseManifestJson(preview.manifestJson);
  if (!manifest || manifest.id !== preview.id || (typeof expected === "object" && (
    manifest.version !== expected.version || manifest.runtime !== expected.runtime ||
    manifest.ui?.api !== expected.ui?.api || manifest.extensionApi !== expected.extensionApi ||
    manifest.ui?.build !== expected.ui?.build || (manifest.beta === true) !== (expected.beta === true)
  ))) throw new Error(t("settings.plugins.releaseMismatch"));
  if (!isCompatiblePlugin(manifest)) throw new Error(t("settings.plugins.incompatible"));
  const installed = getInstalledPlugin(manifest.id);
  if (installed && PluginHost.compareVersions(manifest.version, installed.manifest.version) === -1) {
    throw new Error(t("settings.plugins.newerInstalled"));
  }
  manifest.official = preview.verifiedOfficial;
  manifest.verifiedPublisher = preview.publisher;
  if (reviewWindow) await reviewInstall(manifest, reviewWindow);
  return withPluginLock(() => commitPluginInstall(manifest, (enableUI) =>
    installWithUI(manifest, enableUI, () => install(preview.approval))));
}

export async function uninstallPluginById(pluginId: string): Promise<void> {
  await withPluginLock(() => uninstallWithUI(pluginId));
  clearPluginPreviewCache(pluginId);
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
  try {
    const archKey = PluginHost.platformArchKey();
    const pkg = getCatalogPackageForCurrentPlatform(item);
    if (!pkg) {
      throw new Error(t("settings.plugins.unsupportedPlatform", { platform: archKey }));
    }

    // Check locally built `.nsh/plugins/<assetName>` first for offline dev & CI E2E testing.
    const local = localPluginPackage(item);
    if (!local && !hasOfficialAsset(item, archKey)) throw new Error(t("settings.plugins.officialRequired"));
    const archive = local ?? new Uint8Array(await downloadPlugin(pkg.url));
    return await installPluginFromArchive(archive, pkg.sha256 ?? null, reviewWindow, item);
  } finally {
    _installingPluginIds.update((m) => {
      const next = { ...m };
      delete next[item.id];
      return next;
    });
  }
}
