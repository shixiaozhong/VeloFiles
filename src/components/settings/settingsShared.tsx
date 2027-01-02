import { officialCatalog } from "../../store/plugins/catalog";
import { CompactButton } from "../../ui/Button";
// Shared primitives, section registry, and keyword-matching helpers for SettingsView.
import type { JSX } from "nsh";
import { linkedSignal, platform, signal, View } from "nsh";
import { OsShell } from "os-shell";
import { t } from "../../i18n";
import { indexStatus, type PluginCategory } from "../../store";
import { Card, Icon, Text, type IconName } from "../../ui";

export { SelectField as SettingSelect } from "../../ui/SelectField";

// Keep whitespace and the caret intact until the user finishes editing.
export function createSettingDraft(read: () => string, save: (value: string) => void) {
  const value = linkedSignal(read);
  const commit = () => {
    const next = value().trim();
    if (next !== read()) save(next);
    value.set(next);
  };
  return { value, commit };
}

export type SettingsSectionId =
  | "general"
  | "appearance"
  | "files"
  | "preview"
  | "shortcuts"
  | "launcher"
  | "disktree"
  | "plugins"
  | "about";

let _requestedSettingsSeq = 0;
const _requestedSettingsEntry = signal<{ section: SettingsSectionId; seq: number; pluginId?: string } | null>(null);

export const requestedSettingsEntry = () => _requestedSettingsEntry();
export const requestedSettingsSection = (): SettingsSectionId | null =>
  _requestedSettingsEntry()?.section ?? null;

export function requestSettingsSection(section: SettingsSectionId, pluginId?: string) {
  _requestedSettingsSeq += 1;
  _requestedSettingsEntry.set({ section, seq: _requestedSettingsSeq, pluginId });
}

export function clearRequestedSettingsSection() {
  _requestedSettingsEntry.set(null);
}

export type PluginsViewTab = "catalog" | "installed" | "runtime";
export type PluginCategoryFilter = "all" | PluginCategory;

export interface SettingsPluginsTabState {
  activeTab: PluginsViewTab;
  selectedCategory: PluginCategoryFilter;
  searchQuery: string;
  configuringPluginId: string | null;
}

export interface SettingsTabUiState {
  section: SettingsSectionId;
  query: string;
  scrollY: number;
  plugins?: SettingsPluginsTabState;
}

const _settingsTabStates = new Map<string, SettingsTabUiState>();

export function getSettingsTabState(tabKey: string): SettingsTabUiState | undefined {
  return _settingsTabStates.get(tabKey);
}

export function saveSettingsTabState(tabKey: string, state: SettingsTabUiState) {
  _settingsTabStates.delete(tabKey);
  _settingsTabStates.set(tabKey, state);
  if (_settingsTabStates.size > 32) {
    const oldest = _settingsTabStates.keys().next().value;
    if (oldest !== undefined) _settingsTabStates.delete(oldest);
  }
}

export function patchSettingsTabState(
  tabKey: string,
  patch: Partial<SettingsTabUiState>,
) {
  const prev = _settingsTabStates.get(tabKey);
  saveSettingsTabState(tabKey, {
    section: prev?.section ?? "general",
    query: prev?.query ?? "",
    scrollY: prev?.scrollY ?? 0,
    plugins: prev?.plugins,
    ...patch,
  });
}

export type ShowCardFn = (section: SettingsSectionId, keywords: string) => boolean;

export const STARTUP_GROUP_KEYWORDS =
  "external navigation 外部应用导航 " +
  "startup background tray system tray minimize notification area close restore tabs session open folder default handler explorer win+e single window multi window launch login autostart silent hidden auto open window new tab default location home desktop downloads documents user 启动 后台 托盘 系统托盘 通知区域 关闭 恢复 标签页 默认 文件夹 资源管理器 单一窗口 多窗口 开机 自启动 静默 自动打开 主窗口 打开位置 主页 桌面 下载 文档 用户目录";

export const TERMINAL_GROUP_KEYWORDS =
  "terminal shell console command prompt cmd powershell pwsh windows terminal wt git bash nex wezterm alacritty tabby warp windterm cmder conemu hyper rio ghostty mobaxterm custom exe browse 终端 命令行 控制台 默认终端 自定义 浏览 程序";

export const PREVIEW_KEYWORDS = "csv tsv table rows 表格 行数 " +
  "file preview quick look space spacebar video audio autoplay mute muted silent loop repeat code wrap soft wrap markdown rendered source text limit size details pane 文件 预览 快速预览 空格 空格键 视频 音频 自动播放 静音 循环 代码 自动换行 源码 体积 上限 详细信息 窗格";

export const DISK_TREE_KEYWORDS =
  "disk space analyzer disktree treemap storage size files age sort oldest newest hidden apparent depth workers miser balanced aggressive battery 磁盘 空间 分析 树图 大小 文件 线程 深度";

export function pluginKeywords() {
  const terms = officialCatalog().flatMap((item) => [
    item.name, item.nameZh, item.description, item.descriptionZh,
    ...(item.tags ?? []), ...(item.extensions ?? []),
  ]);
  return ["plugins browse installed activity extensions addons marketplace category install uninstall vfplugin sidecar",
    "插件 浏览插件 官方插件 插件管理 已安装 运行监控 插件市场 扩展 分类 下载 安装 卸载 原生",
    ...terms].join(" ");
}

export const ABOUT_KEYWORDS =
  "about version build app id platform windows rust nsh velofiles github environment update updates upgrade check auto latest log logs diagnostics welcome onboarding guide setup proxy mirror route gh-proxy 关于 版本 软件 信息 环境 更新 检查 升级 自动更新 日志 诊断 欢迎 引导 向导 代理 线路 加速";

export const SETTINGS_KEYWORDS = {
  language: "language locale english chinese 简体中文 语言 跟随系统",
  theme: "appearance theme winui apple material shadcn heroui classic native 经典 设计 风格 dark light gray color mode 主题 深色 浅色 深灰 外观",
  accent:
    "accent color swatch custom picker hex system windows follow blue purple green orange rose slate 强调色 颜色 自定义 取色 调色盘 跟随系统 系统",
  colorStyle:
    "color style scheme palette vibrant ambient soft monochrome material tonal 配色 配色风格 风格 鲜明 氛围 柔和 单色",
  backdrop: "window material backdrop mica acrylic blur translucent solid 窗口 材质 云母 亚克力 毛玻璃 透明 纯色",
  typography: "font family size typography noto sans sc system fonts 字体 字号 思源黑体 大小 微软雅黑",
  icons: "file icons lucide windows system native 图标 系统",
  smoothScrolling: "smooth scrolling wheel animation glide motion 平滑 滚动 滚轮 动画 丝滑",
  folderView: "remember view per folder global layout details grid columns icon size 按文件夹 记忆 视图 全局 分栏 图标 布局",
  hidden: "show hidden items dotfiles system folders 隐藏 文件 文件夹",
  fileTags: "file tags colored labels finder sidebar red blue 彩色 标签",
  taskLimit:
    "concurrent tasks concurrency limit queue transfer copy background 后台任务 并发上限 任务排队 文件传输 复制",
  folderSizes:
    "show folder sizes auto-calculate folder size calculate auto details column recursive 显示文件夹大小 自动计算 文件夹 大小",
  quickAccess: "windows quick access sync pinned favorites 快速访问 同步 收藏夹",
  pinnedMenu: "context menu pinned shell extensions order sort reorder drag more options 右键 菜单 固定 扩展 排序 拖拽",
  shortcuts: "keyboard shortcuts keybindings hotkey custom rebind reset conflict navigation tabs files workspace quick look 快捷键 按键 键位 自定义 修改 冲突 恢复默认 导航 标签页 文件",
  launcher: "quick launcher search listary ntfs mft refs index status service cache maintenance repair 缓存 索引状态 索引维护 修复 global shortcut hotkey floating window popup 快速启动器 搜索 索引 服务 全局快捷键 全局唤起快捷键 独立悬浮窗",
} as const;

export interface SectionDef {
  id: SettingsSectionId;
  label: () => string;
  icon: IconName;
  description: () => string;
}

export const SECTIONS: SectionDef[] = [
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
    id: "preview",
    label: () => t("settings.sections.preview"),
    icon: "eye",
    description: () => t("settings.sections.previewDesc"),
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
    id: "plugins",
    label: () => t("settings.sections.plugins"),
    icon: "puzzle",
    description: () => t("settings.sections.pluginsDesc"),
  },
  {
    id: "about",
    label: () => t("settings.sections.about"),
    icon: "info",
    description: () => t("settings.sections.aboutDesc"),
  },
];

let cachedWindowsVersionLabel: string | null | undefined;

export function formatPlatformName(): string {
  if (platform.os === "windows") {
    if (cachedWindowsVersionLabel === undefined) {
      try {
        cachedWindowsVersionLabel = OsShell.osVersionLabel?.() ?? null;
      } catch {
        cachedWindowsVersionLabel = null;
      }
    }
    if (cachedWindowsVersionLabel) {
      return cachedWindowsVersionLabel;
    }
  }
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

export function formatIndexSummary(): string {
  const st = indexStatus();
  if (st.state === "indexing") {
    return st.serviceConnected
      ? t("settings.launcher.summaryServiceScanning")
      : t("settings.launcher.summaryLocalScanning");
  }
  if (st.mode === "service" || st.mode === "ntfs-mft") {
    if (!st.indexedVolumes.length && st.resyncingVolumes?.length) {
      return t("settings.launcher.summaryResyncing");
    }
    const label =
      st.mode === "service"
        ? t("settings.launcher.summaryService")
        : t("settings.launcher.summaryMft");
    const vols = st.indexedVolumes.map((v) => v.replace(/\\$/, "")).join(", ");
    const params = {
      label,
      vols,
      files: st.indexedFiles.toLocaleString(),
    };
    return st.usnWatching
      ? t("settings.launcher.summaryReadyLive", params)
      : t("settings.launcher.summaryReady", params);
  }
  if (st.mode === "fallback") {
    return t("settings.launcher.summaryFallback", {
      files: st.indexedFiles.toLocaleString(),
    });
  }
  return t("common.disabled");
}

export function matchesFilter(query: string, keywords: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return q
    .split(/\s+/)
    .filter(Boolean)
    .every((tok) => keywords.toLowerCase().includes(tok));
}

export function OptionChip(props: {
  label: string;
  selected: boolean;
  fitLabel?: boolean;
  icon?: IconName;
  a11y?: string;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <CompactButton
      selected={props.selected}
      testID={props.testID}
      accessibilityLabel={props.a11y ?? props.label}
      onPress={props.onPress}
      class={`h-8 flex-row items-center justify-center gap-1.5 border px-3 ${props.fitLabel ? "grow shrink min-w-0" : "flex-1"}`}
    >
      <If when={props.icon}>
        {(ic) => <Icon name={ic()} size={13} tone={props.selected ? "primary" : "muted"} />}
      </If>
      <Text
        variant="control" class={`min-w-0 shrink truncate ${
          props.selected ? "font-semibold text-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </CompactButton>
  );
}

export function SettingCard(props: {
  testID?: string;
  title: string;
  description?: string;
  right?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    // Like grouped settings rows, keep the theme frame over the shared window tint.
    <Card
      testID={props.testID}
      style={{ backgroundColor: "transparent", paddingHorizontal: 16, paddingVertical: 14, gap: 12 }}
    >
      <View class="flex-row items-center justify-between gap-4">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text variant="setting" class="text-foreground">{props.title}</Text>
          <If when={props.description}>
            {(desc) => <Text variant="detail" class="text-muted-foreground">{desc()}</Text>}
          </If>
        </View>
        {props.right}
      </View>
      <If when={props.children}>{props.children}</If>
    </Card>
  );
}

export function SettingInfo(props: { text: string }) {
  return (
    <View class="ml-8 mt-1 flex-row items-start gap-2 rounded-(--radius) border border-primary/25 bg-primary/10 px-3 py-2">
      <Icon name="info" size={15} tone="primary" class="mt-0.5 shrink-0" />
      <Text variant="detail" class="min-w-0 flex-1 text-foreground">{props.text}</Text>
    </View>
  );
}

export function SettingGroupRow(props: {
  icon: IconName;
  title: string;
  description?: string;
  note?: string | null;
  info?: string | null;
  last?: boolean;
  right?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View class={`gap-1.5 px-4 py-3.5 ${props.last ? "" : "border-b border-border/60"}`}>
      {/* Reserve a readable label column before placing the control on the same line. */}
      <View class="flex-row flex-wrap items-center justify-end gap-x-4 gap-y-2.5">
        <View class="grow shrink basis-[184px] min-w-0 flex-row items-center gap-3">
          <View class="w-5 shrink-0 items-center justify-center">
            <Icon name={props.icon} size={15} tone="muted" />
          </View>
          <View class="flex-1 min-w-0 gap-0.5">
            <Text variant="setting" class="text-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => <Text variant="detail" class="text-muted-foreground">{desc()}</Text>}
            </If>
          </View>
        </View>
        <View class="shrink-0 max-w-full">{props.right}</View>
      </View>
      {props.children}
      <If when={props.note}>
        {(note) => <Text variant="detail" class="pl-8 text-muted-foreground">{note()}</Text>}
      </If>
      <If when={props.note ? null : props.info}>
        {(info) => <SettingInfo text={info()} />}
      </If>
    </View>
  );
}
