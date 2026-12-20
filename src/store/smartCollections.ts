import { inSmartScope } from "./smartScope";
// Dynamic multi-directory Smart Collections (`smart://`) store, presets, query runner, and editor state.
import { batch, signal, Storage } from "nsh";
import {
  FileSystem,
  type DirListing,
} from "explorer-fs";
import { folderTitleFromPath, formatBytes } from "../format";
import { t } from "../i18n";
import { callProvider, queryCollection } from "./smartQueryService";
import {
  activeSmartCollectionsPlugin,
  getSavedPluginSettingValue,
  OFFICIAL_SMART_COLLECTIONS_PLUGIN_ID as PLUGIN_ID,
  setPluginSettingValue,
} from "./plugins";
import { allTaggedRecords, isTagColor, type TagColor } from "./tags";

export const SMART_VIEW_PREFIX = "smart://";

export function smartViewPath(id: string): string {
  return `${SMART_VIEW_PREFIX}${id}`;
}

export function isSmartView(path: string): boolean {
  return path.startsWith(SMART_VIEW_PREFIX);
}

export function smartIdFromPath(path: string): string | null {
  if (!path.startsWith(SMART_VIEW_PREFIX)) return null;
  const id = path.slice(SMART_VIEW_PREFIX.length).trim();
  return id || null;
}

export type SmartCollectionIcon =
  | "sparkles"
  | "clock"
  | "hard-drive"
  | "file-cog"
  | "box"
  | "file-archive"
  | "folder"
  | "image"
  | "film"
  | "music"
  | "file-text"
  | "file-code"
  | "tag"
  | "star"
  | "filter"
  | "zap";

export const SMART_COLLECTION_ICONS: readonly SmartCollectionIcon[] = [
  "sparkles",
  "clock",
  "hard-drive",
  "file-cog",
  "box",
  "file-archive",
  "folder",
  "image",
  "film",
  "music",
  "file-text",
  "file-code",
  "tag",
  "star",
  "filter",
  "zap",
] as const;

const VALID_ICON_SET = new Set<string>(SMART_COLLECTION_ICONS);

export function isSmartCollectionIcon(value: string): value is SmartCollectionIcon {
  return VALID_ICON_SET.has(value);
}

export type SmartMatchMode = "all" | "any";

export interface SmartCondition {
  id: string;
  field: SmartConditionField;
  op: SmartConditionOp;
  value: string;
  numberValue?: number;
  sizeUnit?: SizeUnit;
  caseSensitive?: boolean;
  /** Used when `selectConditions` is enabled on the collection/rule (default `true`). */
  enabled?: boolean;
}

export type SmartPresetNameKey =
  | "smartCollections.presets.recentDownloads"
  | "smartCollections.presets.largeFiles"
  | "smartCollections.presets.installers"
  | "smartCollections.presets.models3d"
  | "smartCollections.presets.recentArchives";

const VALID_PRESET_KEY_SET = new Set<string>([
  "smartCollections.presets.recentDownloads",
  "smartCollections.presets.largeFiles",
  "smartCollections.presets.installers",
  "smartCollections.presets.models3d",
  "smartCollections.presets.recentArchives",
]);

function isSmartPresetNameKey(value: string): value is SmartPresetNameKey {
  return VALID_PRESET_KEY_SET.has(value);
}

export type SmartCategoryValue =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "archive"
  | "code"
  | "executable"
  | "folder"
  | "file";

const VALID_CATEGORY_SET = new Set<string>([
  "image",
  "video",
  "audio",
  "document",
  "archive",
  "code",
  "executable",
  "folder",
  "file",
]);

export function normalizeSmartCategory(value: string): SmartCategoryValue {
  const lower = value.trim().toLowerCase();
  return VALID_CATEGORY_SET.has(lower) ? (lower as SmartCategoryValue) : "file";
}

export interface SmartCollection {
  id: string;
  name: string;
  /** Optional i18n key for built-in presets until renamed by the user. */
  presetNameKey?: SmartPresetNameKey;
  icon: SmartCollectionIcon;
  roots: string[];
  recursive: boolean;
  maxDepth: number;
  /** When undefined, inherits the global `showHidden()` preference. */
  includeHidden?: boolean;
  matchMode: SmartMatchMode;
  /** When true, only checked conditions (`enabled !== false`) participate in matching. */
  selectConditions?: boolean;
  conditions: SmartCondition[];
  builtIn?: boolean;
}

export interface SmartCollectionDraft {
  name: string;
  presetNameKey?: SmartPresetNameKey;
  icon: SmartCollectionIcon;
  roots: string[];
  recursive: boolean;
  maxDepth: number;
  includeHidden?: boolean;
  matchMode: SmartMatchMode;
  selectConditions?: boolean;
  conditions: SmartCondition[];
  builtIn?: boolean;
}

export interface SmartQueryMeta {
  collectionId: string;
  matchCount: number;
  scannedCount: number;
  truncated: boolean;
  elapsedMs: number;
  missingRoots: string[];
  error: string | null;
}

export type SmartCollectionDialogState =
  | { mode: "create"; initial?: Partial<SmartCollectionDraft> }
  | { mode: "edit"; collectionId: string }
  | null;

const SMART_STORAGE_KEY = "explorer.smartCollections.v1";

let conditionSeq = 1;
export function nextConditionId(): string {
  return `cond-${Date.now().toString(36)}-${conditionSeq++}`;
}

export function createDefaultCondition(field: SmartConditionField = "name"): SmartCondition {
  switch (field) {
    case "extension":
      return { id: nextConditionId(), field, op: "in", value: "" };
    case "category":
      return { id: nextConditionId(), field, op: "is", value: "image" };
    case "size":
      return { id: nextConditionId(), field, op: "gte", value: "", numberValue: 100 * 1024 * 1024 };
    case "modified":
      return { id: nextConditionId(), field, op: "withinDays", value: "", numberValue: 7 };
    case "entryType":
      return { id: nextConditionId(), field, op: "is", value: "file" };
    case "tag":
      return { id: nextConditionId(), field, op: "hasAny", value: "red" };
    default:
      return { id: nextConditionId(), field: "name", op: "contains", value: "", caseSensitive: false };
  }
}

export function defaultOpForField(field: SmartConditionField): SmartConditionOp {
  switch (field) {
    case "name":
      return "contains";
    case "extension":
      return "in";
    case "category":
      return "is";
    case "size":
      return "gte";
    case "modified":
      return "withinDays";
    case "entryType":
      return "is";
    case "tag":
      return "hasAny";
  }
}

function dedupeRoots(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function resolveKnownFolders(): {
  home: string;
  downloads: string;
  desktop: string;
  documents: string;
} {
  const home = FileSystem.homeDir();
  const quick = FileSystem.quickAccess();
  const findById = (id: string) => quick.find((q) => q.id === id)?.path;
  return {
    home,
    downloads: findById("downloads") ?? home,
    desktop: findById("desktop") ?? home,
    documents: findById("documents") ?? home,
  };
}

export function buildDefaultSmartCollections(): SmartCollection[] {
  const known = resolveKnownFolders();
  const docsDesktopDownloads = dedupeRoots([known.downloads, known.desktop, known.documents]);
  const downloadsDesktop = dedupeRoots([known.downloads, known.desktop]);
  const downloadsOnly = dedupeRoots([known.downloads]);

  return [
    {
      id: "preset-recent-downloads",
      name: "Recent Downloads (7d)",
      presetNameKey: "smartCollections.presets.recentDownloads",
      icon: "clock",
      roots: downloadsOnly,
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [
        { id: "p-rd-1", field: "entryType", op: "is", value: "file" },
        { id: "p-rd-2", field: "modified", op: "withinDays", value: "", numberValue: 7 },
      ],
      builtIn: true,
    },
    {
      id: "preset-large-files",
      name: "Large Files (> 200 MB)",
      presetNameKey: "smartCollections.presets.largeFiles",
      icon: "hard-drive",
      roots: docsDesktopDownloads,
      recursive: true,
      maxDepth: 4,
      matchMode: "all",
      conditions: [
        { id: "p-lf-1", field: "entryType", op: "is", value: "file" },
        { id: "p-lf-2", field: "size", op: "gt", value: "", numberValue: 200 * 1024 * 1024 },
      ],
      builtIn: true,
    },
    {
      id: "preset-installers",
      name: "Installers",
      presetNameKey: "smartCollections.presets.installers",
      icon: "file-cog",
      roots: downloadsDesktop,
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [
        { id: "p-in-1", field: "extension", op: "in", value: "exe, msi, msix, msp, iso" },
      ],
      builtIn: true,
    },
    {
      id: "preset-3d-models",
      name: "3D Models & Print Packs",
      presetNameKey: "smartCollections.presets.models3d",
      icon: "box",
      roots: docsDesktopDownloads,
      recursive: true,
      maxDepth: 4,
      matchMode: "all",
      conditions: [
        { id: "p-3d-1", field: "extension", op: "in", value: "stl, obj, glb, gltf, 3mf" },
      ],
      builtIn: true,
    },
    {
      id: "preset-recent-archives",
      name: "Recent Archives (30d)",
      presetNameKey: "smartCollections.presets.recentArchives",
      icon: "file-archive",
      roots: downloadsOnly,
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [
        { id: "p-ar-1", field: "category", op: "is", value: "archive" },
        { id: "p-ar-2", field: "modified", op: "withinDays", value: "", numberValue: 30 },
      ],
      builtIn: true,
    },
  ];
}

const FIELDS = [
  "name",
  "extension",
  "category",
  "size",
  "modified",
  "entryType",
  "tag",
] as const;
export type SmartConditionField = typeof FIELDS[number];
const VALID_FIELDS = new Set<string>(FIELDS);

const OPS = [
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "equals",
  "glob",
  "regex",
  "in",
  "notIn",
  "is",
  "isNot",
  "gt",
  "gte",
  "lt",
  "lte",
  "withinDays",
  "olderThanDays",
  "hasAny",
  "hasColor",
  "untagged",
] as const;
export type SmartConditionOp = typeof OPS[number];
const VALID_OPS = new Set<string>(OPS);

export const SMART_OPS_BY_FIELD: Record<SmartConditionField, readonly SmartConditionOp[]> = {
  name: ["contains", "notContains", "startsWith", "endsWith", "equals", "glob", "regex"],
  extension: ["in", "notIn"],
  category: ["is", "isNot"],
  size: ["gte", "gt", "lte", "lt"],
  modified: ["withinDays", "olderThanDays"],
  entryType: ["is", "isNot"],
  tag: ["hasAny", "hasColor", "untagged"],
};

/** Do not let a missing value silently turn a predicate into a match-all. */
export function smartConditionError(rule: Pick<SmartCollection, "conditions" | "selectConditions">): string | null {
  const active = activeSmartConditions(rule.conditions, rule.selectConditions);
  if (rule.conditions.length && !active.length) return t("smartCollections.errors.noSelectedConditions");
  for (const cond of active) {
    const value = cond.value.trim().toLowerCase();
    if (!SMART_OPS_BY_FIELD[cond.field]?.includes(cond.op)) return t("smartCollections.errors.invalidCondition");
    switch (cond.field) {
      case "name":
        if (!value) return t(cond.op === "regex" ? "smartCollections.errors.regexEmpty" : "smartCollections.errors.nameEmpty");
        break;
      case "extension":
        if (!value.split(/[,;\s]+/).some((part) => part.replace(/^\.+/, ""))) {
          return t("smartCollections.errors.extensionEmpty");
        }
        break;
      case "modified":
      case "size": {
        const n = cond.numberValue ?? parseConditionNumber(value);
        if (!Number.isFinite(n) || n < 0) return t("smartCollections.errors.numberInvalid");
        break;
      }
      case "category":
        if (!VALID_CATEGORY_SET.has(value)) return t("smartCollections.errors.invalidCondition");
        break;
      case "entryType":
        if (!["file", "folder", "dir", "directory"].includes(value)) return t("smartCollections.errors.invalidCondition");
        break;
      case "tag":
        if (cond.op === "hasColor" && !isTagColor(value)) return t("smartCollections.errors.invalidCondition");
    }
  }
  return null;
}

export function parseConditionNumber(text: string): number {
  const raw = text.trim();
  return /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? Number(raw) : NaN;
}

type SizeUnit = "KB" | "MB" | "GB";
const SIZE_MULTIPLIERS = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

export function sizeInput(cond: SmartCondition): { amount: string; unit: SizeUnit } {
  const bytes = cond.numberValue;
  if (bytes === undefined || !Number.isFinite(bytes)) {
    return { amount: cond.value, unit: cond.sizeUnit ?? "MB" };
  }
  // Older rules only stored the byte count. Infer an exact unit once, before editing.
  const unit = cond.sizeUnit ?? (bytes >= 1024 ** 3 && bytes % (1024 ** 3) === 0 ? "GB"
    : bytes >= 1024 ** 2 && bytes % (1024 ** 2) === 0 ? "MB" : "KB");
  const mult = SIZE_MULTIPLIERS[unit];
  const amount = parseConditionNumber(cond.value) * mult === bytes ? cond.value : String(bytes / mult);
  return { amount, unit };
}

export function sizePatch(value: string, sizeUnit: SizeUnit) {
  return { value, sizeUnit, numberValue: parseConditionNumber(value) * SIZE_MULTIPLIERS[sizeUnit] };
}

export function sanitizeCondition(raw: unknown): SmartCondition | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const field = typeof obj.field === "string" && VALID_FIELDS.has(obj.field)
    ? (obj.field as SmartConditionField)
    : null;
  const op = typeof obj.op === "string" && VALID_OPS.has(obj.op)
    ? (obj.op as SmartConditionOp)
    : null;
  if (!field || !op) return null;
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : nextConditionId();
  const value = typeof obj.value === "string" ? obj.value : "";
  const numeric = field === "size" || field === "modified";
  const numberValue = typeof obj.numberValue === "number" ? obj.numberValue
    : numeric && obj.numberValue != null ? NaN
    : numeric && value.trim() ? parseConditionNumber(value) : undefined;
  const caseSensitive = typeof obj.caseSensitive === "boolean" ? obj.caseSensitive : undefined;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : undefined;
  const sizeUnit = field === "size" && (obj.sizeUnit === "KB" || obj.sizeUnit === "MB" || obj.sizeUnit === "GB")
    ? obj.sizeUnit : undefined;
  return { id, field, op, value, numberValue, sizeUnit, caseSensitive, enabled };
}

export function sanitizeSmartCollection(raw: unknown): SmartCollection | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  const roots = Array.isArray(obj.roots)
    ? dedupeRoots(obj.roots.filter((r): r is string => typeof r === "string"))
    : [];
  const icon: SmartCollectionIcon =
    typeof obj.icon === "string" && isSmartCollectionIcon(obj.icon) ? obj.icon : "sparkles";
  const recursive = typeof obj.recursive === "boolean" ? obj.recursive : true;
  const maxDepth =
    typeof obj.maxDepth === "number" && Number.isFinite(obj.maxDepth)
      ? Math.max(1, Math.min(12, Math.round(obj.maxDepth)))
      : 3;
  const includeHidden = typeof obj.includeHidden === "boolean" ? obj.includeHidden : undefined;
  const matchMode: SmartMatchMode = obj.matchMode === "any" ? "any" : "all";
  const selectConditions =
    typeof obj.selectConditions === "boolean" ? obj.selectConditions : undefined;
  const conditions = Array.isArray(obj.conditions)
    ? obj.conditions
        .map(sanitizeCondition)
        .filter((c): c is SmartCondition => c !== null)
    : [];
  const presetNameKey =
    typeof obj.presetNameKey === "string" && isSmartPresetNameKey(obj.presetNameKey.trim())
      ? (obj.presetNameKey.trim() as SmartPresetNameKey)
      : undefined;
  const builtIn = typeof obj.builtIn === "boolean" ? obj.builtIn : undefined;
  return {
    id: obj.id.trim(),
    name: obj.name.trim(),
    presetNameKey,
    icon,
    roots,
    recursive,
    maxDepth,
    includeHidden,
    matchMode,
    selectConditions,
    conditions,
    builtIn,
  };
}

const _collections = signal<SmartCollection[]>([]);
export const smartCollectionsDefaultRecursive = () =>
  getSavedPluginSettingValue(PLUGIN_ID, "recursive") !== false;
export const setSmartCollectionsDefaultRecursive = (value: boolean) =>
  setPluginSettingValue(PLUGIN_ID, "recursive", value);
export const smartCollectionsMaxDepth = () =>
  Math.max(1, Math.min(4, Number(getSavedPluginSettingValue(PLUGIN_ID, "depth")) || 4));
export const setSmartCollectionsMaxDepth = (value: number) =>
  setPluginSettingValue(PLUGIN_ID, "depth", value);

export function smartQuickFolders(): string[] {
  try {
    const saved = JSON.parse(String(getSavedPluginSettingValue(PLUGIN_ID, "quickFolders") || "[]"));
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
export function addSmartQuickFolder(path: string) {
  const next = dedupeRoots([...smartQuickFolders(), path]);
  setPluginSettingValue(PLUGIN_ID, "quickFolders", JSON.stringify(next));
}
export function removeSmartQuickFolder(path: string) {
  const next = smartQuickFolders().filter((p) => p !== path);
  setPluginSettingValue(PLUGIN_ID, "quickFolders", JSON.stringify(next));
}
const _collectionsVersion = signal(0);
const _queryMetaMap = signal<Record<string, SmartQueryMeta>>({});
const _dialogState = signal<SmartCollectionDialogState>(null);
const _pendingDeleteId = signal<string | null>(null);

function persistCollections(list: SmartCollection[]) {
  void Storage.setItem(SMART_STORAGE_KEY, JSON.stringify(list)).catch(() => {});
}

// Resolve known folders only once the user has enabled the plugin.
let hydration: Promise<void> | undefined;
export function loadSmartCollections(): Promise<void> {
  return hydration ??= Storage.getItem(SMART_STORAGE_KEY)
    .then((raw) => {
      const parsed = raw ? JSON.parse(raw) : buildDefaultSmartCollections();
      if (!Array.isArray(parsed) || _collectionsVersion() !== 0) return;
      const clean = parsed
        .map(sanitizeSmartCollection)
        .filter((c): c is SmartCollection => c !== null);
      batch(() => {
        _collections.set(clean);
        _collectionsVersion.update((v) => v + 1);
      });
    })
    .catch(() => {});
}

export const smartCollections = () => _collections();
export const smartCollectionsVersion = () => _collectionsVersion();
export const smartCollectionDialog = () => _dialogState();

export function getSmartCollection(id: string | null | undefined): SmartCollection | undefined {
  if (!id) return undefined;
  return _collections().find((c) => c.id === id);
}

export function smartCollectionForPath(path: string): SmartCollection | undefined {
  return getSmartCollection(smartIdFromPath(path));
}

export function smartCollectionDisplayName(col: SmartCollection): string {
  return col.presetNameKey ? t(col.presetNameKey) : col.name;
}

export function activeSmartConditions(
  conditions: readonly SmartCondition[],
  selectConditions?: boolean,
): SmartCondition[] {
  if (!selectConditions) return [...conditions];
  return conditions.filter((c) => c.enabled !== false);
}

export function sortConditionsSelectedFirst(
  conditions: readonly SmartCondition[],
): SmartCondition[] {
  const selected: SmartCondition[] = [];
  const unselected: SmartCondition[] = [];
  for (const cond of conditions) {
    if (cond.enabled !== false) selected.push(cond);
    else unselected.push(cond);
  }
  return [...selected, ...unselected];
}

export function smartCollectionUsesTags(col: SmartCollection | undefined): boolean {
  if (!col) return false;
  return activeSmartConditions(col.conditions, col.selectConditions).some(
    (c) => c.field === "tag",
  );
}

export function smartQueryMetaFor(id: string | null | undefined): SmartQueryMeta | undefined {
  if (!id) return undefined;
  return _queryMetaMap()[id];
}

export function openCreateSmartCollectionDialog(initial?: Partial<SmartCollectionDraft>) {
  _dialogState.set({ mode: "create", initial });
}

export function openEditSmartCollectionDialog(collectionId: string) {
  if (!getSmartCollection(collectionId)) return;
  _dialogState.set({ mode: "edit", collectionId });
}

export function closeSmartCollectionDialog() {
  _dialogState.set(null);
}

export const pendingDeleteSmartCollection = () => {
  const id = _pendingDeleteId();
  return id ? getSmartCollection(id) ?? null : null;
};

export function requestDeleteSmartCollection(id: string) {
  if (!getSmartCollection(id)) return;
  _pendingDeleteId.set(id);
}

export function cancelDeleteSmartCollection() {
  _pendingDeleteId.set(null);
}

export async function validateSmartCollectionDraft(draft: SmartCollectionDraft): Promise<string | null> {
  if (!draft.name.trim()) {
    return t("smartCollections.errors.nameRequired");
  }
  const cleanRoots = dedupeRoots(draft.roots);
  if (cleanRoots.length === 0) {
    return t("smartCollections.errors.rootsRequired");
  }
  const error = smartConditionError(draft);
  if (error) return error;
  const active = activeSmartConditions(draft.conditions, draft.selectConditions);
  for (const cond of active) {
    if (cond.field === "name" && cond.op === "regex") {
      const pattern = cond.value.trim();
      try {
        const reply = await callProvider(activeSmartCollectionsPlugin, { op: "validate", pattern, sensitive: !!cond.caseSensitive });
        if (reply.error) return t("smartCollections.errors.regexInvalid", { detail: reply.error });
      } catch (err) {
        return String(err);
      }
    }
  }
  return null;
}

function generateCollectionId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const suffix = Math.random().toString(36).slice(2, 7);
  return slug ? `smart-${slug}-${suffix}` : `smart-${Date.now().toString(36)}-${suffix}`;
}

export function createSmartCollection(draft: SmartCollectionDraft): SmartCollection {
  const created: SmartCollection = {
    id: generateCollectionId(draft.name),
    name: draft.name.trim(),
    presetNameKey: undefined,
    icon: draft.icon,
    roots: dedupeRoots(draft.roots),
    recursive: draft.recursive,
    maxDepth: Math.max(1, Math.min(12, Math.round(draft.maxDepth || smartCollectionsMaxDepth()))),
    includeHidden: draft.includeHidden,
    matchMode: draft.matchMode,
    selectConditions: draft.selectConditions ? true : undefined,
    conditions: (draft.selectConditions
      ? sortConditionsSelectedFirst(draft.conditions)
      : draft.conditions
    ).map((c) => ({ ...c })),
  };
  const next = [..._collections(), created];
  batch(() => {
    _collections.set(next);
    _collectionsVersion.update((v) => v + 1);
  });
  persistCollections(next);
  return created;
}

export function updateSmartCollection(
  id: string,
  draft: SmartCollectionDraft,
): SmartCollection | undefined {
  const existing = getSmartCollection(id);
  if (!existing) return undefined;
  const trimmedName = draft.name.trim();
  const keepPresetKey =
    existing.presetNameKey && trimmedName === smartCollectionDisplayName(existing)
      ? existing.presetNameKey
      : undefined;
  const updated: SmartCollection = {
    id: existing.id,
    name: trimmedName,
    presetNameKey: keepPresetKey,
    icon: draft.icon,
    roots: dedupeRoots(draft.roots),
    recursive: draft.recursive,
    maxDepth: Math.max(1, Math.min(12, Math.round(draft.maxDepth || smartCollectionsMaxDepth()))),
    includeHidden: draft.includeHidden,
    matchMode: draft.matchMode,
    selectConditions: draft.selectConditions ? true : undefined,
    conditions: (draft.selectConditions
      ? sortConditionsSelectedFirst(draft.conditions)
      : draft.conditions
    ).map((c) => ({ ...c })),
    builtIn: existing.builtIn,
  };
  const next = _collections().map((c) => (c.id === id ? updated : c));
  batch(() => {
    _collections.set(next);
    _collectionsVersion.update((v) => v + 1);
  });
  persistCollections(next);
  return updated;
}

export function duplicateSmartCollection(id: string): SmartCollection | undefined {
  const existing = getSmartCollection(id);
  if (!existing) return undefined;
  const copyName = `${smartCollectionDisplayName(existing)} (${t("smartCollections.copySuffix")})`;
  return createSmartCollection({
    name: copyName,
    icon: existing.icon,
    roots: [...existing.roots],
    recursive: existing.recursive,
    maxDepth: existing.maxDepth,
    includeHidden: existing.includeHidden,
    matchMode: existing.matchMode,
    selectConditions: existing.selectConditions,
    conditions: existing.conditions.map((c) => ({ ...c, id: nextConditionId() })),
  });
}

export function deleteSmartCollection(id: string): boolean {
  const cur = _collections();
  const next = cur.filter((c) => c.id !== id);
  if (next.length === cur.length) return false;
  batch(() => {
    _collections.set(next);
    _collectionsVersion.update((v) => v + 1);
    _queryMetaMap.update((map) => {
      if (!(id in map)) return map;
      const copy = { ...map };
      delete copy[id];
      return copy;
    });
  });
  persistCollections(next);
  return true;
}

export function resetDefaultSmartCollections(): void {
  const defaults = buildDefaultSmartCollections();
  batch(() => {
    _collections.set(defaults);
    _collectionsVersion.update((v) => v + 1);
    _queryMetaMap.set({});
  });
  persistCollections(defaults);
}

/** Replaces the full collection list (primarily for deterministic unit & E2E tests). */
export function setSmartCollectionsForTest(list: SmartCollection[]): void {
  batch(() => {
    _collections.set(list);
    _collectionsVersion.update((v) => v + 1);
    _queryMetaMap.set({});
  });
}

export function toRustCondition(cond: SmartCondition) {
  return {
    field: cond.field,
    op: cond.op,
    value: cond.value,
    numberValue: cond.numberValue,
    caseSensitive: cond.caseSensitive,
  };
}

export function importSmartCollectionsData(
  rawItems: unknown[],
  mode: "merge" | "replace",
): number {
  const clean = rawItems
    .map(sanitizeSmartCollection)
    .filter((c): c is SmartCollection => c !== null);
  if (mode === "replace") {
    batch(() => {
      _collections.set(clean);
      _collectionsVersion.update((v) => v + 1);
      _queryMetaMap.set({});
    });
    persistCollections(clean);
    return clean.length;
  }
  const existingIds = new Set(_collections().map((c) => c.id));
  const merged = [..._collections()];
  let added = 0;
  for (const col of clean) {
    const id = existingIds.has(col.id) ? generateCollectionId(col.name) : col.id;
    existingIds.add(id);
    merged.push({ ...col, id });
    added += 1;
  }
  if (added > 0) {
    batch(() => {
      _collections.set(merged);
      _collectionsVersion.update((v) => v + 1);
    });
    persistCollections(merged);
  }
  return added;
}

// Ignore stale metadata when an older scan finishes after a refresh.
const latestQueries = new Map<string, symbol>();

export async function executeSmartCollectionQuery(
  id: string,
  globalShowHidden: boolean,
  current = () => true,
): Promise<DirListing> {
  const col = getSmartCollection(id);
  const path = smartViewPath(id);
  if (!col) {
    _queryMetaMap.update((m) => ({
      ...m,
      [id]: {
        collectionId: id,
        matchCount: 0,
        scannedCount: 0,
        truncated: false,
        elapsedMs: 0,
        missingRoots: [],
        error: t("smartCollections.errors.notFound"),
      },
    }));
    return { path, entries: [] };
  }

  const token = Symbol();
  latestQueries.set(id, token);
  const usesTags = smartCollectionUsesTags(col);
  const taggedEntries = usesTags
    ? allTaggedRecords().filter((r) => col.roots.some((root) =>
        inSmartScope(r.path, root, col.recursive ? col.maxDepth : 1)))
    : [];

  try {
    const error = smartConditionError(col);
    if (error) throw new Error(error);
    const res = await queryCollection(activeSmartCollectionsPlugin, {
      roots: col.roots,
      recursive: col.recursive,
      maxDepth: col.maxDepth,
      includeHidden: col.includeHidden ?? globalShowHidden,
      matchMode: col.matchMode,
      conditions: activeSmartConditions(col.conditions, col.selectConditions).map(toRustCondition),
      maxResults: 2000,
      taggedEntries,
    }, () => current() && getSmartCollection(id) === col);
    if (res.entries.some((entry) => !col.roots.some((root) =>
      inSmartScope(entry.path, root, col.recursive ? col.maxDepth : 1)))) {
      throw new Error(t("smartCollections.errors.unavailable"));
    }
    if (!current() || latestQueries.get(id) !== token || getSmartCollection(id) !== col) {
      return { path, entries: res.entries };
    }
    _queryMetaMap.update((m) => ({
      ...m,
      [id]: {
        collectionId: id,
        matchCount: res.entries.length,
        scannedCount: res.scannedCount,
        truncated: res.truncated,
        elapsedMs: res.elapsedMs,
        missingRoots: res.missingRoots,
        error: null,
      },
    }));
    return { path, entries: res.entries };
  } catch (err) {
    if (!current() || latestQueries.get(id) !== token || getSmartCollection(id) !== col) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    _queryMetaMap.update((m) => ({
      ...m,
      [id]: {
        collectionId: id,
        matchCount: 0,
        scannedCount: 0,
        truncated: false,
        elapsedMs: 0,
        missingRoots: [],
        error: msg,
      },
    }));
    throw err;
  } finally {
    if (latestQueries.get(id) === token) latestQueries.delete(id);
  }
}

export function formatSmartConditionSummary(cond: SmartCondition): string {
  switch (cond.field) {
    case "name":
      return `${t(`smartCollections.ops.${cond.op}`)} "${cond.value}"`;
    case "extension":
      return `${t(`smartCollections.ops.${cond.op}`)} ${cond.value}`;
    case "category": {
      const cat = normalizeSmartCategory(cond.value);
      return `${t("smartCollections.fields.category")} ${t(`smartCollections.ops.${cond.op}`)} ${t(`smartCollections.categories.${cat}`)}`;
    }
    case "size":
      return `${t("smartCollections.fields.size")} ${t(`smartCollections.ops.${cond.op}`)} ${formatBytes(cond.numberValue ?? 0)}`;
    case "modified": {
      const modOp = cond.op === "olderThanDays" ? "olderThanDays" : "withinDays";
      return t(`smartCollections.modifiedSummary.${modOp}`, {
        days: Math.round(cond.numberValue ?? 7),
      });
    }
    case "entryType": {
      const et = cond.value === "folder" ? "folder" : "file";
      return `${t("smartCollections.fields.entryType")} ${t(`smartCollections.ops.${cond.op}`)} ${t(`smartCollections.entryTypes.${et}`)}`;
    }
    case "tag": {
      if (cond.op === "hasColor" && isTagColor(cond.value)) {
        return `${t("smartCollections.fields.tag")}: ${t(`tags.${cond.value as TagColor}`)}`;
      }
      return t(`smartCollections.ops.${cond.op}`);
    }
  }
}

export function formatSmartCollectionSummary(col: SmartCollection): string {
  const scopeNames = col.roots.map((r) => folderTitleFromPath(r)).filter(Boolean);
  const scopeLabel =
    scopeNames.length <= 2
      ? scopeNames.join(", ")
      : `${scopeNames.slice(0, 2).join(", ")} +${scopeNames.length - 2}`;
  const joiner = col.matchMode === "all" ? " · " : " / ";
  const active = activeSmartConditions(col.conditions, col.selectConditions);
  const condText =
    active.length > 0
      ? active.slice(0, 2).map(formatSmartConditionSummary).join(joiner)
      : t("smartCollections.allItems");
  return scopeLabel ? `${scopeLabel} — ${condText}` : condText;
}
