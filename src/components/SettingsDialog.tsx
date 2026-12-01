import { colorScheme, Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import {
  accentColor,
  closeSettings,
  iconStyle,
  quickAccessSyncing,
  quickAccessSyncMode,
  quickAccessSyncStatus,
  setAccentColor,
  setIconStyle,
  setQuickAccessSyncMode,
  setThemePreference,
  settingsOpen,
  showHidden,
  syncWindowsQuickAccessNow,
  themePref,
  toggleShowHidden,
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

  return (
    <Dialog
      open={settingsOpen()}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
      title="Settings"
      description="Customize file icons, theme, accent color, and browsing preferences."
      footer={<Button label="Done" variant="primary" size="md" onPress={closeSettings} />}
    >
      <View class="gap-4">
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
      </View>
    </Dialog>
  );
}
