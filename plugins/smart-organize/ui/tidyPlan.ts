import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import type { FileEntry } from "../../../sdk/types";
import { t } from "./i18n";
import { inSmartScope } from "../../../shared/rules/smartScope";
import type { TagColor } from "../../../sdk/types";
import { byRule, scanOrganizer } from "./tidyQuery";
import type { TidyAction, TidyPlan, TidyPlanItem, TidyRule, TidyStep } from "./tidyRules";
import {
  getTidyRuleActions,
  InvalidTidyDestination,
  isTempDownloadEntry,
  joinPath,
  resolveTidyDestDir,
  resolveTidyRenameTarget,
  tidyRuleDisplayName,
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
  const invalidDestinations: string[] = [];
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
      const entryKey = extension.api.format.pathKey(entry.path);
      if (claimedPaths.has(entryKey)) continue;
      if (isTempDownloadEntry(entry)) {
        skippedTempCount += 1;
        continue;
      }

      let draft: Draft;
      try {
        draft = draftItem(entry, rule.targetFolder, getTidyRuleActions(rule), rule.id, ruleDisplay, now);
      } catch (error) {
        // An invalid expansion must neither discard other arrivals nor fall
        // through to a lower-priority rule. Manual previews still fail closed.
        if (!snapshot || !(error instanceof InvalidTidyDestination)) throw error;
        claimedPaths.add(entryKey);
        invalidDestinations.push(entry.path);
        continue;
      }
      draft.queryTags = entry.queryTags;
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
    invalidDestinations,
    items,
    matchedRuleNames,
    skippedTempCount,
    elapsedMs: Date.now() - started,
  };
}

type Draft = Pick<TidyPlanItem, "id" | "entry" | "ruleId" | "ruleName" | "steps" | "willTrash" | "tagColors" | "destPath" | "extractDestDir"> & {
  queryTags?: string;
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
    let target: string | undefined;
    if (action.kind === "move" || action.kind === "rename") {
      target = action.kind === "move"
        ? copies.get(index) ?? joinPath(resolveTidyDestDir(action.destTemplate, current, base, now), current.name)
        : joinPath(extension.api.fs.parentDirectory(from) ?? base, resolveTidyRenameTarget(action.nameTemplate, current, now));
      if (extension.api.format.pathKey(from) === extension.api.format.pathKey(target)) continue;
      current = { ...current, path: target, name: folderTitleFromPath(target) };
    } else if (action.kind === "extract") {
      if (!extension.api.fs.isSupportedArchive(from)) continue;
      const parent = extension.api.fs.parentDirectory(from) ?? base;
      const template = action.destTemplate.trim() || extension.api.format.archiveStem(current.name);
      target = extractDestDir = resolveTidyDestDir(template, current, parent, now);
      willTrash = action.trashArchiveAfter;
    } else if (action.kind === "tag") {
      if (extension.api.tags.has(entry.path, action.color) || tagColors.includes(action.color)) continue;
      tagColors.push(action.color);
    } else {
      willTrash = true;
    }
    steps.push({ index, action, from, target });
    if (willTrash) break;
  }
  return {
    id: ruleId + "::" + extension.api.format.pathKey(entry.path), entry, ruleId, ruleName, base, now, actions, steps,
    tagColors, willTrash, extractDestDir,
    destPath: current.path !== entry.path ? current.path : extractDestDir,
  };
}

/** Resolve all missing paths in a round together. Tentative decisions are
 * replayed in the original order after reading the disk. A changed copy name
 * can produce more paths through later templates. No guesses reach execution. */
export async function resolveTidyDestinations(
  drafts: Draft[],
  stat: (paths: string[]) => Promise<{ path: string }[]> = (paths) => extension.api.fs.statEntries(paths),
): Promise<TidyPlanItem[]> {
  const disk = new Map<string, boolean>();
  for (;;) {
    const missing = new Map<string, string>();
    const exists = (path: string) => {
      const k = extension.api.format.pathKey(path);
      if (!disk.has(k)) missing.set(k, path);
      return disk.get(k) === true;
    };
    const items = planDestinations(drafts, exists);
    if (!missing.size) return items;
    const paths = [...missing.values()];
    for (let offset = 0; offset < paths.length; offset += 4096) {
      const batch = paths.slice(offset, offset + 4096);
      const found = await stat(batch);
      for (const path of batch) disk.set(extension.api.format.pathKey(path), false);
      for (const entry of found) disk.set(extension.api.format.pathKey(entry.path), true);
    }
  }
}

function planDestinations(drafts: Draft[], exists: (path: string) => boolean): TidyPlanItem[] {
  const key = extension.api.format.pathKey;
  const sources = new Set(drafts.map((draft) => key(draft.entry.path)));
  const occupied = new Set<string>();
  const released = new Set<string>();
  const cursors = new Map<string, number>();
  const taken = (path: string) => occupied.has(key(path)) || (!released.has(key(path)) && exists(path));
  // Undo can reverse file-to-file chains, but a directory created at an
  // original file path would block restoration before cleanup can run.
  function directoryConflict(target: string, extract: boolean) {
    const path = key(target);
    let end = extract ? path.length : path.lastIndexOf("\\");
    while (end > 0) {
      const dir = path.slice(0, end);
      if (sources.has(dir) || occupied.has(dir)) return true;
      end = path.lastIndexOf("\\", end - 1);
    }
    return false;
  }

  function freeCopy(path: string) {
    const start = cursors.get(key(path)) ?? 1;
    for (let n = start; ; n++) {
      const candidate = extension.api.format.numberedCopy(path, n);
      if (taken(candidate)) continue;
      // Only read ahead after the first alternate has also collided. This
      // bounds round trips for long runs of existing numbered copies.
      if (n > start) {
        for (let i = 1; i <= Math.min(16, n - start); i++) exists(extension.api.format.numberedCopy(path, n + i));
      }
      cursors.set(key(path), n + 1);
      return candidate;
    }
  }

  const items: TidyPlanItem[] = [];
  for (let draft of drafts) {
    const queryTags = draft.queryTags;
    const copies = new Map<number, string>();
    let conflict = false, willSkip = false;
    for (let i = 0; i < draft.steps.length; i++) {
      const { action, target, index } = draft.steps[i];
      if (!target) continue;
      if (directoryConflict(target, action.kind === "extract")) {
        conflict = willSkip = true;
        break;
      }
      if (!taken(target)) continue;
      conflict = true;
      if (action.kind !== "move" || action.conflictPolicy !== "keepBoth") {
        willSkip = true;
        break;
      }
      copies.set(index, freeCopy(target));
      draft = draftItem(draft.entry, draft.base, draft.actions, draft.ruleId, draft.ruleName, draft.now, copies);
    }
    const { base, now, actions: original, ...plan } = draft;
    const actions = plan.steps.map((step) => step.action);
    // A target can be free only because a previous row will vacate it.
    const requiresVacated = plan.steps.flatMap(({ target }) =>
      target && released.has(key(target)) ? [target] : []);
    items.push({ ...plan, queryTags, actions, action: actions[0], conflict, willSkip, stamp: "",
      requiresVacated: requiresVacated.length ? requiresVacated : undefined });
    if (!willSkip && plan.destPath && plan.destPath !== plan.extractDestDir) {
      released.add(key(plan.entry.path));
      occupied.add(key(plan.destPath));
    }
  }

  return items;
}

export async function finalizeTidyItems(drafts: Draft[]): Promise<TidyPlanItem[]> {
  const items = await resolveTidyDestinations(drafts);
  const key = extension.api.format.pathKey;
  // Reject every participant in a shared extraction target, including collisions
  // with intermediate moves. This remains safe when the user deselects a row.
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const { target } of item.steps) {
      if (target) counts.set(key(target), (counts.get(key(target)) ?? 0) + 1);
    }
  }
  const stamps = items.length ? await extension.api.fs.fileStamps(items.map((item) => item.entry.path)) : [];
  items.forEach((item, i) => {
    item.stamp = stamps[i];
    if (item.steps.some(({ action, target }) =>
      action.kind === "extract" && target && (counts.get(key(target)) ?? 0) > 1)) {
      item.conflict = item.willSkip = true;
    }
  });
  return items;
}
