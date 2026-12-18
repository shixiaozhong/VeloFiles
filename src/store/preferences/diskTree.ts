import type { DiskTreeMetric, DiskTreeSort, DiskTreeWorkerPreset } from "./model";
import {
  _diskTreeEnabled,
  _diskTreeMetric,
  _diskTreeSort,
  _diskTreeShowHidden,
  _diskTreeApparentSize,
  _diskTreeDepth,
  _diskTreeWorkerPreset,
} from "./state";
import { persistPrefs } from "./persistence";

const DISK_TREE_PRESET_ORDER: readonly DiskTreeWorkerPreset[] = [
  "miser",
  "balanced",
  "aggressive",
  "max",
];

const DISK_TREE_PRESET_PRIORITY: Record<DiskTreeWorkerPreset, number> = {
  balanced: 4,
  max: 3,
  miser: 2,
  aggressive: 1,
};

export function resolveDiskTreeWorkers(preset: DiskTreeWorkerPreset, cpus: number): number {
  const c = Math.max(1, Math.floor(cpus));
  switch (preset) {
    case "miser":
      return c >= 12 ? Math.min(4, Math.max(2, Math.floor(c / 8))) : 1;
    case "balanced":
      if (c <= 2) return 1;
      if (c <= 8) return 2;
      return Math.min(c, Math.floor(c / 4));
    case "aggressive":
      if (c <= 1) return 1;
      if (c === 4) return 3;
      return Math.min(c, Math.max(2, Math.floor(c / 2)));
    case "max":
      return c;
  }
}

/**
 * Returns only the distinct, strictly ascending worker presets meaningful for the host CPU count
 * (e.g. 1 core -> [balanced]; 2 cores -> [balanced, max]; 3 cores -> [miser, balanced, max];
 * 4+ cores -> [miser, balanced, aggressive, max]).
 */
export function getAvailableDiskTreeWorkerPresets(cpus: number): DiskTreeWorkerPreset[] {
  const byWorkers = new Map<number, DiskTreeWorkerPreset>();
  for (const preset of DISK_TREE_PRESET_ORDER) {
    const count = resolveDiskTreeWorkers(preset, cpus);
    const prev = byWorkers.get(count);
    if (!prev || DISK_TREE_PRESET_PRIORITY[preset] > DISK_TREE_PRESET_PRIORITY[prev]) {
      byWorkers.set(count, preset);
    }
  }
  return DISK_TREE_PRESET_ORDER.filter((p) => byWorkers.get(resolveDiskTreeWorkers(p, cpus)) === p);
}

/**
 * Maps any persisted preset onto a visible preset for the current host CPU count
 * (preserving the exact resolved thread count when a preset was collapsed on low-core machines).
 */
export function resolveEffectiveDiskTreeWorkerPreset(
  preset: DiskTreeWorkerPreset,
  cpus: number,
): DiskTreeWorkerPreset {
  const available = getAvailableDiskTreeWorkerPresets(cpus);
  if (available.includes(preset)) return preset;
  const targetWorkers = resolveDiskTreeWorkers(preset, cpus);
  return (
    available.find((p) => resolveDiskTreeWorkers(p, cpus) === targetWorkers) ??
    available[0] ??
    "balanced"
  );
}

export const diskTreeEnabled = () => _diskTreeEnabled();
export const diskTreeMetric = () => _diskTreeMetric();
export const diskTreeSort = () => _diskTreeSort();
export const diskTreeShowHidden = () => _diskTreeShowHidden();
export const diskTreeApparentSize = () => _diskTreeApparentSize();
export const diskTreeDepth = () => _diskTreeDepth();
export const diskTreeWorkerPreset = () => _diskTreeWorkerPreset();

export function setDiskTreeEnabled(enabled: boolean) {
  _diskTreeEnabled.set(enabled);
  persistPrefs();
}

export function setDiskTreeMetric(metric: DiskTreeMetric) {
  _diskTreeMetric.set(metric);
  persistPrefs();
}

export function setDiskTreeSort(sort: DiskTreeSort) {
  _diskTreeSort.set(sort);
  persistPrefs();
}

export function setDiskTreeShowHidden(showHidden: boolean) {
  _diskTreeShowHidden.set(showHidden);
  persistPrefs();
}

export function setDiskTreeApparentSize(apparentSize: boolean) {
  _diskTreeApparentSize.set(apparentSize);
  persistPrefs();
}

export function setDiskTreeDepth(depth: number) {
  _diskTreeDepth.set(Math.max(1, Math.min(3, Math.round(depth))));
  persistPrefs();
}

export function setDiskTreeWorkerPreset(preset: DiskTreeWorkerPreset) {
  _diskTreeWorkerPreset.set(preset);
  persistPrefs();
}
