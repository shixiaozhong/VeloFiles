import { CompactButton } from "../../ui/Button";
import { previewStyle } from "../../ui/chrome";
import { colorScheme, View } from "nsh";
import { t } from "../../i18n";
import { designTheme, setDesignTheme } from "../../store";
import { DESIGNS, Icon, previewPalette, Text, type DesignTheme } from "../../ui";

const labels: Record<DesignTheme, () => string> = {
  winui: () => "WinUI",
  classic: () => t("settings.theme.classic"),
  apple: () => "Apple",
  shadcn: () => "shadcn",
  material: () => "Material",
  heroui: () => "HeroUI",
  "solid-glass": () => "Solid Glass",
};

// Preview each preset's palette without temporarily changing the global theme.
function ThemeTile(props: { id: DesignTheme }) {
  const selected = () => designTheme() === props.id;
  const colors = () => previewPalette(props.id, colorScheme());
  const label = () => labels[props.id]();
  return (
    <CompactButton
      testID={`design-theme-${props.id}`}
      selected={selected()}
      accessibilityLabel={label()}
      onPress={() => setDesignTheme(props.id)}
      kind="tile"
      class="min-w-[136px] grow basis-[23%] gap-2 border p-2"
    >
      <View class="h-12 flex-row gap-1.5 overflow-hidden p-1.5" style={{ ...previewStyle(8), backgroundColor: colors().background }}>
        <View class="w-1/4 gap-1 pt-1">
          <View class="h-1 rounded-full" style={{ backgroundColor: colors().primary }} />
          <View class="h-1 w-2/3 rounded-full opacity-50" style={{ backgroundColor: colors().foreground }} />
        </View>
        <View class="flex-1 gap-1 p-1.5" style={{ ...previewStyle(14), backgroundColor: colors().card }}>
          <View class="h-1 w-1/2 rounded-full" style={{ backgroundColor: colors().foreground }} />
          <View class="h-1 w-3/4 rounded-full" style={{ backgroundColor: colors().muted }} />
          <View class="h-2 w-1/3 self-end rounded-full" style={{ backgroundColor: colors().primary }} />
        </View>
      </View>
      <View class="flex-row items-center gap-1">
        <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{label()}</Text>
        <If when={selected()}><Icon name="check" size={13} tone="primary" /></If>
      </View>
    </CompactButton>
  );
}

export function ThemePicker() {
  return (
    <View class="flex-row flex-wrap gap-2">
      <Each of={DESIGNS} key={(id) => id}>
        {(id) => <ThemeTile id={id()} />}
      </Each>
    </View>
  );
}
