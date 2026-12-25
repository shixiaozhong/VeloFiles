// Exercise the same plugin panels without installing a native plugin in this test.
import { mount, setColorScheme, View } from "nsh";
import { Model3dPluginSettings } from "../../src/components/settings/Model3dPluginSettings";
import { SmartCollectionDialog } from "../../src/components/SmartCollectionDialog";
import { TidyRuleDialog } from "../../src/components/TidyRuleDialog";
import { applyLanguagePreference } from "../../src/i18n";
import { openCreateSmartCollectionDialog, openCreateTidyRuleDialog } from "../../src/store";
import { applyDesignTheme, Button } from "../../src/ui";

applyLanguagePreference("en");
applyDesignTheme("material", "light", "theme", "bundled", null, "#0067c0", "vibrant");
setColorScheme("light");

mount(() => (
  <View class="flex-1 gap-3 bg-background p-4">
    <Button
      label="Collection"
      onPress={() => openCreateSmartCollectionDialog({
        selectConditions: true,
        conditions: [{ id: "demo", field: "name", op: "contains", value: "Report" }],
      })}
    />
    <Button label="Organizer" onPress={() => openCreateTidyRuleDialog()} />
    <Model3dPluginSettings />
    <SmartCollectionDialog />
    <TidyRuleDialog />
  </View>
));
