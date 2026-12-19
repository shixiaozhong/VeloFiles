import type { GroupByKey, SortDir, SortKey } from "../../format";
import type { LanguagePreference } from "../../i18n";
import {
  BUNDLED_FONT_FAMILY,
  DEFAULT_FONT_SIZE,
  FONT_SIZE_PRESETS,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  type AccentColor,
  type FontFamilyPreference,
  type ThemePreference,
} from "../../ui";

export type ViewMode = "details" | "list" | "grid" | "columns";
export type GridIconSize = "xl" | "lg" | "md" | "sm";
export type { GroupByKey };
export type IconStyle = "lucide" | "system";
export type GlobalHotkeyCombo = "alt+space" | "ctrl+shift+space" | "ctrl+alt+space" | "alt+q";
export type DefaultOpenLocation = "home" | "desktop" | "downloads" | "documents" | "user";
export type TerminalAppPreference = "system" | "custom" | (string & {});

export interface DetectedTerminalApp {
  id: string;
  name: string;
  path: string;
  iconUri?: string | null;
}
export type WindowBackdropPreference = "none" | "window" | "sidebar" | "popover";
export type DiskTreeMetric = "size" | "files";
export type DiskTreeSort = "metric" | "oldest" | "newest";
export type DiskTreeWorkerPreset = "miser" | "balanced" | "aggressive" | "max";
export type PreviewMarkdownMode = "rendered" | "source";
export type PreviewTextLimitKb = 256 | 512 | 1024 | 2048;
export type PreviewModel3dCamera = "iso" | "front" | "top" | "right";
export type PreviewModel3dBackground = "theme" | "light" | "dark";
export type PreviewModel3dColor = "blue" | "clay" | "amber" | "teal" | "silver";
export type PreviewModel3dProjection = "perspective" | "orthographic";
export type PreviewModel3dDetail = "fast" | "balanced" | "high" | "original";

export function model3dMaxTrisForDetail(detail: PreviewModel3dDetail): number {
  switch (detail) {
    case "fast":
      return 150_000;
    case "high":
      return 600_000;
    case "original":
      return 0;
    default:
      return 280_000;
  }
}
export type UpdateRouteMode = "auto" | "github" | "proxy";
export type UpdateProxyPreset = "gh-proxy.com" | "gh-proxy.org" | "ghfast.top" | "custom";
export const BUILTIN_UPDATE_PROXIES = ["gh-proxy.com", "gh-proxy.org", "ghfast.top"] as const;
export const PREVIEW_TEXT_LIMIT_PRESETS: readonly PreviewTextLimitKb[] = [256, 512, 1024, 2048];
export type { AccentColor, FontFamilyPreference, LanguagePreference, ThemePreference };
export { BUNDLED_FONT_FAMILY, DEFAULT_FONT_SIZE, FONT_SIZE_PRESETS, MAX_FONT_SIZE, MIN_FONT_SIZE };

export interface FavoriteFolder {
  id?: string;
  path: string;
  label: string;
}

export type ShellMenuContextKind = "file" | "dir" | "background";

export interface PinnedShellVerb {
  key: string;
  label: string;
  iconUri?: string;
  shortcut?: string;
  hasSubmenu?: boolean;
  /** Contexts where Windows did NOT return this verb, so Frame-0 skips optimistic display there. */
  absentContexts?: ShellMenuContextKind[];
}

export interface DetailsColumnWidths {
  name: number;
  modified: number;
  kind: number;
  size: number;
}

export type DetailsColumnKey = keyof DetailsColumnWidths;

export const DEFAULT_DETAILS_COLUMN_WIDTHS: DetailsColumnWidths = {
  name: 280,
  modified: 128,
  kind: 112,
  size: 96,
};

const DETAILS_COLUMN_BOUNDS: Record<DetailsColumnKey, { min: number; max: number }> = {
  name: { min: 140, max: 1600 },
  modified: { min: 88, max: 280 },
  kind: { min: 64, max: 260 },
  size: { min: 64, max: 220 },
};

export function clampColumnWidth(col: DetailsColumnKey, width: number): number {
  const { min, max } = DETAILS_COLUMN_BOUNDS[col];
  return Math.max(min, Math.min(max, Math.round(width)));
}

export type ShortcutZone = "grid" | "favorites";

export interface FolderLayoutPref {
  viewMode?: ViewMode;
  gridSize?: GridIconSize;
  sortKey?: SortKey;
  sortDir?: SortDir;
  groupBy?: GroupByKey;
}
