export type PluginPermission = "fs:read" | "fs:read-selected" | "fs:write" | "fs:delete" | "git:status"
  | "clipboard:read" | "clipboard:write";
export type PluginRuntime = "sidecar";
export type PluginActionContext = "file" | "dir" | "background";
export type PluginActionSelection = "single" | "multiple" | "any";
export type PluginCategory = "preview" | "files" | "media" | "developer" | "automation";

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = [
  "preview",
  "files",
  "media",
  "developer",
  "automation",
] as const;

const VALID_PLUGIN_CATEGORIES = new Set<string>(PLUGIN_CATEGORIES);

export function inferPluginCategory(input: {
  category?: string;
  contributes?: PluginManifest["contributes"];
  extensions?: string[];
  tags?: string[];
}): PluginCategory {
  if (input.category && VALID_PLUGIN_CATEGORIES.has(input.category)) {
    return input.category as PluginCategory;
  }
  const hasPreviewers =
    (input.contributes?.previewers?.length ?? 0) > 0 || (input.extensions?.length ?? 0) > 0;
  if (hasPreviewers) return "preview";
  const lowerTags = (input.tags ?? []).map((s) => s.toLowerCase());
  if (lowerTags.some((s) => ["media", "image", "audio", "video", "photo", "svg"].includes(s))) {
    return "media";
  }
  if (lowerTags.some((s) => ["dev", "developer", "code", "git", "json", "posix"].includes(s))) {
    return "developer";
  }
  if ((input.contributes?.actions?.length ?? 0) > 0) {
    return "files";
  }
  return "automation";
}

export interface PluginPreviewerContribution {
  id: string;
  extensions: string[];
  priority?: number;
}

export interface PluginActionContribution {
  effect?: "prefix-names" | "wallpaper" | "organize";
  id: string;
  title: string;
  titleZh?: string;
  icon?: string;
  contexts?: PluginActionContext[];
  selection?: PluginActionSelection;
  extensions?: string[];
}

export interface PluginSettingOption {
  value: string;
  label: string;
  labelZh?: string;
}

export interface PluginSettingSchema {
  key: string;
  type: "boolean" | "select" | "string" | "number";
  title: string;
  titleZh?: string;
  description?: string;
  descriptionZh?: string;
  default?: string | number | boolean;
  options?: PluginSettingOption[];
}

export const PLUGIN_SANDBOXES = [
  "selected-files-v1", "metadata-v1", "transform-v1", "preview-v1",
  "directory-query-v1", "directory-plan-v1", "repository-status-v1",
] as const;
export type PluginSandbox = typeof PLUGIN_SANDBOXES[number];

export interface PluginManifest {
  schemaVersion?: number;
  id: string;
  name: string;
  nameZh?: string;
  version: string;
  beta?: boolean;
  author?: string;
  description?: string;
  descriptionZh?: string;
  icon?: string;
  category?: PluginCategory;
  tags?: string[];
  official?: boolean;
  verifiedPublisher?: string;
  minAppVersion?: string;
  runtime: PluginRuntime;
  workerProtocol?: "framed-v1";
  sandbox?: PluginSandbox;
  entry: string;
  permissions?: PluginPermission[];
  contributes?: {
    virtualFolders?: { scheme: string; protocol: string }[];
    previewers?: PluginPreviewerContribution[];
    actions?: PluginActionContribution[];
    settings?: PluginSettingSchema[];
  };
}

export interface InstalledPlugin {
  id: string;
  installDir: string;
  manifest: PluginManifest;
  enabled: boolean;
}

export interface OfficialPluginPackageAsset {
  assetName: string;
  url: string;
  sha256?: string;
  size?: number;
}

export interface OfficialPluginCatalogItem {
  id: string;
  name: string;
  nameZh?: string;
  version: string;
  beta?: boolean;
  author: string;
  description: string;
  descriptionZh?: string;
  icon?: string;
  category: PluginCategory;
  tags?: string[];
  official: boolean;
  minAppVersion?: string;
  runtime: PluginRuntime;
  permissions: PluginPermission[];
  extensions: string[];
  sandbox?: PluginSandbox;
  actionsCount?: number;
  previewersCount?: number;
  packages: Record<string, OfficialPluginPackageAsset>;
}

export const OFFICIAL_PREVIEW_PACK_PLUGIN_ID = "official.file-preview-pack";
export const OFFICIAL_MODEL3D_PLUGIN_ID = OFFICIAL_PREVIEW_PACK_PLUGIN_ID;
export const LEGACY_MODEL3D_ID = "official.model3d-preview";
export const OFFICIAL_SMART_ORGANIZE_PLUGIN_ID = "official.smart-organize";
export const OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID = "official.smart-collections";
export const OFFICIAL_GIT_PLUGIN_ID = "official.git-integration";
export const OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID = "official.ambient-wallpaper";

export function isOfficialPreviewPackId(pluginId: string): boolean {
  return (
    pluginId === OFFICIAL_PREVIEW_PACK_PLUGIN_ID ||
    pluginId === LEGACY_MODEL3D_ID
  );
}

export function normalizeExt(ext: string): string {
  return ext.trim().replace(/^\./, "").toLowerCase();
}

export function matchesExtList(
  patterns: string[] | undefined,
  ext: string,
  opts?: { emptyMatchesAll?: boolean; allowWildcard?: boolean },
): boolean {
  const emptyMatchesAll = opts?.emptyMatchesAll ?? false;
  const allowWildcard = opts?.allowWildcard ?? true;
  if (!patterns || patterns.length === 0) return emptyMatchesAll;
  const clean = normalizeExt(ext);
  if (!clean) return false;
  return patterns.some((p) => {
    const norm = normalizeExt(p);
    return (allowWildcard && norm === "*") || norm === clean;
  });
}
