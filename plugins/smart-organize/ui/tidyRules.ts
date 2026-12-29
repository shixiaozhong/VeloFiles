import { extension } from "./plugin";
import { folderTitleFromPath, isTagColor } from "../../../sdk/format";
import { assertTidySource, confirmedTidyPaths, moveTidyFile, type TidySnapshot } from "./tidyIdentity";
import { tidyTagsMatch } from "./tidyQuery";
import { buildTidyPlan, draftItem, finalizeTidyItems } from "./tidyPlan";
import {
  getTidyRuleActions,
  isAbsoluteWindowsPath,
  isTempDownloadEntry,
  joinPath,
  resolveTidyDestDir,
  sanitizeSegment,
  tidyRuleDisplayName,
} from "./tidyTemplates";
import { applyTidyTags, replayTidyFiles } from "./tidyReplay";
import { inSmartScope } from "../../../shared/rules/smartScope";
import type { ConflictPolicy, FileEntry, TransferPair } from "../../../sdk/types";
import { t } from "./i18n";
import { rememberTidyOutput } from "./tidyWatch";
import { activeOrganizerPlugin, tidyEnabled } from "./provider";
import { tidyAutoWatchNotify, tidyAutoWatchEnabled } from "./tidySettings";
import { callProvider } from "../../../shared/rules/smartQueryService";
import {
  activeSmartConditions,
  smartConditionError,
  sanitizeCondition,
  sanitizeSmartCollection,
  sortConditionsSelectedFirst,
  type SmartCollection,
  type SmartCondition,
  type SmartMatchMode,
} from "../../../shared/rules/conditions";
import { importSmartCollectionsData, smartCollections } from "./collectionTransfer";
import type { TagColor } from "../../../sdk/types";
export {
  getTidyRuleActions, isTempDownloadEntry, resolveTidyDestDir, resolveTidyRenameTarget, tidyRuleDisplayName,
} from "./tidyTemplates";

import { batch, computed, linkedSignal, signal } from "nsh";

interface TidyTagUndoOp {
  path: string;
  color: TagColor;
  added: boolean;
  stamp?: string;
}

export type TidyPresetNameKey =
  | "tidyRules.presets.downloadsInstallers"
  | "tidyRules.presets.downloadsArchives"
  | "tidyRules.presets.downloadsImages"
  | "tidyRules.presets.downloadsDocs"
  | "tidyRules.presets.downloads3d";

const VALID_TIDY_PRESET_KEYS = new Set<string>([
  "tidyRules.presets.downloadsInstallers",
  "tidyRules.presets.downloadsArchives",
  "tidyRules.presets.downloadsImages",
  "tidyRules.presets.downloadsDocs",
  "tidyRules.presets.downloads3d",
]);

function isTidyPresetNameKey(v: string): v is TidyPresetNameKey {
  return VALID_TIDY_PRESET_KEYS.has(v);
}

export type TidyActionKind = "move" | "tag" | "rename" | "extract" | "trash";

export type TidyAction =
  | {
      kind: "move";
      destTemplate: string;
      conflictPolicy: ConflictPolicy;
    }
  | {
      kind: "tag";
      color: TagColor;
    }
  | {
      kind: "rename";
      nameTemplate: string;
    }
  | {
      kind: "extract";
      destTemplate: string;
      trashArchiveAfter: boolean;
    }
  | {
      kind: "trash";
    };

export interface TidyRule {
  id: string;
  name: string;
  presetNameKey?: TidyPresetNameKey;
  enabled: boolean;
  /** Opt-in Hazel-style background auto-watch when global `tidyAutoWatchEnabled` is also ON. */
  autoWatch?: boolean;
  targetFolder: string;
  recursive: boolean;
  maxDepth: number;
  matchMode: SmartMatchMode;
  /** When true, only checked conditions (`enabled !== false`) participate in matching. */
  selectConditions?: boolean;
  conditions: SmartCondition[];
  action: TidyAction;
  /** Optional ordered multi-step action pipeline (when length > 1, runs sequentially; `action` mirrors `actions[0]`). */
  actions?: TidyAction[];
  builtIn?: boolean;
}

export interface TidyRuleDraft {
  name: string;
  enabled: boolean;
  autoWatch?: boolean;
  targetFolder: string;
  recursive: boolean;
  maxDepth: number;
  matchMode: SmartMatchMode;
  selectConditions?: boolean;
  conditions: SmartCondition[];
  action: TidyAction;
  actions?: TidyAction[];
}

export interface TidyStep {
  index: number;
  action: TidyAction;
  from: string;
  target?: string;
}

export interface TidyPlanItem {
  id: string;
  ruleId: string;
  ruleName: string;
  entry: FileEntry;
  stamp: string;
  queryTags?: string;
  requiresVacated?: string[];
  action: TidyAction;
  /** Effective ordered action steps planned for this item. */
  actions: TidyAction[];
  steps: TidyStep[];
  destPath?: string;
  tagColors?: TagColor[];
  extractDestDir?: string;
  willTrash?: boolean;
  conflict: boolean;
  willSkip: boolean;
}

export interface TidyPlan {
  rulesVersion?: number;
  invalidDestinations?: string[];
  folderPath: string;
  items: TidyPlanItem[];
  matchedRuleNames: string[];
  skippedTempCount: number;
  elapsedMs: number;
}

export interface TidyExecutionOptions {
  trigger?: "manual" | "auto";
  checkWritable?: boolean;
  isCurrent?: () => boolean;
}

export interface TidyExecutionResult {
  appliedCount: number;
  movedCount: number;
  renamedCount: number;
  taggedCount: number;
  extractedCount: number;
  trashedCount: number;
  skippedCount: number;
  deferredLockedCount: number;
  deferredPaths?: string[];
  busyPaths?: string[];
  undoable: boolean;
  auditLogId?: string;
  errors: string[];
}

type CreatedDir = { path: string; identity: string };

export interface TidyRunLogEntry {
  id: string;
  timestampMs: number;
  trigger: "manual" | "auto";
  folderPath: string;
  appliedCount: number;
  ruleNames: string[];
  pairs: TransferPair[];
  tagOps?: TidyTagUndoOp[];
  createdDirs?: CreatedDir[];
  rolledBack?: boolean;
  progress?: { undo: boolean; completed: number };
  snapshots?: TidySnapshot[];
}

export interface SmartRulesBundle {
  version: 1;
  exportedAt: string;
  collections: SmartCollection[];
  tidyRules: TidyRule[];
}

export interface SmartRulesImportPreview {
  valid: boolean;
  collectionsCount: number;
  tidyRulesCount: number;
  collections: SmartCollection[];
  tidyRules: TidyRule[];
  error: string | null;
}

export type SmartRulesTransferScope = "smart" | "tidy" | "all";

export type SmartRulesTransferDialogState = {
  tab: "export" | "import";
  scope: SmartRulesTransferScope;
  /** When set, pre-selects only these item IDs in the export checklist; otherwise selects all in scope. */
  initialSelectedIds?: string[];
} | null;

export type TidyDryRunDialogState = {
  folderPath: string;
  ruleId?: string;
  plan: TidyPlan | null;
  loading: boolean;
  executing: boolean;
  error: string | null;
} | null;

export type TidyRuleDialogState =
  | { mode: "create"; initialFolder?: string }
  | { mode: "edit"; ruleId: string }
  | null;

const TIDY_STORAGE_KEY = "rules";
const TIDY_AUDIT_STORAGE_KEY = "audit";
const MAX_AUDIT_LOG_ENTRIES = 30;

function resolveDownloadsFolder(): string {
  const quick = extension.api.fs.quickAccess();
  return quick.find((q) => q.id === "downloads")?.path ?? extension.api.fs.homeDirectory();
}

export function buildDefaultTidyRules(): TidyRule[] {
  const downloads = resolveDownloadsFolder();
  return [
    {
      id: "preset-tidy-downloads-installers",
      name: "Sort Download Installers",
      presetNameKey: "tidyRules.presets.downloadsInstallers",
      enabled: true,
      targetFolder: downloads,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [
        { id: "tr-in-1", field: "entryType", op: "is", value: "file" },
        { id: "tr-in-2", field: "extension", op: "in", value: "exe, msi, msix, msp" },
      ],
      action: { kind: "move", destTemplate: "Installers", conflictPolicy: "keepBoth" },
      builtIn: true,
    },
    {
      id: "preset-tidy-downloads-archives",
      name: "Sort Download Archives",
      presetNameKey: "tidyRules.presets.downloadsArchives",
      enabled: true,
      targetFolder: downloads,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [
        { id: "tr-ar-1", field: "category", op: "is", value: "archive" },
      ],
      action: { kind: "move", destTemplate: "Archives", conflictPolicy: "keepBoth" },
      builtIn: true,
    },
    {
      id: "preset-tidy-downloads-images",
      name: "Sort Download Images",
      presetNameKey: "tidyRules.presets.downloadsImages",
      enabled: true,
      targetFolder: downloads,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [
        { id: "tr-im-1", field: "category", op: "is", value: "image" },
      ],
      action: { kind: "move", destTemplate: "Images", conflictPolicy: "keepBoth" },
      builtIn: true,
    },
    {
      id: "preset-tidy-downloads-docs",
      name: "Sort Download Documents",
      presetNameKey: "tidyRules.presets.downloadsDocs",
      enabled: true,
      targetFolder: downloads,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [
        {
          id: "tr-dc-1",
          field: "extension",
          op: "in",
          value: "pdf, doc, docx, xls, xlsx, ppt, pptx, txt, md",
        },
      ],
      action: { kind: "move", destTemplate: "Documents", conflictPolicy: "keepBoth" },
      builtIn: true,
    },
    {
      id: "preset-tidy-downloads-3d",
      name: "Sort 3D Models",
      presetNameKey: "tidyRules.presets.downloads3d",
      enabled: true,
      targetFolder: downloads,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [
        { id: "tr-3d-1", field: "extension", op: "in", value: "stl, obj, glb, gltf, 3mf" },
      ],
      action: { kind: "move", destTemplate: "3D Models", conflictPolicy: "keepBoth" },
      builtIn: true,
    },
  ];
}

function sanitizeAction(raw: unknown): TidyAction | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.kind) {
    case "move": {
      const destTemplate = typeof obj.destTemplate === "string" ? obj.destTemplate.trim() : "";
      const policy: ConflictPolicy =
        obj.conflictPolicy === "skip"
          ? obj.conflictPolicy
          : "keepBoth";
      return { kind: "move", destTemplate: destTemplate || "{category}", conflictPolicy: policy };
    }
    case "tag": {
      const color = typeof obj.color === "string" && isTagColor(obj.color) ? obj.color : "blue";
      return { kind: "tag", color };
    }
    case "rename": {
      const nameTemplate = typeof obj.nameTemplate === "string" ? obj.nameTemplate.trim() : "";
      return { kind: "rename", nameTemplate: nameTemplate || "{year}-{month}_{name}" };
    }
    case "extract": {
      const destTemplate = typeof obj.destTemplate === "string" ? obj.destTemplate.trim() : "";
      return {
        kind: "extract",
        destTemplate: destTemplate || "{name}",
        trashArchiveAfter: obj.trashArchiveAfter === true,
      };
    }
    case "trash":
      return { kind: "trash" };
    default:
      return null;
  }
}

function sanitizeTidyRule(raw: unknown, importing = false): TidyRule | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  if (typeof obj.targetFolder !== "string" || !isAbsoluteWindowsPath(obj.targetFolder.trim())) return null;
  const sanitizedActions: TidyAction[] = [];
  if (Array.isArray(obj.actions)) {
    for (const rawAct of obj.actions) {
      const a = sanitizeAction(rawAct);
      if (!a) return null;
      sanitizedActions.push(a);
    }
  }
  if (sanitizedActions.length === 0) {
    const single = sanitizeAction(obj.action);
    if (!single) return null;
    sanitizedActions.push(single);
  }
  const action = sanitizedActions[0];
  if (!Array.isArray(obj.conditions)) return null;
  const conditions = obj.conditions.map(sanitizeCondition).filter((c): c is SmartCondition => !!c);
  // Never turn a malformed filter into a match-all rule.
  if (conditions.length !== obj.conditions.length) return null;
  const conditionError = smartConditionError({ conditions, selectConditions: obj.selectConditions === true });
  if (conditionError && importing) throw new Error(conditionError);
  const presetNameKey =
    typeof obj.presetNameKey === "string" && isTidyPresetNameKey(obj.presetNameKey)
      ? obj.presetNameKey
      : undefined;
  return {
    id: obj.id.trim(),
    name: obj.name.trim(),
    presetNameKey,
    // Keep older invalid selections editable but never run them automatically.
    enabled: !conditionError && obj.enabled !== false,
    autoWatch: !conditionError && obj.autoWatch === true,
    targetFolder: obj.targetFolder.trim(),
    recursive: typeof obj.recursive === "boolean" ? obj.recursive : false,
    maxDepth:
      typeof obj.maxDepth === "number" && Number.isFinite(obj.maxDepth)
        ? Math.max(1, Math.min(8, Math.round(obj.maxDepth)))
        : 1,
    matchMode: obj.matchMode === "any" ? "any" : "all",
    selectConditions: typeof obj.selectConditions === "boolean" ? obj.selectConditions : undefined,
    conditions,
    action,
    actions: sanitizedActions.length > 1 ? sanitizedActions : undefined,
    builtIn: typeof obj.builtIn === "boolean" ? obj.builtIn : undefined,
  };
}

const _tidyRules = signal<TidyRule[]>([]);
const _tidyRulesVersion = signal(0);
const _dryRunDialog = signal<TidyDryRunDialogState>(null);
const _ruleDialog = signal<TidyRuleDialogState>(null);
const _pendingDeleteRuleId = signal<string | null>(null);
const _auditLog = signal<TidyRunLogEntry[]>([]);
const _transferDialog = signal<SmartRulesTransferDialogState>(null);

function persistAuditLog(list: TidyRunLogEntry[]) {
  void extension.api.storage.set(TIDY_AUDIT_STORAGE_KEY, list as unknown as import("../../../sdk").Json).catch(() => {});
}

function loadAudit() {
  return extension.api.storage.get(TIDY_AUDIT_STORAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed: unknown = raw;
      if (!Array.isArray(parsed)) return;
      const clean = parsed.filter(
        (item): item is TidyRunLogEntry =>
          item &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          typeof item.folderPath === "string" &&
          Array.isArray(item.pairs),
      );
      // Earlier versions left interrupted redos marked as fully rolled back.
      for (const entry of clean) {
        if (entry.progress?.undo === false && entry.progress.completed > 0) entry.rolledBack = false;
      }
      _auditLog.set(clean.slice(0, MAX_AUDIT_LOG_ENTRIES));
    })
    .catch(() => {});
}

function persistTidyRules(list: TidyRule[]) {
  void extension.api.storage.set(TIDY_STORAGE_KEY, list as unknown as import("../../../sdk").Json).catch(() => {});
}

let hydration: Promise<void> | undefined;
export function resetTidyRulesHydration() {
  if (_tidyRulesVersion() === 0) hydration = undefined;
}
export function loadTidyRules(): Promise<void> {
  return hydration ??= Promise.all([loadAudit(), extension.api.storage.get(TIDY_STORAGE_KEY)])
    .then(async ([, raw]) => {
      if (_tidyRulesVersion()) return;
      const parsed = raw ? raw : buildDefaultTidyRules();
      if (!Array.isArray(parsed)) return;
      const clean = parsed
        .map((item) => sanitizeTidyRule(item))
        .filter((r): r is TidyRule => r !== null);
      // Older imports may contain a broken regex. Keep the rule editable,
      // but keep it out of shared directory scans until it has been fixed.
      for (const rule of clean) {
        if (!rule.enabled || !rule.conditions.some((c) => c.op === "regex")) continue;
        const error = await validateRuleRegex(rule);
        if (_tidyRulesVersion()) return;
        if (error) {
          rule.enabled = false;
          rule.autoWatch = false;
          extension.api.window.notify(tidyRuleDisplayName(rule) + " — " + error, true);
        }
      }
      batch(() => {
        _tidyRules.set(clean);
        _tidyRulesVersion.update((v) => v + 1);
      });
    })
    .catch(() => {
      if (_tidyRulesVersion() === 0) hydration = undefined;
    });
}

export const tidyRules = () => _tidyRules();
export const tidyRulesVersion = () => _tidyRulesVersion();
export const tidyDryRunDialog = () => _dryRunDialog();
export const tidyRuleDialog = () => _ruleDialog();
export const tidyAuditLog = () => _auditLog();
export const smartRulesTransferDialog = () => _transferDialog();

export function openSmartRulesTransferDialog(
  tab: "export" | "import" = "export",
  options?: {
    scope?: SmartRulesTransferScope;
    initialSelectedIds?: string[];
  },
) {
  _transferDialog.set({
    tab,
    scope: options?.scope ?? "all",
    initialSelectedIds: options?.initialSelectedIds,
  });
}

export function closeSmartRulesTransferDialog() {
  _transferDialog.set(null);
}

export const pendingDeleteTidyRule = () => {
  const id = _pendingDeleteRuleId();
  return id ? getTidyRule(id) ?? null : null;
};

export function requestDeleteTidyRule(id: string) {
  if (!getTidyRule(id)) return;
  _pendingDeleteRuleId.set(id);
}

export function cancelDeleteTidyRule() {
  _pendingDeleteRuleId.set(null);
}

export function getTidyRule(id: string | null | undefined): TidyRule | undefined {
  if (!id) return undefined;
  return _tidyRules().find((r) => r.id === id);
}

export function tidyRulesForFolder(folderPath: string): TidyRule[] {
  const key = extension.api.format.pathKey(folderPath);
  if (!key) return [];
  return _tidyRules().filter((r) => r.enabled && extension.api.format.pathKey(r.targetFolder) === key);
}

export function autoWatchTidyRulesForFolder(folderPath: string): TidyRule[] {
  const key = extension.api.format.pathKey(folderPath);
  if (!key) return [];
  return _tidyRules().filter(
    (r) => r.enabled && Boolean(r.autoWatch) && extension.api.format.pathKey(r.targetFolder) === key,
  );
}

export interface AutoWatchTarget {
  path: string;
  recursive: boolean;
}

export function autoWatchTargets(): AutoWatchTarget[] {
  const byKey = new Map<string, AutoWatchTarget>();
  for (const rule of _tidyRules()) {
    if (!rule.enabled || !rule.autoWatch || !rule.targetFolder.trim()) continue;
    const k = extension.api.format.pathKey(rule.targetFolder);
    if (!k) continue;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { path: rule.targetFolder, recursive: Boolean(rule.recursive) });
    } else if (rule.recursive && !prev.recursive) {
      prev.recursive = true;
    }
  }
  return Array.from(byKey.values());
}

export function autoWatchTargetFolders(): string[] {
  return autoWatchTargets().map((target) => target.path);
}

export function formatTidyActionSummary(action: TidyAction): string {
  switch (action.kind) {
    case "move":
      return t("tidyRules.actionSummary.move", { dest: action.destTemplate });
    case "tag":
      return t("tidyRules.actionSummary.tag", { color: t(`tags.${action.color}`) });
    case "rename":
      return t("tidyRules.actionSummary.rename", { template: action.nameTemplate });
    case "extract":
      return action.trashArchiveAfter
        ? t("tidyRules.actionSummary.extractAndTrash", { dest: action.destTemplate })
        : t("tidyRules.actionSummary.extract", { dest: action.destTemplate });
    case "trash":
      return t("tidyRules.actionSummary.trash");
  }
}

export function formatTidyRuleActionsSummary(rule: Pick<TidyRule, "action" | "actions">): string {
  return getTidyRuleActions(rule).map(formatTidyActionSummary).join(" → ");
}

function isDescendantKey(childKey: string, parentKey: string): boolean {
  if (!childKey || !parentKey || childKey === parentKey) return false;
  const prefix = parentKey.endsWith("\\") ? parentKey : `${parentKey}\\`;
  return childKey.startsWith(prefix);
}

interface StaticMoveDest {
  baseKey: string;
  landsInSubdir: boolean;
}

function resolveStaticMoveDest(
  destTemplate: string,
  sourceFolder: string,
): StaticMoveDest | null {
  const raw = destTemplate.trim().replace(/\//g, "\\");
  if (!raw) return null;
  const hasToken = raw.includes("{");
  if (!hasToken) {
    const abs = isAbsoluteWindowsPath(raw) ? raw : joinPath(sourceFolder, raw);
    const key = extension.api.format.pathKey(abs);
    return key ? { baseKey: key, landsInSubdir: false } : null;
  }

  // Strip from the first dynamic `{...}` segment onward to find the concrete base directory.
  const firstTokenIdx = raw.indexOf("{");
  const staticHead = raw.slice(0, firstTokenIdx);
  if (!staticHead) {
    const srcKey = extension.api.format.pathKey(sourceFolder);
    return srcKey ? { baseKey: srcKey, landsInSubdir: true } : null;
  }
  const abs = isAbsoluteWindowsPath(staticHead)
    ? staticHead
    : joinPath(sourceFolder, staticHead);
  const key = extension.api.format.pathKey(abs);
  return key ? { baseKey: key, landsInSubdir: true } : null;
}

interface CycleGraphNode {
  id: string;
  displayName: string;
  srcKey: string;
  recursive: boolean;
  moveDest: StaticMoveDest | null;
}

function canRuleOutputFeedRule(u: CycleGraphNode, v: CycleGraphNode): boolean {
  if (u.id === v.id || !u.moveDest || !v.srcKey) return false;
  const { baseKey, landsInSubdir } = u.moveDest;
  if (!landsInSubdir) {
    if (baseKey === v.srcKey) return true;
    return v.recursive && isDescendantKey(baseKey, v.srcKey);
  }
  // Files land inside a dynamic subfolder under `baseKey`.
  if (v.recursive && (baseKey === v.srcKey || isDescendantKey(baseKey, v.srcKey))) {
    return true;
  }
  return isDescendantKey(v.srcKey, baseKey);
}

function detectTidyRuleCycleAgainst(
  candidate: Pick<
    TidyRuleDraft,
    "name" | "enabled" | "autoWatch" | "targetFolder" | "recursive" | "action" | "actions"
  >,
  existingRules: readonly TidyRule[],
  editingRuleId?: string,
): string[] | null {
  if (!candidate.enabled || !candidate.autoWatch) return null;

  const toNode = (
    id: string,
    displayName: string,
    rule: Pick<TidyRuleDraft, "targetFolder" | "recursive" | "action" | "actions">,
  ): CycleGraphNode => {
    const moveActs = getTidyRuleActions(rule).filter((a) => a.kind === "move");
    const lastMove = moveActs.length > 0 ? moveActs[moveActs.length - 1] : undefined;
    return {
      id,
      displayName,
      srcKey: extension.api.format.pathKey(rule.targetFolder),
      recursive: rule.recursive,
      moveDest: lastMove ? resolveStaticMoveDest(lastMove.destTemplate, rule.targetFolder) : null,
    };
  };

  const candId = editingRuleId ?? "__candidate__";
  const candNode = toNode(candId, candidate.name.trim() || "Rule", candidate);
  if (!candNode.moveDest && !candNode.srcKey) return null;

  const nodes: CycleGraphNode[] = [candNode];
  for (const r of existingRules) {
    if (!r.enabled || !r.autoWatch || r.id === editingRuleId) continue;
    nodes.push(toNode(r.id, tidyRuleDisplayName(r), r));
  }

  // DFS from `candNode` looking for a path of length >= 2 back to `candNode`.
  const visited = new Set<string>();
  const pathNames: string[] = [candNode.displayName];

  const dfs = (current: CycleGraphNode): string[] | null => {
    for (const next of nodes) {
      if (!canRuleOutputFeedRule(current, next)) continue;
      if (next.id === candNode.id) {
        return [...pathNames, candNode.displayName];
      }
      if (visited.has(next.id)) continue;
      visited.add(next.id);
      pathNames.push(next.displayName);
      const found = dfs(next);
      if (found) return found;
      pathNames.pop();
    }
    return null;
  };

  return dfs(candNode);
}

/**
 * Checks whether enabling/saving an Auto-Watch `candidate` would create a cross-rule move cycle
 * (`A → B → ... → A`) with existing enabled Auto-Watch rules. Manual rules (`!autoWatch`) are
 * never blocked because they only run on explicit user action. Returns the ordered rule names
 * forming the cycle, or `null` when acyclic.
 */
export function detectTidyRuleCycle(
  candidate: Pick<
    TidyRuleDraft,
    "name" | "enabled" | "autoWatch" | "targetFolder" | "recursive" | "action" | "actions"
  >,
  editingRuleId?: string,
): string[] | null {
  return detectTidyRuleCycleAgainst(candidate, _tidyRules(), editingRuleId);
}

function validateAutoWatchLoopSafetyAgainst(
  candidate: Pick<
    TidyRuleDraft,
    "name" | "enabled" | "autoWatch" | "targetFolder" | "recursive" | "action" | "actions"
  >,
  existingRules: readonly TidyRule[],
  editingRuleId?: string,
): string | null {
  if (!candidate.enabled || !candidate.autoWatch) return null;
  const actions = getTidyRuleActions(candidate);
  if (actions.some((a) => a.kind === "trash" || a.kind === "extract")) {
    return t("tidyRules.manualOnly");
  }
  const srcKey = extension.api.format.pathKey(candidate.targetFolder);
  const visitedKeys = new Set<string>(srcKey ? [srcKey] : []);
  let curKey = srcKey;
  for (const act of actions) {
    if (act.kind !== "move") continue;
    const staticDest = resolveStaticMoveDest(act.destTemplate, candidate.targetFolder);
    if (!staticDest) {
      curKey = "";
      continue;
    }
    if (!staticDest.landsInSubdir) {
      if (curKey && staticDest.baseKey === curKey) {
        return t("tidyRules.errors.moveSameFolder");
      }
      if (visitedKeys.has(staticDest.baseKey)) {
        return t("tidyRules.errors.moveBounceBack");
      }
      visitedKeys.add(staticDest.baseKey);
      curKey = staticDest.baseKey;
    } else {
      curKey = "";
    }
  }
  const cycle = detectTidyRuleCycleAgainst(candidate, existingRules, editingRuleId);
  if (cycle) {
    return t("tidyRules.errors.crossRuleCycle", { cycle: cycle.join(" → ") });
  }
  return null;
}

function validateAutoWatchLoopSafety(
  candidate: Pick<
    TidyRuleDraft,
    "name" | "enabled" | "autoWatch" | "targetFolder" | "recursive" | "action" | "actions"
  >,
  editingRuleId?: string,
): string | null {
  return validateAutoWatchLoopSafetyAgainst(candidate, _tidyRules(), editingRuleId);
}

async function validateRuleRegex(
  draft: Pick<TidyRuleDraft, "conditions" | "selectConditions">,
): Promise<string | null> {
  const active = activeSmartConditions(draft.conditions, draft.selectConditions);
  for (const cond of active) {
    if (cond.field === "name" && cond.op === "regex") {
      const pattern = cond.value.trim();
      let err;
      try {
        err = (await callProvider(activeOrganizerPlugin, { op: "validate", pattern, sensitive: !!cond.caseSensitive })).error;
      } catch (e) {
        return String(e);
      }
      if (err) return t("smartCollections.errors.regexInvalid", { detail: err });
    }
  }
  return null;
}

async function validateImportedRegex(rules: TidyRule[]) {
  for (const rule of rules) {
    const error = await validateRuleRegex(rule);
    if (error) throw new Error(tidyRuleDisplayName(rule) + " — " + error);
  }
}

export async function validateTidyRuleDraft(
  draft: TidyRuleDraft,
  editingRuleId?: string,
): Promise<string | null> {
  if (!draft.name.trim()) return t("tidyRules.errors.nameRequired");
  if (!isAbsoluteWindowsPath(draft.targetFolder.trim())) return t("tidyRules.errors.folderRequired");
  const conditionError = smartConditionError(draft);
  if (conditionError) return conditionError;
  const regexError = await validateRuleRegex(draft);
  if (regexError) return regexError;
  const actions = getTidyRuleActions(draft);
  if (actions.length === 0) return t("tidyRules.errors.actionsRequired");
  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    if (act.kind === "move" || act.kind === "extract") {
      try {
        resolveTidyDestDir(act.destTemplate, {
          name: "example.zip", kind: "archive", modifiedMs: 0, isDir: false,
        } as FileEntry, draft.targetFolder);
      } catch {
        return t("tidyRules.errors.destRequired");
      }
    }
    if (act.kind === "rename" && !act.nameTemplate.trim()) {
      return t("tidyRules.errors.renameTemplateRequired");
    }
    if ((act.kind === "trash" || (act.kind === "extract" && act.trashArchiveAfter)) && i < actions.length - 1) {
      return t("tidyRules.errors.trashMustBeLast");
    }
  }
  return validateAutoWatchLoopSafety(draft, editingRuleId);
}

function generateTidyRuleId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const suffix = Math.random().toString(36).slice(2, 7);
  return slug ? `tidy-${slug}-${suffix}` : `tidy-${Date.now().toString(36)}-${suffix}`;
}

export function createTidyRule(draft: TidyRuleDraft): TidyRule {
  const conditionError = smartConditionError(draft);
  if (conditionError) throw new Error(conditionError);
  const actionList = getTidyRuleActions(draft).map((a) => ({ ...a }));
  const created: TidyRule = {
    id: generateTidyRuleId(draft.name),
    name: draft.name.trim(),
    enabled: draft.enabled,
    autoWatch: Boolean(draft.autoWatch),
    targetFolder: draft.targetFolder.trim(),
    recursive: draft.recursive,
    maxDepth: Math.max(1, Math.min(8, Math.round(draft.maxDepth || 1))),
    matchMode: draft.matchMode,
    selectConditions: draft.selectConditions ? true : undefined,
    conditions: (draft.selectConditions
      ? sortConditionsSelectedFirst(draft.conditions)
      : draft.conditions
    ).map((c) => ({ ...c })),
    action: actionList[0],
    actions: actionList.length > 1 ? actionList : undefined,
  };
  const next = [..._tidyRules(), created];
  batch(() => {
    _tidyRules.set(next);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(next);
  return created;
}

export function updateTidyRule(id: string, draft: TidyRuleDraft): TidyRule | undefined {
  const existing = getTidyRule(id);
  if (!existing) return undefined;
  const conditionError = smartConditionError(draft);
  if (conditionError) throw new Error(conditionError);
  const trimmedName = draft.name.trim();
  const keepPresetKey =
    existing.presetNameKey && trimmedName === tidyRuleDisplayName(existing)
      ? existing.presetNameKey
      : undefined;
  const actionList = getTidyRuleActions(draft).map((a) => ({ ...a }));
  const updated: TidyRule = {
    id: existing.id,
    name: trimmedName,
    presetNameKey: keepPresetKey,
    enabled: draft.enabled,
    autoWatch: Boolean(draft.autoWatch),
    targetFolder: draft.targetFolder.trim(),
    recursive: draft.recursive,
    maxDepth: Math.max(1, Math.min(8, Math.round(draft.maxDepth || 1))),
    matchMode: draft.matchMode,
    selectConditions: draft.selectConditions ? true : undefined,
    conditions: (draft.selectConditions
      ? sortConditionsSelectedFirst(draft.conditions)
      : draft.conditions
    ).map((c) => ({ ...c })),
    action: actionList[0],
    actions: actionList.length > 1 ? actionList : undefined,
    builtIn: existing.builtIn,
  };
  const next = _tidyRules().map((r) => (r.id === id ? updated : r));
  batch(() => {
    _tidyRules.set(next);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(next);
  return updated;
}

async function setRuleFlag(id: string, flag: "enabled" | "autoWatch", value: boolean): Promise<boolean> {
  const existing = getTidyRule(id);
  if (!existing) return false;
  if (value) {
    const err = smartConditionError(existing) ?? await validateRuleRegex(existing);
    if (getTidyRule(id) !== existing) return false;
    const problem = err ?? validateAutoWatchLoopSafety({ ...existing, [flag]: true }, id);
    if (problem) {
      extension.api.window.notify(problem, true);
      return false;
    }
  }
  const next = _tidyRules().map((r) => r.id === id ? { ...r, [flag]: value } : r);
  batch(() => {
    _tidyRules.set(next);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(next);
  return true;
}

export function toggleTidyRuleEnabled(id: string, enabled: boolean) {
  return setRuleFlag(id, "enabled", enabled);
}

export function toggleTidyRuleAutoWatch(id: string, autoWatch: boolean) {
  return setRuleFlag(id, "autoWatch", autoWatch);
}

export function deleteTidyRule(id: string): boolean {
  const cur = _tidyRules();
  const next = cur.filter((r) => r.id !== id);
  if (next.length === cur.length) return false;
  batch(() => {
    _tidyRules.set(next);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(next);
  return true;
}

export function reorderTidyRule(id: string, targetIndex: number): void {
  const cur = _tidyRules();
  const from = cur.findIndex((r) => r.id === id);
  if (from < 0 || cur.length <= 1) return;
  const clamped = Math.max(0, Math.min(cur.length - 1, targetIndex));
  if (from === clamped) return;
  const next = [...cur];
  const [moved] = next.splice(from, 1);
  next.splice(clamped, 0, moved);
  batch(() => {
    _tidyRules.set(next);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(next);
}

export function resetDefaultTidyRules(): void {
  const defaults = buildDefaultTidyRules();
  batch(() => {
    _tidyRules.set(defaults);
    _tidyRulesVersion.update((v) => v + 1);
  });
  persistTidyRules(defaults);
}

/** Replaces the tidy rules list (for deterministic tests). */
export function setTidyRulesForTest(list: TidyRule[]): void {
  batch(() => {
    _tidyRules.set(list);
    _tidyRulesVersion.update((v) => v + 1);
  });
}

export function openCreateTidyRuleDialog(initialFolder?: string) {
  _ruleDialog.set({ mode: "create", initialFolder });
}

export function openEditTidyRuleDialog(ruleId: string) {
  if (!getTidyRule(ruleId)) return;
  _ruleDialog.set({ mode: "edit", ruleId });
}

export function closeTidyRuleDialog() {
  _ruleDialog.set(null);
}

export function createTidyDryRunSelection() {
  // A failed commit updates the dialog state but keeps the same preview.
  const plan = computed(() => tidyDryRunDialog()?.plan);
  return linkedSignal(() => new Set(
    (plan()?.items ?? []).filter((item) => !item.willSkip).map((item) => item.id),
  ));
}

export function closeTidyDryRunDialog(force = false) {
  if (!force && _dryRunDialog()?.executing) return;
  _dryRunDialog.set(null);
}

export async function planFolderTidy(folderPath: string, current = () => true): Promise<TidyPlan> {
  const rules = tidyRulesForFolder(folderPath);
  return buildTidyPlan(folderPath, rules, tidyRulesVersion, undefined, current);
}

export async function planAutoWatchFolderTidy(folderPath: string, snapshot?: FileEntry[]): Promise<TidyPlan> {
  const rules = autoWatchTidyRulesForFolder(folderPath);
  return buildTidyPlan(folderPath, rules, tidyRulesVersion, snapshot);
}

export async function planSingleRuleTidy(ruleId: string, current = () => true): Promise<TidyPlan | null> {
  const rule = getTidyRule(ruleId);
  if (!rule) return null;
  return buildTidyPlan(rule.targetFolder, [rule], tidyRulesVersion, undefined, current);
}

async function ensureDirTracked(dirPath: string, createdDirs?: CreatedDir[]): Promise<void> {
  const missingChain: string[] = [];
  let cur: string | null = dirPath;
  while (cur) {
    const found = await extension.api.fs.statEntries([cur]);
    if (found.length > 0 && found[0].isDir) break;
    missingChain.push(cur);
    cur = extension.api.fs.parentDirectory(cur);
  }
  for (let i = missingChain.length - 1; i >= 0; i--) {
    const target = missingChain[i];
    const parent = extension.api.fs.parentDirectory(target);
    if (!parent) continue;
    const identity = await extension.api.fs.createDirectory(target);
    if (identity) createdDirs?.push({ path: target, identity });
  }
}

export async function executeTidyPlan(
  plan: TidyPlan,
  selectedIds?: ReadonlySet<string>,
  options?: TidyExecutionOptions,
): Promise<TidyExecutionResult> {
  const trigger = options?.trigger ?? "manual";
  const checkWritable = Boolean(options?.checkWritable);
  const version = tidyRulesVersion();
  if (plan.rulesVersion !== undefined && version !== plan.rulesVersion) {
    throw new Error(t("tidyRules.stale"));
  }
  const active = () => tidyEnabled() && version === tidyRulesVersion() &&
    (trigger !== "auto" || (tidyAutoWatchEnabled() && (options?.isCurrent?.() ?? true)));
  const write = trigger === "auto" ? [] : [plan.folderPath];
  const busyPaths: string[] = [];
  const busySources = new Set<string>();
  const targets = plan.items.filter((item) => {
    if (!active() || item.willSkip || item.entry.isDir) return false;
    if (trigger === "auto" && (!getTidyRule(item.ruleId)?.autoWatch ||
        item.actions.some((a) => a.kind === "extract" || a.kind === "trash"))) return false;
    if (plan.rulesVersion !== undefined) {
      const rule = getTidyRule(item.ruleId);
      if (!rule || extension.api.format.pathKey(rule.targetFolder) !== extension.api.format.pathKey(plan.folderPath) ||
          !inSmartScope(item.entry.path, rule.targetFolder, rule.recursive ? rule.maxDepth : 1)) {
        throw new Error(t("tidyRules.stale"));
      }
    }
    if (selectedIds && !selectedIds.has(item.id)) return false;
    // Check and reserve synchronously. A busy file must not block unrelated
    // arrivals in this root, and each intermediate destination stays protected.
    const paths = [item.entry.path];
    for (const { action, target } of item.steps) {
      if (!target) continue;
      const parent = action.kind === "move" && extension.api.fs.parentDirectory(target);
      if (parent) paths.push(parent);
      paths.push(target);
    }
    if (trigger === "auto" && (extension.api.fs.conflict({ write: paths }) ||
        item.requiresVacated?.some((path) => busySources.has(extension.api.format.pathKey(path))))) {
      busySources.add(extension.api.format.pathKey(item.entry.path));
      busyPaths.push(item.entry.path);
      return false;
    }
    write.push(...paths);
    return true;
  });

  if (targets.length === 0) {
    return {
      appliedCount: 0,
      movedCount: 0,
      renamedCount: 0,
      taggedCount: 0,
      extractedCount: 0,
      trashedCount: 0,
      skippedCount: plan.items.length,
      busyPaths,
      deferredLockedCount: 0,
      undoable: false,
      errors: [],
    };
  }

  const release = extension.api.fs.reserve({
    write,
    trash: targets.some((i) => i.willTrash) ? "add" : undefined,
  });
  if (typeof release === "string") throw new Error(release);
  const snapshots: TidySnapshot[] = [];
  const deferredPaths: string[] = [];
  const operation = extension.api.tasks.begin();
  const movedPairs: TransferPair[] = [];
  const affectedPaths = new Set<string>();
  const pendingTags: TidyTagUndoOp[] = [];
  let tagOps: TidyTagUndoOp[] = [];
  const createdDirs: CreatedDir[] = [];
  const errors: string[] = [];
  const trashQueue = new Map<string, string>();
  const expectedTags = new Map<string, string>();
  const vacated = new Set<string>();
  let movedCount = 0;
  let renamedCount = 0;
  let taggedCount = 0;
  let extractedCount = 0;
  let trashedCount = 0;
  let skippedCount = plan.items.length - targets.length;
  let deferredLockedCount = 0;

  try {
    if (!(await operation.ready) || operation.disposed) throw new Error(t("tidyRules.stale"));
    for (const item of targets) {
      if (!active()) break;
      const origPath = item.entry.path;
      let curPath = origPath;
      let stamp = item.stamp;
      try {
        // Never start a rename/extract chain if its prerequisite was deselected,
        // deferred or failed. Only a completed move can release a path.
        if (item.requiresVacated && (item.requiresVacated.some((p) => !vacated.has(extension.api.format.pathKey(p))) ||
            (await extension.api.fs.statEntries(item.requiresVacated)).length)) {
          skippedCount++;
          if (trigger === "auto") deferredPaths.push(origPath);
          else errors.push(t("tidyRules.dependencySkipped", { name: item.entry.name }));
          continue;
        }
        const checkTags = () => {
          if (!tidyTagsMatch(origPath, item.queryTags)) throw new Error(t("tidyRules.stale"));
        };
        const [live] = plan.rulesVersion === undefined
          ? await extension.api.fs.statEntries([origPath])
          : await extension.api.fs.statScopedFile(plan.folderPath, origPath);
        if (!live || live.isDir || live.modifiedMs !== item.entry.modifiedMs || live.size !== item.entry.size) {
          if (trigger === "auto" && live) deferredPaths.push(origPath);
          else errors.push(t("tidyRules.stale"));
          continue;
        }
        if (checkWritable && !(await callProvider(activeOrganizerPlugin, { op: "writable", path: origPath })).writable) {
          deferredLockedCount++;
          deferredPaths.push(origPath);
          continue;
        }
        await assertTidySource(origPath, stamp);
        let stepApplied = false;
        let skippedByConflict = false;
        const pendingTagsForItem: TagColor[] = [];
        let queuedForTrash = false;

        for (const { action: step, from, target } of item.steps) {
          if (!active()) break;
          checkTags();
          if (from !== curPath) throw new Error(t("tidyRules.stale"));
          if (step.kind === "move" || step.kind === "rename") {
            const parent = target && extension.api.fs.parentDirectory(target);
            if (!target || !parent) throw new Error(t("tidyRules.stale"));
            if (step.kind === "move") {
              await ensureDirTracked(parent, createdDirs);
              if (step.conflictPolicy === "skip" && (await extension.api.fs.statEntries([target])).length) {
                if (stepApplied) errors.push(t("tidyRules.stale"));
                skippedByConflict = true;
                break;
              }
            }
            if (!active()) break;
            checkTags();
            stamp = await moveTidyFile(curPath, target, stamp);
            affectedPaths.add(curPath);
            affectedPaths.add(target);
            curPath = target;
            if (step.kind === "move") movedCount++;
            else renamedCount++;
            stepApplied = true;
          } else if (step.kind === "tag") {
            if (!pendingTagsForItem.includes(step.color)) {
              pendingTagsForItem.push(step.color);
            }
          } else if (step.kind === "extract") {
            const destDir = target;
            const parentDir = destDir && extension.api.fs.parentDirectory(destDir);
            if (!destDir || !parentDir) throw new Error(t("tidyRules.stale"));
            await ensureDirTracked(parentDir, createdDirs);
            if (!active()) break;
            await assertTidySource(curPath, stamp);
            if (!active()) break;
            checkTags();
            // Extraction can leave partial output even when it reports an error.
            affectedPaths.add(destDir);
            await extension.api.fs.extractArchiveFresh(curPath, destDir);
            extractedCount += 1;
            stepApplied = true;
            if (step.trashArchiveAfter) {
              trashQueue.set(curPath, stamp);
              queuedForTrash = true;
              break;
            }
          } else if (step.kind === "trash") {
            trashQueue.set(curPath, stamp);
            queuedForTrash = true;
            stepApplied = true;
            break;
          }
        }

        if (item.queryTags !== undefined && (queuedForTrash || pendingTagsForItem.length)) {
          expectedTags.set(curPath, item.queryTags);
        }
        if (active() && !queuedForTrash && !skippedByConflict && pendingTagsForItem.length) {
          for (const color of pendingTagsForItem) {
            pendingTags.push({ path: curPath, color, added: true, stamp });
          }
          stepApplied = true;
        }
        if (!stepApplied && !queuedForTrash) skippedCount++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${item.entry.name}: ${msg}`);
      } finally {
        // Keep earlier successful steps undoable even when a later step fails.
        if (extension.api.format.pathKey(curPath) !== extension.api.format.pathKey(origPath)) {
          vacated.add(extension.api.format.pathKey(origPath));
          rememberTidyOutput(origPath, curPath, stamp);
          const pair = { from: origPath, to: curPath };
          movedPairs.push(pair);
          snapshots.push({ stamp });
        }
      }
    }

    if (movedPairs.length) extension.api.tags.move(movedPairs);
    // Never undo an existing tag we did not add ourselves.
    if (pendingTags.length) {
      const expected = new Map(pendingTags.map((op) => [op.path, op.stamp!]));
      const confirmed = new Set(await confirmedTidyPaths(expected, expectedTags));
      if (confirmed.size !== expected.size) errors.push(t("tidyRules.stale"));
      tagOps = pendingTags.filter((op) => confirmed.has(op.path) && !extension.api.tags.has(op.path, op.color));
    }
    applyTidyTags(tagOps, false);
    taggedCount = tagOps.length;

    if (trashQueue.size && active()) {
      try {
        // A long extraction or another item in this batch can outlive the previewed source.
        const confirmed = await confirmedTidyPaths(trashQueue, expectedTags);
        if (confirmed.length !== trashQueue.size) errors.push(t("tidyRules.stale"));
        if (confirmed.length && active()) {
          // The shell can fail after recycling a prefix. Reconcile even on error,
          // or one missing destination will prevent undo of every surviving move.
          let partial = false;
          try {
            trashedCount = await extension.api.fs.trash(confirmed);
          } catch (err) {
            errors.push(String(err));
            partial = true;
          }
          const removed = new Set(await extension.api.fs.confirmedMissingPaths(confirmed));
          for (const path of removed) affectedPaths.add(path);
          if (partial) trashedCount = removed.size;
          extension.api.tags.clear([...removed]);
          for (let i = movedPairs.length - 1; i >= 0; i--) {
            if (removed.has(movedPairs[i].to)) {
              movedPairs.splice(i, 1);
              snapshots.splice(i, 1);
            }
          }
        }
      } catch (err) {
        errors.push(String(err));
      }
    }
  } finally {
    release();
    operation.finish(errors.length > 0 ? "failed" : "completed");
    // The undo list excludes recycled files and extracted directories.
    try {
      extension.api.fs.invalidateSizes([...affectedPaths]);
    } catch {
      // Extension may have been disabled while organizing was in flight.
    }
  }

  const appliedCount = movedCount + renamedCount + taggedCount + extractedCount + trashedCount;
  const undoable = movedPairs.length > 0 || tagOps.length > 0;
  let auditLogId: string | undefined;

  if (appliedCount > 0) {
    const entry: TidyRunLogEntry = {
      id: `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: Date.now(),
      trigger,
      folderPath: plan.folderPath,
      appliedCount,
      ruleNames: [...new Set(targets.map((item) => item.ruleName))],
      pairs: movedPairs,
      snapshots,
      tagOps: tagOps.length > 0 ? tagOps : undefined,
      createdDirs: createdDirs.length ? createdDirs : undefined,
      rolledBack: false,
    };
    auditLogId = entry.id;
    const nextLog = [entry, ..._auditLog()].slice(0, MAX_AUDIT_LOG_ENTRIES);
    _auditLog.set(nextLog);
    persistAuditLog(nextLog);
  }
  try {
    if (appliedCount && !undoable) extension.api.history.push(null);
    if (undoable && auditLogId) {
      const record = _auditLog().find((entry) => entry.id === auditLogId)!;
      const folderLabel = folderTitleFromPath(plan.folderPath);
      const undoCount = movedPairs.length + tagOps.length;
      extension.api.history.push({
        pairs: movedPairs,
        historyId: auditLogId,
        replay: (undo) => replayTidy(record, undo),
        label: t("tidyRules.histBatch", { count: undoCount, folder: folderLabel }),
      });
    }
    if (trashedCount > 0) {
      extension.api.workspace.refreshTrash();
      extension.api.workspace.refreshDrives();
    }
    if (appliedCount > 0) {
      extension.api.workspace.refreshAll();
    }

    const undoAction =
      undoable && auditLogId
        ? {
            label: t("common.undo"),
            onPress: () => {
              void rollbackTidyAuditEntry(auditLogId!);
            },
          }
        : undefined;

    if (errors.length > 0 && appliedCount === 0) {
      extension.api.window.notify(t("tidyRules.execFailed", { error: errors[0] }), true);
    } else if (errors.length > 0) {
      extension.api.window.notify(
        t("tidyRules.execPartial", { count: appliedCount, failed: errors.length }),
        false,
        { tone: "warning", action: undoAction, durationMs: 6500 },
      );
    } else if (appliedCount > 0 && (trigger !== "auto" || tidyAutoWatchNotify())) {
      const folderLabel = folderTitleFromPath(plan.folderPath);
      const msg =
        trigger === "auto"
          ? t("tidyRules.autoExecSuccess", { count: appliedCount, folder: folderLabel })
          : undoable
            ? t("tidyRules.execSuccessUndoable", { count: appliedCount })
            : t("tidyRules.execSuccess", { count: appliedCount });
      extension.api.window.notify(msg, false, {
        tone: "success",
        action: undoAction,
        durationMs: trigger === "auto" ? 7000 : 5000,
      });
    }
  } catch {
    // Ignore post-completion host notifications if the extension was disabled mid-run.
  }

  return {
    appliedCount,
    movedCount,
    renamedCount,
    taggedCount,
    extractedCount,
    trashedCount,
    skippedCount,
    deferredLockedCount,
    deferredPaths,
    busyPaths,
    undoable,
    auditLogId,
    errors,
  };
}

async function replayTidy(record: TidyRunLogEntry, undo: boolean): Promise<boolean> {
  const entry = _auditLog().find((item) => item.id === record.id) ?? record;
  const save = (complete: boolean) => {
    if (complete) {
      entry.rolledBack = undo;
      entry.progress = undefined;
    } else if (entry.progress?.undo === false && entry.progress.completed > 0) {
      entry.rolledBack = false;
    }
    Object.assign(record, entry);
    const log = _auditLog().map((e) => e.id === entry.id ? { ...entry } : e);
    _auditLog.set(log);
    persistAuditLog(log);
  };
  const undoingRedo = undo && entry.progress?.undo === false;
  const affected = undoingRedo ? entry.pairs.slice(0, entry.progress!.completed) : entry.pairs;
  const tags = undoingRedo ? [] : entry.tagOps ?? [];
  const paths = affected.flatMap((p) => [p.from, p.to]);
  // Older audit entries only stored strings and cannot establish ownership.
  const owned = (entry.createdDirs ?? []).filter((dir) => dir?.path && dir.identity);
  const release = extension.api.fs.reserve({
    write: [...paths, ...tags.map((op) => op.path), ...owned.map((dir) => dir.path)],
  });
  if (typeof release === "string") {
    extension.api.window.notify(release, true);
    return false;
  }
  const operation = extension.api.tasks.begin();
  let failed = false;
  try {
    if (!(await operation.ready) || operation.disposed) return false;
    const pairs = entry.pairs.map((p, i) => ({
      from: undo ? p.to : p.from,
      to: undo ? p.from : p.to,
      snapshot: entry.snapshots?.[i],
    }));
    if (undo) pairs.reverse();
    // A redo may reuse directories created by the user after undo. Retain only
    // those we actually created in this redo, including its completed prefix.
    const created = !undo && entry.progress ? owned : [];
    await replayTidyFiles(entry, pairs, undo, async (from, to, stamp) => {
      const parent = extension.api.fs.parentDirectory(to);
      if (parent) await ensureDirTracked(parent, undo ? undefined : created);
      const next = await moveTidyFile(from, to, stamp);
      if (!undo) entry.createdDirs = created;
      rememberTidyOutput(from, to, next);
      return next;
    });
    if (undo) {
      for (const dir of owned.sort((a, b) => b.path.length - a.path.length)) {
        await extension.api.fs.removeCreatedDirectory(dir.path, dir.identity).catch(() => false);
      }
      entry.createdDirs = undefined;
    }
    save(true);
    extension.api.window.notify(t(undo ? "tidyRules.rollbackSuccess" : "tidyRules.execSuccessUndoable", {
      count: affected.length + tags.length,
      folder: folderTitleFromPath(entry.folderPath),
    }));
    return true;
  } catch (e) {
    failed = true;
    if (entry.progress) save(false);
    extension.api.window.notify(t("tidyRules.rollbackPartial", { error: String(e) }), true);
    return false;
  } finally {
    release();
    operation.finish(failed ? "failed" : "completed");
    try {
      extension.api.fs.invalidateSizes(paths);
      extension.api.workspace.refreshAll();
    } catch {
      // Extension may have been disabled while replay was in flight.
    }
  }
}

export async function rollbackTidyAuditEntry(logId: string): Promise<boolean> {
  const entry = _auditLog().find((e) => e.id === logId);
  if (!entry || entry.rolledBack || (!entry.pairs.length && !entry.tagOps?.length)) return false;
  if (!(await replayTidy(entry, true))) return false;
  extension.api.history.discard(logId);
  return true;
}

export function clearTidyAuditLog(): void {
  _auditLog.set([]);
  persistAuditLog([]);
}

export function exportSmartRulesJson(options?: {
  collectionIds?: readonly string[];
  tidyRuleIds?: readonly string[];
}): string {
  const cols =
    options?.collectionIds !== undefined
      ? smartCollections().filter((c) => options.collectionIds!.includes(c.id))
      : smartCollections();
  const rules =
    options?.tidyRuleIds !== undefined
      ? _tidyRules().filter((r) => options.tidyRuleIds!.includes(r.id))
      : _tidyRules();
  const bundle: SmartRulesBundle = {
    version: 1,
    exportedAt: new Date().toISOString(),
    collections: cols,
    tidyRules: rules,
  };
  return JSON.stringify(bundle, null, 2);
}

function extractImportArrays(parsed: unknown): {
  collections: SmartCollection[];
  tidyRules: TidyRule[];
} {
  if (!parsed || typeof parsed !== "object") {
    return { collections: [], tidyRules: [] };
  }
  const obj = parsed as Record<string, unknown>;
  const collections: SmartCollection[] = [];
  const tidyRules: TidyRule[] = [];

  if (Array.isArray(obj.collections)) {
    for (const item of obj.collections) {
      const clean = sanitizeSmartCollection(item);
      if (clean) collections.push(clean);
    }
  }
  if (Array.isArray(obj.tidyRules)) {
    for (const item of obj.tidyRules) {
      const clean = sanitizeTidyRule(item, true);
      if (!clean) throw new Error(t("tidyRules.transfer.invalidJson"));
      tidyRules.push(clean);
    }
  }

  // Also accept a single standalone SmartCollection or TidyRule object for convenience.
  if (collections.length === 0 && tidyRules.length === 0) {
    const asRule = sanitizeTidyRule(obj, true);
    if (asRule) {
      tidyRules.push(asRule);
    } else {
      const asCol = sanitizeSmartCollection(obj);
      if (asCol) collections.push(asCol);
    }
  }
  return { collections, tidyRules };
}

export async function previewSmartRulesJson(raw: string): Promise<SmartRulesImportPreview> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      collectionsCount: 0,
      tidyRulesCount: 0,
      collections: [],
      tidyRules: [],
      error: null,
    };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") {
      return {
        valid: false,
        collectionsCount: 0,
        tidyRulesCount: 0,
        collections: [],
        tidyRules: [],
        error: t("tidyRules.transfer.invalidJson"),
      };
    }
    const { collections, tidyRules } = extractImportArrays(parsed);
    await validateImportedRegex(tidyRules);
    if (collections.length === 0 && tidyRules.length === 0) {
      return {
        valid: false,
        collectionsCount: 0,
        tidyRulesCount: 0,
        collections: [],
        tidyRules: [],
        error: t("tidyRules.transfer.emptyBundle"),
      };
    }
    return {
      valid: true,
      collectionsCount: collections.length,
      tidyRulesCount: tidyRules.length,
      collections,
      tidyRules,
      error: null,
    };
  } catch (err) {
    return {
      valid: false,
      collectionsCount: 0,
      tidyRulesCount: 0,
      collections: [],
      tidyRules: [],
      error: err instanceof Error && !(err instanceof SyntaxError) ? err.message : t("tidyRules.transfer.invalidJson"),
    };
  }
}

function sanitizeImportedAutoWatchRules(
  incoming: readonly TidyRule[],
  baseExisting: readonly TidyRule[],
): { finalRules: TidyRule[]; autoWatchDisabledNames: string[] } {
  const existingIds = new Set(baseExisting.map((r) => r.id));
  const accepted: TidyRule[] = [...baseExisting];
  const autoWatchDisabledNames: string[] = [];

  for (const rule of incoming) {
    const id = existingIds.has(rule.id) ? generateTidyRuleId(rule.name) : rule.id;
    existingIds.add(id);
    let candidate: TidyRule = { ...rule, id };
    if (candidate.autoWatch) {
      // Imported automation always requires a fresh local opt-in.
      candidate = { ...candidate, autoWatch: false };
      autoWatchDisabledNames.push(tidyRuleDisplayName(candidate));
    }
    accepted.push(candidate);
  }
  return { finalRules: accepted, autoWatchDisabledNames };
}

/**
 * Imported rules cannot start watching files until explicitly enabled locally.
 */
export function previewImportAutoWatchConflicts(
  incoming: readonly TidyRule[],
  mode: "merge" | "replace",
  scope: SmartRulesTransferScope = "all",
): string[] {
  if (incoming.length === 0) return [];
  const shouldReplaceRules = mode === "replace" && (scope === "tidy" || scope === "all");
  const baseExisting = shouldReplaceRules ? [] : _tidyRules();
  return sanitizeImportedAutoWatchRules(incoming, baseExisting)
    .autoWatchDisabledNames;
}

export async function importSmartRulesJson(
  raw: string,
  mode: "merge" | "replace",
  scope: SmartRulesTransferScope = "all",
  current = () => true,
): Promise<{
  collectionsImported: number;
  rulesImported: number;
  autoWatchDisabledCount: number;
  autoWatchDisabledNames: string[];
}> {
  const parsed = JSON.parse(raw.trim());
  if (!parsed || typeof parsed !== "object") {
    throw new Error(t("tidyRules.transfer.invalidJson"));
  }
  const { collections: cleanCols, tidyRules: cleanRules } = extractImportArrays(parsed);
  // Validate the entire batch before replacing either store, even without a UI preview.
  if (scope !== "smart") await validateImportedRegex(cleanRules);
  if (!current()) throw new Error(t("tidyRules.stale"));

  if (!(scope !== "tidy" && cleanCols.length) && !(scope !== "smart" && cleanRules.length)) {
    throw new Error(t("tidyRules.transfer.emptyBundle"));
  }
  const shouldReplaceCols = mode === "replace" && scope !== "tidy" && cleanCols.length > 0;
  const shouldReplaceRules = mode === "replace" && scope !== "smart" && cleanRules.length > 0;

  const collectionsImported =
    scope !== "tidy" && (cleanCols.length > 0 || shouldReplaceCols)
      ? importSmartCollectionsData(cleanCols, shouldReplaceCols ? "replace" : "merge")
      : 0;

  let rulesImported = 0;
  let autoWatchDisabledNames: string[] = [];
  if (shouldReplaceRules) {
    const { finalRules, autoWatchDisabledNames: disabled } = sanitizeImportedAutoWatchRules(
      cleanRules,
      [],
    );
    autoWatchDisabledNames = disabled;
    batch(() => {
      _tidyRules.set(finalRules);
      _tidyRulesVersion.update((v) => v + 1);
    });
    persistTidyRules(finalRules);
    rulesImported = finalRules.length;
  } else if (scope !== "smart" && cleanRules.length > 0) {
    const { finalRules, autoWatchDisabledNames: disabled } = sanitizeImportedAutoWatchRules(
      cleanRules,
      _tidyRules(),
    );
    autoWatchDisabledNames = disabled;
    batch(() => {
      _tidyRules.set(finalRules);
      _tidyRulesVersion.update((v) => v + 1);
    });
    persistTidyRules(finalRules);
    rulesImported = cleanRules.length;
  }
  return {
    collectionsImported,
    rulesImported,
    autoWatchDisabledCount: autoWatchDisabledNames.length,
    autoWatchDisabledNames,
  };
}

export async function openTidyDryRunForFolder(folderPath: string, precomputed?: TidyPlan) {
  if (precomputed) {
    _dryRunDialog.set({
      folderPath,
      plan: precomputed,
      loading: false,
      executing: false,
      error: null,
    });
    return;
  }
  _dryRunDialog.set({
    folderPath,
    plan: null,
    loading: true,
    executing: false,
    error: null,
  });
  const request = _dryRunDialog();
  const current = () => _dryRunDialog() === request;
  try {
    const plan = await planFolderTidy(folderPath, current);
    if (!current()) return;
    _dryRunDialog.set({
      folderPath,
      plan,
      loading: false,
      executing: false,
      error: null,
    });
  } catch (err) {
    if (!current()) return;
    const msg = err instanceof Error ? err.message : String(err);
    _dryRunDialog.set({
      folderPath,
      plan: null,
      loading: false,
      executing: false,
      error: msg,
    });
  }
}

export async function openTidyDryRunForRule(ruleId: string) {
  const rule = getTidyRule(ruleId);
  if (!rule) return;
  _dryRunDialog.set({
    folderPath: rule.targetFolder,
    ruleId,
    plan: null,
    loading: true,
    executing: false,
    error: null,
  });
  const request = _dryRunDialog();
  const current = () => _dryRunDialog() === request;
  try {
    const plan = await planSingleRuleTidy(ruleId, current);
    if (!current()) return;
    _dryRunDialog.set({
      folderPath: rule.targetFolder,
      ruleId,
      plan,
      loading: false,
      executing: false,
      error: null,
    });
  } catch (err) {
    if (!current()) return;
    const msg = err instanceof Error ? err.message : String(err);
    _dryRunDialog.set({
      folderPath: rule.targetFolder,
      ruleId,
      plan: null,
      loading: false,
      executing: false,
      error: msg,
    });
  }
}

export async function commitTidyDryRunDialog(selectedIds: ReadonlySet<string>): Promise<void> {
  const cur = _dryRunDialog();
  if (!cur || !cur.plan || cur.executing) return;
  _dryRunDialog.set({ ...cur, executing: true, error: null });
  try {
    await executeTidyPlan(cur.plan, selectedIds);
    _dryRunDialog.set(null);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    _dryRunDialog.set({ ...cur, executing: false, error: msg });
  }
}

/** Retain the v1 context action and its grouping preference. Only the host moves files. */
export async function organizeSelectedFiles(entries: FileEntry[], folderPath: string, mode: string) {
  const files = entries.filter((e) => !e.isDir && !isTempDownloadEntry(e));
  if (!folderPath || !files.length || !isAbsoluteWindowsPath(folderPath)) return;
  const { groups, error } = await callProvider(activeOrganizerPlugin, {
    op: "group", mode, extensions: files.map((e) => e.extension),
  });
  if (error || !groups || groups.length !== files.length) throw new Error(error || "Invalid group list");
  const drafts = files.map((entry, index) => {
    const destTemplate = groups[index];
    if (!destTemplate || /[\\/:*?"<>|{}]/.test(destTemplate) ||
        sanitizeSegment(destTemplate) !== destTemplate) throw new Error("Invalid group name");
    const action: TidyAction = { kind: "move", destTemplate, conflictPolicy: "keepBoth" };
    return draftItem(entry, folderPath, [action], "organize-selected", destTemplate);
  });
  const items = await finalizeTidyItems(drafts.filter((d) => d.steps.length));
  return executeTidyPlan({
    items, folderPath, matchedRuleNames: [...new Set(groups)], skippedTempCount: 0, elapsedMs: 0,
  });
}
