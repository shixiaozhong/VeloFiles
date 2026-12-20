import { FileSystem, type ConflictPolicy, type FileEntry } from "explorer-fs";
import { archiveStemName } from "../archivePath";
import { folderTitleFromPath } from "../format";
import { t } from "../i18n";
import { inSmartScope } from "./smartScope";
import { normalizePathKey } from "./tabsHelpers";
import { hasTag, type TagColor } from "./tags";
import { byRule, scanOrganizer } from "./tidyQuery";
import type { TidyAction, TidyPlan, TidyPlanItem, TidyRule } from "./tidyRules";
import {
  getTidyRuleActions, isTempDownloadEntry, joinPath, resolveTidyDestDir,
  resolveTidyRenameTarget, tidyRuleDisplayName,
} from "./tidyTemplates";

export async function buildTidyPlan(folderPath: string, rules: TidyRule[], version: () => number, snapshot?: FileEntry[], current = () => true): Promise<TidyPlan> {
  const started = Date.now();
  const rulesVersion = version();
  if (rules.length === 0) {
    return {
      folderPath,
      items: [],
      matchedRuleNames: [],
      skippedTempCount: 0,
      elapsedMs: 0,
    };
  }

  const claimedPaths = new Set<string>();
  const rawItems: Omit<TidyPlanItem, "conflict" | "willSkip">[] = [];
  const matchedRuleNames: string[] = [];
  let skippedTempCount = 0;

  const entries = snapshot ?? await scanOrganizer(folderPath, rules, false, () => current() && version() === rulesVersion);
  const groups = byRule(entries, rules.length, folderPath);
  for (let index = 0; index < rules.length; index++) {
    const rule = rules[index];
    const ruleDisplay = tidyRuleDisplayName(rule);
    let ruleMatchedAny = false;

    for (const entry of groups[index]) {
      if (entry.isDir) continue;
      if (!inSmartScope(entry.path, rule.targetFolder, rule.recursive ? rule.maxDepth : 1) ||
          entry.name !== folderTitleFromPath(entry.path)) throw new Error(t("tidyRules.stale"));
      const entryKey = normalizePathKey(entry.path);
      if (claimedPaths.has(entryKey)) continue;
      if (isTempDownloadEntry(entry)) {
        skippedTempCount += 1;
        continue;
      }

      const ruleActions = getTidyRuleActions(rule);
      const effectiveActions: TidyAction[] = [];
      let curParent = FileSystem.parentDir(entry.path) ?? rule.targetFolder;
      let curName = entry.name;
      let curPath = entry.path;
      let curEntry: FileEntry = entry;
      let pathChanged = false;
      let renamedName: string | undefined;
      let movedDestDir: string | undefined;
      let moveConflictPolicy: ConflictPolicy | undefined;
      let extractDestDir: string | undefined;
      const extractTargets: string[] = [];
      let willTrash = false;
      const plannedTags: TagColor[] = [];

      for (const act of ruleActions) {
        if (act.kind === "move") {
          const destDir = resolveTidyDestDir(act.destTemplate, curEntry, rule.targetFolder);
          const nextPath = joinPath(destDir, curName);
          if (
            normalizePathKey(nextPath) === normalizePathKey(curPath) ||
            normalizePathKey(destDir) === normalizePathKey(curParent)
          ) {
            continue;
          }
          if (
            curEntry.isDir &&
            (normalizePathKey(destDir) === normalizePathKey(curPath) ||
              normalizePathKey(destDir).startsWith(`${normalizePathKey(curPath)}\\`))
          ) {
            continue;
          }
          curParent = destDir;
          curPath = nextPath;
          curEntry = { ...curEntry, path: curPath };
          pathChanged = true;
          movedDestDir = destDir;
          moveConflictPolicy = act.conflictPolicy;
          effectiveActions.push(act);
        } else if (act.kind === "rename") {
          const newName = resolveTidyRenameTarget(act.nameTemplate, curEntry);
          if (!newName || newName === curName) continue;
          curName = newName;
          curPath = joinPath(curParent, curName);
          curEntry = { ...curEntry, name: curName, path: curPath };
          pathChanged = true;
          renamedName = curName;
          effectiveActions.push(act);
        } else if (act.kind === "tag") {
          if (hasTag(entry.path, act.color) || plannedTags.includes(act.color)) continue;
          plannedTags.push(act.color);
          effectiveActions.push(act);
        } else if (act.kind === "extract") {
          if (curEntry.isDir || !FileSystem.isSupportedArchive(entry.path)) continue;
          const tpl = act.destTemplate.trim() || archiveStemName(curName);
          const destDir = resolveTidyDestDir(tpl, curEntry, curParent);
          extractDestDir = destDir;
          extractTargets.push(destDir);
          effectiveActions.push(act);
          if (act.trashArchiveAfter) {
            willTrash = true;
            break;
          }
        } else if (act.kind === "trash") {
          willTrash = true;
          effectiveActions.push(act);
          break;
        }
      }

      if (effectiveActions.length === 0) continue;

      claimedPaths.add(entryKey);
      ruleMatchedAny = true;
      rawItems.push({
        id: `${rule.id}::${entryKey}`,
        ruleId: rule.id,
        ruleName: ruleDisplay,
        entry,
        action: effectiveActions[0],
        actions: effectiveActions,
        destDir: movedDestDir ?? (renamedName ? curParent : extractDestDir),
        destPath: pathChanged ? curPath : extractDestDir,
        newName: renamedName,
        tagColors: plannedTags.length > 0 ? plannedTags : undefined,
        extractDestDir,
        extractTargets,
        willTrash: willTrash || undefined,
        moveConflictPolicy,
      });
    }

    if (ruleMatchedAny) {
      matchedRuleNames.push(ruleDisplay);
    }
  }

  // Batch check existing destination paths for accurate conflict badges.
  const checkPaths = rawItems
    .flatMap((item) => [item.destPath, ...(item.extractTargets ?? [])])
    .filter((p): p is string => typeof p === "string" && p.length > 0);
  const existingKeys = new Set<string>();
  if (checkPaths.length > 0) {
    const existing = await FileSystem.statEntries(checkPaths);
    for (const e of existing) {
      existingKeys.add(normalizePathKey(e.path));
    }
  }

  // Also detect intra-batch target collisions (two planned items targeting the same destPath)
  const plannedDestCounts = new Map<string, number>();
  const extractCounts = new Map<string, number>();
  for (const item of rawItems) {
    for (const dest of item.extractTargets ?? []) {
      const key = normalizePathKey(dest);
      extractCounts.set(key, (extractCounts.get(key) ?? 0) + 1);
    }
    if (!item.destPath || (item.extractDestDir && item.destPath === item.extractDestDir)) continue;
    const k = normalizePathKey(item.destPath);
    plannedDestCounts.set(k, (plannedDestCounts.get(k) ?? 0) + 1);
  }

  const items: TidyPlanItem[] = rawItems.map((item) => {
    const key = item.destPath ? normalizePathKey(item.destPath) : "";
    const isExtractOnly = Boolean(item.extractDestDir && item.destPath === item.extractDestDir);
    const diskConflict = key.length > 0 && existingKeys.has(key);
    const batchConflict =
      key.length > 0 && !isExtractOnly && (plannedDestCounts.get(key) ?? 0) > 1;
    const extractConflict = (item.extractTargets ?? []).some((path) => {
      const dest = normalizePathKey(path);
      return existingKeys.has(dest) || (extractCounts.get(dest) ?? 0) > 1 || plannedDestCounts.has(dest);
    });
    const conflict = diskConflict || batchConflict || extractConflict;
    const willSkip = extractConflict || conflict && (item.moveConflictPolicy === "skip" ||
      (!item.moveConflictPolicy && !!item.newName));
    return {
      ...item,
      conflict,
      willSkip,
    };
  });

  return {
    folderPath,
    rulesVersion,
    items,
    matchedRuleNames,
    skippedTempCount,
    elapsedMs: Date.now() - started,
  };
}
