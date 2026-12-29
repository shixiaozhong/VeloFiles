export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  // Match Windows File Explorer (`StrFormatByteSizeEx` with truncation) so 399.93 GB shows as 399 GB.
  if (val >= 100) {
    return `${Math.floor(val + 1e-9)} ${units[idx]}`;
  }
  if (val >= 10) {
    return `${(Math.floor(val * 10 + 1e-9) / 10).toFixed(1)} ${units[idx]}`;
  }
  return `${(Math.floor(val * 100 + 1e-9) / 100).toFixed(2)} ${units[idx]}`;
}

export function folderTitleFromPath(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean) return path || "/";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

import type { TagColor } from "./types";
export function isTagColor(value: string): value is TagColor {
  return ["red", "orange", "yellow", "green", "blue", "purple"].includes(value);
}
