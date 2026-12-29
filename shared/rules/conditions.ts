import { folderTitleFromPath, formatBytes, isTagColor } from "../../sdk/format";
import type { Platform } from "../../sdk";
import { t } from "./i18n";
import type { TagColor } from "../../sdk/types";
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

export function dedupeRoots(paths: readonly string[]): string[] {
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

function resolveKnownFolders(fs: Platform["fs"]): {
  home: string;
  downloads: string;
  desktop: string;
  documents: string;
} {
  const home = fs.homeDirectory();
  const quick = fs.quickAccess();
  const findById = (id: string) => quick.find((q) => q.id === id)?.path;
  return {
    home,
    downloads: findById("downloads") ?? home,
    desktop: findById("desktop") ?? home,
    documents: findById("documents") ?? home,
  };
}

export function buildDefaultSmartCollections(fs: Platform["fs"]): SmartCollection[] {
  const known = resolveKnownFolders(fs);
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

export function toRustCondition(cond: SmartCondition) {
  return {
    field: cond.field,
    op: cond.op,
    value: cond.value,
    numberValue: cond.numberValue,
    caseSensitive: cond.caseSensitive,
  };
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
