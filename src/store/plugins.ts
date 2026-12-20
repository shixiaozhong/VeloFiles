import { organizeSelectedFiles } from "./tidyRules";
// VeloFiles Plugin Runtime, Store, Permission-Gated JS SDK, and Official Plugin Downloader.
import * as fsPromises from "fs/promises";
import * as nodePath from "path";
import { batch, Clipboard, computed, signal, Storage } from "nsh";
import type { FileEntry, TransferPair } from "explorer-fs";
import {
  FilePreview,
  type FilePreviewResult,
  type KeyValueItem,
  type TablePreview,
} from "file-preview";
import { OsShell } from "os-shell";
import { PluginHost, type ScriptPluginOutcome } from "plugin-host";
import nshManifest from "../../nsh.json";
import { locale, t } from "../i18n";
import { currentWindowId, openWindows } from "./windows";
import { logWarn } from "../logger";
import { captureActionOrigin, showNotice } from "./actionsCore";
import { historyRecord, pushUndo } from "./actionsHistory";
import { invalidateFolderSizesForPaths } from "./folderSizes";
import {
  BUILTIN_UPDATE_PROXIES,
  model3dMaxTrisForDetail,
  previewModel3dDetail,
  setPreviewModel3dDetail,
  updateCustomProxyUrl,
  updateProxyPreset,
  updateRouteMode,
  type PreviewModel3dDetail,
} from "./prefs";
import { bumpTrashVersion, refresh, refreshChangedPaths } from "./tabs";
import { migrateMovedTags } from "./tags";
import { normalizeUpdateProxyBase } from "./updater";
import { PREFS_KEY } from "./preferences/persistence";

export type PluginPermission = "fs:read" | "fs:read-selected" | "fs:write" | "fs:delete" | "shell:exec"
  | "clipboard:read" | "clipboard:write";
export type PluginRuntime = "script" | "sidecar";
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

export interface PluginManifest {
  schemaVersion?: number;
  id: string;
  name: string;
  nameZh?: string;
  version: string;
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
  sandbox?: "selected-files-v1";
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
  actionsCount?: number;
  previewersCount?: number;
  packages: Record<string, OfficialPluginPackageAsset>;
}

interface PersistedPluginPrefs {
  disabledIds?: string[];
  settings?: Record<string, Record<string, string | number | boolean>>;
  legacyPreviewReplaced?: boolean;
}

export const OFFICIAL_PREVIEW_PACK_PLUGIN_ID = "official.file-preview-pack";
export const OFFICIAL_MODEL3D_PLUGIN_ID = OFFICIAL_PREVIEW_PACK_PLUGIN_ID;
const LEGACY_MODEL3D_ID = "official.model3d-preview";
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
const PLUGINS_STORAGE_KEY = "explorer.plugins.v1";
const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";
const GITHUB_PLUGINS_REGISTRY_URL = `${GITHUB_REPO_URL}/releases/latest/download/plugins-registry.json`;

function buildSeedCatalog(): OfficialPluginCatalogItem[] {
  const tag = `v${nshManifest.version}`;
  return [
    {
      id: OFFICIAL_PREVIEW_PACK_PLUGIN_ID,
      name: "File Preview Extensions",
      nameZh: "文件预览扩展",
      version: "1.3.0",
      author: "VeloFiles Official",
      description:
        "Expandable native Quick Look pack: interactive 4x-MSAA GPU 3D models (STL/OBJ/GLB/glTF/3MF), spreadsheets & tables (XLSX/CSV/TSV/JSONL), and Word documents (DOCX).",
      descriptionZh:
        "可扩展的原生快速预览合集：支持 3D 三维模型（STL/OBJ/GLB/glTF/3MF）、电子表格与数据表（XLSX/CSV/TSV/JSONL）及 Word 文档（DOCX），持续扩展新格式。",
      icon: "eye",
      category: "preview",
      tags: [
        "preview",
        "3d",
        "stl",
        "obj",
        "glb",
        "gltf",
        "3mf",
        "xlsx",
        "excel",
        "csv",
        "tsv",
        "jsonl",
        "docx",
        "word",
        "table",
      ],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read"],
      extensions: [
        "stl",
        "obj",
        "glb",
        "gltf",
        "3mf",
        "xlsx",
        "csv",
        "tsv",
        "jsonl",
        "ndjson",
        "docx",
      ],
      previewersCount: 3,
      actionsCount: 0,
      packages: {
        "windows-x64": {
          assetName: "official.file-preview-pack-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.file-preview-pack-windows-x64.vfplugin`,
          size: 607893,
        },
        "windows-arm64": {
          assetName: "official.file-preview-pack-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.file-preview-pack-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: "official.file-hasher",
      name: "File Hasher & Verifier",
      nameZh: "文件哈希校验",
      version: "1.1.0",
      author: "VeloFiles Official",
      description:
        "Streaming native Rust hash calculator & verifier supporting MD5, SHA-1, SHA-256, and SHA-512 with one-click clipboard comparison.",
      descriptionZh:
        "原生 Rust 流式文件哈希计算与校验工具，支持 MD5、SHA-1、SHA-256 与 SHA-512，并支持一键与剪贴板校验值比对。",
      icon: "shield",
      category: "files",
      tags: ["hash", "checksum", "sha256", "sha512", "md5", "sha1", "verify", "security", "哈希", "校验"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read-selected", "clipboard:read", "clipboard:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 3,
      packages: {
        "windows-x64": {
          assetName: "official.file-hasher-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.file-hasher-windows-x64.vfplugin`,
          size: 119875,
        },
        "windows-arm64": {
          assetName: "official.file-hasher-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.file-hasher-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: "official.export-tree",
      name: "Directory Tree Exporter",
      nameZh: "目录树导出",
      version: "1.1.0",
      author: "VeloFiles Official",
      description:
        "Right-click any folder to copy a clean ASCII or Markdown directory tree to the clipboard, with depth limit and ignore filters.",
      descriptionZh:
        "右键文件夹一键生成清晰的 ASCII 或 Markdown 目录树并复制到剪贴板，支持自定义遍历深度与忽略规则。",
      icon: "list",
      category: "files",
      tags: ["tree", "directory", "ascii", "markdown", "export", "目录树", "导出"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "script",
      permissions: ["fs:read", "clipboard:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 2,
      packages: {
        any: {
          assetName: "official.export-tree-any.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.export-tree-any.vfplugin`,
          size: 2918,
        },
      },
    },
    {
      id: "official.image-tools",
      name: "Batch Image Converter & Optimizer",
      nameZh: "图片批量转换与压缩",
      version: "1.2.0",
      author: "VeloFiles Official",
      description:
        "Native Rust batch image converter for PNG, JPG, WebP, ICO, AVIF, and HEIC with magic-byte detection, Windows WIC fallback, resizing, JPEG quality tuning, and EXIF stripping.",
      descriptionZh:
        "原生 Rust 图片批量处理工具：支持 PNG / JPG / WebP / ICO / AVIF / HEIC 互转（支持按文件头自动识别与系统 WIC 兜底解码）、等比缩放、画质控制及清除 EXIF 隐私元数据。",
      icon: "file-image",
      category: "media",
      tags: ["image", "webp", "png", "jpg", "jpeg", "ico", "avif", "heic", "convert", "compress", "resize", "exif", "图片", "转换", "压缩"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read", "fs:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 5,
      packages: {
        "windows-x64": {
          assetName: "official.image-tools-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.image-tools-windows-x64.vfplugin`,
          size: 537930,
        },
        "windows-arm64": {
          assetName: "official.image-tools-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.image-tools-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID,
      name: "Smart Collections",
      nameZh: "智能合集",
      version: "1.0.0",
      author: "VeloFiles Official",
      description: "Browse live collections across folders by name, type, size, date or tag without moving files.",
      descriptionZh: "按名称、类型、大小、日期或标签跨目录查看文件，自动刷新，不移动原文件。",
      icon: "sparkles",
      category: "files",
      tags: ["search", "collections", "filter", "合集", "筛选"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 0,
      packages: {
        "windows-x64": {
          assetName: "official.smart-collections-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.smart-collections-windows-x64.vfplugin`,
        },
        "windows-arm64": {
          assetName: "official.smart-collections-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.smart-collections-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: OFFICIAL_GIT_PLUGIN_ID,
      name: "Git Integration",
      nameZh: "Git 仓库集成",
      version: "1.0.0",
      author: "VeloFiles Official",
      description:
        "TortoiseGit-style file & folder status badges with ancestor bubbling, StatusBar branch pill, parent-folder multi-repo scanning, and live recursive watchers.",
      descriptionZh:
        "提供类似 TortoiseGit 的文件/文件夹状态角标与目录冒泡、状态栏分支胶囊、多仓库父目录扫描及实时递归监听。",
      icon: "git-branch",
      category: "developer",
      tags: ["git", "vcs", "status", "badge", "branch", "repo", "tortoise", "仓库", "分支", "角标"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read", "shell:exec"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 0,
      packages: {
        "windows-x64": {
          assetName: "official.git-integration-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.git-integration-windows-x64.vfplugin`,
          size: 213439,
        },
        "windows-arm64": {
          assetName: "official.git-integration-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.git-integration-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: "official.batch-number",
      name: "Batch Number Files",
      nameZh: "批量顺序编号",
      version: "1.0.0",
      author: "VeloFiles Official",
      description:
        "Adds sequential numeric prefixes (01, 02, ...) to selected files or folders with customizable separator and start index.",
      descriptionZh:
        "右键为选中的文件或文件夹按顺序添加数字编号前缀（01、02…），支持自定义分隔符与起始序号。",
      icon: "list",
      category: "files",
      tags: ["rename", "batch", "number", "organize", "编号", "重命名"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "script",
      permissions: ["fs:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 1,
      packages: {
        any: {
          assetName: "official.batch-number-any.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.batch-number-any.vfplugin`,
          size: 2048,
        },
      },
    },
    {
      id: "official.dev-snippets",
      name: "Developer Path Snippets",
      nameZh: "开发者路径复制工具",
      version: "1.1.0",
      author: "VeloFiles Official",
      description:
        "Copy selected file paths as POSIX forward-slash paths, JSON string arrays, or Markdown link lists in one click.",
      descriptionZh:
        "右键一键将选中项复制为 POSIX 斜杠路径、JSON 路径数组或 Markdown 链接清单。",
      icon: "file-code",
      category: "developer",
      tags: ["path", "posix", "json", "markdown", "clipboard", "dev", "路径", "开发"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "script",
      permissions: ["clipboard:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 3,
      packages: {
        any: {
          assetName: "official.dev-snippets-any.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.dev-snippets-any.vfplugin`,
          size: 2048,
        },
      },
    },
    {
      id: OFFICIAL_SMART_ORGANIZE_PLUGIN_ID,
      name: "Smart Organizer",
      nameZh: "自动整理",
      version: "2.0.0",
      author: "VeloFiles Official",
      description: "Preview and run folder rules, watch for new files, or group selected files by category or extension.",
      descriptionZh: "预览并执行文件夹规则，可监听新增文件，也可右键按类型或扩展名归档。",
      icon: "zap",
      category: "automation",
      tags: ["organize", "sort", "tidy", "archive", "cleanup", "归档", "整理", "分类"],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "sidecar",
      permissions: ["fs:read", "fs:write"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 1,
      packages: {
        "windows-x64": {
          assetName: "official.smart-organize-windows-x64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.smart-organize-windows-x64.vfplugin`,
        },
        "windows-arm64": {
          assetName: "official.smart-organize-windows-arm64.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.smart-organize-windows-arm64.vfplugin`,
        },
      },
    },
    {
      id: OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID,
      name: "Ambient Wallpaper & Opacity",
      nameZh: "个性壁纸与透明度",
      version: "1.0.0",
      author: "VeloFiles Official",
      description:
        "Personalize VeloFiles with a custom local wallpaper or rotating image folder, blur radius, fit mode, and live window/panel opacity sliders.",
      descriptionZh:
        "为窗口设置自定义本地个性壁纸或文件夹随机轮换，支持实时调节壁纸不透明度、模糊度、填充方式以及界面面板透明度。",
      icon: "image",
      category: "media",
      tags: [
        "wallpaper",
        "ambient",
        "background",
        "opacity",
        "blur",
        "transparency",
        "壁纸",
        "背景",
        "透明度",
        "模糊",
      ],
      official: true,
      minAppVersion: "0.5.0",
      runtime: "script",
      permissions: ["fs:read"],
      extensions: [],
      previewersCount: 0,
      actionsCount: 2,
      packages: {
        any: {
          assetName: "official.ambient-wallpaper-any.vfplugin",
          url: `${GITHUB_REPO_URL}/releases/download/${tag}/official.ambient-wallpaper-any.vfplugin`,
          size: 2048,
        },
      },
    },
  ];
}

export function getCatalogPackageForCurrentPlatform(
  item: OfficialPluginCatalogItem,
): OfficialPluginPackageAsset | null {
  const archKey = PluginHost.platformArchKey();
  return (
    item.packages?.[archKey] ??
    item.packages?.["any"] ??
    Object.values(item.packages ?? {})[0] ??
    null
  );
}

/** True when a prebuilt `.vfplugin` package for `item` already exists locally (no network download needed). */
export function hasLocalOfficialPluginPackage(item: OfficialPluginCatalogItem): boolean {
  const pkg = getCatalogPackageForCurrentPlatform(item);
  if (!pkg) return false;
  try {
    return Boolean(PluginHost.findLocalPluginAsset(pkg.assetName));
  } catch {
    return false;
  }
}

const _rawRecords = signal<{ id: string; installDir: string; manifest: PluginManifest }[]>([]);
const _disabledPluginIds = signal<string[]>([]);
const _pluginSettings = signal<Record<string, Record<string, string | number | boolean>>>({});
const seedCatalog = buildSeedCatalog();
const _officialCatalog = signal<OfficialPluginCatalogItem[]>(seedCatalog);
const _unsignedOfficialIds = signal<string[]>([]);
const _legacyPreviewReplaced = signal(false);
const _catalogRefreshing = signal(false);
const _installingPluginIds = signal<Record<string, boolean>>({});
const _pluginsLoaded = signal(false);

export const officialCatalog = () => _officialCatalog();
export const catalogRefreshing = () => _catalogRefreshing();
export const pluginsLoaded = () => _pluginsLoaded();
export const isInstallingPlugin = (pluginId: string): boolean =>
  Boolean(_installingPluginIds()[pluginId]);

// Only IDs shipped in the built-in catalog can offer a replacement. Never use
// a name, URL, permission list or any executable contribution from an old manifest.
export const pendingPluginMigrations = computed(() => {
  const ids = new Set(_unsignedOfficialIds());
  const disabled = new Set(_disabledPluginIds());
  const pending = [];
  for (const seed of seedCatalog) {
    if (_rawRecords().some((p) => p.id === seed.id)) continue;
    const replaces3d = seed.id === OFFICIAL_PREVIEW_PACK_PLUGIN_ID &&
      ids.has(LEGACY_MODEL3D_ID) && !_legacyPreviewReplaced();
    if (!ids.has(seed.id) && !replaces3d) continue;
    const sourceId = ids.has(seed.id) ? seed.id : LEGACY_MODEL3D_ID;
    const item = officialCatalog().find((entry) => entry.id === seed.id) ?? seed;
    pending.push({ item, sourceId, wasEnabled: !disabled.has(sourceId) });
  }
  return pending;
});

export function needsPluginMigration(id: string): boolean {
  return pendingPluginMigrations().some(({ item }) => item.id === id);
}

export function installedPlugins(): InstalledPlugin[] {
  const disabled = new Set(_disabledPluginIds());
  return _rawRecords().map((rec) => ({
    id: rec.id,
    installDir: rec.installDir,
    manifest: rec.manifest,
    enabled: !disabled.has(rec.id),
  }));
}

export function getInstalledPlugin(pluginId: string): InstalledPlugin | null {
  return installedPlugins().find((p) => p.id === pluginId) ?? null;
}

/** Only verified providers can own a built-in scheme or receive file metadata. */
export function activeVirtualFolderProvider(id: string, scheme: string, protocol: string) {
  const plugin = getInstalledPlugin(id);
  if (!plugin?.enabled || !plugin.manifest.official || plugin.manifest.runtime !== "sidecar" ||
      !plugin.manifest.permissions?.includes("fs:read")) return null;
  const providers = plugin.manifest.contributes?.virtualFolders;
  return Array.isArray(providers) && providers.some((v) => v?.scheme === scheme && v.protocol === protocol)
    ? plugin : null;
}

export const activeSmartCollectionsPlugin = () =>
  activeVirtualFolderProvider(OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID, "smart", "collections-v1");
export const smartCollectionsEnabled = () => activeSmartCollectionsPlugin() !== null;

export function activeOrganizerPlugin() {
  const plugin = getInstalledPlugin(OFFICIAL_SMART_ORGANIZE_PLUGIN_ID);
  if (!plugin?.enabled || !plugin.manifest.official || plugin.manifest.runtime !== "sidecar" ||
      !plugin.manifest.permissions?.includes("fs:read") ||
      !plugin.manifest.permissions.includes("fs:write")) return null;
  return plugin;
}

export const tidyEnabled = () => activeOrganizerPlugin() !== null;

export function isPluginActive(pluginId: string): boolean {
  const found = getInstalledPlugin(pluginId);
  return Boolean(found && found.enabled);
}

/** True when an enabled plugin provides 3D model preview (e.g. `official.model3d-preview`). */
export function isModel3dPluginActive(): boolean {
  return findPreviewPluginForExt("stl") !== null;
}

/** Returns the active `official.git-integration` plugin record when installed and enabled. */
export function getActiveGitPlugin(): InstalledPlugin | null {
  const found = getInstalledPlugin(OFFICIAL_GIT_PLUGIN_ID);
  return found && found.enabled ? found : null;
}

/** True when the optional `official.git-integration` plugin is installed and enabled. */
export function isGitPluginActive(): boolean {
  return getActiveGitPlugin() !== null;
}

/** Returns the active `official.ambient-wallpaper` plugin record when installed and enabled. */
export function getActiveAmbientWallpaperPlugin(): InstalledPlugin | null {
  const found = getInstalledPlugin(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID);
  return found && found.enabled ? found : null;
}

/** True when the optional `official.ambient-wallpaper` plugin is installed and enabled. */
export function isAmbientWallpaperPluginEnabled(): boolean {
  return getActiveAmbientWallpaperPlugin() !== null;
}

export function localizedPluginText(enText?: string, zhText?: string): string {
  const isZh = locale().toLowerCase().startsWith("zh");
  if (isZh && zhText && zhText.trim().length > 0) {
    return zhText;
  }
  return enText ?? zhText ?? "";
}

function persistPluginPrefs(): void {
  const payload: PersistedPluginPrefs = {
    disabledIds: _disabledPluginIds(),
    settings: _pluginSettings(),
    legacyPreviewReplaced: _legacyPreviewReplaced(),
  };
  void Storage.setItem(PLUGINS_STORAGE_KEY, JSON.stringify(payload)).catch((err) => {
    logWarn("plugins", "Failed to persist plugin preferences", err);
  });
}

function parseManifestJson(raw: string): PluginManifest | null {
  try {
    const obj = JSON.parse(raw) as PluginManifest;
    if (
      !obj ||
      typeof obj.id !== "string" ||
      typeof obj.name !== "string" ||
      typeof obj.version !== "string" ||
      (obj.runtime !== "script" && obj.runtime !== "sidecar") ||
      typeof obj.entry !== "string"
    ) {
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}

export async function refreshInstalledPlugins(): Promise<InstalledPlugin[]> {
  try {
    const inventory = await PluginHost.scanPluginInventory();
    const parsed: { id: string; installDir: string; manifest: PluginManifest }[] = [];
    for (const rec of inventory.installed) {
      const manifest = parseManifestJson(rec.manifestJson);
      if (manifest) {
        manifest.official = rec.verifiedOfficial;
        manifest.verifiedPublisher = rec.publisher;
        parsed.push({
          id: rec.id,
          installDir: rec.installDir,
          manifest,
        });
      }
    }
    batch(() => {
      _rawRecords.set(parsed);
      _unsignedOfficialIds.set(inventory.unsignedOfficialIds);
      _pluginsLoaded.set(true);
    });
  } catch (err) {
    logWarn("plugins", "Failed scanning installed plugins", err);
    _pluginsLoaded.set(true);
  }
  return installedPlugins();
}

export const pluginsHydrated: Promise<void> = Storage.getItem(PLUGINS_STORAGE_KEY)
  .then((raw) => {
    if (raw) {
      try {
        const saved = JSON.parse(raw) as PersistedPluginPrefs;
        batch(() => {
          _legacyPreviewReplaced.set(saved.legacyPreviewReplaced === true);
          if (Array.isArray(saved.disabledIds)) {
            _disabledPluginIds.set(
              saved.disabledIds.filter((id): id is string => typeof id === "string"),
            );
          }
          if (saved.settings && typeof saved.settings === "object") {
            _pluginSettings.set(saved.settings);
          }
        });
      } catch {
        // Ignore corrupt saved plugin prefs.
      }
    }
  })
  .catch(() => {})
  .then(() => refreshInstalledPlugins().then(() => {}));

export function setPluginEnabled(pluginId: string, enabled: boolean): void {
  const cur = new Set(_disabledPluginIds());
  if (enabled) {
    cur.delete(pluginId);
  } else {
    cur.add(pluginId);
    try {
      PluginHost.stopService(pluginId);
    } catch {
      // Non-service plugins have no running daemon.
    }
  }
  _disabledPluginIds.set(Array.from(cur));
  persistPluginPrefs();
}

export function getSavedPluginSettingValue(
  pluginId: string,
  key: string,
): string | number | boolean | undefined {
  return _pluginSettings()[pluginId]?.[key];
}

export function getPluginSettingValue(
  plugin: InstalledPlugin | PluginManifest,
  key: string,
): string | number | boolean | undefined {
  const manifest = "manifest" in plugin ? plugin.manifest : plugin;
  if (isOfficialPreviewPackId(manifest.id) && key === "detail") {
    return previewModel3dDetail();
  }
  const saved = _pluginSettings()[manifest.id]?.[key];
  if (saved !== undefined) return saved;
  const schema = manifest.contributes?.settings?.find((s) => s.key === key);
  return schema?.default;
}

export function getResolvedPluginSettings(
  plugin: InstalledPlugin | PluginManifest,
): Record<string, string | number | boolean> {
  const manifest = "manifest" in plugin ? plugin.manifest : plugin;
  const out: Record<string, string | number | boolean> = {};
  for (const s of manifest.contributes?.settings ?? []) {
    const v = getPluginSettingValue(manifest, s.key);
    if (v !== undefined) {
      out[s.key] = v;
    }
  }
  return out;
}

export function setPluginSettingValue(
  pluginId: string,
  key: string,
  value: string | number | boolean,
  options: { persist?: boolean } = {},
): void {
  if (isOfficialPreviewPackId(pluginId) && key === "detail") {
    if (
      value === "fast" ||
      value === "balanced" ||
      value === "high" ||
      value === "original"
    ) {
      setPreviewModel3dDetail(value as PreviewModel3dDetail);
    }
  }
  _pluginSettings.update((prev) => ({
    ...prev,
    [pluginId]: {
      ...(prev[pluginId] ?? {}),
      [key]: value,
    },
  }));
  if (options.persist !== false) {
    persistPluginPrefs();
  }
}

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

async function reviewInstall(rec: Awaited<ReturnType<typeof PluginHost.installPluginFolder>>, windowId: string) {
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

async function restoreLegacyPreviewDetail() {
  // Newer builds store detail globally. Only fill the gap in older profiles.
  const detail = getSavedPluginSettingValue(OFFICIAL_PREVIEW_PACK_PLUGIN_ID, "detail");
  if (detail === undefined) return;
  try {
    const raw = await Storage.getItem(PREFS_KEY);
    if (!raw || JSON.parse(raw)?.previewModel3dDetail === undefined) {
      setPluginSettingValue(OFFICIAL_PREVIEW_PACK_PLUGIN_ID, "detail", detail, { persist: false });
    }
  } catch (err) {
    logWarn("plugins", "Failed to read the existing 3D preview preference", err);
  }
}

async function commitPluginInstall(
  id: string,
  commit: () => ReturnType<typeof PluginHost.installPluginArchive>,
): Promise<InstalledPlugin> {
  // Capture the source before the host swaps directories. A concurrent refresh
  // may already see the signed replacement by the time commit returns.
  const migration = pendingPluginMigrations().find(({ item }) => item.id === id);
  const replaces3d = id === OFFICIAL_PREVIEW_PACK_PLUGIN_ID && _unsignedOfficialIds().includes(LEGACY_MODEL3D_ID);
  const existing = getInstalledPlugin(id);
  const rec = await commit();
  if (rec.verifiedOfficial && replaces3d) {
    _legacyPreviewReplaced.set(true);
    if (migration?.sourceId === LEGACY_MODEL3D_ID) {
      _pluginSettings.update((prev) => ({
        ...prev,
        [id]: { ...prev[LEGACY_MODEL3D_ID], ...prev[id] },
      }));
      setPluginEnabled(id, migration.wasEnabled);
      await restoreLegacyPreviewDetail();
    } else {
      persistPluginPrefs();
    }
  } else if (!migration && !existing) {
    setPluginEnabled(id, true);
  }
  await refreshInstalledPlugins();
  const installed = getInstalledPlugin(id);
  if (!installed) throw new Error(`Plugin “${id}” installed but failed manifest verification.`);
  return installed;
}

export async function installPluginFromArchive(
  archivePath: string,
  expectedSha256?: string | null,
  reviewWindow?: string,
  expectedId?: string,
  remote = false,
): Promise<InstalledPlugin> {
  await pluginsHydrated;
  const preview = await PluginHost.installPluginArchive(archivePath, expectedSha256 ?? null, null);
  if (expectedId && preview.id !== expectedId) throw new Error(t("settings.plugins.reviewMismatch"));
  if ((remote && !preview.publisher) || (expectedId?.startsWith("official.") && !preview.verifiedOfficial)) {
    throw new Error(t("settings.plugins.unsignedRemote"));
  }
  if (reviewWindow) await reviewInstall(preview, reviewWindow);
  return commitPluginInstall(preview.id, () =>
    PluginHost.installPluginArchive(archivePath, expectedSha256 ?? null, preview.approval));
}

export async function installPluginFromFolder(folderPath: string, reviewWindow?: string): Promise<InstalledPlugin> {
  await pluginsHydrated;
  const preview = await PluginHost.installPluginFolder(folderPath, null);
  if (reviewWindow) await reviewInstall(preview, reviewWindow);
  return commitPluginInstall(preview.id, () => PluginHost.installPluginFolder(folderPath, preview.approval));
}

export async function openPluginsDirectory() {
  const origin = captureActionOrigin();
  try {
    const dir = await PluginHost.ensurePluginsDir();
    origin.tabs.openNewTab(dir);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true, origin.ui);
  }
}

export async function uninstallPluginById(pluginId: string): Promise<void> {
  await PluginHost.uninstallPlugin(pluginId);
  await refreshInstalledPlugins();
}

/** Builds ordered download URLs honoring VeloFiles' GitHub / gh-proxy acceleration settings. */
export function buildPluginDownloadUrls(rawGithubUrl: string): string[] {
  const route = updateRouteMode();
  const preset = updateProxyPreset();
  const custom = updateCustomProxyUrl();

  if (route === "github" || !rawGithubUrl.startsWith("https://github.com/")) {
    return [rawGithubUrl];
  }

  const bases: string[] = [];
  const pushBase = (raw: string) => {
    const norm = normalizeUpdateProxyBase(raw);
    if (norm && !bases.includes(norm)) {
      bases.push(norm);
    }
  };
  if (preset === "custom") {
    pushBase(custom);
  } else {
    pushBase(preset);
  }
  for (const b of BUILTIN_UPDATE_PROXIES) {
    pushBase(b);
  }

  const proxied = bases.map((base) => `${base}${rawGithubUrl}`);
  return route === "proxy" ? proxied : [rawGithubUrl, ...proxied];
}

async function fetchAcrossRoutes(rawGithubUrl: string): Promise<Response> {
  const urls = buildPluginDownloadUrls(rawGithubUrl);
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        return resp;
      }
      lastErr = new Error(`HTTP ${resp.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "Download failed"));
}

export async function refreshOfficialPluginCatalog(): Promise<OfficialPluginCatalogItem[]> {
  if (_catalogRefreshing()) return _officialCatalog();
  _catalogRefreshing.set(true);
  try {
    // Prefer local registry in `.nsh/plugins/plugins-registry.json` when developing locally if remote isn't live yet.
    const localRegistryPath = PluginHost.findLocalPluginAsset("plugins-registry.json");
    let parsedPlugins: OfficialPluginCatalogItem[] | null = null;

    try {
      const resp = await fetchAcrossRoutes(GITHUB_PLUGINS_REGISTRY_URL);
      const json = (await resp.json()) as { plugins?: OfficialPluginCatalogItem[] };
      if (Array.isArray(json?.plugins) && json.plugins.length > 0) {
        parsedPlugins = json.plugins;
      }
    } catch {
      if (localRegistryPath) {
        const text = await fsPromises.readFile(localRegistryPath, "utf8");
        const json = JSON.parse(text) as { plugins?: OfficialPluginCatalogItem[] };
        if (Array.isArray(json?.plugins) && json.plugins.length > 0) {
          parsedPlugins = json.plugins;
        }
      }
    }

    if (parsedPlugins) {
      const merged = new Map<string, OfficialPluginCatalogItem>();
      for (const seed of buildSeedCatalog()) {
        merged.set(seed.id, seed);
      }
      for (const item of parsedPlugins) {
        if (item && typeof item.id === "string") {
          merged.set(item.id, {
            ...item,
            category: inferPluginCategory(item),
            extensions: Array.isArray(item.extensions) ? item.extensions : [],
            permissions: Array.isArray(item.permissions) ? item.permissions : [],
            tags: Array.isArray(item.tags) ? item.tags : [],
          });
        }
      }
      _officialCatalog.set(Array.from(merged.values()));
    }
  } catch (err) {
    logWarn("plugins", "Failed refreshing official plugin catalog", err);
  } finally {
    _catalogRefreshing.set(false);
  }
  return _officialCatalog();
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
    return await installPluginFromArchive(tempFile, pkg.sha256 ?? null, reviewWindow, item.id, true);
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

function normalizeExt(ext: string): string {
  return ext.trim().replace(/^\./, "").toLowerCase();
}

function matchesExtList(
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

export function findPreviewPluginForExt(
  ext: string,
): { plugin: InstalledPlugin; previewer: PluginPreviewerContribution } | null {
  const clean = normalizeExt(ext);
  if (!clean) return null;
  let best: {
    plugin: InstalledPlugin;
    previewer: PluginPreviewerContribution;
    priority: number;
  } | null = null;

  for (const plugin of installedPlugins()) {
    if (!plugin.enabled) continue;
    for (const previewer of plugin.manifest.contributes?.previewers ?? []) {
      if (matchesExtList(previewer.extensions, clean, { emptyMatchesAll: false })) {
        const prio = previewer.priority ?? 10;
        if (!best || prio > best.priority) {
          best = { plugin, previewer, priority: prio };
        }
      }
    }
  }
  return best ? { plugin: best.plugin, previewer: best.previewer } : null;
}

export type RecommendedPluginMatch =
  | { kind: "disabled"; plugin: InstalledPlugin }
  | { kind: "official"; item: OfficialPluginCatalogItem };

/**
 * When no active plugin handles `ext`, checks whether an installed-but-disabled plugin or an
 * official catalog plugin (such as `official.model3d-preview` for `.stl`/`.obj`/`.glb`/`.gltf`)
 * supports `ext` so Quick Look & Details Pane can offer a one-click Enable / Install button.
 */
export function findRecommendedPluginForExt(ext: string): RecommendedPluginMatch | null {
  const clean = normalizeExt(ext);
  if (!clean || findPreviewPluginForExt(clean)) return null;

  for (const plugin of installedPlugins()) {
    if (plugin.enabled) continue;
    for (const previewer of plugin.manifest.contributes?.previewers ?? []) {
      if (
        matchesExtList(previewer.extensions, clean, {
          emptyMatchesAll: false,
          allowWildcard: false,
        })
      ) {
        return { kind: "disabled", plugin };
      }
    }
  }

  for (const item of _officialCatalog()) {
    if (getInstalledPlugin(item.id)) continue;
    if (
      matchesExtList(item.extensions, clean, {
        emptyMatchesAll: false,
        allowWildcard: false,
      })
    ) {
      return { kind: "official", item };
    }
  }
  return null;
}

async function applyScriptSideEffects(outcome: ScriptPluginOutcome): Promise<boolean> {
  if (outcome.clipboardText !== null && outcome.clipboardText !== undefined) {
    await Clipboard.writeText(outcome.clipboardText);
  }

  const affectedPaths: string[] = [];
  const renamePairs: TransferPair[] = [];
  const movePairs: TransferPair[] = [];

  for (const m of outcome.mutations ?? []) {
    affectedPaths.push(m.from, m.to);
    if (m.kind === "rename") {
      renamePairs.push({ from: m.from, to: m.to });
    } else if (m.kind === "move") {
      movePairs.push({ from: m.from, to: m.to });
    }
  }

  if (renamePairs.length > 0 || movePairs.length > 0) {
    batch(() => {
      if (renamePairs.length > 0) {
        migrateMovedTags(renamePairs);
        pushUndo(historyRecord("rename", renamePairs));
      }
      if (movePairs.length > 0) {
        migrateMovedTags(movePairs);
        pushUndo(historyRecord("move", movePairs));
      }
    });
  }

  if (outcome.trashPaths.length > 0) {
    const trashedAtMs = Date.now();
    await OsShell.trashEntriesAsync(outcome.trashPaths);
    const trashPairs: TransferPair[] = outcome.trashPaths.map((p) => ({ from: p, to: p }));
    affectedPaths.push(...outcome.trashPaths);
    batch(() => {
      bumpTrashVersion();
      pushUndo(historyRecord("trash", trashPairs, trashedAtMs));
    });
  }

  if (affectedPaths.length > 0) {
    invalidateFolderSizesForPaths(affectedPaths);
    refreshChangedPaths(affectedPaths, { refreshDrives: false });
  }

  for (const notice of outcome.notices) {
    showNotice(notice.message, notice.isError);
  }
  return outcome.mutated || outcome.trashPaths.length > 0;
}

interface ScriptPreviewOutput {
  kind?: "markdown" | "code" | "text" | "table" | "kv" | "image";
  content?: string;
  language?: string;
  truncated?: boolean;
  fileUrl?: string;
  headers?: string[];
  rows?: string[][];
  totalRows?: number;
  title?: string;
  items?: KeyValueItem[];
}

function normalizeScriptPreviewOutput(
  out: ScriptPreviewOutput,
  totalBytes: number,
): FilePreviewResult {
  const base: FilePreviewResult = {
    mode: "text",
    content: "",
    truncated: Boolean(out.truncated),
    totalBytes,
    lineCount: 0,
    language: "",
    fileUrl: "",
    svgWidth: 0,
    svgHeight: 0,
    pdfPageCount: 0,
    childCount: 0,
    table: null,
    kvTitle: "",
    kvItems: null,
    model3d: null,
  };

  switch (out.kind) {
    case "markdown": {
      const content = String(out.content ?? "");
      return {
        ...base,
        mode: "markdown",
        content,
        lineCount: content ? content.split("\n").length : 0,
        language: "markdown",
      };
    }
    case "code": {
      const content = String(out.content ?? "");
      return {
        ...base,
        mode: "code",
        content,
        lineCount: content ? content.split("\n").length : 0,
        language: String(out.language ?? ""),
      };
    }
    case "image": {
      return {
        ...base,
        mode: "image",
        fileUrl: String(out.fileUrl ?? ""),
      };
    }
    case "table": {
      const headers = Array.isArray(out.headers) ? out.headers.map(String) : [];
      const rows = Array.isArray(out.rows)
        ? out.rows.map((r) => (Array.isArray(r) ? r.map(String) : []))
        : [];
      const table: TablePreview = {
        headers,
        rows,
        totalRows: typeof out.totalRows === "number" ? out.totalRows : rows.length,
        truncated: Boolean(out.truncated),
      };
      return {
        ...base,
        mode: "table",
        table,
      };
    }
    case "kv": {
      const items: KeyValueItem[] = Array.isArray(out.items)
        ? out.items.map((row) => ({
            label: String(row?.label ?? ""),
            value: String(row?.value ?? ""),
          }))
        : [];
      return {
        ...base,
        mode: "keyValue",
        kvTitle: String(out.title ?? ""),
        kvItems: items,
      };
    }
    default: {
      const content = String(out.content ?? "");
      return {
        ...base,
        mode: "text",
        content,
        lineCount: content ? content.split("\n").length : 0,
      };
    }
  }
}

// Plugin installation and selection updates can trigger multiple requests for
// the same file in Quick Look and Details. Share only outstanding reads.
const pendingPreviews = new Map<string, Promise<FilePreviewResult>>();

/**
 * Inspects a file entry, routing through the highest-priority enabled previewer plugin if one
 * matches the file's extension, and falling back to VeloFiles' built-in [`FilePreview.inspect`].
 */
export async function inspectFileWithPlugins(
  entry: FileEntry,
  maxBytes: number,
): Promise<FilePreviewResult> {
  if (!entry.isDir) {
    const match = findPreviewPluginForExt(entry.extension);
    if (match) {
      const { plugin, previewer } = match;
      const settings = getResolvedPluginSettings(plugin);
      if (plugin.manifest.runtime === "sidecar") {
        const detail = (settings.detail as PreviewModel3dDetail | undefined) ?? previewModel3dDetail();
        const maxTris =
          isOfficialPreviewPackId(plugin.id)
            ? model3dMaxTrisForDetail(detail)
            : undefined;
        const reqJson = JSON.stringify({
          op: "preview",
          previewerId: previewer.id,
          path: entry.path,
          name: entry.name,
          extension: normalizeExt(entry.extension),
          size: entry.size,
          // The official 3D decoder uses maxTris. Text limits vary between
          // panels and must not split an otherwise identical mesh request.
          maxBytes: isOfficialPreviewPackId(plugin.id) && previewer.id === "model3d" ? undefined : maxBytes,
          maxTris,
          settings,
          locale: locale(),
        });
        const key = JSON.stringify([plugin.id, plugin.installDir, plugin.manifest.version, entry.modifiedMs, reqJson]);
        const existing = pendingPreviews.get(key);
        if (existing) return existing;
        const pending = PluginHost.resolvePluginEntry(plugin.id, plugin.manifest.entry).then((exePath) => {
          if (!isPluginActive(plugin.id)) throw new Error("Preview plugin disabled");
          return FilePreview.runPreviewSidecar(
            exePath, entry.path, reqJson, 20000,
            plugin.manifest.workerProtocol === "framed-v1" ? plugin.id : null,
          );
        });
        pendingPreviews.set(key, pending);
        try {
          return await pending;
        } finally {
          pendingPreviews.delete(key);
        }
      }

      const outcome = await PluginHost.runScriptPlugin(
        plugin.id,
        plugin.manifest.name,
        plugin.manifest.entry,
        plugin.manifest.permissions ?? [],
        "preview",
        "",
        JSON.stringify({
          previewerId: previewer.id,
          path: entry.path,
          name: entry.name,
          extension: normalizeExt(entry.extension),
          size: entry.size,
          maxBytes,
          settings,
          locale: locale(),
        }),
        JSON.stringify(settings),
        locale(),
        15000,
      );
      const mutated = await applyScriptSideEffects(outcome);
      if (mutated) refresh();
      const rawOut = JSON.parse(outcome.resultJson) as ScriptPreviewOutput | null;
      if (rawOut && typeof rawOut === "object") {
        return normalizeScriptPreviewOutput(rawOut, entry.size);
      }
    }
  }
  return FilePreview.inspect(entry.path, maxBytes);
}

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

export async function invokePluginAction(
  match: MatchedPluginAction,
  contextKind: PluginActionContext,
  entries: FileEntry[],
  currentDir: string,
): Promise<void> {
  const { plugin, action } = match;
  const settings = getResolvedPluginSettings(plugin);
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
    if (plugin.id === OFFICIAL_SMART_ORGANIZE_PLUGIN_ID &&
        plugin.manifest.runtime === "sidecar" && action.id === "organize-selected") {
      if (activeOrganizerPlugin()) await organizeSelectedFiles(entries, currentDir, String(settings.mode));
      return;
    }
    if (plugin.manifest.runtime === "sidecar") {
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
        plugin.manifest.workerProtocol === "framed-v1",
      );
      if (raw.trim()) {
        const parsed = JSON.parse(raw) as {
          ok?: boolean;
          error?: string;
          message?: string;
          isError?: boolean;
          clipboardText?: string | null;
          refresh?: boolean;
        };
        if (parsed.ok === false) {
          throw new Error(parsed.error || "Plugin action failed.");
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
      return;
    }

    const outcome = await PluginHost.runScriptPlugin(
      plugin.id,
      plugin.manifest.name,
      plugin.manifest.entry,
      plugin.manifest.permissions ?? [],
      "action",
      action.id,
      JSON.stringify(ctx),
      JSON.stringify(settings),
      locale(),
      30000,
    );
    const mutated = await applyScriptSideEffects(outcome);
    const res = JSON.parse(outcome.resultJson) as
      | {
          message?: string;
          refresh?: boolean;
          ambientWallpaper?: { action?: "setImage" | "setFolder"; path?: string };
        }
      | null;
    if (
      plugin.id === OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID &&
      res?.ambientWallpaper &&
      typeof res.ambientWallpaper.path === "string" &&
      res.ambientWallpaper.path.trim().length > 0
    ) {
      const targetPath = res.ambientWallpaper.path.trim();
      if (res.ambientWallpaper.action === "setImage") {
        batch(() => {
          setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "imagePath", targetPath, {
            persist: false,
          });
          setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "sourceMode", "image", {
            persist: true,
          });
        });
      } else if (res.ambientWallpaper.action === "setFolder") {
        batch(() => {
          setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "folderPath", targetPath, {
            persist: false,
          });
          setPluginSettingValue(OFFICIAL_AMBIENT_WALLPAPER_PLUGIN_ID, "sourceMode", "folder", {
            persist: true,
          });
        });
      }
    }
    if (res?.message) {
      showNotice(res.message);
    }
    if (mutated || res?.refresh) {
      refresh();
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}
