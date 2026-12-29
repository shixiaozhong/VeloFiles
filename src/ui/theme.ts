import {
  defineTheme, parseCssColorToRgba, selectTheme, withSystemAccent,
  type AppTheme, type ThemePatch,
} from "shadcn-nsh/theme";
import apple from "shadcn-nsh/themes/apple";
import hero from "shadcn-nsh/themes/heroui";
import material from "shadcn-nsh/themes/material";
import gallery from "shadcn-nsh/themes/nsh-gallery";
import shadcn from "shadcn-nsh/themes/shadcn";
import winui from "shadcn-nsh/themes/winui";
import {
  ambientTintSeed, buildExplorerTheme, DARK_GRAY_SURFACE, resolveAccentSeedHex, softenHex,
  tintDarkSurfaces, tintLightSurfaces, type AccentColor, type ColorStyle, type ThemePreference,
} from "./themes";
import { desktopTypeTokens, resolveThemeFontStack, type FontFamilyPreference } from "./typography";

export const DESIGNS = ["winui", "material", "heroui", "shadcn", "apple", "classic"] as const;
export type DesignTheme = (typeof DESIGNS)[number];
export const DEFAULT_DESIGN: DesignTheme = "winui";
export function isDesignTheme(value: unknown): value is DesignTheme {
  return typeof value === "string" && DESIGNS.some((id) => id === value);
}

const presets = { winui, classic: gallery, apple, shadcn, material, heroui: hero };

const controlOverrides: Partial<Record<DesignTheme, ThemePatch["controls"]>> = {
  classic: {
    list: { item: { hover: "muted", selected: "accent", selectedHover: "accent" } },
    slider: {
      thumb: {
        size: { pointer: 18 },
        dragging: { pointer: 20 },
        shadow: "0 1px 2px oklch(from {scrim} l c h / 0.28), 0 2px 4px oklch(from {scrim} l c h / 0.18)",
      },
    },
  },
  shadcn: { slider: { thumb: { edge: "border" } } },
  // HeroUI's stock rail is as tall as the thumb and shares its edge color.
  heroui: {
    slider: {
      height: { pointer: 6, touch: 8 },
      band: { pointer: 28 },
      thumb: { edge: "border" },
    },
  },
};

type Palette = Record<string, string>;
const classic = buildExplorerTheme("system", "blue").cssVars;
export function previewPalette(id: DesignTheme, scheme: "light" | "dark"): Palette {
  return id === "classic" ? classic[scheme] : presets[id].theme.cssVars[scheme];
}

function hex(value: string) {
  return "#" + parseCssColorToRgba(value).slice(0, 3)
    .map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

// Keep non-library roles out of the control palette. They belong to the NSH
// class tokens and must be added AFTER accent derivation recompiles the theme.
function explorerRoles(p: Palette, original: Palette, isClassic: boolean): Palette {
  if (isClassic) return { ...original, ...p };
  const roles: Palette = {};
  for (const key of Object.keys(original)) {
    if (["folder", "code", "media", "archive", "official"].includes(key)) {
      roles[key] = original[key];
    }
  }
  return {
    ...p, ...roles, sidebar: p.background, "sidebar-foreground": p.foreground,
    "sidebar-primary": p.primary, "sidebar-primary-foreground": p["primary-foreground"],
    "sidebar-accent": p.muted, "sidebar-accent-foreground": p.foreground,
    "sidebar-border": p.border, "sidebar-ring": p.ring,
  };
}

function coreOverrides(colors: Palette) {
  const result: Palette = {};
  for (const [key, value] of Object.entries(colors)) {
    if (key in winui.spec.tokens.light || (key.endsWith("-foreground") && !key.startsWith("sidebar-"))) {
      result[key] = value;
    }
  }
  return result;
}

export function resolveDesignTheme(
  id: DesignTheme, mode: ThemePreference, accent: AccentColor, family: FontFamilyPreference,
  systemHex: string | null | undefined, customHex: string, style: ColorStyle,
): AppTheme {
  const base = presets[id];
  const legacy = id === "classic";
  const original = legacy || style === "monochrome"
    ? buildExplorerTheme(mode, accent, family, systemHex, customHex, style).cssVars
    : classic;
  const seed = accent === "theme" ? hex(base.theme.cssVars.light.primary)
    : resolveAccentSeedHex(accent, systemHex, customHex);
  const color = style === "soft" ? softenHex(seed)
    : accent === "theme" ? (base.spec.accent === "system" ? systemHex : null) : seed;
  const source = !legacy && color && style !== "monochrome"
    ? withSystemAccent(defineTheme({ extends: base.spec, id, label: base.label, accent: "system" }), color)
    : base;

  function overrides(scheme: "light" | "dark") {
    const old = original[scheme];
    if (legacy) return { ...coreOverrides(old), line: old.border, "primary-ink": old.primary };
    const dark = scheme === "dark";
    const palette: Palette = dark && mode === "dark-gray" ? coreOverrides(DARK_GRAY_SURFACE) : {};
    if (style === "monochrome") {
      return { ...palette, primary: old.primary, "primary-foreground": old["primary-foreground"],
        "primary-ink": old.primary, ring: old.ring, accent: old.accent };
    }
    if (style === "ambient" || style === "soft") {
      const surfaces = { ...source.theme.cssVars[scheme], ...palette };
      const rgb: Palette = {};
      for (const key of ["background", "card", "popover", "secondary", "muted", "muted-foreground", "border", "input"]) {
        rgb[key] = hex(surfaces[key]);
      }
      rgb.sidebar = rgb.background;
      rgb["sidebar-border"] = rgb.border;
      rgb["sidebar-accent"] = rgb.muted;
      const tint = dark ? tintDarkSurfaces : tintLightSurfaces;
      return coreOverrides(tint(rgb, ambientTintSeed(color ?? seed), style === "soft" ? 0.35 : 1));
    }
    return palette;
  }

  // The app watches system accent changes. Freeze this resolved accent so
  // shadcn-nsh's system watcher cannot recompile away the extra roles.
  const resolved = defineTheme({
    id, label: legacy ? "VeloFiles Classic" : base.label, extends: source.spec, accent: "theme",
    controls: controlOverrides[id],
    tokens: {
      light: overrides("light"), dark: overrides("dark"),
      font: { sans: resolveThemeFontStack(family) ?? "system-ui" },
      ...(legacy ? { radius: { control: 6, container: 8, modal: 8 } } : {}),
    },
  });
  const vars = resolved.theme.cssVars;
  const cssVars = {
    theme: { ...vars.theme, ...desktopTypeTokens },
    light: explorerRoles(vars.light, original.light, legacy),
    dark: explorerRoles(vars.dark, original.dark, legacy),
  };
  return { ...resolved, theme: { ...resolved.theme, cssVars } };
}

export function applyDesignTheme(...args: Parameters<typeof resolveDesignTheme>) {
  selectTheme(resolveDesignTheme(...args));
}
