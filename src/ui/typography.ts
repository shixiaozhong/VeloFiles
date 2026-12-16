// Global UI typography helpers: bundled Noto Sans SC Variable font, font-family stack
// resolution, and native NSH `setFontScale()` global text scaling across all components.
import { fontScale, setFontScale, signal } from "nsh";
import bundledNotoSansSc from "../../assets/fonts/NotoSansSC-Variable.ttf";

/** Family name registered before the first frame by NSH from the bundled Noto Sans SC Variable TTF. */
export const BUNDLED_FONT_FAMILY: string = bundledNotoSansSc;

export type FontFamilyPreference = "bundled" | "system" | (string & {});
export type FontSizePreference = "system" | number;

export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 12;
export const MAX_FONT_SIZE = 18;
export const FONT_SIZE_PRESETS = [12, 13, 14, 15, 16, 18] as const;

const _uiFontSize = signal<FontSizePreference>(DEFAULT_FONT_SIZE);
const _uiFontFamily = signal<FontFamilyPreference>("bundled");

export const uiFontSize = () => _uiFontSize();
export const uiFontScale = () => fontScale();
export const uiFontFamily = () => _uiFontFamily();

export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_FONT_SIZE;
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(size)));
}

export function normalizeFontSizePreference(value: unknown): FontSizePreference {
  if (value === "system") return "system";
  if (typeof value === "number" && Number.isFinite(value)) {
    return clampFontSize(value);
  }
  return DEFAULT_FONT_SIZE;
}

export function fontScaleForPreference(pref: FontSizePreference): number | "system" {
  if (pref === "system") return "system";
  return clampFontSize(pref) / DEFAULT_FONT_SIZE;
}

export function applyUiFontSize(pref: FontSizePreference) {
  const normalized = normalizeFontSizePreference(pref);
  _uiFontSize.set(normalized);
  setFontScale(fontScaleForPreference(normalized));
}

export function applyUiFontFamily(pref: FontFamilyPreference) {
  _uiFontFamily.set(pref.trim() || "bundled");
}

export function quoteFontFamily(name: string): string {
  const clean = name.trim().replace(/["']/g, "");
  if (!clean) return "";
  return /\s/.test(clean) ? `'${clean}'` : clean;
}

/**
 * Builds the `font-sans` theme variable value:
 * - `"bundled"`: bundled Noto Sans SC Variable (continuous 100–900 weights, zero CJK fallback gaps)
 * - `"system"`: omits override so NSH uses the OS default system UI font
 * - custom system font: prioritizes that family and falls back to bundled Noto Sans SC for CJK
 */
export function resolveThemeFontStack(pref: FontFamilyPreference): string | undefined {
  const trimmed = pref.trim();
  const bundled = quoteFontFamily(BUNDLED_FONT_FAMILY);
  if (!trimmed || trimmed === "bundled") {
    return bundled ? `${bundled}, sans-serif` : undefined;
  }
  if (trimmed === "system") {
    return undefined;
  }
  const chosen = quoteFontFamily(trimmed);
  if (!chosen) return bundled ? `${bundled}, sans-serif` : undefined;
  if (chosen.toLowerCase() === bundled.toLowerCase()) {
    return `${chosen}, sans-serif`;
  }
  return bundled ? `${chosen}, ${bundled}, sans-serif` : `${chosen}, sans-serif`;
}

/**
 * Returns a CSS font fallback stack for `<Text>`/`<Input>` when a custom system font is
 * selected, preserving bundled Noto Sans SC as the CJK fallback behind Latin-only fonts.
 */
export function resolveCustomFontFallback(pref: FontFamilyPreference): string | undefined {
  const trimmed = pref.trim();
  if (!trimmed || trimmed === "bundled" || trimmed === "system") {
    return undefined;
  }
  return resolveThemeFontStack(trimmed);
}

/** Extracts base Tailwind fontSize/lineHeight from a class string. */
export function parseBaseTextMetrics(className?: string): { fontSize: number; lineHeight: number } {
  const cls = className ?? "";
  const arbitrary = /\btext-\[(\d+(?:\.\d+)?)px\]/.exec(cls);
  if (arbitrary) {
    const fs = Number(arbitrary[1]);
    return { fontSize: fs, lineHeight: Math.round(fs * 1.4) };
  }
  if (/\btext-2xl\b/.test(cls)) return { fontSize: 24, lineHeight: 32 };
  if (/\btext-xl\b/.test(cls)) return { fontSize: 20, lineHeight: 28 };
  if (/\btext-lg\b/.test(cls)) return { fontSize: 18, lineHeight: 26 };
  if (/\btext-base\b/.test(cls)) return { fontSize: 16, lineHeight: 24 };
  if (/\btext-xs\b/.test(cls)) return { fontSize: 12, lineHeight: 16 };
  if (/\btext-sm\b/.test(cls)) return { fontSize: 14, lineHeight: 20 };
  return { fontSize: 14, lineHeight: 20 };
}
