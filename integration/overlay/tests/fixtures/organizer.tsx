import { ready } from "./panelRuntime";
// Exercise the real editor and persistence without downloading a plugin.
import { mount, View } from "nsh";
import { createPanel } from "../../plugins/smart-organize/ui/Settings";

import { TidyRuleDialog } from "../../plugins/smart-organize/ui/TidyRuleDialog";
import { PathPickerDialog } from "../../src/components/PathPickerDialog";
import { loadTidyRules } from "../../plugins/smart-organize/ui/tidyRules";

const SmartOrganizePluginSettings = createPanel();

mount(() => {
  void ready.then(loadTidyRules);
  return (
    <View class="flex-1 bg-background p-4">
      <SmartOrganizePluginSettings />
      <TidyRuleDialog />
      <PathPickerDialog />
    </View>
  );
});
