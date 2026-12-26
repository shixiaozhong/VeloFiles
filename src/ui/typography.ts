// Global UI typography helpers: bundled Noto Sans SC Variable font, font-family stack
// resolution, and native NSH `setFontScale()` global text scaling across all components.
import { fontScale, setFontScale, signal } from "nsh";
import type { TextStyle } from "nsh";
import { font } from "shadcn-nsh/theme";
import bundledNotoSansSc from "../../assets/fonts/NotoSansSC-Variable.ttf";

/** Family name registered before the first frame by NSH from the bundled Noto Sans SC Variable TTF. */
export const BUNDLED_FONT_FAMILY: string = bundledNotoSansSc;

export type FontFamilyPreference = "bundled" | "system" | (string & {});
export type FontSizePreference = "system" | number;

export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 12;
export const MAX_FONT_SIZE = 18;
export const FONT_SIZE_PRESETS = [12, 13, 14, 15, 16, 18] as const;

// Desktop sizes before native font scaling. Each role borrows the active
// preset's weight and tracking, including on a live design switch.
const TYPE_SCALE = {
  caption: { role: "caption", size: 11, line: 16 },
  detail: { role: "detail", size: 12, line: 16 },
  body: { role: "body", size: 13, line: 18 },
  control: { role: "label", size: 13, line: 18 },
  section: { role: "title", size: 14, line: 20 },
  page: { role: "headline", size: 18, line: 26 },
  display: { role: "display", size: 20, line: 28 },
} as const;

export type TextVariant = keyof typeof TYPE_SCALE | "setting";

// shadcn-nsh reads these tokens for built-in controls, including Picker.
export const desktopTypeTokens: Record<string, string> = {};
for (const { role, size, line } of Object.values(TYPE_SCALE)) {
  desktopTypeTokens[`text-${role}`] = `${size}px`;
  desktopTypeTokens[`text-${role}--line-height`] = `${line}px`;
}

export function textMetrics(variant: TextVariant = "body", classes = "") {
  const { role, size, line } = TYPE_SCALE[variant === "setting" ? "control" : variant];
  const style: TextStyle & { fontSize: number } = { fontSize: size, letterSpacing: font.letterSpacing(role) };
  // Keep deliberate emphasis, e.g. selected tabs and medium settings labels.
  if (!/\bfont-(normal|medium|semibold|bold)\b/.test(classes)) {
    style.fontWeight = variant === "setting" ? 500 : font.weight(role);
  }
  if (!classes.includes("leading-")) style.lineHeight = line;
  return style;
}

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
