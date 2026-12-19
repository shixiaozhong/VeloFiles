// Appearance settings section (language, theme, accent color, window backdrop, typography, file icons).
import {
  accentColor as systemAccentColor,
  colorScheme,
  computed,
  fontScale,
  List,
  signal,
  View,
} from "nsh";
import {
  Button as BaseButton,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  Switch,
} from "nsh/base";
import { localizedAccentLabel, t, type LanguagePreference } from "../../i18n";
import {
  accentColor,
  BUNDLED_FONT_FAMILY,
  colorStyle,
  customAccentColor,
  DEFAULT_FONT_SIZE,
  FONT_SIZE_PRESETS,
  fontFamilyPref,
  fontSizePref,
  iconStyle,
  languagePref,
  loadSystemFonts,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  resetTypographyPreferences,
  setAccentColor,
  setColorStyle,
  setCustomAccentColor,
  setFontFamilyPreference,
  setFontSizePreference,
  setIconStyle,
  setLanguagePreference,
  setSmoothScrolling,
  setThemePreference,
  setWindowBackdrop,
  smoothScrolling,
  systemFonts,
  systemFontsLoading,
  themePref,
  windowBackdrop,
  type IconStyle,
  type ThemePreference,
  type WindowBackdropPreference,
} from "../../store";
import {
  ACCENT_PRESETS,
  Badge,
  Button,
  clampFontSize,
  COLOR_STYLES,
  deriveAccentPaletteFromHex,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MOTION_CLASSES,
  normalizeHexColor,
  quoteFontFamily,
  Separator,
  Text,
  type ColorStyle,
  type IconName,
} from "../../ui";
import { OptionChip, SettingCard, SETTINGS_KEYWORDS, type ShowCardFn } from "./settingsShared";

const LANGUAGE_OPTIONS: {
  id: LanguagePreference;
  label: () => string;
  a11y: () => string;
  testID: string;
}[] = [
  {
    id: "system",
    label: () => t("settings.language.system"),
    a11y: () => t("settings.language.systemA11y"),
    testID: "lang-option-system",
  },
  {
    id: "en",
    label: () => t("settings.language.en"),
    a11y: () => t("settings.language.enA11y"),
    testID: "lang-option-en",
  },
  {
    id: "zh-CN",
    label: () => t("settings.language.zhCN"),
    a11y: () => t("settings.language.zhCNA11y"),
    testID: "lang-option-zh-CN",
  },
];

const APPEARANCE_OPTIONS: {
  id: ThemePreference;
  label: () => string;
  a11y: () => string;
  icon: IconName;
}[] = [
  { id: "system", label: () => t("settings.theme.system"), a11y: () => t("settings.theme.systemA11y"), icon: "monitor" },
  { id: "light", label: () => t("settings.theme.light"), a11y: () => t("settings.theme.lightA11y"), icon: "sun" },
  { id: "dark", label: () => t("settings.theme.dark"), a11y: () => t("settings.theme.darkA11y"), icon: "moon" },
  { id: "dark-gray", label: () => t("settings.theme.darkGray"), a11y: () => t("settings.theme.darkGrayA11y"), icon: "contrast" },
];

const BACKDROP_OPTIONS: { id: WindowBackdropPreference; label: () => string; a11y: () => string }[] = [
  { id: "window", label: () => t("settings.backdrop.mica"), a11y: () => t("settings.backdrop.micaA11y") },
  { id: "sidebar", label: () => t("settings.backdrop.micaAlt"), a11y: () => t("settings.backdrop.micaAltA11y") },
  { id: "popover", label: () => t("settings.backdrop.acrylic"), a11y: () => t("settings.backdrop.acrylicA11y") },
  { id: "none", label: () => t("settings.backdrop.solid"), a11y: () => t("settings.backdrop.solidA11y") },
];

const CUSTOM_QUICK_SWATCH_ROWS: readonly (readonly string[])[] = [
  ["#0284c7", "#4f46e5", "#7c3aed", "#db2777"],
  ["#dc2626", "#d97706", "#059669", "#0d9488"],
];

function colorStyleLabel(style: ColorStyle): string {
  switch (style) {
    case "vibrant":
      return t("settings.colorStyle.vibrant");
    case "ambient":
      return t("settings.colorStyle.ambient");
    case "soft":
      return t("settings.colorStyle.soft");
    case "monochrome":
      return t("settings.colorStyle.monochrome");
  }
}

function colorStyleDesc(style: ColorStyle): string {
  switch (style) {
    case "vibrant":
      return t("settings.colorStyle.vibrantDesc");
    case "ambient":
      return t("settings.colorStyle.ambientDesc");
    case "soft":
      return t("settings.colorStyle.softDesc");
    case "monochrome":
      return t("settings.colorStyle.monochromeDesc");
  }
}

export function SettingsAppearanceSection(props: { showCard: ShowCardFn }) {
  const isDark = () => colorScheme() === "dark";
  const systemAccentHex = () => normalizeHexColor(systemAccentColor());
  const systemAccentSwatch = () => {
    const hex = systemAccentHex();
    if (!hex) {
      return isDark() ? ACCENT_PRESETS[0].swatchDark : ACCENT_PRESETS[0].swatchLight;
    }
    const palette = deriveAccentPaletteFromHex(hex);
    return isDark() ? palette.swatchDark : palette.swatchLight;
  };
  const customAccentSwatch = () => {
    const palette = deriveAccentPaletteFromHex(customAccentColor());
    return isDark() ? palette.swatchDark : palette.swatchLight;
  };
  const customPickerOpen = signal(false);
  const fontPickerOpen = signal(false);
  const fontSearchQuery = signal("");
  const isCustomSystemFont = () =>
    fontFamilyPref() !== "bundled" && fontFamilyPref() !== "system";
  const filteredSystemFonts = computed<string[]>(() => {
    const q = fontSearchQuery().trim().toLowerCase();
    const list = systemFonts();
    if (!q) return list;
    return list.filter((f) => f.toLowerCase().includes(q));
  });
  const toggleFontPicker = () => {
    const next = !fontPickerOpen();
    fontPickerOpen.set(next);
    if (next) {
      void loadSystemFonts();
    }
  };
  const effectiveNumericFontSize = () => {
    const pref = fontSizePref();
    return typeof pref === "number"
      ? pref
      : clampFontSize(Math.round(DEFAULT_FONT_SIZE * fontScale()));
  };
  const fontSizeBadgeLabel = () => {
    const pref = fontSizePref();
    if (pref === "system") {
      return `${Math.round(fontScale() * 100)}% · ${t("settings.typography.sizeSystemBadge")}`;
    }
    return pref === DEFAULT_FONT_SIZE
      ? `${pref}px · ${t("settings.typography.sizeDefaultBadge")}`
      : `${pref}px`;
  };
  const liveTypographyPreviewHeading = () => {
    const themeOpt = APPEARANCE_OPTIONS.find((opt) => opt.id === themePref());
    const themeLabel = themeOpt ? themeOpt.label() : t("settings.theme.system");
    return `${themeLabel} · ${localizedAccentLabel(accentColor())} · VeloFiles 0123456789`;
  };
  const pickIcons = (style: IconStyle) => setIconStyle(style);

  return (
    <>
      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.language)}>
        <SettingCard
          title={t("settings.language.title")}
          description={t("settings.language.desc")}
        >
          <View testID="language-selector" class="flex-row gap-2">
            <Each of={LANGUAGE_OPTIONS} key={(opt) => opt.id}>
              {(opt) => (
                <OptionChip
                  label={opt().label()}
                  a11y={opt().a11y()}
                  testID={opt().testID}
                  selected={languagePref() === opt().id}
                  onPress={() => setLanguagePreference(opt().id)}
                />
              )}
            </Each>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.theme)}>
        <SettingCard
          title={t("settings.theme.title")}
          description={t("settings.theme.desc")}
        >
          <View class="flex-row gap-2">
            <Each of={APPEARANCE_OPTIONS} key={(opt) => opt.id}>
              {(opt) => (
                <OptionChip
                  label={opt().label()}
                  a11y={opt().a11y()}
                  icon={opt().icon}
                  selected={themePref() === opt().id}
                  onPress={() => setThemePreference(opt().id)}
                />
              )}
            </Each>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.accent)}>
        <SettingCard
          title={t("settings.accent.title")}
          description={t("settings.accent.desc")}
        >
          <View class="gap-2">
            <BaseButton
              testID="accent-option-system"
              selected={accentColor() === "system"}
              accessibilityLabel={t("settings.accent.optionA11y", {
                label: localizedAccentLabel("system"),
              })}
              onPress={() => {
                customPickerOpen.set(false);
                setAccentColor("system");
              }}
              class={`h-9 flex-row items-center gap-2 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                accentColor() === "system"
                  ? "border-primary bg-accent/85"
                  : "border-border/80 bg-card/75 hover:bg-muted/80"
              } ${MOTION_CLASSES.hoverWash}`}
            >
              <View
                class="size-3.5 shrink-0 rounded-full border border-border/60"
                style={{ backgroundColor: systemAccentSwatch() }}
              />
              <Text
                class={`flex-1 truncate text-xs ${
                  accentColor() === "system"
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {localizedAccentLabel("system")}
              </Text>
              <Text class="text-[11px] text-muted-foreground tabular-nums">
                {systemAccentHex()
                  ? systemAccentHex()!.toUpperCase()
                  : t("settings.accent.systemFallback")}
              </Text>
              <If when={accentColor() === "system"}>
                <Icon name="check" size={12} tone="primary" />
              </If>
            </BaseButton>
            <View class="flex-row flex-wrap gap-2">
              <Each of={ACCENT_PRESETS} key={(p) => p.id}>
                {(preset) => {
                  const selected = () => accentColor() === preset().id;
                  const label = () => localizedAccentLabel(preset().id);
                  return (
                    <BaseButton
                      selected={selected()}
                      accessibilityLabel={t("settings.accent.optionA11y", { label: label() })}
                      onPress={() => {
                        customPickerOpen.set(false);
                        setAccentColor(preset().id);
                      }}
                      class={`h-9 min-w-[30%] flex-1 flex-row items-center gap-2 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                        selected()
                          ? "border-primary bg-accent/85"
                          : "border-border/80 bg-card/75 hover:bg-muted/80"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <View
                        class="size-3.5 shrink-0 rounded-full border border-border/60"
                        style={{
                          backgroundColor: isDark()
                            ? preset().swatchDark
                            : preset().swatchLight,
                        }}
                      />
                      <Text
                        class={`flex-1 truncate text-xs ${
                          selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {label()}
                      </Text>
                      <If when={selected()}>
                        <Icon name="check" size={12} tone="primary" />
                      </If>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>

            <BaseButton
              testID="accent-option-custom"
              selected={accentColor() === "custom"}
              accessibilityLabel={t("settings.accent.customPickA11y")}
              onPress={() => {
                if (accentColor() !== "custom") {
                  setAccentColor("custom");
                  customPickerOpen.set(true);
                } else {
                  customPickerOpen.update((v) => !v);
                }
              }}
              class={`h-9 flex-row items-center gap-2 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                accentColor() === "custom"
                  ? "border-primary bg-accent/85"
                  : "border-border/80 bg-card/75 hover:bg-muted/80"
              } ${MOTION_CLASSES.hoverWash}`}
            >
              <View
                class="size-3.5 shrink-0 rounded-full border border-border/60"
                style={{ backgroundColor: customAccentSwatch() }}
              />
              <Text
                class={`flex-1 truncate text-xs ${
                  accentColor() === "custom"
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {localizedAccentLabel("custom")}
              </Text>
              <Text class="text-[11px] text-muted-foreground tabular-nums">
                {customAccentColor().toUpperCase()}
              </Text>
              <If when={accentColor() === "custom"}>
                <Icon name="check" size={12} tone="primary" />
              </If>
              <Icon
                name={customPickerOpen() ? "chevron-up" : "chevron-down"}
                size={12}
                tone="muted"
              />
            </BaseButton>

            <If when={customPickerOpen()}>
              <View
                testID="accent-custom-popover"
                class="rounded-xl border border-border bg-card p-3.5"
              >
                <ColorPicker
                  value={customAccentColor()}
                  format="hex"
                  onChange={(e) => {
                    const hex = normalizeHexColor(e.formatted) ?? normalizeHexColor(e.value);
                    if (hex) setCustomAccentColor(hex, { select: true, persist: false });
                  }}
                  onChangeEnd={(e) => {
                    const hex = normalizeHexColor(e.formatted) ?? normalizeHexColor(e.value);
                    if (hex) setCustomAccentColor(hex, { select: true, persist: true });
                  }}
                >
                  <View class="flex-row items-stretch gap-4">
                    {/* Left: 2D Saturation/Brightness canvas + aligned Hue slider */}
                    <View class="flex-1 gap-2.5">
                      <View class="px-2 pt-2 pb-1">
                        <ColorArea
                          accessibilityLabel={t("settings.accent.customAreaA11y")}
                          class="h-36 w-full"
                          panelClass="rounded-lg"
                          thumbClass="size-4 rounded-full border-2 border-white shadow-md focus-visible:outline-2 focus-visible:outline-ring"
                          fillThumb
                        />
                      </View>
                      <ColorSlider
                        colorSpace="hsb"
                        channel="hue"
                        accessibilityLabel={t("settings.accent.customHueA11y")}
                        class="h-5 justify-center px-2"
                        trackClass="h-2.5 rounded-full"
                        thumbClass="size-4 rounded-full border-2 border-white shadow-md focus-visible:outline-2 focus-visible:outline-ring"
                        fillThumb
                      />
                    </View>

                    {/* Right: Live preview + Hex + RGB channels + balanced 4x2 quick swatches */}
                    <View class="w-48 shrink-0 justify-between gap-2.5 pt-2">
                      <View class="gap-2">
                        <View class="flex-row items-center gap-2">
                          <View
                            class="size-8 shrink-0 rounded-md border border-border"
                            style={{ backgroundColor: customAccentColor() }}
                          />
                          <ColorField
                            testID="accent-custom-hex-field"
                            format="hex"
                            accessibilityLabel={t("settings.accent.customHexA11y")}
                            placeholder="#0067C0"
                            class="h-8 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground tabular-nums focus:border-primary"
                          />
                        </View>

                        <View class="flex-row items-center gap-1.5">
                          <View class="flex-1 gap-0.5">
                            <Text class="text-center text-[10px] font-medium text-muted-foreground">
                              R
                            </Text>
                            <ColorField
                              colorSpace="rgb"
                              channel="red"
                              accessibilityLabel="R"
                              class="h-7 w-full rounded-md border border-input bg-background px-1.5 text-center text-xs text-foreground tabular-nums focus:border-primary"
                            />
                          </View>
                          <View class="flex-1 gap-0.5">
                            <Text class="text-center text-[10px] font-medium text-muted-foreground">
                              G
                            </Text>
                            <ColorField
                              colorSpace="rgb"
                              channel="green"
                              accessibilityLabel="G"
                              class="h-7 w-full rounded-md border border-input bg-background px-1.5 text-center text-xs text-foreground tabular-nums focus:border-primary"
                            />
                          </View>
                          <View class="flex-1 gap-0.5">
                            <Text class="text-center text-[10px] font-medium text-muted-foreground">
                              B
                            </Text>
                            <ColorField
                              colorSpace="rgb"
                              channel="blue"
                              accessibilityLabel="B"
                              class="h-7 w-full rounded-md border border-input bg-background px-1.5 text-center text-xs text-foreground tabular-nums focus:border-primary"
                            />
                          </View>
                        </View>
                      </View>

                      <View class="gap-1.5">
                        <Text class="text-[11px] font-medium text-muted-foreground">
                          {t("settings.accent.customSwatchesLabel")}
                        </Text>
                        <View class="gap-2">
                          <Each of={CUSTOM_QUICK_SWATCH_ROWS} key={(_, idx) => `row-${idx}`}>
                            {(row) => (
                              <View class="flex-row items-center justify-between">
                                <Each of={row()} key={(hex) => hex}>
                                  {(hex) => {
                                    const active = () =>
                                      accentColor() === "custom" &&
                                      customAccentColor() === hex();
                                    return (
                                      <BaseButton
                                        accessibilityLabel={hex().toUpperCase()}
                                        selected={active()}
                                        onPress={() =>
                                          setCustomAccentColor(hex(), {
                                            select: true,
                                            persist: true,
                                          })
                                        }
                                        class={`size-7 shrink-0 items-center justify-center rounded-full p-0.5 focus-visible:outline-2 focus-visible:outline-ring ${
                                          active()
                                            ? "border-2 border-primary"
                                            : "border border-transparent hover:border-border"
                                        }`}
                                      >
                                        <View
                                          class="size-full items-center justify-center rounded-full"
                                          style={{ backgroundColor: hex() }}
                                        >
                                          <If when={active()}>
                                            <Icon name="check" size={11} tone="inverse" />
                                          </If>
                                        </View>
                                      </BaseButton>
                                    );
                                  }}
                                </Each>
                              </View>
                            )}
                          </Each>
                        </View>
                      </View>
                    </View>
                  </View>
                </ColorPicker>
              </View>
            </If>

            <If when={colorStyle() === "monochrome"}>
              <Text class="pt-0.5 text-[11px] text-muted-foreground">
                {t("settings.accent.monochromeNote")}
              </Text>
            </If>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.colorStyle)}>
        <View
          testID="color-style-card"
          class="flex-row items-center justify-between gap-4 rounded-xl border border-border bg-background/50 p-4"
        >
          <View class="flex-1 gap-0.5">
            <Text class="text-sm font-semibold text-foreground">
              {t("settings.colorStyle.title")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {colorStyleDesc(colorStyle())}
            </Text>
          </View>
          <Menu
            align="end"
            trigger={
              <BaseButton
                testID="color-style-dropdown"
                accessibilityLabel={t("settings.colorStyle.triggerA11y")}
                class={`h-9 min-w-[116px] flex-row items-center justify-between gap-2 rounded-(--radius) border border-border/80 bg-card/75 px-3 hover:bg-muted/80 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
              >
                <View class="flex-row items-center gap-2">
                  <View class="flex-row items-center gap-0.5">
                    <View class="size-2 rounded-full border border-border/60 bg-background" />
                    <View class="size-2 rounded-full border border-border/60 bg-accent" />
                    <View class="size-2 rounded-full bg-primary" />
                  </View>
                  <Text class="text-xs font-medium text-foreground">
                    {colorStyleLabel(colorStyle())}
                  </Text>
                </View>
                <Icon name="chevron-down" size={12} tone="muted" />
              </BaseButton>
            }
          >
            <Each of={COLOR_STYLES} key={(s) => s}>
              {(style) => (
                <MenuItem
                  label={colorStyleLabel(style())}
                  checked={colorStyle() === style()}
                  onSelect={() => setColorStyle(style())}
                />
              )}
            </Each>
          </Menu>
        </View>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.backdrop)}>
        <SettingCard
          title={t("settings.backdrop.title")}
          description={t("settings.backdrop.desc")}
        >
          <View class="flex-row gap-2">
            <Each of={BACKDROP_OPTIONS} key={(opt) => opt.id}>
              {(opt) => (
                <OptionChip
                  label={opt().label()}
                  a11y={opt().a11y()}
                  selected={windowBackdrop() === opt().id}
                  onPress={() => setWindowBackdrop(opt().id)}
                />
              )}
            </Each>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.typography)}>
        <SettingCard
          title={t("settings.typography.title")}
          description={t("settings.typography.desc")}
          right={
            <Button
              label={t("settings.typography.reset")}
              variant="ghost"
              size="xs"
              testID="typography-reset-btn"
              disabled={
                fontFamilyPref() === "bundled" && fontSizePref() === DEFAULT_FONT_SIZE
              }
              onPress={resetTypographyPreferences}
            />
          }
        >
          <View class="gap-3">
            {/* Font Family selector */}
            <View class="gap-2">
              <Text class="text-xs font-medium text-muted-foreground">
                {t("settings.typography.fontFamily")}
              </Text>
              <View testID="font-family-selector" class="flex-row gap-2">
                <OptionChip
                  label={t("settings.typography.bundled")}
                  a11y={t("settings.typography.bundledA11y")}
                  testID="font-option-bundled"
                  selected={fontFamilyPref() === "bundled"}
                  onPress={() => setFontFamilyPreference("bundled")}
                />
                <OptionChip
                  label={t("settings.typography.systemDefault")}
                  a11y={t("settings.typography.systemDefaultA11y")}
                  testID="font-option-system"
                  selected={fontFamilyPref() === "system"}
                  onPress={() => setFontFamilyPreference("system")}
                />
                <OptionChip
                  label={
                    isCustomSystemFont()
                      ? fontFamilyPref()
                      : t("settings.typography.browseSystemFonts")
                  }
                  a11y={t("settings.typography.browseSystemFontsA11y")}
                  icon={fontPickerOpen() ? "chevron-down" : "chevron-right"}
                  testID="font-picker-toggle"
                  selected={isCustomSystemFont()}
                  onPress={toggleFontPicker}
                />
              </View>

              {/* Expandable System Installed Fonts Picker */}
              <If when={fontPickerOpen()}>
                <View
                  testID="system-fonts-panel"
                  class="gap-2 rounded-lg border border-border bg-card p-2.5"
                >
                  <View class="flex-row items-center gap-2">
                    <View class="flex-1">
                      <Input
                        value={fontSearchQuery()}
                        onChange={(v) => fontSearchQuery.set(v)}
                        placeholder={t("settings.typography.searchPlaceholder")}
                        testID="system-font-search"
                        class="h-7 text-xs"
                      />
                    </View>
                    <If when={systemFonts().length > 0}>
                      <Badge
                        label={t("settings.typography.fontCount", {
                          count: filteredSystemFonts().length,
                        })}
                      />
                    </If>
                    <IconButton
                      icon="refresh-cw"
                      size="xs"
                      tooltip={t("settings.typography.refreshFonts")}
                      accessibilityLabel={t("settings.typography.refreshFonts")}
                      disabled={systemFontsLoading()}
                      onPress={() => void loadSystemFonts(true)}
                    />
                  </View>
                  <If
                    when={systemFontsLoading() && systemFonts().length === 0}
                    else={
                      <If
                        when={filteredSystemFonts().length > 0}
                        else={
                          <View class="h-16 items-center justify-center">
                            <Text class="text-xs text-muted-foreground">
                              {t("settings.typography.noMatchingFonts", {
                                query: fontSearchQuery().trim(),
                              })}
                            </Text>
                          </View>
                        }
                      >
                        <List
                          each={filteredSystemFonts()}
                          keyExtractor={(f) => f}
                          estimatedItemSize={32}
                          class="h-44 rounded-(--radius) border border-border/60 bg-background/40"
                          contentClass="p-1 gap-0.5"
                        >
                          {(font) => {
                            const selected = () =>
                              fontFamilyPref().toLowerCase() === font().toLowerCase();
                            const previewFamily = () =>
                              `${quoteFontFamily(font())}, ${quoteFontFamily(BUNDLED_FONT_FAMILY)}, sans-serif`;
                            return (
                              <BaseButton
                                selected={selected()}
                                accessibilityLabel={font()}
                                onPress={() => setFontFamilyPreference(font())}
                                class={`h-7 flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 focus-visible:outline-none ${
                                  selected()
                                    ? "bg-accent"
                                    : "hover:bg-muted active:bg-accent"
                                } ${MOTION_CLASSES.hoverWash}`}
                              >
                                <Text
                                  style={{ fontFamily: previewFamily() }}
                                  class={`flex-1 truncate text-xs ${
                                    selected()
                                      ? "font-semibold text-foreground"
                                      : "text-foreground"
                                  }`}
                                >
                                  {font()}
                                </Text>
                                <Text
                                  style={{ fontFamily: previewFamily() }}
                                  class="shrink-0 text-xs text-muted-foreground"
                                >
                                  Aa 中文
                                </Text>
                                <If when={selected()}>
                                  <Icon name="check" size={12} tone="primary" />
                                </If>
                              </BaseButton>
                            );
                          }}
                        </List>
                      </If>
                    }
                  >
                    <View class="h-16 items-center justify-center">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.typography.loadingFonts")}
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </View>

            <Separator class="my-0" />

            {/* Font Size selector + fine stepper */}
            <View class="gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs font-medium text-muted-foreground">
                  {t("settings.typography.fontSize")}
                </Text>
                <View class="flex-row items-center gap-1.5">
                  <IconButton
                    icon="minus"
                    size="xs"
                    testID="font-size-dec"
                    tooltip={t("settings.typography.decreaseSize")}
                    accessibilityLabel={t("settings.typography.decreaseSize")}
                    disabled={effectiveNumericFontSize() <= MIN_FONT_SIZE}
                    onPress={() => setFontSizePreference(effectiveNumericFontSize() - 1)}
                  />
                  <Badge label={fontSizeBadgeLabel()} />
                  <IconButton
                    icon="plus"
                    size="xs"
                    testID="font-size-inc"
                    tooltip={t("settings.typography.increaseSize")}
                    accessibilityLabel={t("settings.typography.increaseSize")}
                    disabled={effectiveNumericFontSize() >= MAX_FONT_SIZE}
                    onPress={() => setFontSizePreference(effectiveNumericFontSize() + 1)}
                  />
                </View>
              </View>
              <View testID="font-size-selector" class="flex-row flex-wrap gap-1.5">
                <OptionChip
                  label={t("settings.typography.sizeSystem")}
                  a11y={t("settings.typography.sizeSystemA11y")}
                  testID="font-size-option-system"
                  selected={fontSizePref() === "system"}
                  onPress={() => setFontSizePreference("system")}
                />
                <Each of={FONT_SIZE_PRESETS} key={(s) => String(s)}>
                  {(size) => (
                    <OptionChip
                      label={`${size()}px`}
                      a11y={t("settings.typography.sizePresetA11y", { size: size() })}
                      testID={`font-size-option-${size()}`}
                      selected={fontSizePref() === size()}
                      onPress={() => setFontSizePreference(size())}
                    />
                  )}
                </Each>
              </View>
            </View>

            {/* Live Typography Preview */}
            <View
              testID="typography-preview"
              class="gap-0.5 rounded-lg border border-border/80 bg-card px-3 py-2"
            >
              <Text class="text-sm font-semibold text-foreground">
                {liveTypographyPreviewHeading()}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {t("settings.typography.previewSample")}
              </Text>
            </View>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.icons)}>
        <SettingCard
          title={t("settings.icons.title")}
          description={t("settings.icons.desc")}
        >
          <View class="flex-row gap-2">
            <OptionChip
              label={t("settings.icons.system")}
              selected={iconStyle() === "system"}
              onPress={() => pickIcons("system")}
            />
            <OptionChip
              label={t("settings.icons.lucide")}
              selected={iconStyle() === "lucide"}
              onPress={() => pickIcons("lucide")}
            />
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.smoothScrolling)}>
        <SettingCard
          title={t("settings.smoothScrolling.title")}
          description={t("settings.smoothScrolling.desc")}
          right={
            <Switch
              testID="smooth-scrolling-switch"
              checked={smoothScrolling()}
              onChange={({ checked }) => setSmoothScrolling(checked)}
              accessibilityLabel={t("settings.smoothScrolling.title")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        />
      </If>
    </>
  );
}
