import { CompactButton } from "../../ui/Button";
import { textMetrics } from "../../ui/typography";
import { InputGroup } from "shadcn-nsh/input-group";
import { focusRing, panelStyle, rowFeedback, rowShape } from "../../ui/chrome";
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
import { Button as BaseButton, ColorField } from "nsh/base";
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
  Switch,
  ACCENT_PRESETS,
  Badge,
  Button,
  clampFontSize,
  ColorArea,
  ColorPicker,
  ColorSlider,
  COLOR_STYLES,
  deriveAccentPaletteFromHex,
  Icon,
  IconButton,
  Input,
  normalizeHexColor,
  quoteFontFamily,
  Separator,
  Text,
  type ColorStyle,
  type IconName,
} from "../../ui";
import { ThemePicker } from "./ThemePicker";
import { OptionChip, SettingCard, SettingSelect, SETTINGS_KEYWORDS, type ShowCardFn } from "./settingsShared";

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

const COLOR_STYLE_OPTIONS = COLOR_STYLES.map((id) => ({
  id,
  label: () => colorStyleLabel(id),
}));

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
          title={t("settings.theme.designTitle")}
          description={t("settings.theme.designDesc")}
        >
          <ThemePicker />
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
            <View class="flex-row">
              <OptionChip
                testID="accent-option-theme"
                label={localizedAccentLabel("theme")}
                selected={accentColor() === "theme"}
                onPress={() => {
                  customPickerOpen.set(false);
                  setAccentColor("theme");
                }}
              />
            </View>
            <CompactButton
              testID="accent-option-system"
              selected={accentColor() === "system"}
              accessibilityLabel={t("settings.accent.optionA11y", {
                label: localizedAccentLabel("system"),
              })}
              onPress={() => {
                customPickerOpen.set(false);
                setAccentColor("system");
              }}
              class="h-9 flex-row items-center gap-2 border px-3"
            >
              <View
                class="size-3.5 shrink-0 rounded-full border border-border/60"
                style={{ backgroundColor: systemAccentSwatch() }}
              />
              <Text
                variant="control" class={`flex-1 truncate ${
                  accentColor() === "system"
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {localizedAccentLabel("system")}
              </Text>
              <Text variant="caption" class="text-muted-foreground tabular-nums">
                {systemAccentHex()
                  ? systemAccentHex()!.toUpperCase()
                  : t("settings.accent.systemFallback")}
              </Text>
              <If when={accentColor() === "system"}>
                <Icon name="check" size={12} tone="primary" />
              </If>
            </CompactButton>
            <View class="flex-row flex-wrap gap-2">
              <Each of={ACCENT_PRESETS} key={(p) => p.id}>
                {(preset) => {
                  const selected = () => accentColor() === preset().id;
                  const label = () => localizedAccentLabel(preset().id);
                  return (
                    <CompactButton
                      selected={selected()}
                      accessibilityLabel={t("settings.accent.optionA11y", { label: label() })}
                      onPress={() => {
                        customPickerOpen.set(false);
                        setAccentColor(preset().id);
                      }}
                      class="h-9 min-w-[30%] flex-1 flex-row items-center gap-2 border px-3"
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
                        variant="control" class={`flex-1 truncate ${
                          selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {label()}
                      </Text>
                      <If when={selected()}>
                        <Icon name="check" size={12} tone="primary" />
                      </If>
                    </CompactButton>
                  );
                }}
              </Each>
            </View>

            <CompactButton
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
              class="h-9 flex-row items-center gap-2 border px-3"
            >
              <View
                class="size-3.5 shrink-0 rounded-full border border-border/60"
                style={{ backgroundColor: customAccentSwatch() }}
              />
              <Text
                variant="control" class={`flex-1 truncate ${
                  accentColor() === "custom"
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {localizedAccentLabel("custom")}
              </Text>
              <Text variant="caption" class="text-muted-foreground tabular-nums">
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
            </CompactButton>

            <If when={customPickerOpen()}>
              <View
                testID="accent-custom-popover"
                style={panelStyle("card")}
                class="border p-3.5"
              >
                <ColorPicker
                  value={customAccentColor()}
                  format="hex"
                  onValueChange={(e) => {
                    const hex = normalizeHexColor(e.formatted) ?? normalizeHexColor(e.value);
                    if (hex) setCustomAccentColor(hex, { select: true, persist: false });
                  }}
                  onValueCommit={(e) => {
                    const hex = normalizeHexColor(e.formatted) ?? normalizeHexColor(e.value);
                    if (hex) setCustomAccentColor(hex, { select: true, persist: true });
                  }}
                >
                  <View class="flex-row items-stretch gap-4">
                    {/* Left: 2D Saturation/Brightness canvas + aligned Hue slider */}
                    <View class="flex-1 gap-2">
                      <View class="px-2 pt-2 pb-1">
                        <ColorArea
                          accessibilityLabel={t("settings.accent.customAreaA11y")}
                          class="w-full"
                          style={{ height: 112 }}
                          fillThumb
                        />
                      </View>
                      <ColorSlider
                        colorSpace="hsb"
                        channel="hue"
                        accessibilityLabel={t("settings.accent.customHueA11y")}
                        class="h-5 justify-center px-2"
                        fillThumb
                      />
                    </View>

                    {/* Right: Live preview + Hex + RGB channels */}
                    <View class="w-48 shrink-0 justify-center gap-2.5 py-1">
                      <View
                        class="h-8 w-full border border-border/70"
                        style={{ ...rowShape(), backgroundColor: customAccentColor() }}
                      />

                      <View class="gap-0.5">
                        <Text variant="caption" class="font-medium text-muted-foreground">HEX</Text>
                        <InputGroup size="sm" style={{ height: 28, minHeight: 28 }}>
                          <ColorField
                            style={textMetrics("control")}
                            testID="accent-custom-hex-field"
                            format="hex"
                            accessibilityLabel={t("settings.accent.customHexA11y")}
                            placeholder="#0067C0"
                            class="h-6 flex-1 min-w-0 bg-transparent px-2.5 text-foreground tabular-nums focus:outline-none"
                          />
                        </InputGroup>
                      </View>

                      <View class="flex-row items-center gap-1.5">
                        <View class="flex-1 gap-0.5">
                          <Text variant="caption" class="text-center font-medium text-muted-foreground">
                            R
                          </Text>
                          <InputGroup size="sm" style={{ height: 28, minHeight: 28 }}>
                            <ColorField
                              style={textMetrics("control")}
                              colorSpace="rgb"
                              channel="red"
                              accessibilityLabel="R"
                              class="h-6 flex-1 min-w-0 bg-transparent px-1.5 text-center text-foreground tabular-nums focus:outline-none"
                            />
                          </InputGroup>
                        </View>
                        <View class="flex-1 gap-0.5">
                          <Text variant="caption" class="text-center font-medium text-muted-foreground">
                            G
                          </Text>
                          <InputGroup size="sm" style={{ height: 28, minHeight: 28 }}>
                            <ColorField
                              style={textMetrics("control")}
                              colorSpace="rgb"
                              channel="green"
                              accessibilityLabel="G"
                              class="h-6 flex-1 min-w-0 bg-transparent px-1.5 text-center text-foreground tabular-nums focus:outline-none"
                            />
                          </InputGroup>
                        </View>
                        <View class="flex-1 gap-0.5">
                          <Text variant="caption" class="text-center font-medium text-muted-foreground">
                            B
                          </Text>
                          <InputGroup size="sm" style={{ height: 28, minHeight: 28 }}>
                            <ColorField
                              style={textMetrics("control")}
                              colorSpace="rgb"
                              channel="blue"
                              accessibilityLabel="B"
                              class="h-6 flex-1 min-w-0 bg-transparent px-1.5 text-center text-foreground tabular-nums focus:outline-none"
                            />
                          </InputGroup>
                        </View>
                      </View>
                    </View>
                  </View>
                </ColorPicker>
              </View>
            </If>

            <If when={colorStyle() === "monochrome"}>
              <Text variant="caption" class="pt-0.5 text-muted-foreground">
                {t("settings.accent.monochromeNote")}
              </Text>
            </If>
          </View>
        </SettingCard>
      </If>

      <If when={props.showCard("appearance", SETTINGS_KEYWORDS.colorStyle)}>
        <SettingCard
          testID="color-style-card"
          title={t("settings.colorStyle.title")}
          description={colorStyleDesc(colorStyle())}
          right={
            <SettingSelect
              testID="color-style-dropdown"
              accessibilityLabel={t("settings.colorStyle.triggerA11y")}
              value={colorStyle()}
              options={COLOR_STYLE_OPTIONS}
              onChange={setColorStyle}
              leading={
                <View class="flex-row items-center gap-0.5">
                  <View class="size-2 rounded-full border border-border/60 bg-background" />
                  <View class="size-2 rounded-full border border-border/60 bg-accent" />
                  <View class="size-2 rounded-full bg-primary" />
                </View>
              }
            />
          }
        />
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
              <Text variant="detail" class="font-medium text-muted-foreground">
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
                  style={panelStyle("card")}
                  class="gap-2 border p-2.5"
                >
                  <View class="flex-row items-center gap-2">
                    <View class="flex-1">
                      <Input
                        value={fontSearchQuery()}
                        onChange={(v) => fontSearchQuery.set(v)}
                        placeholder={t("settings.typography.searchPlaceholder")}
                        testID="system-font-search"
                        class="h-7"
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
                            <Text variant="detail" class="text-muted-foreground">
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
                                style={rowShape()}
                                focusVisibleStyle={focusRing()}
                                class={`h-7 flex-row items-center justify-between gap-2 px-2.5 ${rowFeedback(selected())}`}
                              >
                                <Text
                                  style={{ fontFamily: previewFamily() }}
                                  variant="control" class={`flex-1 truncate ${
                                    selected()
                                      ? "font-semibold text-foreground"
                                      : "text-foreground"
                                  }`}
                                >
                                  {font()}
                                </Text>
                                <Text
                                  style={{ fontFamily: previewFamily() }}
                                  variant="detail" class="shrink-0 text-muted-foreground"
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
                      <Text variant="detail" class="text-muted-foreground">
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
                <Text variant="detail" class="font-medium text-muted-foreground">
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
              style={rowShape()}
              class="gap-0.5 border border-border/80 bg-card px-3 py-2"
            >
              <Text variant="section" class="text-foreground">
                {liveTypographyPreviewHeading()}
              </Text>
              <Text variant="detail" class="text-muted-foreground">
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
              onCheckedChange={(checked) => setSmoothScrolling(checked)}
              accessibilityLabel={t("settings.smoothScrolling.title")}
            />
          }
        />
      </If>
    </>
  );
}
