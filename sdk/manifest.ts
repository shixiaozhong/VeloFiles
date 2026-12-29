import { EXTENSION_API, type SignedManifest } from "./contracts";
export * from "./contracts";

/** Native packages published before API declarations used the v1 sandbox protocols. */
export function supportsExtensionApi(plugin: Pick<SignedManifest, "runtime" | "ui" | "extensionApi">): boolean {
  if (plugin.extensionApi !== undefined && plugin.extensionApi !== EXTENSION_API) return false;
  if (plugin.ui !== undefined) return plugin.ui?.api === EXTENSION_API;
  return plugin.runtime === "sidecar" && (plugin.extensionApi ?? "1.0") === EXTENSION_API;
}

export interface PluginManifest extends SignedManifest {
  /** Supplied by the host after validating the package. */
  verifiedPublisher?: string;
}

export interface InstalledPlugin {
  id: string;
  installDir: string;
  approval?: string;
  manifest: PluginManifest;
  enabled: boolean;
}
