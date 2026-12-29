import { extension } from "./plugin";
import type { TidySnapshot } from "./tidyIdentity";
import { t } from "./i18n";
import type { TagColor } from "../../../sdk/types";
import type { TidyRunLogEntry } from "./tidyRules";
export function applyTidyTags(tags: { path: string; color: TagColor }[], undo: boolean) {
  const groups = new Map<TagColor, string[]>();
  for (const { path, color } of tags) {
    const group = groups.get(color);
    if (group) group.push(path);
    else groups.set(color, [path]);
  }
  for (const [color, paths] of groups) {
    if (undo) extension.api.tags.remove(paths, color);
    else extension.api.tags.add(paths, color);
  }
}

type Step = { from: string; to: string; snapshot?: TidySnapshot };

/** On a retry validate the committed prefix at its destination, and move only
 * the remaining suffix. Tag actions are deferred until every move has succeeded. */
export async function replayTidyFiles(
  entry: TidyRunLogEntry, pairs: Step[], undo: boolean,
  move: (from: string, to: string, stamp: string) => Promise<string>,
) {
  const stale = () => new Error(t("tidyRules.stale"));
  const completed = entry.progress?.completed ?? 0;
  if (!Number.isInteger(completed) || completed < 0 || completed > pairs.length) throw stale();
  // Undo receives the moves in reverse order. An interrupted redo only
  // committed the last 'completed' rows in this order, and no tag actions.
  const reversingRedo = undo && entry.progress?.undo === false;
  if (reversingRedo) pairs = pairs.slice(pairs.length - completed);
  else if (entry.progress && entry.progress.undo !== undo) throw stale();
  const done = reversingRedo ? 0 : completed;
  // Validate every real file first, then simulate the remaining moves in order.
  // A path occupied by an earlier step becomes available once that step runs.
  const locations = pairs.map((step, i) => i < done ? step.to : step.from);
  const stamps = await extension.api.fs.fileStamps(locations);
  const paths = [...new Set(pairs.flatMap((p) => [p.from, p.to]))];
  const occupied = new Set((await extension.api.fs.statEntries(paths)).map((e) => extension.api.format.pathKey(e.path)));
  const tagPaths = new Map<string, string>();
  const finalPaths = new Map<string, string>();
  pairs.forEach(({ from, to, snapshot }, i) => {
    const current = i < done ? to : from;
    if (!snapshot?.stamp || stamps[i] !== snapshot.stamp) throw stale();
    if (i >= done) {
      const source = extension.api.format.pathKey(from);
      const dest = extension.api.format.pathKey(to);
      if (!occupied.delete(source) || occupied.has(dest)) throw stale();
      occupied.add(dest);
    }
    const key = extension.api.format.pathKey(undo ? from : to);
    tagPaths.set(key, current);
    finalPaths.set(key, to);
  });
  const tags = reversingRedo ? [] : entry.tagOps ?? [];
  const standalone = tags.filter((op) => !tagPaths.has(extension.api.format.pathKey(op.path)));
  if (standalone.length) {
    const stamps = await extension.api.fs.fileStamps(standalone.map((op) => op.path));
    if (standalone.some((op, i) => !op.stamp || op.stamp !== stamps[i])) throw stale();
  }
  for (const op of tags) {
    if (extension.api.tags.has(tagPaths.get(extension.api.format.pathKey(op.path)) ?? op.path, op.color) !== undo) throw stale();
  }
  const committed: Step[] = [];
  try {
    for (let i = done; i < pairs.length; i++) {
      const step = pairs[i];
      const snapshot = step.snapshot!;
      snapshot.stamp = await move(step.from, step.to, snapshot.stamp);
      committed.push(step);
      // If rollback itself stops, the remaining prefix is still recoverable.
      entry.progress = reversingRedo
        ? { undo: false, completed: completed - i - 1 }
        : { undo, completed: i + 1 };
    }
  } finally {
    if (committed.length) extension.api.tags.move(committed);
  }
  applyTidyTags(tags.map((op) => ({
    ...op, path: finalPaths.get(extension.api.format.pathKey(op.path)) ?? op.path,
  })), undo);
}
