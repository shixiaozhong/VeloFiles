// VeloFiles Classic palette, explorer-specific roles and shared accent preferences.
import { resolveThemeFontStack, type FontFamilyPreference } from "./typography";

export type ThemePreference = "system" | "light" | "dark" | "dark-gray";
export type AccentColor =
  | "system"
  | "theme"
  | "blue"
  | "purple"
  | "green"
  | "orange"
  | "rose"
  | "slate"
  | "custom";
export type ColorStyle = "vibrant" | "ambient" | "soft" | "monochrome";

export const DEFAULT_CUSTOM_ACCENT_HEX = "#0067c0";
export const COLOR_STYLES: readonly ColorStyle[] = [
  "vibrant",
  "ambient",
  "soft",
  "monochrome",
] as const;

export interface AccentPreset {
  id: Exclude<AccentColor, "system" | "custom" | "theme">;
  label: string;
  swatchLight: string;
  swatchDark: string;
  light: Record<string, string>;
  dark: Record<string, string>;
}

export interface DerivedAccentPalette {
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
  official: "#005cae",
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
  official: "#74c7ff",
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
export const DARK_GRAY_SURFACE: Record<string, string> = {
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
  return value === "theme" || value === "system" || value === "custom" || ACCENT_PRESETS.some((p) => p.id === value);
}

export function isColorStyle(value: unknown): value is ColorStyle {
  return (
    value === "vibrant" ||
    value === "ambient" ||
    value === "soft" ||
    value === "monochrome"
  );
}

/** Validates and normalizes `#RGB` / `#RRGGBB` strings to lowercase `#rrggbb`, or `null`. */
export function normalizeHexColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const full = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  return full ? `#${full[1].toLowerCase()}` : null;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)].map((c) => c.toString(16).padStart(2, "0")).join("")
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  switch (max) {
    case rn:
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
      break;
    case gn:
      h = (bn - rn) / d + 2;
      break;
    default:
      h = (rn - gn) / d + 4;
      break;
  }
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const hi = Math.max(lumA, lumB);
  const lo = Math.min(lumA, lumB);
  return (hi + 0.05) / (lo + 0.05);
}

function pickContrastingForeground(hex: string, darkText: string, lightText: string): string {
  const [r, g, b] = hexToRgb(hex);
  const lum = relativeLuminance(r, g, b);
  const darkLum = relativeLuminance(...hexToRgb(darkText));
  const lightLum = relativeLuminance(...hexToRgb(lightText));
  return contrastRatio(lum, lightLum) >= contrastRatio(lum, darkLum) ? lightText : darkText;
}

function mixHex(baseHex: string, tintHex: string, ratio: number): string {
  const [br, bg, bb] = hexToRgb(baseHex);
  const [tr, tg, tb] = hexToRgb(tintHex);
  return rgbToHex(
    br + (tr - br) * ratio,
    bg + (tg - bg) * ratio,
    bb + (tb - bb) * ratio,
  );
}

/**
 * Derives WCAG-friendly light and dark accent tokens from a system `#RRGGBB` accent color.
 * Darkens overly bright colors for light surfaces and lightens deep colors for dark surfaces.
 */
export function deriveAccentPaletteFromHex(
  rawHex: string,
  darkSurfaceBase = "#232323",
): DerivedAccentPalette {
  const normalized = normalizeHexColor(rawHex) ?? ACCENT_PRESETS[0].swatchLight;
  const [r, g, b] = hexToRgb(normalized);
  const [h, s, l] = rgbToHsl(r, g, b);
  const baseLum = relativeLuminance(r, g, b);

  // Light surface primary: keep medium-dark system colors intact, darken bright/yellow/cyan colors.
  let lightPrimary = normalized;
  if (baseLum > 0.24 || l > 0.46) {
    let targetL = Math.min(l, 0.42);
    for (let step = 0; step < 8; step++) {
      const [cr, cg, cb] = hslToRgb(h, s, targetL);
      lightPrimary = rgbToHex(cr, cg, cb);
      if (contrastRatio(relativeLuminance(cr, cg, cb), 1) >= 4.5 || targetL <= 0.24) break;
      targetL -= 0.03;
    }
  }
  const lightPrimaryFg = pickContrastingForeground(lightPrimary, "#111111", "#ffffff");
  const lightAccent = mixHex("#ffffff", normalized, 0.14);

  // Dark surface primary: lighten deep colors so icons, links, and focus rings pop cleanly.
  let darkPrimary = normalized;
  if (baseLum < 0.28 || l < 0.62) {
    let targetL = Math.max(l, 0.66);
    const targetS = s > 0.85 ? 0.85 : s;
    for (let step = 0; step < 8; step++) {
      const [cr, cg, cb] = hslToRgb(h, targetS, targetL);
      darkPrimary = rgbToHex(cr, cg, cb);
      if (contrastRatio(relativeLuminance(cr, cg, cb), 0.015) >= 6.0 || targetL >= 0.82) break;
      targetL += 0.025;
    }
  }
  const darkPrimaryFg = pickContrastingForeground(darkPrimary, "#000000", "#ffffff");
  const darkAccent = mixHex(darkSurfaceBase, normalized, 0.24);

  return {
    swatchLight: lightPrimary,
    swatchDark: darkPrimary,
    light: {
      primary: lightPrimary,
      "primary-foreground": lightPrimaryFg,
      accent: lightAccent,
      ring: lightPrimary,
      "sidebar-primary": lightPrimary,
      "sidebar-primary-foreground": lightPrimaryFg,
      "sidebar-ring": lightPrimary,
    },
    dark: {
      primary: darkPrimary,
      "primary-foreground": darkPrimaryFg,
      accent: darkAccent,
      ring: darkPrimary,
      "sidebar-primary": darkPrimary,
      "sidebar-primary-foreground": darkPrimaryFg,
      "sidebar-ring": darkPrimary,
    },
  };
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

const MONOCHROME_ACCENT: DerivedAccentPalette = {
  swatchLight: "#18181b",
  swatchDark: "#f4f4f5",
  light: {
    primary: "#18181b",
    "primary-foreground": "#ffffff",
    accent: "#e4e4e7",
    "accent-foreground": "#18181b",
    ring: "#27272a",
    "sidebar-primary": "#18181b",
    "sidebar-primary-foreground": "#ffffff",
    "sidebar-ring": "#27272a",
  },
  dark: {
    primary: "#f4f4f5",
    "primary-foreground": "#09090b",
    accent: "#323236",
    "accent-foreground": "#f4f4f5",
    ring: "#e4e4e7",
    "sidebar-primary": "#f4f4f5",
    "sidebar-primary-foreground": "#09090b",
    "sidebar-ring": "#e4e4e7",
  },
};

export function softenHex(rawHex: string): string {
  const normalized = normalizeHexColor(rawHex) ?? ACCENT_PRESETS[0].swatchLight;
  const [r, g, b] = hexToRgb(normalized);
  const [h, s, l] = rgbToHsl(r, g, b);
  const softS = Math.min(s * 0.46, 0.38);
  const softL = Math.max(0.36, Math.min(0.56, l));
  return rgbToHex(...hslToRgb(h, softS, softL));
}

export function ambientTintSeed(rawHex: string): string {
  const normalized = normalizeHexColor(rawHex) ?? ACCENT_PRESETS[0].swatchLight;
  const [r, g, b] = hexToRgb(normalized);
  const [h, s] = rgbToHsl(r, g, b);
  // Clamp saturation and normalize lightness so even neon/very-dark custom colors produce
  // cohesive, tasteful surface tints in both light and dark modes.
  const clampedS = Math.min(Math.max(s, 0.12), 0.72);
  return rgbToHex(...hslToRgb(h, clampedS, 0.5));
}

export function tintLightSurfaces(
  base: Record<string, string>,
  tintHex: string,
  strength: number,
): Record<string, string> {
  const s = (ratio: number) => ratio * strength;
  return {
    ...base,
    background: mixHex(base.background, tintHex, s(0.085)),
    sidebar: mixHex(base.sidebar, tintHex, s(0.105)),
    card: mixHex(base.card, tintHex, s(0.035)),
    popover: mixHex(base.popover, tintHex, s(0.045)),
    secondary: mixHex(base.secondary, tintHex, s(0.12)),
    muted: mixHex(base.muted, tintHex, s(0.11)),
    "muted-foreground": mixHex(base["muted-foreground"], tintHex, s(0.06)),
    "sidebar-accent": mixHex(base["sidebar-accent"], tintHex, s(0.14)),
    border: mixHex(base.border, tintHex, s(0.16)),
    "sidebar-border": mixHex(base["sidebar-border"], tintHex, s(0.16)),
    input: mixHex(base.input, tintHex, s(0.16)),
  };
}

export function tintDarkSurfaces(
  base: Record<string, string>,
  tintHex: string,
  strength: number,
): Record<string, string> {
  const s = (ratio: number) => ratio * strength;
  return {
    ...base,
    background: mixHex(base.background, tintHex, s(0.105)),
    sidebar: mixHex(base.sidebar, tintHex, s(0.125)),
    card: mixHex(base.card, tintHex, s(0.095)),
    popover: mixHex(base.popover, tintHex, s(0.115)),
    secondary: mixHex(base.secondary, tintHex, s(0.145)),
    muted: mixHex(base.muted, tintHex, s(0.125)),
    "muted-foreground": mixHex(base["muted-foreground"], tintHex, s(0.08)),
    "sidebar-accent": mixHex(base["sidebar-accent"], tintHex, s(0.16)),
    border: mixHex(base.border, tintHex, s(0.19)),
    "sidebar-border": mixHex(base["sidebar-border"], tintHex, s(0.19)),
    input: mixHex(base.input, tintHex, s(0.19)),
  };
}

/** Resolves the raw `#rrggbb` seed hex representing the user's selected accent source. */
export function resolveAccentSeedHex(
  accent: AccentColor,
  systemAccentHex?: string | null,
  customAccentHex?: string | null,
): string {
  if (accent === "system") {
    return normalizeHexColor(systemAccentHex) ?? ACCENT_PRESETS[0].swatchLight;
  }
  if (accent === "custom") {
    return normalizeHexColor(customAccentHex) ?? DEFAULT_CUSTOM_ACCENT_HEX;
  }
  const preset = ACCENT_PRESETS.find((p) => p.id === accent) ?? ACCENT_PRESETS[0];
  return preset.swatchLight;
}

export function buildExplorerTheme(
  pref: ThemePreference,
  accent: AccentColor,
  fontFamily: FontFamilyPreference = "bundled",
  systemAccentHex?: string | null,
  customAccentHex?: string | null,
  colorStyle: ColorStyle = "vibrant",
) {
  const darkBaseRaw = pref === "dark-gray" ? { ...BASE_DARK, ...DARK_GRAY_SURFACE } : BASE_DARK;
  const seedHex = resolveAccentSeedHex(accent, systemAccentHex, customAccentHex);

  let lightBase: Record<string, string> = BASE_LIGHT;
  let darkBase: Record<string, string> = darkBaseRaw;
  let palette: DerivedAccentPalette;

  if (colorStyle === "monochrome") {
    palette = MONOCHROME_ACCENT;
  } else if (colorStyle === "soft") {
    const softSeed = softenHex(seedHex);
    const tint = ambientTintSeed(softSeed);
    lightBase = tintLightSurfaces(BASE_LIGHT, tint, 0.35);
    darkBase = tintDarkSurfaces(darkBaseRaw, tint, 0.35);
    const derived = deriveAccentPaletteFromHex(softSeed, darkBase.card);
    palette = {
      ...derived,
      light: {
        ...derived.light,
        accent: mixHex(lightBase.card, softSeed, 0.11),
      },
      dark: {
        ...derived.dark,
        accent: mixHex(darkBase.card, softSeed, 0.18),
      },
    };
  } else if (colorStyle === "ambient") {
    const tint = ambientTintSeed(seedHex);
    lightBase = tintLightSurfaces(BASE_LIGHT, tint, 1.0);
    darkBase = tintDarkSurfaces(darkBaseRaw, tint, 1.0);
    const presetMatch =
      accent !== "system" && accent !== "custom"
        ? ACCENT_PRESETS.find((p) => p.id === accent)
        : null;
    const basePalette = presetMatch ?? deriveAccentPaletteFromHex(seedHex, darkBase.card);
    palette = {
      ...basePalette,
      light: {
        ...basePalette.light,
        accent: mixHex(lightBase.card, seedHex, 0.17),
      },
      dark: {
        ...basePalette.dark,
        accent: mixHex(darkBase.card, seedHex, 0.28),
      },
    };
  } else {
    // "vibrant" — clean neutral surfaces with vivid, high-clarity accent tokens.
    const darkSurface = darkBaseRaw.card;
    const normalizedSystem = accent === "system" ? normalizeHexColor(systemAccentHex) : null;
    const normalizedCustom = accent === "custom" ? normalizeHexColor(customAccentHex) : null;
    if (accent === "system" && normalizedSystem) {
      palette = deriveAccentPaletteFromHex(normalizedSystem, darkSurface);
    } else if (accent === "custom") {
      palette = deriveAccentPaletteFromHex(
        normalizedCustom ?? DEFAULT_CUSTOM_ACCENT_HEX,
        darkSurface,
      );
    } else {
      palette = ACCENT_PRESETS.find((p) => p.id === accent) ?? ACCENT_PRESETS[0];
    }
  }

  const fontSans = resolveThemeFontStack(fontFamily);

  return {
    cssVars: {
      theme: fontSans ? { ...BASE_THEME_VARS, "font-sans": fontSans } : BASE_THEME_VARS,
      light: {
        ...lightBase,
        ...palette.light,
      },
      dark: {
        ...darkBase,
        ...palette.dark,
      },
    },
  };
}
