// Shared option definitions, formatting helpers, and types for DiskTree analyzer views.
import type { TreemapItem } from "disk-tree";
import { t } from "../../i18n";
import type { DiskTreeMetric, DiskTreeSort, DiskTreeWorkerPreset } from "../../store";
import type { DiskTreeAgeKey, IconName } from "../../ui";

export const AGE_BUCKETS: readonly { key: DiskTreeAgeKey; label: () => string; maxSecs: number }[] = [
  { key: "age-recent", label: () => t("diskTree.ageBucketRecent"), maxSecs: 7 * 86400 },
  { key: "age-month", label: () => t("diskTree.ageBucketMonth"), maxSecs: 30 * 86400 },
  { key: "age-quarter", label: () => t("diskTree.ageBucketQuarter"), maxSecs: 180 * 86400 },
  { key: "age-year", label: () => t("diskTree.ageBucketYear"), maxSecs: 365 * 86400 },
  { key: "age-old", label: () => t("diskTree.ageBucketOld"), maxSecs: 3 * 365 * 86400 },
  { key: "age-ancient", label: () => t("diskTree.ageBucketAncient"), maxSecs: Number.POSITIVE_INFINITY },
];

export const METRIC_OPTIONS: { id: DiskTreeMetric; label: () => string }[] = [
  { id: "size", label: () => t("diskTree.metricSize") },
  { id: "files", label: () => t("diskTree.metricFiles") },
];

export const SORT_OPTIONS: { id: DiskTreeSort; label: () => string; shortLabel: () => string }[] = [
  { id: "metric", label: () => t("diskTree.sortLargestDefault"), shortLabel: () => t("diskTree.sortLargest") },
  { id: "oldest", label: () => t("diskTree.sortOldestMenu"), shortLabel: () => t("diskTree.sortOldest") },
  { id: "newest", label: () => t("diskTree.sortNewestMenu"), shortLabel: () => t("diskTree.sortNewest") },
];

export function sortShortLabel(sort: DiskTreeSort, metric: DiskTreeMetric): string {
  if (sort === "metric") {
    return metric === "files" ? t("diskTree.sortMostFiles") : t("diskTree.sortLargest");
  }
  return SORT_OPTIONS.find((s) => s.id === sort)?.shortLabel() ?? t("diskTree.sortLargest");
}

export function sortMenuLabel(sort: DiskTreeSort, metric: DiskTreeMetric): string {
  if (sort === "metric") {
    return metric === "files" ? t("diskTree.sortMostFilesDefault") : t("diskTree.sortLargestDefault");
  }
  return SORT_OPTIONS.find((s) => s.id === sort)?.label() ?? t("diskTree.sortLargestDefault");
}

export const WORKER_PRESETS: { id: DiskTreeWorkerPreset; label: () => string }[] = [
  { id: "miser", label: () => t("diskTree.workerMiser") },
  { id: "balanced", label: () => t("diskTree.workerBalanced") },
  { id: "aggressive", label: () => t("diskTree.workerAggressive") },
  { id: "max", label: () => t("diskTree.workerMax") },
];

export function ageBucketKey(modifiedSecs: number, nowSecs: number): DiskTreeAgeKey {
  if (!modifiedSecs || modifiedSecs <= 0) return AGE_BUCKETS[AGE_BUCKETS.length - 1].key;
  const age = Math.max(0, nowSecs - modifiedSecs);
  for (const bucket of AGE_BUCKETS) {
    if (age <= bucket.maxSecs) return bucket.key;
  }
  return AGE_BUCKETS[AGE_BUCKETS.length - 1].key;
}

export function formatRelativeAge(modifiedSecs: number, nowSecs: number): string {
  if (!modifiedSecs || modifiedSecs <= 0) return t("diskTree.ageUnknown");
  const age = Math.max(0, Math.floor(nowSecs - modifiedSecs));
  if (age < 3600) return t("diskTree.ageMin", { n: Math.max(1, Math.floor(age / 60)) });
  if (age < 86400) return t("diskTree.ageHour", { n: Math.floor(age / 3600) });
  const days = Math.floor(age / 86400);
  if (days < 30) return t("diskTree.ageDay", { n: days });
  const months = Math.floor(days / 30);
  if (months < 12) return t("diskTree.ageMonth", { n: months });
  const years = Math.floor(days / 365);
  return t("diskTree.ageYear", { n: years });
}

export function workerPresetLabel(preset: DiskTreeWorkerPreset): string {
  return WORKER_PRESETS.find((p) => p.id === preset)?.label() ?? t("diskTree.workerBalanced");
}

export interface EnrichedTreemapItem extends TreemapItem {
  colorKey: string;
  groupHeader: string;
  parentName: string;
  topPath: string;
}

export function itemIcon(isDir: boolean, category: string): IconName {
  if (isDir) return "folder";
  switch (category) {
    case "media":
      return "film";
    case "code":
      return "file-code";
    case "archive":
      return "file-archive";
    case "document":
      return "file-text";
    case "app":
      return "file-terminal";
    default:
      return "file";
  }
}
