import { colorScheme, Text, View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import {
  closeSettings,
  iconStyle,
  setIconStyle,
  setThemePreference,
  settingsOpen,
  showHidden,
  toggleShowHidden,
  type IconStyle,
} from "../store";
import { Button, Dialog, Icon, MOTION_CLASSES, Separator } from "../ui";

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
      description="Customize file icons, appearance, and browsing preferences."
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

        {/* Appearance */}
        <View class="gap-2">
          <Text class="text-sm font-medium text-foreground">Appearance</Text>
          <View class="flex-row gap-2">
            <BaseButton
              selected={!isDark()}
              accessibilityLabel="Light theme"
              onPress={() => setThemePreference("light")}
              class={`h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                !isDark()
                  ? "border-primary bg-accent"
                  : "border-border bg-card hover:bg-muted"
              } ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon name="sun" size={14} tone={!isDark() ? "primary" : "muted"} />
              <Text class={`text-xs ${!isDark() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                Light
              </Text>
            </BaseButton>
            <BaseButton
              selected={isDark()}
              accessibilityLabel="Dark theme"
              onPress={() => setThemePreference("dark")}
              class={`h-8 flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius) border px-3 focus-visible:outline-2 focus-visible:outline-ring ${
                isDark()
                  ? "border-primary bg-accent"
                  : "border-border bg-card hover:bg-muted"
              } ${MOTION_CLASSES.hoverWash}`}
            >
              <Icon name="moon" size={14} tone={isDark() ? "primary" : "muted"} />
              <Text class={`text-xs ${isDark() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                Dark
              </Text>
            </BaseButton>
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
      </View>
    </Dialog>
  );
}
