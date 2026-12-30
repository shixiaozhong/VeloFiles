import { CompactButton } from "../ui/Button";
import { colors } from "shadcn-nsh/theme";
import { panelStyle, rowShape } from "../ui/chrome";
// First-run welcome & quick setup onboarding modal (re-openable anytime from Settings -> About).
import type { JSX } from "nsh";
import {
  accentColor as systemAccentColor,
  colorScheme,
  Image,
  linkedSignal,
  platform,
  Scroll,
  signal,
  View,
} from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { isAvailable as desktopAvailable } from "nsh/desktop";
import { OsShell } from "os-shell";
import appIcon from "../../assets/icon.png";
import nshManifest from "../../nsh.json";
import { localizedAccentLabel, t, type LanguagePreference } from "../i18n";
import { explorerIntegrationCopy, setWinEHandler, winEHandler, winENote } from "../store/winE";
import {
  accentColor,
  autostartOpenWindow,
  closeAllDiskTreeTabs,
  completeOnboarding,
  defaultOpenLocation,
  diskTreeEnabled,
  globalViewMode,
  iconStyle,
  indexStatus,
  installIndexService,
  serviceUpdating,
  languagePref,
  launchAtLogin,
  launchAtLoginBusy,
  onboardingModalOpen,
  quickSearchEnabled,
  refreshLaunchAtLogin,
  setAccentColor,
  setAutostartOpenWindow,
  setDefaultOpenLocation,
  setDiskTreeEnabled,
  setGlobalViewMode,
  setIconStyle,
  setLanguagePreference,
  setLaunchAtLogin,
  setQuickSearchEnabled,
  setShowFileExtensions,
  setThemePreference,
  setWindowBackdrop,
  showFileExtensions,
  themePref,
  windowBackdrop,
  type DefaultOpenLocation,
  type IconStyle,
  type ThemePreference,
  type WindowBackdropPreference,
} from "../store";
import {
  Switch,
  ACCENT_PRESETS,
  Badge,
  Button,
  deriveAccentPaletteFromHex,
  Icon,
  normalizeHexColor,
  Text,
  type IconName,
} from "../ui";
import { formatIndexSummary, OptionChip, SettingInfo } from "./settings/settingsShared";

type OnboardingStepId = "welcome" | "appearance" | "browsing" | "tools" | "shortcuts";

const STEPS: {
  id: OnboardingStepId;
  label: () => string;
  title: () => string;
  subtitle: () => string;
}[] = [
  {
    id: "welcome",
    label: () => t("onboarding.steps.welcome"),
    title: () => t("onboarding.intro.title"),
    subtitle: () => t("onboarding.intro.tagline"),
  },
  {
    id: "appearance",
    label: () => t("onboarding.steps.appearance"),
    title: () => t("onboarding.welcome.title"),
    subtitle: () => t("onboarding.welcome.subtitle"),
  },
  {
    id: "browsing",
    label: () => t("onboarding.steps.browsing"),
    title: () => t("onboarding.browsing.title"),
    subtitle: () => t("onboarding.browsing.subtitle"),
  },
  {
    id: "tools",
    label: () => t("onboarding.steps.tools"),
    title: () => t("onboarding.tools.title"),
    subtitle: () => t("onboarding.tools.subtitle"),
  },
  {
    id: "shortcuts",
    label: () => t("onboarding.steps.shortcuts"),
    title: () => t("onboarding.shortcuts.title"),
    subtitle: () => t("onboarding.shortcuts.subtitle"),
  },
];

interface IntroHighlightDef {
  id: string;
  icon: IconName;
  title: () => string;
  desc: () => string;
}

const INTRO_HIGHLIGHTS: [IntroHighlightDef, IntroHighlightDef][] = [
  [
    {
      id: "native",
      icon: "zap",
      title: () => t("onboarding.intro.nativeTitle"),
      desc: () => t("onboarding.intro.nativeDesc"),
    },
    {
      id: "search",
      icon: "search",
      title: () => t("onboarding.intro.searchTitle"),
      desc: () => t("onboarding.intro.searchDesc"),
    },
  ],
  [
    {
      id: "preview",
      icon: "eye",
      title: () => t("onboarding.intro.previewTitle"),
      desc: () => t("onboarding.intro.previewDesc"),
    },
    {
      id: "disktree",
      icon: "chart-pie",
      title: () => t("onboarding.intro.diskTreeTitle"),
      desc: () => t("onboarding.intro.diskTreeDesc"),
    },
  ],
];

const LANGUAGE_OPTIONS: {
  id: LanguagePreference;
  label: () => string;
  testID: string;
}[] = [
  { id: "system", label: () => t("settings.language.system"), testID: "onboarding-lang-system" },
  { id: "en", label: () => t("settings.language.en"), testID: "onboarding-lang-en" },
  { id: "zh-CN", label: () => t("settings.language.zhCN"), testID: "onboarding-lang-zh-CN" },
];

const THEME_OPTIONS: {
  id: ThemePreference;
  label: () => string;
  icon: IconName;
  testID: string;
}[] = [
  { id: "system", label: () => t("settings.theme.system"), icon: "monitor", testID: "onboarding-theme-system" },
  { id: "light", label: () => t("settings.theme.light"), icon: "sun", testID: "onboarding-theme-light" },
  { id: "dark", label: () => t("settings.theme.dark"), icon: "moon", testID: "onboarding-theme-dark" },
  { id: "dark-gray", label: () => t("settings.theme.darkGray"), icon: "contrast", testID: "onboarding-theme-dark-gray" },
];

const BACKDROP_OPTIONS: {
  id: WindowBackdropPreference;
  label: () => string;
  testID: string;
}[] = [
  { id: "window", label: () => t("settings.backdrop.mica"), testID: "onboarding-backdrop-window" },
  { id: "sidebar", label: () => t("settings.backdrop.micaAlt"), testID: "onboarding-backdrop-sidebar" },
  { id: "popover", label: () => t("settings.backdrop.acrylic"), testID: "onboarding-backdrop-popover" },
  { id: "none", label: () => t("settings.backdrop.solid"), testID: "onboarding-backdrop-none" },
];

const ICON_STYLE_OPTIONS: {
  id: IconStyle;
  label: () => string;
  icon: IconName;
  testID: string;
}[] = [
  { id: "system", label: () => t("onboarding.welcome.iconsSystem"), icon: "app-window", testID: "onboarding-icons-system" },
  { id: "lucide", label: () => t("onboarding.welcome.iconsLucide"), icon: "folder", testID: "onboarding-icons-lucide" },
];

const START_LOCATION_OPTIONS: {
  id: DefaultOpenLocation;
  label: () => string;
  icon: IconName;
  testID: string;
}[] = [
  { id: "home", label: () => t("settings.launcher.openLocHome"), icon: "home", testID: "onboarding-loc-home" },
  { id: "desktop", label: () => t("settings.launcher.openLocDesktop"), icon: "monitor", testID: "onboarding-loc-desktop" },
  { id: "downloads", label: () => t("settings.launcher.openLocDownloads"), icon: "download", testID: "onboarding-loc-downloads" },
  { id: "documents", label: () => t("settings.launcher.openLocDocuments"), icon: "file-text", testID: "onboarding-loc-documents" },
  { id: "user", label: () => t("settings.launcher.openLocUser"), icon: "folder", testID: "onboarding-loc-user" },
];

const VIEW_MODE_OPTIONS: {
  id: "details" | "list" | "grid";
  label: () => string;
  icon: IconName;
  testID: string;
}[] = [
  { id: "details", label: () => t("onboarding.browsing.viewDetails"), icon: "layout-list", testID: "onboarding-view-details" },
  { id: "list", label: () => t("onboarding.browsing.viewList"), icon: "list", testID: "onboarding-view-list" },
  { id: "grid", label: () => t("onboarding.browsing.viewGrid"), icon: "layout-grid", testID: "onboarding-view-grid" },
];

interface ShortcutCardDef {
  id: string;
  icon: IconName;
  keys: () => string;
  title: () => string;
  desc: () => string;
}

const SHORTCUT_CARDS: [ShortcutCardDef, ShortcutCardDef][] = [
  [
    {
      id: "quick-look",
      icon: "eye",
      keys: () => t("onboarding.shortcuts.quickLookKey"),
      title: () => t("onboarding.shortcuts.quickLookTitle"),
      desc: () => t("onboarding.shortcuts.quickLookDesc"),
    },
    {
      id: "launcher",
      icon: "search",
      keys: () => t("onboarding.shortcuts.launcherKey"),
      title: () => t("onboarding.shortcuts.launcherTitle"),
      desc: () => t("onboarding.shortcuts.launcherDesc"),
    },
  ],
  [
    {
      id: "dual-pane",
      icon: "columns-2",
      keys: () => t("onboarding.shortcuts.dualPaneKey"),
      title: () => t("onboarding.shortcuts.dualPaneTitle"),
      desc: () => t("onboarding.shortcuts.dualPaneDesc"),
    },
    {
      id: "shelf",
      icon: "inbox",
      keys: () => t("onboarding.shortcuts.shelfKey"),
      title: () => t("onboarding.shortcuts.shelfTitle"),
      desc: () => t("onboarding.shortcuts.shelfDesc"),
    },
  ],
  [
    {
      id: "tabs",
      icon: "plus",
      keys: () => t("onboarding.shortcuts.newTabKey"),
      title: () => t("onboarding.shortcuts.newTabTitle"),
      desc: () => t("onboarding.shortcuts.newTabDesc"),
    },
    {
      id: "rename",
      icon: "pencil",
      keys: () => t("onboarding.shortcuts.renameKey"),
      title: () => t("onboarding.shortcuts.renameTitle"),
      desc: () => t("onboarding.shortcuts.renameDesc"),
    },
  ],
];


function IntroHighlightCard(props: { item: IntroHighlightDef }) {
  return (
    <View style={panelStyle("card")} class="flex-1 min-w-0 gap-1.5 border bg-card p-3.5">
      <View style={rowShape()} class="size-8 shrink-0 items-center justify-center bg-accent">
        <Icon name={props.item.icon} size={16} tone="primary" />
      </View>
      <Text class="font-semibold text-foreground">{props.item.title()}</Text>
      <Text variant="detail" class="leading-4 text-muted-foreground">{props.item.desc()}</Text>
    </View>
  );
}

function StepHeading(props: { title: string; subtitle: string }) {
  return (
    <View class="gap-0.5 pb-1">
      <Text role="header" variant="page" class="text-popover-foreground">
        {props.title}
      </Text>
      <Text variant="detail" class="text-muted-foreground">{props.subtitle}</Text>
    </View>
  );
}

function OnboardingIntroStep() {
  return (
    <View testID="onboarding-step-welcome" class="gap-3.5">
      {/* Centered Hero */}
      <View class="items-center gap-2.5 px-4 pt-1">
        <View style={panelStyle("card")} class="size-16 items-center justify-center overflow-hidden border bg-card p-2.5">
          <Image
            src={appIcon}
            accessibilityElementsHidden
            class="size-full object-contain"
          />
        </View>
        <View class="items-center gap-1">
          <View class="flex-row items-center gap-2">
            <Text role="header" variant="display" class="text-popover-foreground">
              {t("onboarding.intro.title")}
            </Text>
            <Badge label={`v${nshManifest.version}`} />
          </View>
          <Text variant="detail" class="max-w-[540px] text-center leading-5 text-muted-foreground">
            {t("onboarding.intro.tagline")}
          </Text>
        </View>
      </View>

      {/* 2x2 Feature Highlights */}
      <View class="gap-2.5">
        <Each of={INTRO_HIGHLIGHTS} key={([a, b]) => `${a.id}:${b.id}`}>
          {(pair) => (
            <View class="flex-row gap-2.5">
              <IntroHighlightCard item={pair()[0]} />
              <IntroHighlightCard item={pair()[1]} />
            </View>
          )}
        </Each>
      </View>

      {/* Gentle Reassurance */}
      <View style={rowShape()} class="border border-border/60 bg-card/50 px-4 py-2">
        <Text variant="detail" class="text-center text-muted-foreground">
          {t("onboarding.intro.footerHint")}
        </Text>
      </View>
    </View>
  );
}

function OnboardingSection(props: { title: string; subtitle?: string; children?: JSX.Element }) {
  return (
    <View style={panelStyle("card")} class="gap-2 border bg-card p-3">
      <View class="gap-0.5">
        <Text class="font-semibold text-foreground">{props.title}</Text>
        <If when={props.subtitle}>
          {(sub) => <Text variant="caption" class="text-muted-foreground">{sub()}</Text>}
        </If>
      </View>
      {props.children}
    </View>
  );
}

function OnboardingGroupRow(props: {
  icon: IconName;
  title: string;
  description?: string;
  note?: string | null;
  info?: string | null;
  last?: boolean;
  right?: JSX.Element;
}) {
  return (
    <View class={`gap-1 px-3.5 py-2.5 ${props.last ? "" : "border-b border-border/60"}`}>
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-1 min-w-0 flex-row items-center gap-3">
          <View class="w-5 shrink-0 items-center justify-center">
            <Icon name={props.icon} size={15} tone="muted" />
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="font-medium text-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => <Text variant="caption" class="text-muted-foreground">{desc()}</Text>}
            </If>
          </View>
        </View>
        <View class="shrink-0">{props.right}</View>
      </View>
      <If when={props.note}>
        {(note) => <Text variant="caption" class="pl-8 text-muted-foreground">{note()}</Text>}
      </If>
      <If when={props.note ? null : props.info}>
        {(info) => <SettingInfo text={info()} />}
      </If>
    </View>
  );
}

function ShortcutTipCard(props: { item: ShortcutCardDef }) {
  return (
    <View style={panelStyle("card")} class="flex-1 min-w-0 gap-1.5 border bg-card p-3">
      <View class="flex-row items-center justify-between gap-2">
        <View style={rowShape()} class="size-7 shrink-0 items-center justify-center bg-accent">
          <Icon name={props.item.icon} size={14} tone="primary" />
        </View>
        <View style={rowShape()} class="border border-border bg-card px-2 py-0.5">
          <Text variant="caption" class="font-medium text-foreground tabular-nums">
            {props.item.keys()}
          </Text>
        </View>
      </View>
      <Text class="font-semibold text-foreground">{props.item.title()}</Text>
      <Text variant="caption" class="leading-4 text-muted-foreground">{props.item.desc()}</Text>
    </View>
  );
}

function OnboardingBrowsingStep() {
  const initialStatus = OsShell.shellIntegrationStatus();
  const integration = explorerIntegrationCopy(initialStatus.directLaunchActive);
  const defaultFolderHandler = signal(initialStatus.defaultFolderHandler);
  const defaultFolderNote = signal<string | null>(null);
  const loginNote = signal<string | null>(null);

  if (desktopAvailable) {
    void refreshLaunchAtLogin();
  }

  const toggleDefaultFolder = (next: boolean) => {
    defaultFolderNote.set(null);
    try {
      defaultFolderHandler.set(OsShell.setDefaultFolderHandler(next));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      defaultFolderNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.shellIntegrationUnavailable")
          : msg,
      );
    }
  };

  const toggleLaunchAtLogin = async (next: boolean) => {
    if (launchAtLoginBusy()) return;
    loginNote.set(null);
    try {
      await setLaunchAtLogin(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      loginNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.loginUnavailable")
          : msg,
      );
    }
  };

  const activeView = () => {
    const mode = globalViewMode();
    return mode === "columns" ? "details" : mode;
  };

  return (
    <View testID="onboarding-step-browsing" class="gap-2.5">
      <OnboardingSection title={t("onboarding.browsing.startLocationTitle")}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={START_LOCATION_OPTIONS} key={(opt) => opt.id}>
            {(opt) => (
              <OptionChip
                label={opt().label()}
                icon={opt().icon}
                testID={opt().testID}
                selected={defaultOpenLocation() === opt().id}
                onPress={() => setDefaultOpenLocation(opt().id)}
              />
            )}
          </Each>
        </View>
      </OnboardingSection>

      <OnboardingSection title={t("onboarding.browsing.defaultViewTitle")}>
        <View class="gap-2.5">
          <View class="flex-row gap-2">
            <Each of={VIEW_MODE_OPTIONS} key={(opt) => opt.id}>
              {(opt) => (
                <OptionChip
                  label={opt().label()}
                  icon={opt().icon}
                  testID={opt().testID}
                  selected={activeView() === opt().id}
                  onPress={() => setGlobalViewMode(opt().id)}
                />
              )}
            </Each>
          </View>
          <View class="flex-row items-center justify-between gap-4 border-t border-border/60 pt-2">
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="font-medium text-foreground">
                {t("onboarding.browsing.showExtensionsTitle")}
              </Text>
              <Text variant="caption" class="text-muted-foreground">
                {t("onboarding.browsing.showExtensionsDesc")}
              </Text>
            </View>
            <Switch
              testID="onboarding-show-extensions-switch"
              checked={showFileExtensions()}
              onCheckedChange={(checked) => setShowFileExtensions(checked)}
              accessibilityLabel={t("onboarding.browsing.showExtensionsTitle")}
            />
          </View>
        </View>
      </OnboardingSection>

      <If when={platform.os === "windows" || desktopAvailable}>
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between px-0.5">
            <Text class="font-semibold text-foreground">
              {t("onboarding.browsing.windowsIntegrationTitle")}
            </Text>
            <Text variant="caption" class="text-muted-foreground">
              {t("onboarding.browsing.windowsIntegrationHint")}
            </Text>
          </View>
          <View style={panelStyle("card")} class="overflow-hidden border bg-card">
            <If when={platform.os === "windows"}>
              <OnboardingGroupRow
                icon="folder-open"
                title={t("settings.launcher.defaultFolderTitle")}
                description={t("settings.launcher.defaultFolderDesc")}
                note={defaultFolderNote()}
                info={integration.taskbarNote(defaultFolderHandler())}
                right={
                  <Switch
                    testID="onboarding-default-folder-switch"
                    checked={defaultFolderHandler()}
                    onCheckedChange={(checked) => toggleDefaultFolder(checked)}
                    accessibilityLabel={t("settings.launcher.defaultFolderA11y")}
                  />
                }
              />
              <OnboardingGroupRow
                icon="monitor"
                title={integration.title()}
                description={integration.description()}
                note={winENote()}
                last={!desktopAvailable}
                right={
                  <Switch
                    testID="onboarding-win-e-switch"
                    checked={winEHandler()}
                    onCheckedChange={(checked) => setWinEHandler(checked)}
                    accessibilityLabel={integration.label()}
                  />
                }
              />
            </If>
            <If when={desktopAvailable}>
              <OnboardingGroupRow
                icon="zap"
                title={t("settings.launcher.loginTitle")}
                description={t("settings.launcher.loginDesc")}
                note={loginNote()}
                last={launchAtLogin() !== true}
                right={
                  <If
                    when={launchAtLogin() !== null}
                    else={<View class="h-5 w-10 rounded-full border border-input bg-muted p-0.5 opacity-60" />}
                  >
                    <Switch
                      testID="onboarding-launch-login-switch"
                      checked={launchAtLogin() === true}
                      disabled={launchAtLoginBusy()}
                      onCheckedChange={(checked) => void toggleLaunchAtLogin(checked)}
                      accessibilityLabel={t("settings.launcher.loginA11y")}
                    />
                  </If>
                }
              />
              <If when={launchAtLogin() === true}>
                <OnboardingGroupRow
                  icon="app-window"
                  title={t("settings.launcher.autostartOpenWindowTitle")}
                  description={t("settings.launcher.autostartOpenWindowDesc")}
                  last
                  right={
                    <Switch
                      testID="onboarding-autostart-open-switch"
                      checked={autostartOpenWindow()}
                      onCheckedChange={(checked) => setAutostartOpenWindow(checked)}
                      accessibilityLabel={t("settings.launcher.autostartOpenWindowA11y")}
                    />
                  }
                />
              </If>
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}

export function OnboardingModal() {
  const isOpen = () => onboardingModalOpen();
  const stepIndex = linkedSignal<number>(() => {
    void isOpen();
    return 0;
  });
  const currentStep = () => STEPS[stepIndex()] ?? STEPS[0];
  const isLastStep = () => stepIndex() >= STEPS.length - 1;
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

  return (
    <BaseDialog
      open={isOpen()}
      onOpenChange={(e) => {
        if (!e.open) completeOnboarding();
      }}
      accessibilityLabel={t("onboarding.dialogA11y")}
      testID="onboarding-modal"
      animation="fade"
      backdropStyle={{ backgroundColor: colors.scrim }}
      style={panelStyle("modal")}
      class="m-auto w-[700px] max-w-[92%] overflow-hidden border bg-popover"
    >
      <If when={isOpen()}>
        <View class="w-full">
          {/* Top Step Progress Strip */}
          <View class="border-b border-border/70 px-6 py-3.5">
            <View testID="onboarding-step-strip" class="flex-row gap-2">
              <Each of={STEPS} key={(s) => s.id}>
                {(step, idx) => {
                  const isActive = () => stepIndex() === idx();
                  const isDone = () => stepIndex() > idx();
                  return (
                    <CompactButton
                      testID={`onboarding-step-tab-${step().id}`}
                      selected={isActive()}
                      accessibilityLabel={t("onboarding.stepNavA11y", {
                        num: idx() + 1,
                        label: step().label(),
                      })}
                      onPress={() => stepIndex.set(idx())}
                      class="h-8 flex-1 flex-row items-center justify-center gap-1.5 border px-2"
                    >
                      <View
                        class={`size-4 shrink-0 items-center justify-center rounded-full ${
                          isActive() || isDone() ? "bg-primary" : "bg-muted"
                        }`}
                      >
                        <If
                          when={isDone()}
                          else={
                            <Text
                              variant="caption" class={`font-semibold tabular-nums ${
                                isActive() ? "text-primary-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {idx() + 1}
                            </Text>
                          }
                        >
                          <Icon name="check" size={10} tone="primary-foreground" />
                        </If>
                      </View>
                      <Text
                        variant="control" class={`truncate ${
                          isActive()
                            ? "font-semibold text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {step().label()}
                      </Text>
                    </CompactButton>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Body */}
          <Scroll
            fadingEdgeLength={16}
            class="h-[516px] w-full"
            contentClass="px-6 py-4"
          >
            {/* Step 1: Welcome Intro */}
            <If when={stepIndex() === 0}>
              <OnboardingIntroStep />
            </If>

            {/* Step 2: Personalize Appearance */}
            <If when={stepIndex() === 1}>
              <View testID="onboarding-step-appearance" class="gap-2.5">
                <StepHeading
                  title={currentStep().title()}
                  subtitle={currentStep().subtitle()}
                />
                <OnboardingSection title={t("onboarding.welcome.languageTitle")}>
                  <View class="flex-row gap-2">
                    <Each of={LANGUAGE_OPTIONS} key={(opt) => opt.id}>
                      {(opt) => (
                        <OptionChip
                          label={opt().label()}
                          testID={opt().testID}
                          selected={languagePref() === opt().id}
                          onPress={() => setLanguagePreference(opt().id)}
                        />
                      )}
                    </Each>
                  </View>
                </OnboardingSection>

                <OnboardingSection title={t("onboarding.welcome.themeTitle")}>
                  <View class="flex-row gap-2">
                    <Each of={THEME_OPTIONS} key={(opt) => opt.id}>
                      {(opt) => (
                        <OptionChip
                          label={opt().label()}
                          icon={opt().icon}
                          testID={opt().testID}
                          selected={themePref() === opt().id}
                          onPress={() => setThemePreference(opt().id)}
                        />
                      )}
                    </Each>
                  </View>
                </OnboardingSection>

                <OnboardingSection title={t("onboarding.welcome.accentTitle")}>
                  <View class="gap-2">
                    <View class="flex-row gap-2">
                      <OptionChip
                        testID="onboarding-accent-theme"
                        label={localizedAccentLabel("theme")}
                        selected={accentColor() === "theme"}
                        onPress={() => setAccentColor("theme")}
                      />
                    </View>
                    <CompactButton
                      testID="onboarding-accent-system"
                      selected={accentColor() === "system"}
                      accessibilityLabel={t("settings.accent.optionA11y", {
                        label: localizedAccentLabel("system"),
                      })}
                      onPress={() => setAccentColor("system")}
                      class="h-8 flex-row items-center gap-2 border px-3"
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
                              testID={`onboarding-accent-${preset().id}`}
                              selected={selected()}
                              accessibilityLabel={t("settings.accent.optionA11y", { label: label() })}
                              onPress={() => setAccentColor(preset().id)}
                              class="h-8 min-w-[30%] flex-1 flex-row items-center gap-2 border px-2.5"
                            >
                              <View
                                class="size-3 shrink-0 rounded-full border border-border/60"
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
                  </View>
                </OnboardingSection>

                <View class="flex-row gap-3">
                  <If when={platform.os === "windows"}>
                    <View class="flex-1 min-w-0">
                      <OnboardingSection title={t("onboarding.welcome.backdropTitle")}>
                        <View class="flex-row gap-1.5">
                          <Each of={BACKDROP_OPTIONS} key={(opt) => opt.id}>
                            {(opt) => (
                              <OptionChip
                                label={opt().label()}
                                testID={opt().testID}
                                selected={windowBackdrop() === opt().id}
                                onPress={() => setWindowBackdrop(opt().id)}
                              />
                            )}
                          </Each>
                        </View>
                      </OnboardingSection>
                    </View>
                  </If>
                  <View class="flex-1 min-w-0">
                    <OnboardingSection title={t("onboarding.welcome.iconsTitle")}>
                      <View class="flex-row gap-1.5">
                        <Each of={ICON_STYLE_OPTIONS} key={(opt) => opt.id}>
                          {(opt) => (
                            <OptionChip
                              label={opt().label()}
                              icon={opt().icon}
                              testID={opt().testID}
                              selected={iconStyle() === opt().id}
                              onPress={() => setIconStyle(opt().id)}
                            />
                          )}
                        </Each>
                      </View>
                    </OnboardingSection>
                  </View>
                </View>
              </View>
            </If>

            {/* Step 3: Browsing & Windows Integration */}
            <If when={stepIndex() === 2}>
              <View class="gap-2.5">
                <StepHeading
                  title={currentStep().title()}
                  subtitle={currentStep().subtitle()}
                />
                <OnboardingBrowsingStep />
              </View>
            </If>

            {/* Step 4: Optional Power Tools */}
            <If when={stepIndex() === 3}>
              <View testID="onboarding-step-tools" class="gap-3">
                <StepHeading
                  title={currentStep().title()}
                  subtitle={currentStep().subtitle()}
                />
                {/* Quick Launcher & Index Service */}
                <View style={panelStyle("card")} class="gap-3 border bg-card p-4">
                  <View class="flex-row items-center justify-between gap-4">
                    <View class="flex-1 min-w-0 flex-row items-center gap-3">
                      <View style={rowShape()} class="size-8 shrink-0 items-center justify-center bg-accent">
                        <Icon name="search" size={15} tone="primary" />
                      </View>
                      <View class="flex-1 min-w-0 gap-0.5">
                        <Text class="font-semibold text-foreground">
                          {t("settings.launcher.title")}
                        </Text>
                        <Text variant="detail" class="text-muted-foreground">
                          {t("settings.launcher.desc")}
                        </Text>
                      </View>
                    </View>
                    <Switch
                      testID="onboarding-quick-search-switch"
                      checked={quickSearchEnabled()}
                      onCheckedChange={(checked) => setQuickSearchEnabled(checked)}
                      accessibilityLabel={t("settings.launcher.enableA11y")}
                    />
                  </View>

                  <If when={quickSearchEnabled()}>
                    <View class="flex-row items-center justify-between gap-3 border-t border-border/60 pt-3">
                      <Text variant="detail" class="flex-1 text-muted-foreground">
                        {formatIndexSummary()}
                      </Text>
                      <If
                        when={indexStatus().serviceInstalled}
                        else={
                          <CompactButton
                            testID="onboarding-install-service-btn"
                            disabled={serviceUpdating()}
                            accessibilityLabel={t("launcher.installServiceA11y")}
                            onPress={installIndexService}
                            kind="action"
                            class="h-8 shrink-0 flex-row items-center gap-1.5 border px-3"
                          >
                            <Icon name="shield" size={13} tone="primary" />
                            <Text variant="control" class="font-medium text-primary">
                              {t("launcher.installService")}
                            </Text>
                          </CompactButton>
                        }
                      >
                        <Badge
                          label={
                            indexStatus().serviceConnected
                              ? t("settings.launcher.serviceActive")
                              : t("onboarding.tools.serviceInstalledBadge")
                          }
                        />
                      </If>
                    </View>
                  </If>
                </View>

                {/* DiskTree */}
                <View style={panelStyle("card")} class="flex-row items-center justify-between gap-4 border bg-card p-4">
                  <View class="flex-1 min-w-0 flex-row items-center gap-3">
                    <View style={rowShape()} class="size-8 shrink-0 items-center justify-center bg-accent">
                      <Icon name="chart-pie" size={15} tone="primary" />
                    </View>
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="font-semibold text-foreground">
                        {t("settings.diskTree.title")}
                      </Text>
                      <Text variant="detail" class="text-muted-foreground">
                        {t("settings.diskTree.desc")}
                      </Text>
                    </View>
                  </View>
                  <Switch
                    testID="onboarding-disktree-switch"
                    checked={diskTreeEnabled()}
                    onCheckedChange={(checked) => {
                      setDiskTreeEnabled(checked);
                      if (!checked) closeAllDiskTreeTabs();
                    }}
                    accessibilityLabel={t("settings.diskTree.enableA11y")}
                  />
                </View>

                {/* Optional plugins */}
                <View style={panelStyle("card")} class="flex-row items-center justify-between gap-4 border bg-card p-4">
                  <View class="flex-1 min-w-0 flex-row items-center gap-3">
                    <View style={rowShape()} class="size-8 shrink-0 items-center justify-center bg-accent">
                      <Icon name="puzzle" size={15} tone="primary" />
                    </View>
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="font-semibold text-foreground">
                        {t("onboarding.tools.pluginsTitle")}
                      </Text>
                      <Text variant="detail" class="text-muted-foreground">
                        {t("onboarding.tools.pluginsDesc")}
                      </Text>
                    </View>
                  </View>
                  <Badge label={t("onboarding.tools.optionalBadge")} tone="muted" />
                </View>
              </View>
            </If>

            {/* Step 5: Core Shortcuts & Ready */}
            <If when={stepIndex() === 4}>
              <View testID="onboarding-step-shortcuts" class="gap-2.5">
                <StepHeading
                  title={currentStep().title()}
                  subtitle={currentStep().subtitle()}
                />
                <Each of={SHORTCUT_CARDS} key={([a, b]) => `${a.id}:${b.id}`}>
                  {(pair) => (
                    <View class="flex-row gap-2.5">
                      <ShortcutTipCard item={pair()[0]} />
                      <ShortcutTipCard item={pair()[1]} />
                    </View>
                  )}
                </Each>
                <View style={rowShape()} class="border border-border/70 bg-card/60 px-3.5 py-2.5">
                  <Text variant="detail" class="text-center text-muted-foreground">
                    {t("onboarding.shortcuts.footerHint")}
                  </Text>
                </View>
              </View>
            </If>
          </Scroll>

          {/* Footer */}
          <View class="flex-row items-center justify-between border-t border-border bg-card/50 px-6 py-3.5">
            <View class="flex-row items-center gap-3">
              <If
                when={!isLastStep()}
                else={
                  <Text variant="detail" class="text-muted-foreground tabular-nums">
                    {t("onboarding.stepCount", {
                      current: stepIndex() + 1,
                      total: STEPS.length,
                    })}
                  </Text>
                }
              >
                <Button
                  label={t("onboarding.skip")}
                  variant="ghost"
                  size="sm"
                  testID="onboarding-skip-btn"
                  onPress={() => completeOnboarding()}
                />
              </If>
            </View>

            <View class="flex-row items-center gap-2">
              <If when={stepIndex() > 0}>
                <Button
                  label={t("onboarding.back")}
                  icon="arrow-left"
                  variant="outline"
                  size="sm"
                  testID="onboarding-back-btn"
                  onPress={() => stepIndex.update((n) => Math.max(0, n - 1))}
                />
              </If>
              <If
                when={isLastStep()}
                else={
                  <Button
                    label={stepIndex() === 0 ? t("onboarding.startSetup") : t("onboarding.next")}
                    trailingIcon="arrow-right"
                    variant="primary"
                    size="sm"
                    testID="onboarding-next-btn"
                    onPress={() =>
                      stepIndex.update((n) => Math.min(STEPS.length - 1, n + 1))
                    }
                  />
                }
              >
                <Button
                  label={t("onboarding.finish")}
                  icon="check"
                  variant="primary"
                  size="sm"
                  testID="onboarding-finish-btn"
                  onPress={() => completeOnboarding()}
                />
              </If>
            </View>
          </View>
        </View>
      </If>
    </BaseDialog>
  );
}
