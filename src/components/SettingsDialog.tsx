import { colorScheme, Scroll, Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import {
  accentColor,
  closeSettings,
  globalHotkeyCombo,
  globalHotkeyEnabled,
  globalHotkeyError,
  iconStyle,
  indexStatus,
  installIndexService,
  quickAccessSyncing,
  quickAccessSyncMode,
  quickAccessSyncStatus,
  quickSearchEnabled,
  rebuildSearchIndex,
  setAccentColor,
  setGlobalHotkeyCombo,
  setGlobalHotkeyEnabled,
  setIconStyle,
  setQuickAccessSyncMode,
  setQuickSearchEnabled,
  setThemePreference,
  settingsOpen,
  showHidden,
  syncWindowsQuickAccessNow,
  themePref,
  toggleShowHidden,
  uninstallIndexService,
  type GlobalHotkeyCombo,
  type IconStyle,
  type ThemePreference,
} from "../store";
import {
  ACCENT_PRESETS,
  Button,
  Dialog,
  Icon,
  MOTION_CLASSES,
  Separator,
  type IconName,
} from "../ui";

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

function OptionChip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <BaseButton
      selected={props.selected}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class={`h-8 flex-1 items-center justify-center rounded-(--radius) border px-3 text-xs focus-visible:outline-2 focus-visible:outline-ring ${
        props.selected
          ? "border-primary bg-accent"
          : "border-border bg-card hover:bg-muted"
      } ${MOTION_CLASSES.hoverWash}`}
    >
      <Text
        class={`text-xs ${
          props.selected ? "font-semibold text-foreground" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function SettingsDialog() {
  const isDark = () => colorScheme() === "dark";

  const pickIcons = (style: IconStyle) => setIconStyle(style);

  const indexSummary = () => {
    const st = indexStatus();
    if (st.state === "indexing") {
      return st.serviceConnected
        ? "NTFS Service is scanning drives…"
        : "Indexing files and apps…";
    }
    if (st.mode === "service" || st.mode === "ntfs-mft") {
      const label = st.mode === "service" ? "NTFS Service" : "NTFS MFT";
      const vols = st.indexedVolumes.map((v) => v.replace(/\\$/, "")).join(", ");
      return `${label} (${vols}) · ${st.indexedFiles.toLocaleString()} files · ${st.indexedApps} apps${
        st.usnWatching ? " · USN live" : ""
      }`;
    }
    if (st.mode === "fallback") {
      return `User folders · ${st.indexedFiles.toLocaleString()} files · ${st.indexedApps} apps (install service once for zero-UAC full-disk NTFS search)`;
    }
    return "Disabled";
  };

  return (
    <Dialog
      open={settingsOpen()}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
      title="Settings"
      description="Customize file icons, theme, Quick Launcher, and browsing preferences."
      footer={<Button label="Done" variant="primary" size="md" onPress={closeSettings} />}
    >
      <Scroll class="max-h-[460px]">
        <View class="gap-4 pe-1">
        {/* File Icon Set */}
        <View class="gap-2">
          <View class="gap-0.5">
            <Text class="text-sm font-medium text-foreground">File icons</Text>
            <Text class="text-xs text-muted-foreground">
              Choose between crisp Lucide vectors (default) or Windows native shell icons.
            </Text>
          </View>
          <View class="flex-row gap-2">
            <OptionChip
              label="Lucide (Default)"
              selected={iconStyle() === "lucide"}
              onPress={() => pickIcons("lucide")}
            />
            <OptionChip
              label="Windows System"
              selected={iconStyle() === "system"}
              onPress={() => pickIcons("system")}
            />
          </View>
        </View>

        <Separator class="my-0" />

        {/* Appearance: System / Light / Dark / Dark Gray */}
        <View class="gap-2">
          <Text class="text-sm font-medium text-foreground">Appearance</Text>
          <View class="flex-row gap-1.5">
            <Each of={APPEARANCE_OPTIONS} key={(opt) => opt.id}>
              {(opt) => {
                const selected = () => themePref() === opt().id;
                return (
                  <BaseButton
                    selected={selected()}
                    accessibilityLabel={opt().a11y}
                    onPress={() => setThemePreference(opt().id)}
                    class={`h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border px-2 focus-visible:outline-2 focus-visible:outline-ring ${
                      selected()
                        ? "border-primary bg-accent"
                        : "border-border bg-card hover:bg-muted"
                    } ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Icon
                      name={opt().icon}
                      size={13}
                      tone={selected() ? "primary" : "muted"}
                    />
                    <Text
                      class={`truncate text-xs ${
                        selected() ? "font-semibold text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {opt().label}
                    </Text>
                  </BaseButton>
                );
              }}
            </Each>
          </View>
        </View>

        <Separator class="my-0" />

        {/* Accent Color */}
        <View class="gap-2">
          <Text class="text-sm font-medium text-foreground">Accent color</Text>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={ACCENT_PRESETS} key={(p) => p.id}>
              {(preset) => {
                const selected = () => accentColor() === preset().id;
                return (
                  <BaseButton
                    selected={selected()}
                    accessibilityLabel={`${preset().label} accent`}
                    onPress={() => setAccentColor(preset().id)}
                    class={`h-8 min-w-[31%] flex-1 flex-row items-center gap-2 rounded-(--radius) border px-2.5 focus-visible:outline-2 focus-visible:outline-ring ${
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
        </View>

        <Separator class="my-0" />

        {/* Show hidden items */}
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">Show hidden items</Text>
            <Text class="text-xs text-muted-foreground">
              Display dotfiles and hidden system folders.
            </Text>
          </View>
          <Switch
            checked={showHidden()}
            onChange={() => toggleShowHidden()}
            accessibilityLabel="Show hidden items"
            trackClass="w-10 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
            thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
          />
        </View>

        <Separator class="my-0" />

        {/* Windows Quick Access Sync: Off / Sync now / Auto sync */}
        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">
                Windows Quick Access sync
              </Text>
              <Text class="text-xs text-muted-foreground">
                Import pinned folders from Windows Explorer into your local Favorites.
              </Text>
            </View>
            <If when={quickAccessSyncStatus().length > 0}>
              <Text class="text-xs text-muted-foreground">{quickAccessSyncStatus()}</Text>
            </If>
          </View>
          <View class="flex-row gap-1.5">
            <OptionChip
              label="Off"
              selected={quickAccessSyncMode() === "off"}
              onPress={() => setQuickAccessSyncMode("off")}
            />
            <BaseButton
              accessibilityLabel="Sync Windows Quick Access now"
              disabled={quickAccessSyncing()}
              onPress={() => void syncWindowsQuickAccessNow()}
              class={`h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-border bg-card px-2 hover:bg-muted active:bg-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon name="refresh-cw" size={12} tone="muted" />
              <Text class="truncate text-xs text-foreground">Sync now</Text>
            </BaseButton>
            <OptionChip
              label="Auto sync"
              selected={quickAccessSyncMode() === "auto"}
              onPress={() => setQuickAccessSyncMode("auto")}
            />
          </View>
        </View>

        <Separator class="my-0" />

        {/* Quick Launcher & Ultra-Fast File Search Add-on */}
        <View class="gap-2.5">
          <View class="flex-row items-center justify-between gap-3">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">
                Quick Launcher &amp; Search
              </Text>
              <Text class="text-xs text-muted-foreground">
                Listary-style app launcher &amp; instant NTFS MFT file search (Ctrl+K / Alt+Space).
              </Text>
            </View>
            <Switch
              checked={quickSearchEnabled()}
              onChange={(e) => setQuickSearchEnabled(e.checked)}
              accessibilityLabel="Enable Quick Launcher and Search"
              trackClass="w-10 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          </View>

          <If when={quickSearchEnabled()}>
            <View class="gap-2.5 rounded-lg border border-border bg-card/70 p-2.5">
              <Text class="text-xs text-muted-foreground">{indexSummary()}</Text>

              <View class="flex-row flex-wrap gap-1.5">
                <BaseButton
                  accessibilityLabel="Rebuild search index"
                  disabled={indexStatus().state === "indexing"}
                  onPress={rebuildSearchIndex}
                  class={`h-7 min-w-[46%] flex-1 flex-row items-center justify-center gap-1.5 overflow-hidden rounded-(--radius) border border-border bg-card px-2 hover:bg-muted active:bg-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon name="refresh-cw" size={12} tone="muted" class="shrink-0" />
                  <Text class="truncate text-xs text-foreground">Rebuild index</Text>
                </BaseButton>
                <If when={!indexStatus().serviceConnected}>
                  <BaseButton
                    accessibilityLabel="Install background NTFS index service"
                    onPress={installIndexService}
                    class={`h-7 min-w-[46%] flex-1 flex-row items-center justify-center gap-1.5 overflow-hidden rounded-(--radius) border border-primary/40 bg-accent px-2 hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Icon name="shield" size={12} tone="primary" class="shrink-0" />
                    <Text class="truncate text-xs font-medium text-primary">
                      {indexStatus().serviceInstalled ? "Repair Service" : "Install Service"}
                    </Text>
                  </BaseButton>
                </If>
                <If when={indexStatus().serviceInstalled}>
                  <BaseButton
                    accessibilityLabel="Uninstall background NTFS index service"
                    onPress={uninstallIndexService}
                    class={`h-7 min-w-[46%] flex-1 flex-row items-center justify-center gap-1.5 overflow-hidden rounded-(--radius) border border-border bg-card px-2 hover:bg-muted active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Icon name="trash-2" size={12} tone="destructive" class="shrink-0" />
                    <Text class="truncate text-xs text-foreground">Uninstall Service</Text>
                  </BaseButton>
                </If>
              </View>

              <Separator class="my-0" />

              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-1 gap-0.5">
                  <Text class="text-xs font-medium text-foreground">Global wake hotkey</Text>
                  <Text class="text-xs text-muted-foreground">
                    Bring explorer to front and open Launcher from anywhere in Windows.
                  </Text>
                </View>
                <Switch
                  checked={globalHotkeyEnabled()}
                  onChange={(e) => setGlobalHotkeyEnabled(e.checked)}
                  accessibilityLabel="Enable global wake hotkey"
                  trackClass="w-10 rounded-full bg-muted p-0.5 transition-colors checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              </View>

              <If when={globalHotkeyEnabled()}>
                <View class="gap-1.5">
                  <View class="flex-row flex-wrap gap-1.5">
                    <Each of={HOTKEY_OPTIONS} key={(h) => h.id}>
                      {(opt) => {
                        const active = () => globalHotkeyCombo() === opt().id;
                        return (
                          <BaseButton
                            selected={active()}
                            accessibilityLabel={`Global hotkey ${opt().label}`}
                            onPress={() => setGlobalHotkeyCombo(opt().id)}
                            class={`h-7 min-w-[46%] flex-1 items-center justify-center rounded-(--radius) border px-2 focus-visible:outline-2 focus-visible:outline-ring ${
                              active()
                                ? "border-primary bg-accent"
                                : "border-border bg-card hover:bg-muted"
                            } ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Text
                              class={`text-xs ${
                                active() ? "font-semibold text-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {opt().label}
                            </Text>
                          </BaseButton>
                        );
                      }}
                    </Each>
                  </View>
                  <If when={globalHotkeyError()}>
                    {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
                  </If>
                </View>
              </If>
            </View>
          </If>
        </View>
        </View>
      </Scroll>
    </Dialog>
  );
}
