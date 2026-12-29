import { extension } from "./plugin";
import { dedupeRoots } from "../../../shared/rules/conditions";
import {
  type SmartCollection,
  type SmartCollectionDraft,
  type SmartQueryMeta,
  type SmartCollectionDialogState,
  nextConditionId,
  buildDefaultSmartCollections as buildPresets,
  smartConditionError,
  sanitizeSmartCollection,
  smartCollectionDisplayName,
  activeSmartConditions,
  sortConditionsSelectedFirst,
  toRustCondition,
} from "../../../shared/rules/conditions";
import { inSmartScope } from "../../../shared/rules/smartScope";
import type { DirListing } from "../../../sdk/types";
import { t } from "./i18n";
import { callProvider, queryCollection } from "../../../shared/rules/smartQueryService";
import { activeSmartCollectionsPlugin } from "./provider";
// Dynamic multi-directory Smart Collections (`smart://`) store, presets, query runner, and editor state.
import { batch, signal } from "nsh";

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

const SMART_STORAGE_KEY = "collections";

const _collections = signal<SmartCollection[]>([]);
export const smartCollectionsDefaultRecursive = () =>
  extension.api.settings.saved("recursive") !== false;
export const setSmartCollectionsDefaultRecursive = (value: boolean) =>
  extension.api.settings.set("recursive", value);
export const smartCollectionsMaxDepth = () =>
  Math.max(1, Math.min(4, Number(extension.api.settings.saved("depth")) || 4));
export const setSmartCollectionsMaxDepth = (value: number) =>
  extension.api.settings.set("depth", value);

export function smartQuickFolders(): string[] {
  try {
    const saved = JSON.parse(String(extension.api.settings.saved("quickFolders") || "[]"));
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
export function addSmartQuickFolder(path: string) {
  const next = dedupeRoots([...smartQuickFolders(), path]);
  extension.api.settings.set("quickFolders", JSON.stringify(next));
}
export function removeSmartQuickFolder(path: string) {
  const next = smartQuickFolders().filter((p) => p !== path);
  extension.api.settings.set("quickFolders", JSON.stringify(next));
}
const _collectionsVersion = signal(0);
const _queryMetaMap = signal<Record<string, SmartQueryMeta>>({});
const _dialogState = signal<SmartCollectionDialogState>(null);
const _pendingDeleteId = signal<string | null>(null);

function persistCollections(list: SmartCollection[]) {
  void extension.api.storage.set(SMART_STORAGE_KEY, list as unknown as import("../../../sdk").Json).catch(() => {});
}

// Resolve known folders only once the user has enabled the plugin.
let hydration: Promise<void> | undefined;
export function resetSmartCollectionsHydration() {
  _queryMetaMap.set({});
  if (_collectionsVersion() === 0) hydration = undefined;
}
export function loadSmartCollections(): Promise<void> {
  return hydration ??= extension.api.storage.get(SMART_STORAGE_KEY)
    .then((raw) => {
      const parsed = raw ? raw : buildDefaultSmartCollections();
      if (!Array.isArray(parsed) || _collectionsVersion() !== 0) return;
      const clean = parsed
        .map(sanitizeSmartCollection)
        .filter((c): c is SmartCollection => c !== null);
      batch(() => {
        _collections.set(clean);
        _collectionsVersion.update((v) => v + 1);
      });
    })
    .catch(() => {
      if (_collectionsVersion() === 0) hydration = undefined;
    });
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
    ? extension.api.tags.records().filter((r) => col.roots.some((root) =>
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

export * from "../../../shared/rules/conditions";

export function buildDefaultSmartCollections() {
  return buildPresets(extension.api.fs);
}
