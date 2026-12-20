import { type FileEntry } from "explorer-fs";
import { t } from "../i18n";
import { folderTitleFromPath } from "../format";
import { activeOrganizerPlugin } from "./plugins";
import { activeSmartConditions, smartConditionError, toRustCondition } from "./smartCollections";
import { queryCollection } from "./smartQueryService";
import { inSmartScope } from "./smartScope";
import { allTaggedRecords } from "./tags";
import type { TidyRule } from "./tidyRules";

type Match = FileEntry & { matchedRules?: number[] };

export function organizerQuery(path: string, rules: TidyRule[], snapshot: boolean) {
  for (const rule of rules) {
    const error = smartConditionError(rule);
    if (error) throw new Error(error);
  }
  const filters = rules.map((rule) => ({
    maxDepth: rule.recursive ? rule.maxDepth : 1,
    matchMode: rule.matchMode,
    conditions: activeSmartConditions(rule.conditions, rule.selectConditions).map(toRustCondition),
  }));
  let maxDepth = 1, tagDepth = 0;
  for (const filter of filters) {
    maxDepth = Math.max(maxDepth, filter.maxDepth);
    if (filter.conditions.some((c) => c.field === "tag")) tagDepth = Math.max(tagDepth, filter.maxDepth);
  }
  return {
    roots: [path], recursive: maxDepth > 1, maxDepth, includeHidden: false,
    conditions: [], matchMode: "all", maxResults: 10000, rules: filters, snapshot,
    taggedEntries: tagDepth ? allTaggedRecords().filter((r) => inSmartScope(r.path, path, tagDepth)) : [],
  };
}

export async function scanOrganizer(path: string, rules: TidyRule[], snapshot: boolean, current: () => boolean) {
  const request = organizerQuery(path, rules, snapshot);
  const result = await queryCollection(activeOrganizerPlugin, request, current);
  if (result.missingRoots.length || result.truncated) {
    throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(path) }));
  }
  for (const entry of result.entries) {
    if (!inSmartScope(entry.path, path, request.maxDepth) || entry.name !== folderTitleFromPath(entry.path)) {
      throw new Error(t("tidyRules.stale"));
    }
  }
  return result.entries as Match[];
}

/** Only new paths count against a watch rule's limit. Preserve first-applicable
 * semantics when the first matching rule would not change a file. */
export function byRule(entries: Match[], count: number, path: string) {
  const groups = Array.from({ length: count }, () => [] as FileEntry[]);
  for (const entry of entries) {
    if (entry.isDir) continue;
    for (const index of entry.matchedRules ?? []) {
      if (!Number.isInteger(index) || !groups[index]) throw new Error(t("tidyRules.stale"));
      if (groups[index].length >= 2000) {
        throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(path) }));
      }
      groups[index].push(entry);
    }
  }
  return groups;
}
