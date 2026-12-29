import { View } from "nsh";
import type { VeloFilesAPI } from "../../../sdk/velofiles";

export default function activate(api: VeloFilesAPI) {
  return api.register("official.image-tools", (plugin) => {
    const { Text, OptionChip } = plugin.ui.controls;
    const { panelStyle } = plugin.theme;
    const localizedPluginText = plugin.i18n.text;
    plugin.ui.registerSettings(() => (
      <View class="gap-3" testID="image-tools-extension-settings">
        <Each of={plugin.settings.schema().slice()} key={(row) => row.key}>
          {(row) => (
            <View class="gap-2 border px-4 py-3" style={panelStyle("card")}>
              <Text variant="setting" class="text-foreground">
                {localizedPluginText(row().title, row().titleZh)}
              </Text>
              <Text variant="detail" class="text-muted-foreground">
                {localizedPluginText(row().description, row().descriptionZh)}
              </Text>
              <View class="flex-row flex-wrap gap-2">
                <Each of={row().options ?? []} key={(option) => option.value}>
                  {(option) => (
                    <OptionChip
                      label={localizedPluginText(option().label, option().labelZh)}
                      testID={"image-option-" + row().key + "-" + option().value}
                      selected={plugin.settings.read()[row().key] === option().value}
                      onPress={() => plugin.settings.set(row().key, option().value)}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </Each>
      </View>
    ));
  });
}
