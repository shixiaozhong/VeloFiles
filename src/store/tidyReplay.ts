import { FileSystem } from "explorer-fs";
import { t } from "../i18n";
import { normalizePathKey } from "./tabsHelpers";
import { type TagColor, addTagToPaths, hasTag, migrateMovedTags, removeTagFromPaths } from "./tags";
import type { TidyRunLogEntry } from "./tidyRules";

export function applyTidyTags(tags: { path: string; color: TagColor }[], undo: boolean) {
  const groups = new Map<TagColor, string[]>();
  for (const { path, color } of tags) {
    const group = groups.get(color);
    if (group) group.push(path);
    else groups.set(color, [path]);
  }
  for (const [color, paths] of groups) {
    if (undo) removeTagFromPaths(paths, color);
    else addTagToPaths(paths, color);
  }
}

type Step = { from: string; to: string; snapshot?: { size: number; modifiedMs: number } };

/** On a retry validate the committed prefix at its destination, and move only
 * the remaining suffix. Tag actions are deferred until every move has succeeded. */
export async function replayTidyFiles(
  entry: TidyRunLogEntry, pairs: Step[], undo: boolean,
  move: (from: string, to: string) => Promise<void>,
) {
  const stale = () => new Error(t("tidyRules.stale"));
  const done = entry.progress?.completed ?? 0;
  if (entry.progress && (entry.progress.undo !== undo || !Number.isInteger(done) ||
      done < 0 || done > pairs.length)) throw stale();
  const paths = pairs.flatMap((p) => [p.from, p.to]);
  const existing = new Map((await FileSystem.statEntries(paths)).map((e) => [normalizePathKey(e.path), e]));
  const tagPaths = new Map<string, string>();
  const finalPaths = new Map<string, string>();
  pairs.forEach(({ from, to, snapshot }, i) => {
    const current = i < done ? to : from;
    const file = existing.get(normalizePathKey(current));
    if (!file || file.isDir || existing.has(normalizePathKey(i < done ? from : to)) ||
        !snapshot || file.size !== snapshot.size || file.modifiedMs !== snapshot.modifiedMs) throw stale();
    const key = normalizePathKey(undo ? from : to);
    tagPaths.set(key, current);
    finalPaths.set(key, to);
  });
  const tags = entry.tagOps ?? [];
  const standalone = tags.filter((op) => !tagPaths.has(normalizePathKey(op.path)));
  if (standalone.length) {
    const stamps = await FileSystem.fileStamps(standalone.map((op) => op.path));
    if (standalone.some((op, i) => !op.stamp || op.stamp !== stamps[i])) throw stale();
  }
  for (const op of tags) {
    if (hasTag(tagPaths.get(normalizePathKey(op.path)) ?? op.path, op.color) !== undo) throw stale();
  }
  const committed: Step[] = [];
  try {
    for (let i = done; i < pairs.length; i++) {
      const step = pairs[i];
      await move(step.from, step.to);
      committed.push(step);
      entry.progress = { undo, completed: i + 1 };
    }
  } finally {
    if (committed.length) migrateMovedTags(committed);
  }
  applyTidyTags(tags.map((op) => ({
    ...op, path: finalPaths.get(normalizePathKey(op.path)) ?? op.path,
  })), undo);
}
