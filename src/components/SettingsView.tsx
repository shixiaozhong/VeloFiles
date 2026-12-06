// Full-page Arke-style Settings tab (`settings://`) with left category navigation and live search.
import type { JSX } from "nsh";
import { cleanup, Clipboard, colorScheme, computed, Image, List, platform, Scroll, signal, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import { OsShell } from "os-shell";
import appIcon from "../../assets/icon.png";
import nshManifest from "../../nsh.json";
import { localizedAccentLabel, t, type LanguagePreference } from "../i18n";
import {
  accentColor,
  autoCalculateFolderSizes,
  BUNDLED_FONT_FAMILY,
  clearPinnedShellVerbs,
  closeAllDiskTreeTabs,
  DEFAULT_FONT_SIZE,
  defaultOpenLocation,
  diskTreeApparentSize,
  diskTreeDepth,
  diskTreeEnabled,
  diskTreeMetric,
  diskTreeShowHidden,
  diskTreeSort,
  diskTreeWorkerPreset,
  fileTagsEnabled,
  floatingLauncher,
  flushTabSession,
  FONT_SIZE_PRESETS,
  fontFamilyPref,
  fontSizePref,
  globalHotkeyCombo,
  globalHotkeyEnabled,
  globalHotkeyError,
  iconStyle,
  indexStatus,
  installIndexService,
  languagePref,
  loadSystemFonts,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  minimizeToTray,
  movePinnedShellVerb,
  pinnedShellVerbs,
  quickAccessSyncing,
  quickAccessSyncStatus,
  quickSearchEnabled,
  rebuildSearchIndex,
  reorderPinnedShellVerb,
  resetTypographyPreferences,
  resolveDiskTreeWorkers,
  restoreTabsOnStartup,
  setAccentColor,
  setAutoCalculateFolderSizes,
  setDefaultOpenLocation,
  setDiskTreeApparentSize,
  setDiskTreeDepth,
  setDiskTreeEnabled,
  setDiskTreeMetric,
  setDiskTreeShowHidden,
  setDiskTreeSort,
  setDiskTreeWorkerPreset,
  setFileTagsEnabled,
  setFloatingLauncher,
  setFontFamilyPreference,
  setFontSizePreference,
  setGlobalHotkeyCombo,
  setGlobalHotkeyEnabled,
  setIconStyle,
  setLanguagePreference,
  setMinimizeToTray,
  setQuickSearchEnabled,
  setRestoreTabsOnStartup,
  setShowTrayIcon,
  setSingleWindowMode,
  setThemePreference,
  setWindowBackdrop,
  showHidden,
  showTrayIcon,
  singleWindowMode,
  syncWindowsQuickAccessNow,
  systemFonts,
  systemFontsLoading,
  themePref,
  togglePinnedShellVerb,
  toggleShowHidden,
  uninstallIndexService,
  windowBackdrop,
  type DefaultOpenLocation,
  type DiskTreeMetric,
  type DiskTreeSort,
  type DiskTreeWorkerPreset,
  type GlobalHotkeyCombo,
  type IconStyle,
  type ThemePreference,
  type WindowBackdropPreference,
} from "../store";
import {
  ACCENT_PRESETS,
  Badge,
  Button,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  MOTION_CLASSES,
  quoteFontFamily,
  Separator,
  Text,
  type IconName,
} from "../ui";

type SettingsSectionId =
  | "general"
  | "appearance"
  | "files"
  | "shortcuts"
  | "launcher"
  | "disktree"
  | "about";

const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";

const DISK_TREE_KEYWORDS =
  "disk space analyzer disktree treemap storage size files age sort oldest newest hidden apparent depth workers miser balanced aggressive battery 磁盘 空间 分析 树图 大小 文件 线程 深度";

const DEFAULT_OPEN_LOCATION_OPTIONS: {
  id: DefaultOpenLocation;
  label: () => string;
  icon: IconName;
}[] = [
  { id: "home", label: () => t("settings.launcher.openLocHome"), icon: "home" },
  { id: "desktop", label: () => t("settings.launcher.openLocDesktop"), icon: "monitor" },
  { id: "downloads", label: () => t("settings.launcher.openLocDownloads"), icon: "download" },
  { id: "documents", label: () => t("settings.launcher.openLocDocuments"), icon: "file-text" },
  { id: "user", label: () => t("settings.launcher.openLocUser"), icon: "folder" },
];

const STARTUP_GROUP_KEYWORDS =
  "startup background tray minimize notification area close restore tabs session open folder default handler explorer win+e single window multi window launch login autostart new tab default location home desktop downloads documents user 启动 后台 托盘 通知区域 关闭 恢复 标签页 默认 文件夹 资源管理器 单一窗口 多窗口 开机 自启动 打开位置 主页 桌面 下载 文档 用户目录";

const ABOUT_KEYWORDS =
  "about version build app id platform windows rust nsh velofiles github modules environment 关于 版本 软件 信息 环境 模块";

interface SectionDef {
  id: SettingsSectionId;
  label: () => string;
  icon: IconName;
  description: () => string;
}

const SECTIONS: SectionDef[] = [
  {
    id: "general",
    label: () => t("settings.sections.general"),
    icon: "settings",
    description: () => t("settings.sections.generalDesc"),
  },
  {
    id: "appearance",
    label: () => t("settings.sections.appearance"),
    icon: "contrast",
    description: () => t("settings.sections.appearanceDesc"),
  },
  {
    id: "files",
    label: () => t("settings.sections.files"),
    icon: "folder",
    description: () => t("settings.sections.filesDesc"),
  },
  {
    id: "shortcuts",
    label: () => t("settings.sections.shortcuts"),
    icon: "keyboard",
    description: () => t("settings.sections.shortcutsDesc"),
  },
  {
    id: "launcher",
    label: () => t("settings.sections.launcher"),
    icon: "zap",
    description: () => t("settings.sections.launcherDesc"),
  },
  {
    id: "disktree",
    label: () => t("settings.sections.disktree"),
    icon: "chart-pie",
    description: () => t("settings.sections.disktreeDesc"),
  },
  {
    id: "about",
    label: () => t("settings.sections.about"),
    icon: "info",
    description: () => t("settings.sections.aboutDesc"),
  },
];

const NATIVE_MODULES: { name: string; desc: () => string }[] = [
  { name: "explorer-fs", desc: () => t("settings.about.modExplorerFs") },
  { name: "file-preview", desc: () => t("settings.about.modFilePreview") },
  { name: "os-shell", desc: () => t("settings.about.modOsShell") },
  { name: "quick-search", desc: () => t("settings.about.modQuickSearch") },
  { name: "disk-tree", desc: () => t("settings.about.modDiskTree") },
];

function formatPlatformName(): string {
  const osName =
    platform.os === "windows"
      ? "Windows"
      : platform.os === "macos"
        ? "macOS"
        : platform.os === "linux"
          ? "Linux"
          : platform.os;
  return platform.version && platform.version !== "0.0"
    ? `${osName} ${platform.version}`
    : osName;
}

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

const DISK_TREE_METRIC_OPTIONS: { id: DiskTreeMetric; label: () => string }[] = [
  { id: "size", label: () => t("diskTree.metricSize") },
  { id: "files", label: () => t("diskTree.metricFiles") },
];

const DISK_TREE_SORT_OPTIONS: { id: DiskTreeSort; label: () => string }[] = [
  { id: "metric", label: () => t("diskTree.sortLargest") },
  { id: "oldest", label: () => t("diskTree.sortOldestShort") },
  { id: "newest", label: () => t("diskTree.sortNewestShort") },
];

const DISK_TREE_WORKER_PRESETS: { id: DiskTreeWorkerPreset; label: () => string }[] = [
  { id: "miser", label: () => t("diskTree.workerMiser") },
  { id: "balanced", label: () => t("diskTree.workerBalanced") },
  { id: "aggressive", label: () => t("diskTree.workerAggressive") },
  { id: "max", label: () => t("diskTree.workerMax") },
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

const HOTKEY_OPTIONS: { id: GlobalHotkeyCombo; label: string }[] = [
  { id: "alt+space", label: "Alt+Space" },
  { id: "ctrl+shift+space", label: "Ctrl+Shift+Space" },
  { id: "ctrl+alt+space", label: "Ctrl+Alt+Space" },
  { id: "alt+q", label: "Alt+Q" },
];

const BACKDROP_OPTIONS: { id: WindowBackdropPreference; label: () => string; a11y: () => string }[] = [
  { id: "window", label: () => t("settings.backdrop.mica"), a11y: () => t("settings.backdrop.micaA11y") },
  { id: "sidebar", label: () => t("settings.backdrop.micaAlt"), a11y: () => t("settings.backdrop.micaAltA11y") },
  { id: "none", label: () => t("settings.backdrop.solid"), a11y: () => t("settings.backdrop.solidA11y") },
];

const SHORTCUT_ROWS: { keys: string; action: () => string }[] = [
  { keys: "Ctrl+K", action: () => t("settings.shortcuts.fullDiskSearch") },
  { keys: "Alt+Space", action: () => t("settings.shortcuts.quickLauncher") },
  { keys: "Space", action: () => t("settings.shortcuts.quickLook") },
  { keys: "Alt+Enter", action: () => t("settings.shortcuts.properties") },
  { keys: "Alt+Shift+P", action: () => t("settings.shortcuts.dualPane") },
  { keys: "Ctrl+N", action: () => t("settings.shortcuts.newWindow") },
  { keys: "Ctrl+T / Ctrl+W / Ctrl+Shift+T", action: () => t("settings.shortcuts.tabs") },
  { keys: "Ctrl+L / Ctrl+F", action: () => t("settings.shortcuts.addressAndFilter") },
  { keys: "Ctrl+,", action: () => t("settings.shortcuts.settings") },
  { keys: "Ctrl+`", action: () => t("settings.shortcuts.terminal") },
  { keys: "F2 / Del / Shift+Del", action: () => t("settings.shortcuts.renameDelete") },
  { keys: "Ctrl+Shift+C", action: () => t("settings.shortcuts.copyPath") },
  { keys: "Ctrl+Z / Ctrl+Y", action: () => t("settings.shortcuts.undoRedo") },
  { keys: "Ctrl+Click / Shift+Click", action: () => t("settings.shortcuts.multiSelect") },
  { keys: "↑ / ↓ / Shift+↑↓ / Home / End", action: () => t("settings.shortcuts.keyboardNav") },
  { keys: "Alt+Left / Right / Up / Backspace", action: () => t("settings.shortcuts.historyNav") },
  { keys: "F5 / Ctrl+R", action: () => t("settings.shortcuts.refresh") },
];

function OptionChip(props: {
  label: string;
  selected: boolean;
  icon?: IconName;
  a11y?: string;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      selected={props.selected}
      testID={props.testID}
      accessibilityLabel={props.a11y ?? props.label}
      onPress={props.onPress}
      class={`h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
        props.selected
          ? "border-primary bg-accent"
          : "border-border bg-card hover:bg-muted"
      } ${MOTION_CLASSES.hoverWash}`}
    >
      <If when={props.icon}>
        {(ic) => <Icon name={ic()} size={13} tone={props.selected ? "primary" : "muted"} />}
      </If>
      <Text
        class={`truncate text-xs ${
          props.selected ? "font-semibold text-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

function SettingCard(props: {
  title: string;
  description?: string;
  right?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View class="gap-3 rounded-xl border border-border bg-background/50 p-4">
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-medium text-foreground">{props.title}</Text>
          <If when={props.description}>
            {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
          </If>
        </View>
        {props.right}
      </View>
      <If when={props.children}>{props.children}</If>
    </View>
  );
}

function SettingGroupRow(props: {
  icon: IconName;
  title: string;
  description?: string;
  note?: string | null;
  last?: boolean;
  right?: JSX.Element;
}) {
  return (
    <View class={`gap-1.5 px-4 py-3.5 ${props.last ? "" : "border-b border-border/60"}`}>
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-1 min-w-0 flex-row items-center gap-3">
          <View class="w-5 shrink-0 items-center justify-center">
            <Icon name={props.icon} size={15} tone="muted" />
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-sm font-medium text-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
            </If>
          </View>
        </View>
        <View class="shrink-0">{props.right}</View>
      </View>
      <If when={props.note}>
        {(note) => <Text class="pl-8 text-xs text-muted-foreground">{note()}</Text>}
      </If>
    </View>
  );
}

function matchesFilter(query: string, keywords: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return q
    .split(/\s+/)
    .filter(Boolean)
    .every((tok) => keywords.toLowerCase().includes(tok));
}

export function SettingsView() {
  const activeSection = signal<SettingsSectionId>("general");
  const filterQuery = signal("");
  const launchAtLogin = signal(false);
  const launchAtLoginBusy = signal(false);
  const launchAtLoginNote = signal<string | null>(null);
  const initialShellStatus = OsShell.shellIntegrationStatus();
  const defaultFolderHandler = signal(initialShellStatus.defaultFolderHandler);
  const defaultFolderNote = signal<string | null>(null);
  const winEHandler = signal(initialShellStatus.winEHandler);
  const winENote = signal<string | null>(null);
  const copiedAboutInfo = signal(false);
  let copiedInfoTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
  });
  const draggingVerbKey = signal<string | null>(null);
  const draggingVerbOffsetY = signal(0);
  const PINNED_ROW_PITCH = 42; // h-9 (36px) + gap-1.5 (6px)

  if (desktopAvailable) {
    void Application.launchAtLogin()
      .then((enabled) => launchAtLogin.set(enabled))
      .catch(() => {});
  }

  const toggleDefaultFolderHandler = (next: boolean) => {
    defaultFolderNote.set(null);
    try {
      const applied = OsShell.setDefaultFolderHandler(next);
      defaultFolderHandler.set(applied);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      defaultFolderNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.shellIntegrationUnavailable")
          : msg,
      );
    }
  };

  const toggleWinEHandler = (next: boolean) => {
    winENote.set(null);
    try {
      const applied = OsShell.setWinEHandler(next);
      winEHandler.set(applied);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      winENote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.shellIntegrationUnavailable")
          : msg,
      );
    }
  };

  const defaultOpenLocationLabel = () => {
    const cur = defaultOpenLocation();
    return (
      DEFAULT_OPEN_LOCATION_OPTIONS.find((opt) => opt.id === cur)?.label() ??
      t("settings.launcher.openLocHome")
    );
  };

  const toggleLaunchAtLogin = async (next: boolean) => {
    if (launchAtLoginBusy()) return;
    launchAtLoginBusy.set(true);
    launchAtLoginNote.set(null);
    try {
      await Application.setLaunchAtLogin(next);
      launchAtLogin.set(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      launchAtLoginNote.set(
        msg.includes("UNAVAILABLE") || msg.includes("unavailable")
          ? t("settings.launcher.loginUnavailable")
          : msg,
      );
    } finally {
      launchAtLoginBusy.set(false);
    }
  };

  const isDark = () => colorScheme() === "dark";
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
  const cpuCount = DiskTree.cpuCount();
  const isSearching = () => filterQuery().trim().length > 0;
  const currentSectionMeta = () =>
    SECTIONS.find((s) => s.id === activeSection()) ?? SECTIONS[0];

  const showCard = (section: SettingsSectionId, keywords: string) => {
    if (isSearching()) return matchesFilter(filterQuery(), keywords);
    return activeSection() === section;
  };

  const anyVisibleCard = () =>
    showCard("general", STARTUP_GROUP_KEYWORDS) ||
    showCard("appearance", "language locale english chinese 简体中文 语言 跟随系统") ||
    showCard("appearance", "appearance theme dark light gray color mode 主题 深色 浅色 深灰 外观") ||
    showCard("appearance", "accent color swatch blue purple green orange rose slate 强调色 颜色") ||
    showCard("appearance", "window material backdrop mica translucent solid 窗口 材质 云母 纯色") ||
    showCard("appearance", "font family size typography noto sans sc system fonts 字体 字号 思源黑体 大小 微软雅黑") ||
    showCard("appearance", "file icons lucide windows system native 图标 系统") ||
    showCard("files", "show hidden items dotfiles system folders 隐藏 文件 文件夹") ||
    showCard("files", "file tags colored labels finder sidebar red blue 彩色 标签") ||
    showCard("files", "auto-calculate folder size calculate auto details column recursive 自动计算 文件夹 大小") ||
    showCard("files", "windows quick access sync pinned favorites 快速访问 同步 收藏夹") ||
    showCard("files", "context menu pinned shell extensions order sort reorder drag more options 右键 菜单 固定 扩展 排序 拖拽") ||
    showCard("shortcuts", "keyboard shortcuts keybindings 快捷键") ||
    showCard("launcher", "quick launcher search listary ntfs mft refs service hotkey floating popup 快速启动器 搜索 索引 服务 快捷键 悬浮窗") ||
    showCard("disktree", DISK_TREE_KEYWORDS) ||
    showCard("about", ABOUT_KEYWORDS);

  const pickIcons = (style: IconStyle) => setIconStyle(style);

  const copyAboutInfo = () => {
    const lines = [
      `${nshManifest.name} v${nshManifest.version} (Build ${nshManifest.build})`,
      `App ID: ${nshManifest.id}`,
      `Platform: ${formatPlatformName()}`,
      `CPU: ${cpuCount} logical cores`,
      `Search Index: ${indexSummary()}`,
      `Native Modules: ${NATIVE_MODULES.map((m) => m.name).join(", ")}`,
    ].join("\n");
    void Clipboard.writeText(lines);
    copiedAboutInfo.set(true);
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
    copiedInfoTimer = setTimeout(() => {
      copiedAboutInfo.set(false);
      copiedInfoTimer = null;
    }, 2000);
  };

  const indexSummary = () => {
    const st = indexStatus();
    if (st.state === "indexing") {
      return st.serviceConnected
        ? t("settings.launcher.summaryServiceScanning")
        : t("settings.launcher.summaryLocalScanning");
    }
    if (st.mode === "service" || st.mode === "ntfs-mft") {
      const label =
        st.mode === "service"
          ? t("settings.launcher.summaryService")
          : t("settings.launcher.summaryMft");
      const vols = st.indexedVolumes.map((v) => v.replace(/\\$/, "")).join(", ");
      const params = {
        label,
        vols,
        files: st.indexedFiles.toLocaleString(),
        apps: st.indexedApps,
      };
      return st.usnWatching
        ? t("settings.launcher.summaryReadyLive", params)
        : t("settings.launcher.summaryReady", params);
    }
    if (st.mode === "fallback") {
      return t("settings.launcher.summaryFallback", {
        files: st.indexedFiles.toLocaleString(),
        apps: st.indexedApps,
      });
    }
    return t("common.disabled");
  };

  return (
    <View testID="settings-view" class="flex-1 min-h-0 bg-card">
      {/* Top Settings Header with Arke-style "Find a setting" search */}
      <View class="h-12 shrink-0 flex-row items-center justify-between gap-4 border-b border-border bg-card px-5">
        <View class="flex-row items-center gap-2">
          <Icon name="settings" size={16} tone="primary" />
          <Text class="text-sm font-semibold text-foreground">{t("common.settings")}</Text>
        </View>

        <View class="h-8 w-64 flex-row items-center gap-1.5 rounded-full border border-input bg-background px-3">
          <Icon name="search" size={13} tone="muted" />
          <Input
            value={filterQuery()}
            onChange={filterQuery.set}
            placeholder={t("settings.findSetting")}
            accessibilityLabel={t("settings.findSetting")}
            returnKeyType="search"
            testID="settings-search-input"
            class="h-6 flex-1 border-0 bg-transparent px-0 text-xs"
          />
          <If when={filterQuery().length > 0}>
            <IconButton
              icon="x"
              size="xs"
              accessibilityLabel={t("settings.clearSearch")}
              onPress={() => filterQuery.set("")}
              class="size-4 rounded-full"
            />
          </If>
        </View>
      </View>

      {/* Arke Two-Column Split: Left Category Nav | Right Settings Content */}
      <View class="flex-1 min-h-0 flex-row">
        {/* Left Category Navigation */}
        <View class="w-52 shrink-0 gap-1 border-r border-border bg-background/50 p-2.5">
          <Each of={SECTIONS} key={(s) => s.id}>
            {(sec) => {
              const selected = () => !isSearching() && activeSection() === sec().id;
              return (
                <BaseButton
                  selected={selected()}
                  testID={`settings-nav-${sec().id}`}
                  accessibilityLabel={t("settings.sectionA11y", { label: sec().label() })}
                  onPress={() => {
                    filterQuery.set("");
                    activeSection.set(sec().id);
                  }}
                  class={`h-9 flex-row items-center gap-2.5 rounded-lg px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                    selected()
                      ? "bg-accent"
                      : "bg-transparent hover:bg-muted/70"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon
                    name={sec().icon}
                    size={15}
                    tone={selected() ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-sm ${
                      selected()
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground"
                    }`}
                  >
                    {sec().label()}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </View>

        {/* Right Scrollable Settings Canvas */}
        <Scroll class="flex-1 min-w-0">
          <View class="w-full max-w-[740px] gap-5 px-8 py-6">
            {/* Page Heading */}
            <View class="gap-1">
              <Text role="header" class="text-xl font-semibold text-foreground">
                {isSearching() ? t("settings.searchResults") : currentSectionMeta().label()}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {isSearching()
                  ? t("settings.showingMatching", { query: filterQuery().trim() })
                  : currentSectionMeta().description()}
              </Text>
            </View>

            {/* === General Cards === */}
            <If when={showCard("general", STARTUP_GROUP_KEYWORDS)}>
              <View class="gap-2.5">
                <Text class="text-sm font-semibold text-foreground">
                  {t("settings.launcher.startupSectionTitle")}
                </Text>
                <View
                  testID="startup-settings-group"
                  class="overflow-hidden rounded-xl border border-border bg-background/50"
                >
                  <SettingGroupRow
                    icon="app-window"
                    title={t("settings.launcher.trayTitle")}
                    description={t("settings.launcher.trayDesc")}
                    right={
                      <Switch
                        checked={minimizeToTray()}
                        onChange={(e) => setMinimizeToTray(e.checked)}
                        accessibilityLabel={t("settings.launcher.trayA11y")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <SettingGroupRow
                    icon="rotate-ccw"
                    title={t("settings.restoreTabs.title")}
                    description={t("settings.restoreTabs.desc")}
                    right={
                      <Switch
                        checked={restoreTabsOnStartup()}
                        onChange={({ checked }) => {
                          setRestoreTabsOnStartup(checked);
                          flushTabSession();
                        }}
                        accessibilityLabel={t("settings.restoreTabs.title")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <If when={platform.os === "windows"}>
                    <SettingGroupRow
                      icon="folder-open"
                      title={t("settings.launcher.defaultFolderTitle")}
                      description={t("settings.launcher.defaultFolderDesc")}
                      note={defaultFolderNote()}
                      right={
                        <Switch
                          checked={defaultFolderHandler()}
                          onChange={(e) => toggleDefaultFolderHandler(e.checked)}
                          accessibilityLabel={t("settings.launcher.defaultFolderA11y")}
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      }
                    />

                    <SettingGroupRow
                      icon="monitor"
                      title={t("settings.launcher.winETitle")}
                      description={t("settings.launcher.winEDesc")}
                      note={winENote()}
                      right={
                        <Switch
                          checked={winEHandler()}
                          onChange={(e) => toggleWinEHandler(e.checked)}
                          accessibilityLabel={t("settings.launcher.winEA11y")}
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      }
                    />
                  </If>

                  <SettingGroupRow
                    icon="columns-2"
                    title={t("settings.launcher.singleWindowTitle")}
                    description={t("settings.launcher.singleWindowDesc")}
                    right={
                      <Switch
                        checked={singleWindowMode()}
                        onChange={(e) => setSingleWindowMode(e.checked)}
                        accessibilityLabel={t("settings.launcher.singleWindowA11y")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <If when={desktopAvailable}>
                    <SettingGroupRow
                      icon="zap"
                      title={t("settings.launcher.loginTitle")}
                      description={t("settings.launcher.loginDesc")}
                      note={launchAtLoginNote()}
                      right={
                        <Switch
                          checked={launchAtLogin()}
                          disabled={launchAtLoginBusy()}
                          onChange={(e) => void toggleLaunchAtLogin(e.checked)}
                          accessibilityLabel={t("settings.launcher.loginA11y")}
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      }
                    />
                  </If>

                  <SettingGroupRow
                    icon="pin"
                    title={t("settings.launcher.showTrayIconTitle")}
                    description={t("settings.launcher.showTrayIconDesc")}
                    right={
                      <Switch
                        checked={showTrayIcon()}
                        onChange={(e) => setShowTrayIcon(e.checked)}
                        accessibilityLabel={t("settings.launcher.showTrayIconA11y")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <SettingGroupRow
                    icon="home"
                    title={t("settings.launcher.defaultOpenLocationTitle")}
                    description={t("settings.launcher.defaultOpenLocationDesc")}
                    last
                    right={
                      <Menu
                        align="end"
                        trigger={
                          <BaseButton
                            testID="default-open-location-trigger"
                            accessibilityLabel={t("settings.launcher.defaultOpenLocationA11y")}
                            class={`h-8 min-w-[132px] flex-row items-center justify-between gap-2 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Text class="truncate text-xs font-medium text-foreground">
                              {defaultOpenLocationLabel()}
                            </Text>
                            <Icon name="chevron-down" size={13} tone="muted" />
                          </BaseButton>
                        }
                      >
                        <Each of={DEFAULT_OPEN_LOCATION_OPTIONS} key={(opt) => opt.id}>
                          {(opt) => (
                            <MenuItem
                              label={opt().label()}
                              icon={defaultOpenLocation() === opt().id ? "check" : opt().icon}
                              onSelect={() => setDefaultOpenLocation(opt().id)}
                            />
                          )}
                        </Each>
                      </Menu>
                    }
                  />
                </View>
              </View>
            </If>

            {/* === Appearance Cards === */}
            <If when={showCard("appearance", "language locale english chinese 简体中文 语言 跟随系统")}>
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

            <If when={showCard("appearance", "appearance theme dark light gray color mode 主题 深色 浅色 深灰 外观")}>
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

            <If when={showCard("appearance", "accent color swatch blue purple green orange rose slate 强调色 颜色")}>
              <SettingCard
                title={t("settings.accent.title")}
                description={t("settings.accent.desc")}
              >
                <View class="flex-row flex-wrap gap-2">
                  <Each of={ACCENT_PRESETS} key={(p) => p.id}>
                    {(preset) => {
                      const selected = () => accentColor() === preset().id;
                      const label = () => localizedAccentLabel(preset().id);
                      return (
                        <BaseButton
                          selected={selected()}
                          accessibilityLabel={t("settings.accent.optionA11y", { label: label() })}
                          onPress={() => setAccentColor(preset().id)}
                          class={`h-9 min-w-[30%] flex-1 flex-row items-center gap-2 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                            selected()
                              ? "border-primary bg-accent"
                              : "border-border bg-card hover:bg-muted"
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
              </SettingCard>
            </If>

            <If when={showCard("appearance", "window material backdrop mica translucent solid 窗口 材质 云母 纯色")}>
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

            <If when={showCard("appearance", "font family size typography noto sans sc system fonts 字体 字号 思源黑体 大小 微软雅黑")}>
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
                          disabled={fontSizePref() <= MIN_FONT_SIZE}
                          onPress={() => setFontSizePreference(fontSizePref() - 1)}
                        />
                        <Badge
                          label={
                            fontSizePref() === DEFAULT_FONT_SIZE
                              ? `${fontSizePref()}px · ${t("settings.typography.sizeDefaultBadge")}`
                              : `${fontSizePref()}px`
                          }
                        />
                        <IconButton
                          icon="plus"
                          size="xs"
                          testID="font-size-inc"
                          tooltip={t("settings.typography.increaseSize")}
                          accessibilityLabel={t("settings.typography.increaseSize")}
                          disabled={fontSizePref() >= MAX_FONT_SIZE}
                          onPress={() => setFontSizePreference(fontSizePref() + 1)}
                        />
                      </View>
                    </View>
                    <View testID="font-size-selector" class="flex-row gap-1.5">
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
                      {t("settings.typography.previewHeading")}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.typography.previewSample")}
                    </Text>
                  </View>
                </View>
              </SettingCard>
            </If>

            <If when={showCard("appearance", "file icons lucide windows system native 图标 系统")}>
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

            {/* === Files & Folders Cards === */}
            <If when={showCard("files", "show hidden items dotfiles system folders 隐藏 文件 文件夹")}>
              <SettingCard
                title={t("settings.hidden.title")}
                description={t("settings.hidden.desc")}
                right={
                  <Switch
                    checked={showHidden()}
                    onChange={() => toggleShowHidden()}
                    accessibilityLabel={t("settings.hidden.title")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "file tags colored labels finder sidebar red blue 彩色 标签")}>
              <SettingCard
                title={t("settings.fileTags.title")}
                description={t("settings.fileTags.desc")}
                right={
                  <Switch
                    checked={fileTagsEnabled()}
                    onChange={({ checked }) => setFileTagsEnabled(checked)}
                    accessibilityLabel={t("settings.fileTags.a11y")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "auto-calculate folder size calculate auto details column recursive 自动计算 文件夹 大小")}>
              <SettingCard
                title={t("settings.folderSizes.title")}
                description={t("settings.folderSizes.desc")}
                right={
                  <Switch
                    checked={autoCalculateFolderSizes()}
                    onChange={({ checked }) => setAutoCalculateFolderSizes(checked)}
                    accessibilityLabel={t("settings.folderSizes.title")}
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "windows quick access sync pinned favorites 快速访问 同步 收藏夹")}>
              <SettingCard
                title={t("settings.quickAccess.title")}
                description={t("settings.quickAccess.desc")}
                right={
                  <View class="flex-row items-center gap-2">
                    <If when={quickAccessSyncStatus().length > 0}>
                      <Badge label={quickAccessSyncStatus()} />
                    </If>
                    <Button
                      label={
                        quickAccessSyncing()
                          ? t("settings.quickAccess.syncing")
                          : t("settings.quickAccess.syncNow")
                      }
                      icon="refresh-cw"
                      variant="outline"
                      size="sm"
                      disabled={quickAccessSyncing()}
                      accessibilityLabel={t("settings.quickAccess.a11y")}
                      onPress={() => void syncWindowsQuickAccessNow()}
                    />
                  </View>
                }
              />
            </If>

            <If when={showCard("files", "context menu pinned shell extensions order sort reorder drag more options 右键 菜单 固定 扩展 排序 拖拽")}>
              <SettingCard
                title={t("settings.pinnedMenu.title")}
                description={t("settings.pinnedMenu.desc")}
                right={
                  <If when={pinnedShellVerbs().length > 0}>
                    <View class="flex-row items-center gap-2">
                      <Badge label={`${pinnedShellVerbs().length}`} />
                      <Button
                        label={t("common.clearAll")}
                        variant="ghost"
                        size="xs"
                        accessibilityLabel={t("settings.pinnedMenu.clearAllA11y")}
                        onPress={clearPinnedShellVerbs}
                      />
                    </View>
                  </If>
                }
              >
                <If
                  when={pinnedShellVerbs().length > 0}
                  else={
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.pinnedMenu.empty")}
                    </Text>
                  }
                >
                  <View class="gap-1.5 border-t border-border pt-3">
                    <Each of={pinnedShellVerbs()} key={(v) => v.key}>
                      {(verb) => {
                        let dragStartPageY = 0;
                        let dragOriginIdx = 0;
                        const isDragging = () => draggingVerbKey() === verb().key;
                        return (
                          <View
                            testID={`pinned-verb-row-${verb().key}`}
                            style={{
                              zIndex: isDragging() ? 10 : 0,
                              transform: isDragging()
                                ? [{ translateY: draggingVerbOffsetY() }]
                                : undefined,
                            }}
                            class={`h-9 flex-row items-center gap-2 rounded-(--radius) border px-2 ${
                              isDragging()
                                ? "border-primary bg-accent shadow-md"
                                : "border-border bg-card hover:bg-muted/60"
                            }`}
                          >
                            {/* Drag handle + draggable label area */}
                            <View
                              testID={`pinned-verb-drag-${verb().key}`}
                              focusable
                              accessibilityLabel={t("settings.pinnedMenu.dragA11y", { label: verb().label })}
                              style={{ cursor: isDragging() ? "grabbing" : "grab" }}
                              onStartShouldSetResponder={() => pinnedShellVerbs().length > 1}
                              onMoveShouldSetResponder={() => pinnedShellVerbs().length > 1}
                              onResponderTerminationRequest={() => false}
                              onResponderGrant={(e) => {
                                dragStartPageY = e.pageY;
                                dragOriginIdx = pinnedShellVerbs().findIndex(
                                  (v) => v.key === verb().key,
                                );
                                draggingVerbKey.set(verb().key);
                                draggingVerbOffsetY.set(0);
                                return true;
                              }}
                              onResponderMove={(e) => {
                                const list = pinnedShellVerbs();
                                if (list.length <= 1) return;
                                const dy = e.pageY - dragStartPageY;
                                const targetIdx = Math.max(
                                  0,
                                  Math.min(
                                    list.length - 1,
                                    dragOriginIdx + Math.round(dy / PINNED_ROW_PITCH),
                                  ),
                                );
                                reorderPinnedShellVerb(verb().key, targetIdx, false);
                                const residual = dy - (targetIdx - dragOriginIdx) * PINNED_ROW_PITCH;
                                draggingVerbOffsetY.set(
                                  Math.max(-PINNED_ROW_PITCH * 0.6, Math.min(PINNED_ROW_PITCH * 0.6, residual)),
                                );
                              }}
                              onResponderRelease={() => {
                                const idx = pinnedShellVerbs().findIndex(
                                  (v) => v.key === verb().key,
                                );
                                draggingVerbKey.set(null);
                                draggingVerbOffsetY.set(0);
                                if (idx >= 0) {
                                  reorderPinnedShellVerb(verb().key, idx, true);
                                }
                              }}
                              onResponderTerminate={() => {
                                draggingVerbKey.set(null);
                                draggingVerbOffsetY.set(0);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "ArrowUp") {
                                  movePinnedShellVerb(verb().key, "up");
                                } else if (e.key === "ArrowDown") {
                                  movePinnedShellVerb(verb().key, "down");
                                }
                              }}
                              class="flex-1 min-w-0 h-full flex-row items-center gap-2 focus-visible:outline-none"
                            >
                              <View class="w-4 items-center justify-center opacity-60">
                                <Icon name="grip-vertical" size={14} tone="muted" />
                              </View>
                              <View class="w-4 items-center justify-center">
                                <If
                                  when={verb().iconUri}
                                  else={<Icon name="pin" size={13} tone="muted" />}
                                >
                                  {(uri) => (
                                    <Image
                                      src={uri()}
                                      accessibilityElementsHidden
                                      class="object-contain"
                                      style={{ width: 14, height: 14 }}
                                    />
                                  )}
                                </If>
                              </View>
                              <Text class="flex-1 truncate text-xs font-medium text-foreground">
                                {verb().label}
                              </Text>
                              <If when={verb().hasSubmenu}>
                                <Badge label={t("settings.pinnedMenu.submenu")} />
                              </If>
                            </View>
                            <IconButton
                              icon="pin-off"
                              size="xs"
                              accessibilityLabel={t("settings.pinnedMenu.unpinA11y", { label: verb().label })}
                              tooltip={t("settings.pinnedMenu.unpin")}
                              onPress={() => togglePinnedShellVerb(verb().key, verb().label)}
                            />
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </SettingCard>
            </If>

            {/* === Shortcuts Card === */}
            <If when={showCard("shortcuts", "keyboard shortcuts keybindings 快捷键")}>
              <SettingCard
                title={t("settings.shortcuts.title")}
                description={t("settings.shortcuts.desc")}
              >
                <View class="gap-2">
                  <Each of={SHORTCUT_ROWS} key={(row) => row.keys}>
                    {(row) => (
                      <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-1.5">
                        <Text class="flex-1 text-xs text-foreground">{row().action()}</Text>
                        <Badge label={row().keys} />
                      </View>
                    )}
                  </Each>
                </View>
              </SettingCard>
            </If>

            {/* === Search & Launcher Cards === */}
            <If when={showCard("launcher", "quick launcher search listary ntfs mft refs service hotkey floating popup 快速启动器 搜索 索引 服务 快捷键 悬浮窗")}>
              <View class="gap-4">
                <SettingCard
                  title={t("settings.launcher.title")}
                  description={t("settings.launcher.desc")}
                  right={
                    <Switch
                      checked={quickSearchEnabled()}
                      onChange={(e) => setQuickSearchEnabled(e.checked)}
                      accessibilityLabel={t("settings.launcher.enableA11y")}
                      trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                      thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                    />
                  }
                >
                  <If when={quickSearchEnabled()}>
                    <View class="gap-3 border-t border-border pt-3">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="flex-1 text-xs text-muted-foreground">{indexSummary()}</Text>
                        <If when={indexStatus().serviceConnected}>
                          <Badge label={t("settings.launcher.serviceActive")} />
                        </If>
                      </View>

                      <View class="flex-row flex-wrap gap-2">
                        <BaseButton
                          accessibilityLabel={t("launcher.rebuildIndexA11y")}
                          disabled={indexStatus().state === "indexing"}
                          onPress={rebuildSearchIndex}
                          class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Icon name="refresh-cw" size={13} tone="muted" class="shrink-0" />
                          <Text class="truncate text-xs text-foreground">{t("launcher.rebuildIndex")}</Text>
                        </BaseButton>
                        <If when={!indexStatus().serviceConnected}>
                          <BaseButton
                            accessibilityLabel={t("launcher.installServiceA11y")}
                            onPress={installIndexService}
                            class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-primary/40 bg-accent px-3 hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Icon name="shield" size={13} tone="primary" class="shrink-0" />
                            <Text class="truncate text-xs font-medium text-primary">
                              {indexStatus().serviceInstalled
                                ? t("settings.launcher.repairService")
                                : t("launcher.installService")}
                            </Text>
                          </BaseButton>
                        </If>
                        <If when={indexStatus().serviceInstalled}>
                          <BaseButton
                            accessibilityLabel={t("settings.launcher.uninstallServiceA11y")}
                            onPress={uninstallIndexService}
                            class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Icon name="trash-2" size={13} tone="destructive" class="shrink-0" />
                            <Text class="truncate text-xs text-foreground">
                              {t("settings.launcher.uninstallService")}
                            </Text>
                          </BaseButton>
                        </If>
                      </View>
                    </View>
                  </If>
                </SettingCard>

                <If when={quickSearchEnabled()}>
                  <SettingCard
                    title={t("settings.launcher.floatingTitle")}
                    description={t("settings.launcher.floatingDesc")}
                    right={
                      <Switch
                        checked={floatingLauncher()}
                        onChange={(e) => setFloatingLauncher(e.checked)}
                        accessibilityLabel={t("settings.launcher.floatingA11y")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <SettingCard
                    title={t("settings.launcher.hotkeyTitle")}
                    description={
                      floatingLauncher()
                        ? t("settings.launcher.hotkeyDescFloating")
                        : t("settings.launcher.hotkeyDescMain")
                    }
                    right={
                      <Switch
                        checked={globalHotkeyEnabled()}
                        onChange={(e) => setGlobalHotkeyEnabled(e.checked)}
                        accessibilityLabel={t("settings.launcher.hotkeyA11y")}
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  >
                    <If when={globalHotkeyEnabled()}>
                      <View class="gap-2 border-t border-border pt-3">
                        <View class="flex-row flex-wrap gap-2">
                          <Each of={HOTKEY_OPTIONS} key={(h) => h.id}>
                            {(opt) => (
                              <OptionChip
                                label={opt().label}
                                a11y={t("settings.launcher.hotkeyOptionA11y", { label: opt().label })}
                                selected={globalHotkeyCombo() === opt().id}
                                onPress={() => setGlobalHotkeyCombo(opt().id)}
                              />
                            )}
                          </Each>
                        </View>
                        <If when={globalHotkeyError()}>
                          {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
                        </If>
                      </View>
                    </If>
                  </SettingCard>
                </If>
              </View>
            </If>

            {/* === Disk Space Analyzer (DiskTree) Cards === */}
            <If when={showCard("disktree", DISK_TREE_KEYWORDS)}>
              <View class="gap-4">
                <SettingCard
                  title={t("settings.diskTree.title")}
                  description={t("settings.diskTree.desc")}
                  right={
                    <Switch
                      checked={diskTreeEnabled()}
                      onChange={({ checked }) => {
                        setDiskTreeEnabled(checked);
                        if (!checked) closeAllDiskTreeTabs();
                      }}
                      accessibilityLabel={t("settings.diskTree.enableA11y")}
                      trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                      thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                    />
                  }
                />

                <If when={diskTreeEnabled()}>
                  <SettingCard
                    title={t("settings.diskTree.metricTitle")}
                    description={t("settings.diskTree.metricDesc")}
                  >
                    <View class="gap-3">
                      <View class="gap-1.5">
                        <Text class="text-xs font-medium text-muted-foreground">
                          {t("settings.diskTree.metricLabel")}
                        </Text>
                        <View class="flex-row gap-2">
                          <Each of={DISK_TREE_METRIC_OPTIONS} key={(opt) => opt.id}>
                            {(opt) => (
                              <OptionChip
                                label={opt().label()}
                                a11y={t("settings.diskTree.metricA11y", { label: opt().label() })}
                                selected={diskTreeMetric() === opt().id}
                                onPress={() => setDiskTreeMetric(opt().id)}
                              />
                            )}
                          </Each>
                        </View>
                      </View>

                      <Separator class="my-0" />

                      <View class="gap-1.5">
                        <Text class="text-xs font-medium text-muted-foreground">
                          {t("settings.diskTree.sortLabel")}
                        </Text>
                        <View class="flex-row gap-2">
                          <Each of={DISK_TREE_SORT_OPTIONS} key={(opt) => opt.id}>
                            {(opt) => {
                              const label = () =>
                                opt().id === "metric"
                                  ? diskTreeMetric() === "files"
                                    ? t("diskTree.sortMostFiles")
                                    : t("diskTree.sortLargest")
                                  : opt().label();
                              return (
                                <OptionChip
                                  label={label()}
                                  a11y={t("settings.diskTree.sortA11y", { label: label() })}
                                  selected={diskTreeSort() === opt().id}
                                  onPress={() => setDiskTreeSort(opt().id)}
                                />
                              );
                            }}
                          </Each>
                        </View>
                      </View>
                    </View>
                  </SettingCard>

                  <SettingCard
                    title={t("settings.diskTree.scopeTitle")}
                    description={t("settings.diskTree.scopeDesc")}
                  >
                    <View class="gap-3">
                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="text-xs font-medium text-foreground">
                            {t("settings.diskTree.includeHiddenTitle")}
                          </Text>
                          <Text class="text-xs text-muted-foreground">
                            {t("settings.diskTree.includeHiddenDesc")}
                          </Text>
                        </View>
                        <Switch
                          checked={diskTreeShowHidden()}
                          onChange={({ checked }) => setDiskTreeShowHidden(checked)}
                          accessibilityLabel={t("settings.diskTree.includeHiddenA11y")}
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      </View>

                      <Separator class="my-0" />

                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="text-xs font-medium text-foreground">
                            {t("settings.diskTree.apparentTitle")}
                          </Text>
                          <Text class="text-xs text-muted-foreground">
                            {t("settings.diskTree.apparentDesc")}
                          </Text>
                        </View>
                        <Switch
                          checked={diskTreeApparentSize()}
                          onChange={({ checked }) => setDiskTreeApparentSize(checked)}
                          accessibilityLabel={t("settings.diskTree.apparentA11y")}
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      </View>
                    </View>
                  </SettingCard>

                  <SettingCard
                    title={t("settings.diskTree.depthTitle")}
                    description={t("settings.diskTree.depthDesc")}
                  >
                    <View class="flex-row gap-2">
                      <Each of={[1, 2, 3]} key={(d) => String(d)}>
                        {(d) => (
                          <OptionChip
                            label={t("diskTree.depthValue", { depth: d() })}
                            a11y={t("settings.diskTree.depthA11y", { depth: d() })}
                            selected={diskTreeDepth() === d()}
                            onPress={() => setDiskTreeDepth(d())}
                          />
                        )}
                      </Each>
                    </View>
                  </SettingCard>

                  <SettingCard
                    title={t("settings.diskTree.workersTitle")}
                    description={t("settings.diskTree.workersDesc")}
                    right={<Badge label={t("diskTree.cpusBadge", { count: cpuCount })} />}
                  >
                    <View class="gap-1.5">
                      <Each of={DISK_TREE_WORKER_PRESETS} key={(p) => p.id}>
                        {(preset) => {
                          const workers = () => resolveDiskTreeWorkers(preset().id, cpuCount);
                          const fillWidth = (): `${number}%` =>
                            `${Math.max(8, Math.round((workers() / Math.max(1, cpuCount)) * 100))}%`;
                          const selected = () => diskTreeWorkerPreset() === preset().id;
                          return (
                            <BaseButton
                              selected={selected()}
                              accessibilityLabel={t("settings.diskTree.workersA11y", { label: preset().label() })}
                              onPress={() => setDiskTreeWorkerPreset(preset().id)}
                              class={`h-9 flex-row items-center gap-3 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                                selected()
                                  ? "border-primary bg-accent"
                                  : "border-border bg-card hover:bg-muted"
                              } ${MOTION_CLASSES.hoverWash}`}
                            >
                              <Icon
                                name="check"
                                size={13}
                                tone={selected() ? "primary" : "muted"}
                                class={selected() ? "opacity-100" : "opacity-0"}
                              />
                              <Text
                                class={`w-36 truncate text-xs ${
                                  selected()
                                    ? "font-semibold text-foreground"
                                    : "font-medium text-foreground"
                                }`}
                              >
                                {preset().label()}
                              </Text>
                              <View class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                                <View
                                  style={{ width: fillWidth() }}
                                  class="h-full rounded-full bg-primary"
                                />
                              </View>
                              <Text class="w-20 text-right text-xs text-muted-foreground tabular-nums">
                                {workers() === 1
                                  ? t("diskTree.workerCountOne")
                                  : t("diskTree.workerCountMany", { count: workers() })}
                              </Text>
                            </BaseButton>
                          );
                        }}
                      </Each>
                    </View>
                  </SettingCard>
                </If>
              </View>
            </If>

            {/* === About Cards === */}
            <If when={showCard("about", ABOUT_KEYWORDS)}>
              <View testID="settings-about-section" class="gap-4">
                <View
                  testID="about-hero-card"
                  class="gap-4 rounded-xl border border-border bg-background/50 p-5"
                >
                  <View class="flex-row items-center gap-4">
                    <View class="size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-card p-1.5">
                      <Image
                        src={appIcon}
                        accessibilityElementsHidden
                        class="size-full object-contain"
                      />
                    </View>
                    <View class="flex-1 min-w-0 gap-1">
                      <View class="flex-row flex-wrap items-center gap-2">
                        <Text class="text-lg font-semibold text-foreground">
                          {nshManifest.name}
                        </Text>
                        <Badge label={`v${nshManifest.version}`} />
                        <Badge label={`Build ${nshManifest.build}`} />
                      </View>
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.tagline")}
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row flex-wrap gap-2 border-t border-border pt-3">
                    <Button
                      label={
                        copiedAboutInfo()
                          ? t("settings.about.copied")
                          : t("settings.about.copyInfo")
                      }
                      icon={copiedAboutInfo() ? "check" : "copy"}
                      variant="outline"
                      size="sm"
                      testID="about-copy-info-btn"
                      onPress={copyAboutInfo}
                    />
                    <Button
                      label={t("settings.about.openGithub")}
                      icon="external-link"
                      variant="ghost"
                      size="sm"
                      testID="about-github-btn"
                      onPress={() => OsShell.openExternal(GITHUB_REPO_URL)}
                    />
                  </View>
                </View>

                <SettingCard
                  title={t("settings.about.envTitle")}
                  description={t("settings.about.envDesc")}
                >
                  <View class="gap-2 border-t border-border pt-3">
                    <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.versionLabel")}
                      </Text>
                      <Text class="font-mono text-xs font-medium text-foreground">
                        {`v${nshManifest.version} (Build ${nshManifest.build})`}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.appIdLabel")}
                      </Text>
                      <Text class="font-mono text-xs text-foreground">
                        {nshManifest.id}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.platformLabel")}
                      </Text>
                      <Text class="text-xs text-foreground">
                        {formatPlatformName()}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.cpuLabel")}
                      </Text>
                      <Text class="text-xs text-foreground">
                        {t("settings.about.cpuValue", { count: cpuCount })}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.searchEngineLabel")}
                      </Text>
                      <Text class="flex-1 text-right text-xs text-foreground">
                        {indexSummary()}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-between gap-4">
                      <Text class="text-xs text-muted-foreground">
                        {t("settings.about.stackLabel")}
                      </Text>
                      <Text class="text-xs text-foreground">
                        {t("settings.about.stackValue")}
                      </Text>
                    </View>
                  </View>
                </SettingCard>

                <SettingCard
                  title={t("settings.about.modulesTitle")}
                  description={t("settings.about.modulesDesc")}
                >
                  <View class="gap-2 border-t border-border pt-3">
                    <Each of={NATIVE_MODULES} key={(m) => m.name}>
                      {(mod) => (
                        <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                          <Badge label={mod().name} />
                          <Text class="flex-1 text-right text-xs text-muted-foreground">
                            {mod().desc()}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </SettingCard>
              </View>
            </If>

            {/* Empty Search State */}
            <If when={!anyVisibleCard()}>
              <View class="items-center justify-center gap-2 rounded-xl border border-border bg-background/40 py-12 px-4">
                <Icon name="search" size={20} tone="muted" />
                <Text class="text-sm font-medium text-foreground">{t("settings.noMatchingTitle")}</Text>
                <Text class="text-xs text-muted-foreground">
                  {t("settings.noMatchingDesc")}
                </Text>
              </View>
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
