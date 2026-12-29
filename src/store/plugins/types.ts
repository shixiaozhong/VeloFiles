import type { PluginManifest, PluginCategory, PluginRuntime, PluginUI, PluginPermission, PluginSandbox } from "../../../sdk/manifest";
export * from "../../../sdk/manifest";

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
  migration?: PluginManifest["migration"];
  extensionApi?: PluginManifest["extensionApi"];
  runtime: PluginRuntime;
  ui?: PluginUI;
  permissions: PluginPermission[];
  extensions: string[];
  sandbox?: PluginSandbox;
  capabilities?: PluginManifest["capabilities"];
  actionsCount?: number;
  previewersCount?: number;
  packages: Record<string, OfficialPluginPackageAsset>;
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
