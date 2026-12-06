// Full-page Arke-style Settings tab (`settings://`) with left category navigation and live search.
import type { JSX } from "nsh";
import { colorScheme, Image, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import { DiskTree } from "disk-tree";
import {
  accentColor,
  autoCalculateFolderSizes,
  clearPinnedShellVerbs,
  closeAllDiskTreeTabs,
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
  globalHotkeyCombo,
  globalHotkeyEnabled,
  globalHotkeyError,
  iconStyle,
  indexStatus,
  installIndexService,
  minimizeToTray,
  movePinnedShellVerb,
  pinnedShellVerbs,
  quickAccessSyncing,
  quickAccessSyncStatus,
  quickSearchEnabled,
  rebuildSearchIndex,
  reorderPinnedShellVerb,
  resolveDiskTreeWorkers,
  restoreTabsOnStartup,
  setAccentColor,
  setAutoCalculateFolderSizes,
  setDiskTreeApparentSize,
  setDiskTreeDepth,
  setDiskTreeEnabled,
  setDiskTreeMetric,
  setDiskTreeShowHidden,
  setDiskTreeSort,
  setDiskTreeWorkerPreset,
  setFileTagsEnabled,
  setFloatingLauncher,
  setGlobalHotkeyCombo,
  setGlobalHotkeyEnabled,
  setIconStyle,
  setMinimizeToTray,
  setQuickSearchEnabled,
  setRestoreTabsOnStartup,
  setThemePreference,
  setWindowBackdrop,
  showHidden,
  syncWindowsQuickAccessNow,
  themePref,
  togglePinnedShellVerb,
  toggleShowHidden,
  uninstallIndexService,
  windowBackdrop,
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
  MOTION_CLASSES,
  Separator,
  type IconName,
} from "../ui";

type SettingsSectionId = "appearance" | "files" | "launcher" | "disktree" | "shortcuts";

const DISK_TREE_KEYWORDS =
  "disk space analyzer disktree treemap storage size files age sort oldest newest hidden apparent depth workers miser balanced aggressive battery";

const SECTIONS: {
  id: SettingsSectionId;
  label: string;
  icon: IconName;
  description: string;
}[] = [
  {
    id: "appearance",
    label: "Appearance",
    icon: "contrast",
    description: "Theme preset, accent color, and file icon set.",
  },
  {
    id: "files",
    label: "Files and folders",
    icon: "file-text",
    description: "Hidden items, file tags, folder sizes, tab restore, and Windows Quick Access sync.",
  },
  {
    id: "launcher",
    label: "Quick Launcher",
    icon: "zap",
    description: "Listary-style app launcher, NTFS/ReFS background index service, and global hotkey.",
  },
  {
    id: "disktree",
    label: "Disk Space Analyzer",
    icon: "chart-pie",
    description: "DiskTree-style treemap analyzer, default metric, scan depth, and worker threads.",
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: "keyboard",
    description: "Keyboard shortcut reference and application information.",
  },
];

const DISK_TREE_METRIC_OPTIONS: { id: DiskTreeMetric; label: string }[] = [
  { id: "size", label: "Size" },
  { id: "files", label: "Files" },
];

const DISK_TREE_SORT_OPTIONS: { id: DiskTreeSort; label: string }[] = [
  { id: "metric", label: "Largest" },
  { id: "oldest", label: "Oldest first" },
  { id: "newest", label: "Newest first" },
];

const DISK_TREE_WORKER_PRESETS: { id: DiskTreeWorkerPreset; label: string }[] = [
  { id: "miser", label: "Miser" },
  { id: "balanced", label: "Balanced" },
  { id: "aggressive", label: "Aggressive" },
  { id: "max", label: "Drain My Battery" },
];

const APPEARANCE_OPTIONS: {
  id: ThemePreference;
  label: string;
  a11y: string;
  icon: IconName;
}[] = [
  { id: "system", label: "System", a11y: "System theme", icon: "monitor" },
  { id: "light", label: "Light", a11y: "Light theme", icon: "sun" },
  { id: "dark", label: "Dark", a11y: "Dark theme", icon: "moon" },
  { id: "dark-gray", label: "Dark Gray", a11y: "Dark Gray theme", icon: "contrast" },
];

const HOTKEY_OPTIONS: { id: GlobalHotkeyCombo; label: string }[] = [
  { id: "alt+space", label: "Alt+Space" },
  { id: "ctrl+shift+space", label: "Ctrl+Shift+Space" },
  { id: "ctrl+alt+space", label: "Ctrl+Alt+Space" },
  { id: "alt+q", label: "Alt+Q" },
];

const BACKDROP_OPTIONS: { id: WindowBackdropPreference; label: string; a11y: string }[] = [
  { id: "window", label: "Mica", a11y: "Mica window material" },
  { id: "sidebar", label: "Mica Alt", a11y: "Mica Alt window material" },
  { id: "none", label: "Solid", a11y: "Solid window material" },
];

const SHORTCUT_ROWS: { keys: string; action: string }[] = [
  { keys: "Ctrl+K / Alt+Space", action: "Open Quick Launcher & full-disk search" },
  { keys: "Space", action: "Quick Look preview (3D, PDF, Video, Audio, Markdown, Code, Archive)" },
  { keys: "Alt+Enter", action: "Open Properties & SHA-256 checksum" },
  { keys: "Alt+Shift+P", action: "Toggle Dual Pane split view" },
  { keys: "Ctrl+T / Ctrl+W / Ctrl+Shift+T", action: "Open new tab / Close active tab / Reopen closed tab" },
  { keys: "Ctrl+L / Ctrl+F", action: "Edit folder path (Tab autocomplete) / Filter current folder" },
  { keys: "Ctrl+,", action: "Open Settings tab" },
  { keys: "Ctrl+`", action: "Open current folder in Windows Terminal" },
  { keys: "F2 / Del / Shift+Del", action: "Rename (or Batch rename 2+ items) / Move to Recycle Bin / Permanent delete" },
  { keys: "Ctrl+Shift+C", action: "Copy full path of selected item(s) or current folder" },
  { keys: "Ctrl+Z / Ctrl+Y", action: "Undo / Redo file rename, move, and copy" },
  { keys: "Ctrl+Click / Shift+Click", action: "Toggle or range-select multiple items" },
  { keys: "↑ / ↓ / Shift+↑↓ / Home / End", action: "Navigate and range-select items by keyboard" },
  { keys: "Alt+Left / Right / Up / Backspace", action: "Navigate Back / Forward / Parent folder" },
  { keys: "F5 / Ctrl+R", action: "Refresh current folder and mounted drives" },
];

function OptionChip(props: {
  label: string;
  selected: boolean;
  icon?: IconName;
  a11y?: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      selected={props.selected}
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

function matchesFilter(query: string, keywords: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return q
    .split(/\s+/)
    .filter(Boolean)
    .every((tok) => keywords.toLowerCase().includes(tok));
}

export function SettingsView() {
  const activeSection = signal<SettingsSectionId>("appearance");
  const filterQuery = signal("");
  const launchAtLogin = signal(false);
  const launchAtLoginBusy = signal(false);
  const launchAtLoginNote = signal<string | null>(null);
  const draggingVerbKey = signal<string | null>(null);
  const draggingVerbOffsetY = signal(0);
  const PINNED_ROW_PITCH = 42; // h-9 (36px) + gap-1.5 (6px)

  if (desktopAvailable) {
    void Application.launchAtLogin()
      .then((enabled) => launchAtLogin.set(enabled))
      .catch(() => {});
  }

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
          ? "Launch at login is available in packaged release builds."
          : msg,
      );
    } finally {
      launchAtLoginBusy.set(false);
    }
  };

  const isDark = () => colorScheme() === "dark";
  const cpuCount = DiskTree.cpuCount();
  const isSearching = () => filterQuery().trim().length > 0;
  const currentSectionMeta = () =>
    SECTIONS.find((s) => s.id === activeSection()) ?? SECTIONS[0];

  const showCard = (section: SettingsSectionId, keywords: string) => {
    if (isSearching()) return matchesFilter(filterQuery(), keywords);
    return activeSection() === section;
  };

  const anyVisibleCard = () =>
    showCard("appearance", "appearance theme dark light gray color mode") ||
    showCard("appearance", "accent color swatch blue purple green orange rose slate") ||
    showCard("appearance", "window material backdrop mica translucent solid") ||
    showCard("appearance", "file icons lucide windows system native") ||
    showCard("files", "show hidden items dotfiles system folders") ||
    showCard("files", "windows quick access sync pinned favorites") ||
    showCard("files", "colored file tags finder color labels sidebar") ||
    showCard("files", "restore tabs session startup reopen closed tabs") ||
    showCard("files", "auto-calculate folder size calculate auto details column recursive") ||
    showCard("files", "context menu pinned shell extensions order sort reorder drag more options") ||
    showCard("launcher", "quick launcher search listary ntfs mft refs service hotkey floating popup tray minimize startup login") ||
    showCard("disktree", DISK_TREE_KEYWORDS) ||
    showCard("shortcuts", "keyboard shortcuts keybindings about version");

  const pickIcons = (style: IconStyle) => setIconStyle(style);

  const indexSummary = () => {
    const st = indexStatus();
    if (st.state === "indexing") {
      return st.serviceConnected
        ? "Background service is scanning fixed drives…"
        : "Indexing local files and installed applications…";
    }
    if (st.mode === "service" || st.mode === "ntfs-mft") {
      const label = st.mode === "service" ? "NTFS/ReFS Service" : "NTFS MFT";
      const vols = st.indexedVolumes.map((v) => v.replace(/\\$/, "")).join(", ");
      return `${label} (${vols}) · ${st.indexedFiles.toLocaleString()} files · ${st.indexedApps} apps${
        st.usnWatching ? " · Live" : ""
      }`;
    }
    if (st.mode === "fallback") {
      return `User folders · ${st.indexedFiles.toLocaleString()} files · ${st.indexedApps} apps — install service once for zero-UAC full-disk search`;
    }
    return "Disabled";
  };

  return (
    <View testID="settings-view" class="flex-1 min-h-0 bg-card">
      {/* Top Settings Header with Arke-style "Find a setting" search */}
      <View class="h-12 shrink-0 flex-row items-center justify-between gap-4 border-b border-border bg-card px-5">
        <View class="flex-row items-center gap-2">
          <Icon name="settings" size={16} tone="primary" />
          <Text class="text-sm font-semibold text-foreground">Settings</Text>
        </View>

        <View class="h-8 w-64 flex-row items-center gap-1.5 rounded-full border border-input bg-background px-3">
          <Icon name="search" size={13} tone="muted" />
          <Input
            value={filterQuery()}
            onChange={filterQuery.set}
            placeholder="Find a setting"
            accessibilityLabel="Find a setting"
            returnKeyType="search"
            testID="settings-search-input"
            class="h-6 flex-1 border-0 bg-transparent px-0 text-xs"
          />
          <If when={filterQuery().length > 0}>
            <IconButton
              icon="x"
              size="xs"
              accessibilityLabel="Clear setting search"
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
                  accessibilityLabel={`${sec().label} settings`}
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
                    {sec().label}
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
                {isSearching() ? "Search results" : currentSectionMeta().label}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {isSearching()
                  ? `Showing settings matching “${filterQuery().trim()}”`
                  : currentSectionMeta().description}
              </Text>
            </View>

            {/* === Appearance Cards === */}
            <If when={showCard("appearance", "appearance theme dark light gray color mode")}>
              <SettingCard
                title="Theme"
                description="Choose how VeloFiles looks across windows and panes."
              >
                <View class="flex-row gap-2">
                  <Each of={APPEARANCE_OPTIONS} key={(opt) => opt.id}>
                    {(opt) => (
                      <OptionChip
                        label={opt().label}
                        a11y={opt().a11y}
                        icon={opt().icon}
                        selected={themePref() === opt().id}
                        onPress={() => setThemePreference(opt().id)}
                      />
                    )}
                  </Each>
                </View>
              </SettingCard>
            </If>

            <If when={showCard("appearance", "accent color swatch blue purple green orange rose slate")}>
              <SettingCard
                title="Accent color"
                description="Highlight active tabs, selections, and focus rings."
              >
                <View class="flex-row flex-wrap gap-2">
                  <Each of={ACCENT_PRESETS} key={(p) => p.id}>
                    {(preset) => {
                      const selected = () => accentColor() === preset().id;
                      return (
                        <BaseButton
                          selected={selected()}
                          accessibilityLabel={`${preset().label} accent`}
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
                            {preset().label}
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

            <If when={showCard("appearance", "window material backdrop mica translucent solid")}>
              <SettingCard
                title="Window material"
                description="Blend desktop wallpaper softly through the title bar and sidebar on Windows 11."
              >
                <View class="flex-row gap-2">
                  <Each of={BACKDROP_OPTIONS} key={(opt) => opt.id}>
                    {(opt) => (
                      <OptionChip
                        label={opt().label}
                        a11y={opt().a11y}
                        selected={windowBackdrop() === opt().id}
                        onPress={() => setWindowBackdrop(opt().id)}
                      />
                    )}
                  </Each>
                </View>
              </SettingCard>
            </If>

            <If when={showCard("appearance", "file icons lucide windows system native")}>
              <SettingCard
                title="File icons"
                description="Choose between Windows native shell icons (default) or crisp Lucide vectors."
              >
                <View class="flex-row gap-2">
                  <OptionChip
                    label="Windows System (Default)"
                    selected={iconStyle() === "system"}
                    onPress={() => pickIcons("system")}
                  />
                  <OptionChip
                    label="Lucide"
                    selected={iconStyle() === "lucide"}
                    onPress={() => pickIcons("lucide")}
                  />
                </View>
              </SettingCard>
            </If>

            {/* === Files & Folders Cards === */}
            <If when={showCard("files", "show hidden items dotfiles system folders")}>
              <SettingCard
                title="Show hidden items"
                description="Display dotfiles and hidden Windows system files and folders."
                right={
                  <Switch
                    checked={showHidden()}
                    onChange={() => toggleShowHidden()}
                    accessibilityLabel="Show hidden items"
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "file tags colored labels finder sidebar red blue")}>
              <SettingCard
                title="Colored file tags"
                description="Show the Tags tab inside Favorites, color dots on tagged items, context menu tagging, and tag:red search."
                right={
                  <Switch
                    checked={fileTagsEnabled()}
                    onChange={({ checked }) => setFileTagsEnabled(checked)}
                    accessibilityLabel="Enable colored file tags"
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "restore tabs session startup reopen closed tabs")}>
              <SettingCard
                title="Restore tabs on startup"
                description="Reopen your previously open folder tabs and split panes when VeloFiles launches."
                right={
                  <Switch
                    checked={restoreTabsOnStartup()}
                    onChange={({ checked }) => {
                      setRestoreTabsOnStartup(checked);
                      flushTabSession();
                    }}
                    accessibilityLabel="Restore tabs on startup"
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "auto-calculate folder size calculate auto details column recursive")}>
              <SettingCard
                title="Auto-calculate folder sizes"
                description="Automatically compute and cache recursive folder sizes when browsing directories in Details view."
                right={
                  <Switch
                    checked={autoCalculateFolderSizes()}
                    onChange={({ checked }) => setAutoCalculateFolderSizes(checked)}
                    accessibilityLabel="Auto-calculate folder sizes"
                    trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                    thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                  />
                }
              />
            </If>

            <If when={showCard("files", "windows quick access sync pinned favorites")}>
              <SettingCard
                title="Windows Quick Access sync"
                description="Import pinned folders from Windows File Explorer into your local Favorites."
                right={
                  <View class="flex-row items-center gap-2">
                    <If when={quickAccessSyncStatus().length > 0}>
                      <Badge label={quickAccessSyncStatus()} />
                    </If>
                    <Button
                      label={quickAccessSyncing() ? "Syncing…" : "Sync now"}
                      icon="refresh-cw"
                      variant="outline"
                      size="sm"
                      disabled={quickAccessSyncing()}
                      accessibilityLabel="Sync Windows Quick Access now"
                      onPress={() => void syncWindowsQuickAccessNow()}
                    />
                  </View>
                }
              />
            </If>

            <If when={showCard("files", "context menu pinned shell extensions order sort reorder drag more options")}>
              <SettingCard
                title="Pinned context menu items"
                description="Drag items to customize the order of third-party extensions pinned from More options ▸."
                right={
                  <If when={pinnedShellVerbs().length > 0}>
                    <View class="flex-row items-center gap-2">
                      <Badge label={`${pinnedShellVerbs().length}`} />
                      <Button
                        label="Clear all"
                        variant="ghost"
                        size="xs"
                        accessibilityLabel="Clear all pinned context menu items"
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
                      No pinned extensions yet. Open More options ▸ in any right-click menu and click the pin icon beside an item.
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
                              accessibilityLabel={`Drag to reorder ${verb().label}`}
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
                                <Badge label="Submenu" />
                              </If>
                            </View>
                            <IconButton
                              icon="pin-off"
                              size="xs"
                              accessibilityLabel={`Unpin ${verb().label}`}
                              tooltip="Unpin"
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

            {/* === Quick Launcher & Search Cards === */}
            <If when={showCard("launcher", "quick launcher search listary ntfs mft refs service hotkey floating popup tray minimize startup login")}>
              <View class="gap-4">
                <SettingCard
                  title="Quick Launcher & Search"
                  description="Listary-style app launcher & instant full-disk file search (Ctrl+K / Alt+Space)."
                  right={
                    <Switch
                      checked={quickSearchEnabled()}
                      onChange={(e) => setQuickSearchEnabled(e.checked)}
                      accessibilityLabel="Enable Quick Launcher and Search"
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
                          <Badge label="Service Active" />
                        </If>
                      </View>

                      <View class="flex-row flex-wrap gap-2">
                        <BaseButton
                          accessibilityLabel="Rebuild search index"
                          disabled={indexStatus().state === "indexing"}
                          onPress={rebuildSearchIndex}
                          class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Icon name="refresh-cw" size={13} tone="muted" class="shrink-0" />
                          <Text class="truncate text-xs text-foreground">Rebuild index</Text>
                        </BaseButton>
                        <If when={!indexStatus().serviceConnected}>
                          <BaseButton
                            accessibilityLabel="Install background NTFS index service"
                            onPress={installIndexService}
                            class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-primary/40 bg-accent px-3 hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Icon name="shield" size={13} tone="primary" class="shrink-0" />
                            <Text class="truncate text-xs font-medium text-primary">
                              {indexStatus().serviceInstalled ? "Repair Service" : "Install Service"}
                            </Text>
                          </BaseButton>
                        </If>
                        <If when={indexStatus().serviceInstalled}>
                          <BaseButton
                            accessibilityLabel="Uninstall background NTFS index service"
                            onPress={uninstallIndexService}
                            class={`h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-card px-3 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Icon name="trash-2" size={13} tone="destructive" class="shrink-0" />
                            <Text class="truncate text-xs text-foreground">Uninstall Service</Text>
                          </BaseButton>
                        </If>
                      </View>
                    </View>
                  </If>
                </SettingCard>

                <If when={quickSearchEnabled()}>
                  <SettingCard
                    title="Floating launcher window"
                    description="Open Quick Launcher as a standalone borderless popup above any app without bringing up the main Explorer window."
                    right={
                      <Switch
                        checked={floatingLauncher()}
                        onChange={(e) => setFloatingLauncher(e.checked)}
                        accessibilityLabel="Use floating launcher window"
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  />

                  <SettingCard
                    title="Global wake hotkey"
                    description={
                      floatingLauncher()
                        ? "Pop up the floating Quick Launcher from anywhere in Windows."
                        : "Bring VeloFiles to the front and open Quick Launcher from anywhere in Windows."
                    }
                    right={
                      <Switch
                        checked={globalHotkeyEnabled()}
                        onChange={(e) => setGlobalHotkeyEnabled(e.checked)}
                        accessibilityLabel="Enable global wake hotkey"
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
                                a11y={`Global hotkey ${opt().label}`}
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

                <SettingCard
                  title="Minimize to system tray"
                  description="Hide VeloFiles to the Windows notification area when closing the window so global hotkeys stay ready."
                  right={
                    <Switch
                      checked={minimizeToTray()}
                      onChange={(e) => setMinimizeToTray(e.checked)}
                      accessibilityLabel="Minimize to system tray on close"
                      trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                      thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                    />
                  }
                />

                <If when={desktopAvailable}>
                  <SettingCard
                    title="Launch at login"
                    description="Start VeloFiles automatically when you sign in to Windows."
                    right={
                      <Switch
                        checked={launchAtLogin()}
                        disabled={launchAtLoginBusy()}
                        onChange={(e) => void toggleLaunchAtLogin(e.checked)}
                        accessibilityLabel="Launch VeloFiles at login"
                        trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                        thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                      />
                    }
                  >
                    <If when={launchAtLoginNote()}>
                      {(note) => (
                        <Text class="text-xs text-muted-foreground">{note()}</Text>
                      )}
                    </If>
                  </SettingCard>
                </If>
              </View>
            </If>

            {/* === Disk Space Analyzer (DiskTree) Cards === */}
            <If when={showCard("disktree", DISK_TREE_KEYWORDS)}>
              <View class="gap-4">
                <SettingCard
                  title="Disk Space Analyzer (DiskTree)"
                  description="Analyze folder and drive disk space with an interactive squarified Treemap."
                  right={
                    <Switch
                      checked={diskTreeEnabled()}
                      onChange={({ checked }) => {
                        setDiskTreeEnabled(checked);
                        if (!checked) closeAllDiskTreeTabs();
                      }}
                      accessibilityLabel="Enable Disk Space Analyzer"
                      trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                      thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                    />
                  }
                />

                <If when={diskTreeEnabled()}>
                  <SettingCard
                    title="Default view metric"
                    description="Measure rectangles by allocated/apparent bytes or file count, and choose the default sort order."
                  >
                    <View class="gap-3">
                      <View class="gap-1.5">
                        <Text class="text-xs font-medium text-muted-foreground">Metric</Text>
                        <View class="flex-row gap-2">
                          <Each of={DISK_TREE_METRIC_OPTIONS} key={(opt) => opt.id}>
                            {(opt) => (
                              <OptionChip
                                label={opt().label}
                                a11y={`DiskTree default metric ${opt().label}`}
                                selected={diskTreeMetric() === opt().id}
                                onPress={() => setDiskTreeMetric(opt().id)}
                              />
                            )}
                          </Each>
                        </View>
                      </View>

                      <Separator class="my-0" />

                      <View class="gap-1.5">
                        <Text class="text-xs font-medium text-muted-foreground">Sort by</Text>
                        <View class="flex-row gap-2">
                          <Each of={DISK_TREE_SORT_OPTIONS} key={(opt) => opt.id}>
                            {(opt) => {
                              const label = () =>
                                opt().id === "metric"
                                  ? diskTreeMetric() === "files"
                                    ? "Most files"
                                    : "Largest"
                                  : opt().label;
                              return (
                                <OptionChip
                                  label={label()}
                                  a11y={`DiskTree default sort ${label()}`}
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
                    title="Scan scope & sizing"
                    description="Control hidden items and logical vs. allocated on-disk byte measurement."
                  >
                    <View class="gap-3">
                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="text-xs font-medium text-foreground">
                            Include hidden files
                          </Text>
                          <Text class="text-xs text-muted-foreground">
                            Include dotfiles and hidden system items during disk scans.
                          </Text>
                        </View>
                        <Switch
                          checked={diskTreeShowHidden()}
                          onChange={({ checked }) => setDiskTreeShowHidden(checked)}
                          accessibilityLabel="DiskTree include hidden files"
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      </View>

                      <Separator class="my-0" />

                      <View class="flex-row items-center justify-between gap-4">
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="text-xs font-medium text-foreground">Apparent size</Text>
                          <Text class="text-xs text-muted-foreground">
                            Show logical file length instead of allocated on-disk clusters.
                          </Text>
                        </View>
                        <Switch
                          checked={diskTreeApparentSize()}
                          onChange={({ checked }) => setDiskTreeApparentSize(checked)}
                          accessibilityLabel="DiskTree apparent size"
                          trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                          thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                        />
                      </View>
                    </View>
                  </SettingCard>

                  <SettingCard
                    title="Treemap depth"
                    description="Maximum nested folder hierarchy rendered inside the Treemap view."
                  >
                    <View class="flex-row gap-2">
                      <Each of={[1, 2, 3]} key={(d) => String(d)}>
                        {(d) => (
                          <OptionChip
                            label={`Depth ${d()}`}
                            a11y={`DiskTree depth ${d()}`}
                            selected={diskTreeDepth() === d()}
                            onPress={() => setDiskTreeDepth(d())}
                          />
                        )}
                      </Each>
                    </View>
                  </SettingCard>

                  <SettingCard
                    title="Scan workers"
                    description="Worker thread concurrency used while traversing folders."
                    right={<Badge label={`${cpuCount} CPUs`} />}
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
                              accessibilityLabel={`DiskTree workers ${preset().label}`}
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
                                {preset().label}
                              </Text>
                              <View class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                                <View
                                  style={{ width: fillWidth() }}
                                  class="h-full rounded-full bg-primary"
                                />
                              </View>
                              <Text class="w-20 text-right text-xs text-muted-foreground tabular-nums">
                                {workers()} {workers() === 1 ? "worker" : "workers"}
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

            {/* === Shortcuts & About Cards === */}
            <If when={showCard("shortcuts", "keyboard shortcuts keybindings about version")}>
              <View class="gap-4">
                <SettingCard
                  title="Keyboard shortcuts"
                  description="Core navigation, preview, and launcher keybindings."
                >
                  <View class="gap-2">
                    <Each of={SHORTCUT_ROWS} key={(row) => row.keys}>
                      {(row) => (
                        <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-1.5">
                          <Text class="flex-1 text-xs text-foreground">{row().action}</Text>
                          <Badge label={row().keys} />
                        </View>
                      )}
                    </Each>
                  </View>
                </SettingCard>

                <SettingCard
                  title="About VeloFiles"
                  description="Fast native Windows desktop file explorer built with NSH + Rust (explorer-fs, file-preview, os-shell, quick-search, disk-tree)."
                  right={<Badge label="v1.0.0" />}
                />
              </View>
            </If>

            {/* Empty Search State */}
            <If when={!anyVisibleCard()}>
              <View class="items-center justify-center gap-2 rounded-xl border border-border bg-background/40 py-12 px-4">
                <Icon name="search" size={20} tone="muted" />
                <Text class="text-sm font-medium text-foreground">No matching settings</Text>
                <Text class="text-xs text-muted-foreground">
                  Try searching for theme, icons, hidden, sync, launcher, or hotkey.
                </Text>
              </View>
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
