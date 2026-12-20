import { type FileEntry } from "explorer-fs";
import { t } from "../i18n";
import { folderTitleFromPath } from "../format";
import { activeOrganizerPlugin } from "./plugins";
import { activeSmartConditions, smartConditionError, toRustCondition } from "./smartCollections";
import { queryCollection } from "./smartQueryService";
import { inSmartScope } from "./smartScope";
import { allTaggedRecords, tagsForPath, type TagColor } from "./tags";
import { normalizePathKey } from "./tabsHelpers";
import type { TidyRule } from "./tidyRules";

type Match = FileEntry & { matchedRules?: number[]; queryTags?: string };

function tagKey(tags: readonly TagColor[]) {
  return [...tags].sort().join(",");
}

export function tidyTagsMatch(path: string, expected?: string) {
  return expected === undefined || tagKey(tagsForPath(path)) === expected;
}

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
  // Use the tags actually sent to the provider, including files with no tags.
  // A higher-priority tag rule can also change which rule wins.
  if (!request.rules.some((r) => r.conditions.some((c) => c.field === "tag"))) {
    return result.entries as Match[];
  }
  const tags = new Map(request.taggedEntries.map((r) => [normalizePathKey(r.path), tagKey(r.tags)]));
  return result.entries.map((e) => ({ ...e, queryTags: tags.get(normalizePathKey(e.path)) ?? "" })) as Match[];
}

/** Only new paths count against a watch rule's limit. Preserve first-applicable
 * semantics when the first matching rule would not change a file. */
export function byRule(entries: Match[], count: number, path: string) {
  const groups = Array.from({ length: count }, () => [] as Match[]);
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
