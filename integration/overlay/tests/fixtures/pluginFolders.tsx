import "./panelRuntime";
// Exercise the plugin settings and editor without downloading plugin packages.
import { mount, View } from "nsh";
import { PathPickerDialog } from "../../src/components/PathPickerDialog";
import { SmartCollectionDialog } from "../../plugins/smart-collections/ui/SmartCollectionDialog";
import { createPanel } from "../../plugins/ambient-wallpaper/ui/Settings";

import { openCreateSmartCollectionDialog } from "../../plugins/smart-collections/ui/smartCollections";
import { Button } from "../../src/ui";

const AmbientWallpaperPluginSettings = createPanel();

mount(() => (
  <View class="flex-1 bg-background p-4">
    <Button label="Create collection" onPress={() => openCreateSmartCollectionDialog()} />
    <AmbientWallpaperPluginSettings />
    <SmartCollectionDialog />
    <PathPickerDialog />
  </View>
));
