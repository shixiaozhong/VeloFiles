import "./panelRuntime";
// Exercise the same plugin panels without installing a native plugin in this test.
import { mount, setColorScheme, View } from "nsh";
import { createPanel } from "../../plugins/file-preview-pack/ui/Settings";

import { SmartCollectionDialog } from "../../plugins/smart-collections/ui/SmartCollectionDialog";
import { TidyRuleDialog } from "../../plugins/smart-organize/ui/TidyRuleDialog";
import { applyLanguagePreference } from "../../src/i18n";
import { openCreateSmartCollectionDialog } from "../../plugins/smart-collections/ui/smartCollections";
import { openCreateTidyRuleDialog } from "../../plugins/smart-organize/ui/tidyRules";
import { applyDesignTheme, Button } from "../../src/ui";

applyLanguagePreference("en");
applyDesignTheme("material", "light", "theme", "bundled", null, "#0067c0", "vibrant");
setColorScheme("light");

const Model3dPluginSettings = createPanel();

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
