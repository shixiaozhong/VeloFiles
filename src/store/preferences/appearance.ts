import { accentColor as systemAccentColor, batch, setColorScheme } from "nsh";
import { declareWindowBackdrop } from "shadcn-nsh/theme";
import { OsShell } from "os-shell";
import { applyLanguagePreference, type LanguagePreference } from "../../i18n";
import {
  applyUiFontFamily,
  applyUiFontSize,
  applyDesignTheme,
  type DesignTheme,
  DEFAULT_FONT_SIZE,
  normalizeFontSizePreference,
  normalizeHexColor,
  type AccentColor,
  type ColorStyle,
  type FontFamilyPreference,
  type FontSizePreference,
  type ThemePreference,
} from "../../ui";
import type { WindowBackdropPreference } from "./model";
import {
  _sidebarOpen,
  _detailsOpen,
  _sidebarWidth,
  _detailsWidth,
  _designTheme,
  _themePref,
  _accentColor,
  _customAccentColor,
  _colorStyle,
  _languagePref,
  _fontFamilyPref,
  _fontSizePref,
  _systemFonts,
  _systemFontsLoading,
  _systemFontsLoaded,
  _windowBackdrop,
  _nativeWindowBackdrop,
  _surfaceBackdropTranslucent,
} from "./state";
import { persistPrefs } from "./persistence";

let _backdropStageRaf1: number | null = null;
let _backdropStageRaf2: number | null = null;
let _backdropStageFallback: ReturnType<typeof setTimeout> | null = null;

function cancelBackdropStaging() {
  if (_backdropStageRaf1 !== null) {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(_backdropStageRaf1);
    _backdropStageRaf1 = null;
  }
  if (_backdropStageRaf2 !== null) {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(_backdropStageRaf2);
    _backdropStageRaf2 = null;
  }
  if (_backdropStageFallback !== null) {
    clearTimeout(_backdropStageFallback);
    _backdropStageFallback = null;
  }
}

function scheduleAfterTwoFrames(cb: () => void) {
  if (typeof requestAnimationFrame !== "function") {
    cb();
    return;
  }
  let fired = false;
  const runOnce = () => {
    if (fired) return;
    fired = true;
    cancelBackdropStaging();
    cb();
  };
  // Safety fallback when rAF is paused (e.g. hidden/minimized window or headless tests).
  _backdropStageFallback = setTimeout(runOnce, 80);
  _backdropStageRaf1 = requestAnimationFrame(() => {
    _backdropStageRaf1 = null;
    _backdropStageRaf2 = requestAnimationFrame(() => {
      _backdropStageRaf2 = null;
      runOnce();
    });
  });
}

export function applyWindowBackdropTransition(next: WindowBackdropPreference) {
  declareWindowBackdrop(next);
  cancelBackdropStaging();
  const currentNative = _nativeWindowBackdrop();
  const currentTranslucent = _surfaceBackdropTranslucent();

  if (next === "none") {
    // Switching to Solid ("none"):
    // 1. Paint the UI shell 100% opaque immediately while DWM Mica is still active.
    // 2. Wait two DWM frames so the opaque swap-chain frame is presented & composed before
    //    turning off DWMWA_SYSTEMBACKDROP_TYPE, eliminating the 1-frame transparent flash.
    batch(() => {
      _windowBackdrop.set("none");
      _surfaceBackdropTranslucent.set(false);
    });
    if (currentNative !== "none") {
      if (currentTranslucent) {
        scheduleAfterTwoFrames(() => {
          if (_windowBackdrop() === "none") {
            _nativeWindowBackdrop.set("none");
          }
        });
      } else {
        _nativeWindowBackdrop.set("none");
      }
    }
    return;
  }

  // Switching to Mica ("window") or Mica Alt ("sidebar"):
  if (currentNative === "none") {
    // 1. Turn on DWM backdrop first behind our still-opaque UI shell.
    // 2. Reveal translucent surfaces after two DWM frames once Mica is active.
    batch(() => {
      _windowBackdrop.set(next);
      _nativeWindowBackdrop.set(next);
      _surfaceBackdropTranslucent.set(false);
    });
    scheduleAfterTwoFrames(() => {
      if (_windowBackdrop() !== "none") {
        _surfaceBackdropTranslucent.set(true);
      }
    });
    return;
  }

  // Both previous and target backdrops are translucent (or rapid toggle back before DWM disabled).
  batch(() => {
    _windowBackdrop.set(next);
    _nativeWindowBackdrop.set(next);
    _surfaceBackdropTranslucent.set(true);
  });
}

export function applyAppearance(
  pref: ThemePreference,
  accent: AccentColor,
  fontFamily: FontFamilyPreference = _fontFamilyPref(),
  customHex: string = _customAccentColor(),
  style: ColorStyle = _colorStyle(),
) {
  batch(() => {
    declareWindowBackdrop(_windowBackdrop());
    applyUiFontFamily(fontFamily);
    applyDesignTheme(_designTheme(), pref, accent, fontFamily, systemAccentColor(), customHex, style);
    setColorScheme(pref === "dark-gray" ? "dark" : pref);
  });
}

/** Applies the currently selected theme, accent color, color style, font family, and font size. */
export function applyCurrentAppearance() {
  applyAppearance(
    _themePref(),
    _accentColor(),
    _fontFamilyPref(),
    _customAccentColor(),
    _colorStyle(),
  );
  applyUiFontSize(_fontSizePref());
}

export const sidebarOpen = () => _sidebarOpen();
export const detailsOpen = () => _detailsOpen();
export const sidebarWidth = () => _sidebarWidth();
export const detailsWidth = () => _detailsWidth();
export const designTheme = () => _designTheme();
export const themePref = () => _themePref();
export const accentColor = () => _accentColor();
export const customAccentColor = () => _customAccentColor();
export const colorStyle = () => _colorStyle();
export const languagePref = () => _languagePref();
export const fontFamilyPref = () => _fontFamilyPref();
export const fontSizePref = () => _fontSizePref();
export const systemFonts = () => _systemFonts();
export const systemFontsLoading = () => _systemFontsLoading();
export const systemFontsLoaded = () => _systemFontsLoaded();
export const windowBackdrop = () => _windowBackdrop();
export const nativeWindowBackdrop = () => _nativeWindowBackdrop();
export const surfaceBackdropTranslucent = () => _surfaceBackdropTranslucent();

export function setDesignTheme(design: DesignTheme) {
  if (_designTheme() === design) return;
  batch(() => {
    _designTheme.set(design);
    applyCurrentAppearance();
  });
  persistPrefs();
}

export function setThemePreference(pref: ThemePreference) {
  if (_themePref() === pref) return;
  batch(() => {
    _themePref.set(pref);
    applyAppearance(pref, _accentColor());
  });
  persistPrefs();
}

export function setAccentColor(accent: AccentColor) {
  if (_accentColor() === accent) return;
  batch(() => {
    _accentColor.set(accent);
    applyAppearance(_themePref(), accent);
  });
  persistPrefs();
}

export function setCustomAccentColor(
  rawHex: string,
  options: { select?: boolean; persist?: boolean } = {},
) {
  const normalized = normalizeHexColor(rawHex);
  if (!normalized) return;
  const select = options.select ?? true;
  const shouldPersist = options.persist ?? true;
  const nextAccent: AccentColor = select ? "custom" : _accentColor();
  if (_customAccentColor() === normalized && _accentColor() === nextAccent) {
    if (shouldPersist) persistPrefs();
    return;
  }
  batch(() => {
    _customAccentColor.set(normalized);
    if (select) _accentColor.set("custom");
    applyAppearance(_themePref(), nextAccent, _fontFamilyPref(), normalized, _colorStyle());
  });
  if (shouldPersist) persistPrefs();
}

export function setColorStyle(style: ColorStyle) {
  if (_colorStyle() === style) return;
  batch(() => {
    _colorStyle.set(style);
    applyAppearance(_themePref(), _accentColor(), _fontFamilyPref(), _customAccentColor(), style);
  });
  persistPrefs();
}

export function setLanguagePreference(pref: LanguagePreference) {
  if (_languagePref() === pref) return;
  batch(() => {
    _languagePref.set(pref);
    applyLanguagePreference(pref);
  });
  persistPrefs();
}

export function setFontFamilyPreference(pref: FontFamilyPreference) {
  const normalized = pref.trim() || "bundled";
  if (_fontFamilyPref() === normalized) return;
  batch(() => {
    _fontFamilyPref.set(normalized);
    applyAppearance(_themePref(), _accentColor(), normalized);
  });
  persistPrefs();
}

export function setFontSizePreference(pref: FontSizePreference) {
  const normalized = normalizeFontSizePreference(pref);
  if (_fontSizePref() === normalized) return;
  batch(() => {
    _fontSizePref.set(normalized);
    applyUiFontSize(normalized);
  });
  persistPrefs();
}

export function resetTypographyPreferences() {
  batch(() => {
    _fontFamilyPref.set("bundled");
    _fontSizePref.set(DEFAULT_FONT_SIZE);
    applyUiFontSize(DEFAULT_FONT_SIZE);
    applyAppearance(_themePref(), _accentColor(), "bundled");
  });
  persistPrefs();
}

export async function loadSystemFonts(force = false): Promise<string[]> {
  if (!force && (_systemFontsLoaded() || _systemFontsLoading())) {
    return _systemFonts();
  }
  _systemFontsLoading.set(true);
  try {
    const list = await OsShell.systemFonts();
    batch(() => {
      _systemFonts.set(list);
      _systemFontsLoaded.set(true);
    });
    return list;
  } catch {
    return _systemFonts();
  } finally {
    _systemFontsLoading.set(false);
  }
}

export function setWindowBackdrop(backdrop: WindowBackdropPreference) {
  applyWindowBackdropTransition(backdrop);
  persistPrefs();
}

export function toggleSidebar() {
  _sidebarOpen.update((v) => !v);
  persistPrefs();
}

export function toggleDetailsPane() {
  _detailsOpen.update((v) => !v);
}

export function setSidebarWidth(w: number) {
  _sidebarWidth.set(w);
  persistPrefs();
}

export function setDetailsWidth(w: number) {
  _detailsWidth.set(w);
  persistPrefs();
}
