import { extension } from "./plugin";
import { folderTitleFromPath } from "../../../sdk/format";
import type { FileEntry } from "../../../sdk/types";
import { t } from "./i18n";
import { activeOrganizerPlugin } from "./provider";
import { activeSmartConditions, smartConditionError, toRustCondition } from "../../../shared/rules/conditions";
import { queryCollection } from "../../../shared/rules/smartQueryService";
import { inSmartScope } from "../../../shared/rules/smartScope";
import type { TagColor } from "../../../sdk/types";
import type { TidyRule } from "./tidyRules";
type Match = FileEntry & { matchedRules?: number[]; queryTags?: string };

function tagKey(tags: readonly TagColor[]) {
  return [...tags].sort().join(",");
}

export function tidyTagsMatch(path: string, expected?: string) {
  return expected === undefined || tagKey(extension.api.tags.list(path)) === expected;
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
    tagDepth,
    roots: [path], recursive: maxDepth > 1, maxDepth, includeHidden: false,
    conditions: [], matchMode: "all", maxResults: 10000, rules: filters, snapshot,
    taggedEntries: tagDepth ? extension.api.tags.records().filter((r) => inSmartScope(r.path, path, tagDepth)) : [],
  };
}

export async function scanOrganizer(
  path: string, rules: TidyRule[], snapshot: boolean, current: () => boolean, query = queryCollection,
) {
  const { tagDepth, ...request } = organizerQuery(path, rules, snapshot);
  const result = await query(activeOrganizerPlugin, request, current);
  if (result.missingRoots.length || result.truncated) {
    throw new Error(t("tidyRules.watchIncomplete", { folder: folderTitleFromPath(path) }));
  }
  for (const entry of result.entries) {
    if (!inSmartScope(entry.path, path, request.maxDepth) || entry.name !== folderTitleFromPath(entry.path)) {
      throw new Error(t("tidyRules.stale"));
    }
  }
  if (!tagDepth) return result.entries as Match[];
  // Within tag scope even an untagged file can change rule priority. Beyond
  // that depth tags were never queried and cannot affect the winning rule.
  const tags = new Map(request.taggedEntries.map((r) => [extension.api.format.pathKey(r.path), tagKey(r.tags)]));
  return result.entries.map((entry): Match => {
    if (tagDepth < request.maxDepth && !inSmartScope(entry.path, path, tagDepth)) return entry;
    return { ...entry, queryTags: tags.get(extension.api.format.pathKey(entry.path)) ?? "" };
  });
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
