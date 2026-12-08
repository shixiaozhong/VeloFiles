// Theme presets (Light, Dark, Dark Gray), Accent Color overrides, and Font stack applied via NSH setTheme().
import type { Theme } from "nsh";
import { resolveThemeFontStack, type FontFamilyPreference } from "./typography";

export type ThemePreference = "system" | "light" | "dark" | "dark-gray";
export type AccentColor = "blue" | "purple" | "green" | "orange" | "rose" | "slate";

export interface AccentPreset {
  id: AccentColor;
  label: string;
  swatchLight: string;
  swatchDark: string;
  light: Record<string, string>;
  dark: Record<string, string>;
}

const BASE_THEME_VARS: Record<string, string> = {
  radius: "0.375rem",
};

const BASE_LIGHT: Record<string, string> = {
  background: "#f3f3f3",
  foreground: "#1b1b1b",
  card: "#ffffff",
  "card-foreground": "#1b1b1b",
  popover: "#fcfcfc",
  "popover-foreground": "#1b1b1b",
  primary: "#0067c0",
  "primary-foreground": "#ffffff",
  secondary: "#eaeaea",
  "secondary-foreground": "#1b1b1b",
  muted: "#e8e8e8",
  "muted-foreground": "#5d5d5d",
  accent: "#e3eef9",
  "accent-foreground": "#1b1b1b",
  destructive: "#c42b1c",
  border: "#e0e0e0",
  input: "#d6d6d6",
  ring: "#0067c0",
  sidebar: "#f3f3f3",
  "sidebar-foreground": "#1b1b1b",
  "sidebar-primary": "#0067c0",
  "sidebar-primary-foreground": "#ffffff",
  "sidebar-accent": "#e5e5e5",
  "sidebar-accent-foreground": "#1b1b1b",
  "sidebar-border": "#e2e2e2",
  "sidebar-ring": "#0067c0",
  folder: "#d99416",
  code: "#2563eb",
  media: "#0d9488",
  archive: "#c2410c",
  success: "#0f7b0f",
  warning: "#9d5d00",
  "git-clean": "#10893e",
  "git-modified": "#d9383a",
  "git-added": "#0f766e",
  "git-untracked": "#0078d4",
  "git-conflict": "#d97706",
  "git-ignored": "#8a8a8a",
  "git-badge-fg": "#ffffff",
};

const BASE_DARK: Record<string, string> = {
  background: "#1c1c1c",
  foreground: "#f3f3f3",
  card: "#232323",
  "card-foreground": "#f3f3f3",
  popover: "#2b2b2b",
  "popover-foreground": "#f3f3f3",
  primary: "#60cdff",
  "primary-foreground": "#000000",
  secondary: "#2f2f2f",
  "secondary-foreground": "#f3f3f3",
  muted: "#2d2d2d",
  "muted-foreground": "#a1a1a1",
  accent: "#283a4a",
  "accent-foreground": "#f3f3f3",
  destructive: "#ff6b6b",
  border: "#333333",
  input: "#3d3d3d",
  ring: "#60cdff",
  sidebar: "#1c1c1c",
  "sidebar-foreground": "#f3f3f3",
  "sidebar-primary": "#60cdff",
  "sidebar-primary-foreground": "#000000",
  "sidebar-accent": "#2c2c2c",
  "sidebar-accent-foreground": "#f3f3f3",
  "sidebar-border": "#2e2e2e",
  "sidebar-ring": "#60cdff",
  folder: "#f5be4f",
  code: "#60a5fa",
  media: "#2dd4bf",
  archive: "#fb923c",
  success: "#6ccb5f",
  warning: "#fce100",
  "git-clean": "#2da44e",
  "git-modified": "#ef5350",
  "git-added": "#14b8a6",
  "git-untracked": "#3898ff",
  "git-conflict": "#f59e0b",
  "git-ignored": "#6e6e6e",
  "git-badge-fg": "#ffffff",
};

// Arke-inspired softer slate-gray dark surfaces
const DARK_GRAY_SURFACE: Record<string, string> = {
  background: "#26282c",
  foreground: "#f0f2f5",
  card: "#2f3237",
  "card-foreground": "#f0f2f5",
  popover: "#383c42",
  "popover-foreground": "#f0f2f5",
  secondary: "#3b3f46",
  "secondary-foreground": "#f0f2f5",
  muted: "#363a40",
  "muted-foreground": "#adb3bc",
  border: "#434850",
  input: "#4d525b",
  sidebar: "#26282c",
  "sidebar-foreground": "#f0f2f5",
  "sidebar-accent": "#373b42",
  "sidebar-accent-foreground": "#f0f2f5",
  "sidebar-border": "#3e424a",
};

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  {
    id: "blue",
    label: "Blue",
    swatchLight: "#0067c0",
    swatchDark: "#60cdff",
    light: {
      primary: "#0067c0",
      "primary-foreground": "#ffffff",
      accent: "#e3eef9",
      ring: "#0067c0",
      "sidebar-primary": "#0067c0",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#0067c0",
    },
    dark: {
      primary: "#60cdff",
      "primary-foreground": "#000000",
      accent: "#283a4a",
      ring: "#60cdff",
      "sidebar-primary": "#60cdff",
      "sidebar-primary-foreground": "#000000",
      "sidebar-ring": "#60cdff",
    },
  },
  {
    id: "purple",
    label: "Purple",
    swatchLight: "#6d28d9",
    swatchDark: "#a78bfa",
    light: {
      primary: "#6d28d9",
      "primary-foreground": "#ffffff",
      accent: "#ede9fe",
      ring: "#6d28d9",
      "sidebar-primary": "#6d28d9",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#6d28d9",
    },
    dark: {
      primary: "#a78bfa",
      "primary-foreground": "#0f0a1a",
      accent: "#352c4a",
      ring: "#a78bfa",
      "sidebar-primary": "#a78bfa",
      "sidebar-primary-foreground": "#0f0a1a",
      "sidebar-ring": "#a78bfa",
    },
  },
  {
    id: "green",
    label: "Green",
    swatchLight: "#15803d",
    swatchDark: "#4ade80",
    light: {
      primary: "#15803d",
      "primary-foreground": "#ffffff",
      accent: "#dcfce7",
      ring: "#15803d",
      "sidebar-primary": "#15803d",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#15803d",
    },
    dark: {
      primary: "#4ade80",
      "primary-foreground": "#052e16",
      accent: "#1f3b2c",
      ring: "#4ade80",
      "sidebar-primary": "#4ade80",
      "sidebar-primary-foreground": "#052e16",
      "sidebar-ring": "#4ade80",
    },
  },
  {
    id: "orange",
    label: "Orange",
    swatchLight: "#c2410c",
    swatchDark: "#fb923c",
    light: {
      primary: "#c2410c",
      "primary-foreground": "#ffffff",
      accent: "#ffedd5",
      ring: "#c2410c",
      "sidebar-primary": "#c2410c",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#c2410c",
    },
    dark: {
      primary: "#fb923c",
      "primary-foreground": "#1c0d04",
      accent: "#452e20",
      ring: "#fb923c",
      "sidebar-primary": "#fb923c",
      "sidebar-primary-foreground": "#1c0d04",
      "sidebar-ring": "#fb923c",
    },
  },
  {
    id: "rose",
    label: "Rose",
    swatchLight: "#be123c",
    swatchDark: "#fb7185",
    light: {
      primary: "#be123c",
      "primary-foreground": "#ffffff",
      accent: "#ffe4e6",
      ring: "#be123c",
      "sidebar-primary": "#be123c",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#be123c",
    },
    dark: {
      primary: "#fb7185",
      "primary-foreground": "#1f080d",
      accent: "#45262e",
      ring: "#fb7185",
      "sidebar-primary": "#fb7185",
      "sidebar-primary-foreground": "#1f080d",
      "sidebar-ring": "#fb7185",
    },
  },
  {
    id: "slate",
    label: "Slate",
    swatchLight: "#334155",
    swatchDark: "#cbd5e1",
    light: {
      primary: "#334155",
      "primary-foreground": "#ffffff",
      accent: "#e2e8f0",
      ring: "#334155",
      "sidebar-primary": "#334155",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-ring": "#334155",
    },
    dark: {
      primary: "#cbd5e1",
      "primary-foreground": "#0f172a",
      accent: "#363e49",
      ring: "#cbd5e1",
      "sidebar-primary": "#cbd5e1",
      "sidebar-primary-foreground": "#0f172a",
      "sidebar-ring": "#cbd5e1",
    },
  },
];

export function isAccentColor(value: unknown): value is AccentColor {
  return ACCENT_PRESETS.some((p) => p.id === value);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark" || value === "dark-gray";
}

export type DiskTreeAgeKey =
  | "age-recent"
  | "age-month"
  | "age-quarter"
  | "age-year"
  | "age-old"
  | "age-ancient";

export interface DiskTreeVizPalette {
  items: readonly string[];
  other: string;
  age: Record<DiskTreeAgeKey, string>;
  categories: Record<string, string>;
  treemapDomain: readonly string[];
  treemapRange: readonly string[];
}

export const DISK_TREE_AGE_KEYS: readonly DiskTreeAgeKey[] = [
  "age-recent",
  "age-month",
  "age-quarter",
  "age-year",
  "age-old",
  "age-ancient",
];

function createDiskTreeVizPalette(
  items: readonly string[],
  other: string,
  age: Record<DiskTreeAgeKey, string>,
  categories: Record<string, string>,
): DiskTreeVizPalette {
  return {
    items,
    other,
    age,
    categories,
    treemapDomain: [...items.map((_, i) => `slot-${i}`), "other", ...DISK_TREE_AGE_KEYS],
    treemapRange: [...items, other, ...DISK_TREE_AGE_KEYS.map((k) => age[k])],
  };
}

const DISK_TREE_VIZ_LIGHT = createDiskTreeVizPalette(
  [
    "#2563eb",
    "#0d9488",
    "#4f46e5",
    "#d97706",
    "#e11d48",
    "#0891b2",
    "#7c3aed",
    "#059669",
    "#ea580c",
    "#db2777",
  ],
  "#64748b",
  {
    "age-recent": "#10b981",
    "age-month": "#06b6d4",
    "age-quarter": "#3b82f6",
    "age-year": "#f59e0b",
    "age-old": "#ea580c",
    "age-ancient": "#e11d48",
  },
  {
    folder: "#3b82f6",
    media: "#0d9488",
    code: "#6366f1",
    archive: "#ea580c",
    document: "#ca8a04",
    app: "#db2777",
    other: "#64748b",
  },
);

const DISK_TREE_VIZ_DARK = createDiskTreeVizPalette(
  [
    "#3b82f6",
    "#14b8a6",
    "#6366f1",
    "#f59e0b",
    "#f43f5e",
    "#06b6d4",
    "#8b5cf6",
    "#10b981",
    "#f97316",
    "#ec4899",
  ],
  "#94a3b8",
  {
    "age-recent": "#34d399",
    "age-month": "#22d3ee",
    "age-quarter": "#60a5fa",
    "age-year": "#fbbf24",
    "age-old": "#fb923c",
    "age-ancient": "#fb7185",
  },
  {
    folder: "#60a5fa",
    media: "#2dd4bf",
    code: "#818cf8",
    archive: "#fb923c",
    document: "#eab308",
    app: "#f472b6",
    other: "#94a3b8",
  },
);

export function getDiskTreeVizPalette(scheme: "light" | "dark"): DiskTreeVizPalette {
  return scheme === "dark" ? DISK_TREE_VIZ_DARK : DISK_TREE_VIZ_LIGHT;
}

export interface Model3dViewportTheme {
  cssBg: string;
  clearRgb: readonly [number, number, number];
}

export const MODEL3D_VIEWPORT_LIGHT: Model3dViewportTheme = {
  cssBg: "#f4f5f8",
  clearRgb: [0.955, 0.962, 0.975],
};

export const MODEL3D_VIEWPORT_DARK: Model3dViewportTheme = {
  cssBg: "#25272d",
  clearRgb: [0.145, 0.155, 0.175],
};

export function getModel3dViewportTheme(dark: boolean): Model3dViewportTheme {
  return dark ? MODEL3D_VIEWPORT_DARK : MODEL3D_VIEWPORT_LIGHT;
}

export function buildExplorerTheme(
  pref: ThemePreference,
  accent: AccentColor,
  fontFamily: FontFamilyPreference = "bundled",
): Theme {
  const preset = ACCENT_PRESETS.find((p) => p.id === accent) ?? ACCENT_PRESETS[0];
  const darkBase = pref === "dark-gray" ? { ...BASE_DARK, ...DARK_GRAY_SURFACE } : BASE_DARK;
  const fontSans = resolveThemeFontStack(fontFamily);

  return {
    cssVars: {
      theme: fontSans ? { ...BASE_THEME_VARS, "font-sans": fontSans } : BASE_THEME_VARS,
      light: {
        ...BASE_LIGHT,
        ...preset.light,
      },
      dark: {
        ...darkBase,
        ...preset.dark,
      },
    },
  };
}
