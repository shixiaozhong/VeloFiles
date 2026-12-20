import { FileSystem, type FileEntry } from "explorer-fs";
import { archiveStemName } from "../archivePath";
import { folderTitleFromPath } from "../format";
import { t } from "../i18n";
import { numberedCopyVariant } from "./pathConflicts";
import { inSmartScope } from "./smartScope";
import { normalizePathKey } from "./tabsHelpers";
import { hasTag, type TagColor } from "./tags";
import { byRule, scanOrganizer } from "./tidyQuery";
import type { TidyAction, TidyPlan, TidyPlanItem, TidyRule, TidyStep } from "./tidyRules";
import {
  getTidyRuleActions, isTempDownloadEntry, joinPath, resolveTidyDestDir,
  resolveTidyRenameTarget, tidyRuleDisplayName,
} from "./tidyTemplates";

export async function buildTidyPlan(folderPath: string, rules: TidyRule[], version: () => number, snapshot?: FileEntry[], current = () => true): Promise<TidyPlan> {
  const started = Date.now();
  const now = new Date(started);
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
  const rawItems: Draft[] = [];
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

      const draft = draftItem(entry, rule.targetFolder, getTidyRuleActions(rule), rule.id, ruleDisplay, now);
      if (!draft.steps.length) continue;
      claimedPaths.add(entryKey);
      ruleMatchedAny = true;
      rawItems.push(draft);
    }

    if (ruleMatchedAny) {
      matchedRuleNames.push(ruleDisplay);
    }
  }

  const items = await finalizeTidyItems(rawItems);
  return {
    folderPath,
    rulesVersion,
    items,
    matchedRuleNames,
    skippedTempCount,
    elapsedMs: Date.now() - started,
  };
}

type Draft = Pick<TidyPlanItem, "id" | "entry" | "ruleId" | "ruleName" | "steps" | "willTrash" | "tagColors" | "destPath" | "extractDestDir"> & {
  base: string;
  now: Date;
  actions: TidyAction[];
};

/** Expand templates in order, including the actual keep-both name of earlier moves. */
export function draftItem(
  entry: FileEntry, base: string, actions: TidyAction[], ruleId: string, ruleName: string,
  now = new Date(), copies = new Map<number, string>(),
): Draft {
  const steps: TidyStep[] = [];
  const tagColors: TagColor[] = [];
  let current = entry;
  let willTrash = false;
  let extractDestDir: string | undefined;
  for (const [index, action] of actions.entries()) {
    const from = current.path;
    const parent = FileSystem.parentDir(from) ?? base;
    let target: string | undefined;
    if (action.kind === "move" || action.kind === "rename") {
      target = action.kind === "move"
        ? copies.get(index) ?? joinPath(resolveTidyDestDir(action.destTemplate, current, base, now), current.name)
        : joinPath(parent, resolveTidyRenameTarget(action.nameTemplate, current, now));
      if (normalizePathKey(from) === normalizePathKey(target)) continue;
      current = { ...current, path: target, name: folderTitleFromPath(target) };
    } else if (action.kind === "extract") {
      if (!FileSystem.isSupportedArchive(from)) continue;
      const template = action.destTemplate.trim() || archiveStemName(current.name);
      target = extractDestDir = resolveTidyDestDir(template, current, parent, now);
      willTrash = action.trashArchiveAfter;
    } else if (action.kind === "tag") {
      if (hasTag(entry.path, action.color) || tagColors.includes(action.color)) continue;
      tagColors.push(action.color);
    } else {
      willTrash = true;
    }
    steps.push({ index, action, from, target });
    if (willTrash) break;
  }
  return {
    id: ruleId + "::" + normalizePathKey(entry.path), entry, ruleId, ruleName, base, now, actions, steps,
    tagColors, willTrash, extractDestDir,
    destPath: current.path !== entry.path ? current.path : extractDestDir,
  };
}

/** Read destinations in batches. Only collisions and the paths derived from
 * renamed copies need additional lookups. Never pick a new name during execution. */
export async function finalizeTidyItems(drafts: Draft[]): Promise<TidyPlanItem[]> {
  const key = normalizePathKey;
  const disk = new Map<string, boolean>();
  const occupied = new Set<string>();
  const released = new Set<string>();
  const cursors = new Map<string, number>();
  async function inspect(paths: string[]) {
    const missing = paths.filter((p) => !disk.has(key(p)));
    if (!missing.length) return;
    const found = await FileSystem.statEntries([...new Set(missing)]);
    for (const path of missing) disk.set(key(path), false);
    for (const entry of found) disk.set(key(entry.path), true);
  }
  const taken = (path: string) => occupied.has(key(path)) || (!released.has(key(path)) && disk.get(key(path)));
  async function freeCopy(path: string) {
    let n = cursors.get(key(path)) ?? 1;
    for (;;) {
      const candidates = Array.from({ length: 16 }, (_, i) => numberedCopyVariant(path, n + i));
      await inspect(candidates);
      for (const candidate of candidates) {
        n++;
        if (!taken(candidate)) {
          cursors.set(key(path), n);
          return candidate;
        }
      }
    }
  }

  await inspect(drafts.flatMap((d) => d.steps.flatMap((s) => s.target ? [s.target] : [])));
  const items: TidyPlanItem[] = [];
  for (let draft of drafts) {
    const copies = new Map<number, string>();
    let conflict = false, willSkip = false;
    for (let i = 0; i < draft.steps.length; i++) {
      const { action, target, index } = draft.steps[i];
      if (!target) continue;
      if (!disk.has(key(target))) await inspect([target]);
      if (!taken(target)) continue;
      conflict = true;
      if (action.kind !== "move" || action.conflictPolicy !== "keepBoth") {
        willSkip = true;
        break;
      }
      copies.set(index, await freeCopy(target));
      draft = draftItem(draft.entry, draft.base, draft.actions, draft.ruleId, draft.ruleName, draft.now, copies);
    }
    const { base, now, actions: original, ...plan } = draft;
    const actions = plan.steps.map((step) => step.action);
    items.push({ ...plan, actions, action: actions[0], conflict, willSkip, stamp: "" });
    if (!willSkip && plan.destPath && plan.destPath !== plan.extractDestDir) {
      released.add(key(plan.entry.path));
      occupied.add(key(plan.destPath));
    }
  }

  // Reject every participant in a shared extraction target, including collisions
  // with intermediate moves. This remains safe when the user deselects a row.
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const { target } of item.steps) {
      if (target) counts.set(key(target), (counts.get(key(target)) ?? 0) + 1);
    }
  }
  const stamps = items.length ? await FileSystem.fileStamps(items.map((item) => item.entry.path)) : [];
  items.forEach((item, i) => {
    item.stamp = stamps[i];
    if (item.steps.some(({ action, target }) =>
      action.kind === "extract" && target && (counts.get(key(target)) ?? 0) > 1)) {
      item.conflict = item.willSkip = true;
    }
  });
  return items;
}
