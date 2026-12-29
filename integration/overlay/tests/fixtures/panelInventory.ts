// Standalone editor fixtures get the same verified identity and build as an installed panel.
import wallpaper from "../../plugins/ambient-wallpaper/plugin.json";
import collections from "../../plugins/smart-collections/plugin.json";
import organizer from "../../plugins/smart-organize/plugin.json";
import preview from "../../plugins/file-preview-pack/plugin.json";

export const panels = [wallpaper, collections, organizer, preview];
export const panelInventory = {
  "plugin-host": {
    "PluginHost.scanPluginInventory": {
      installed: panels.map((m) => ({
        id: m.id, installDir: "", approval: "fixture", publisher: m.author,
        verifiedOfficial: true, manifestJson: JSON.stringify(m),
      })),
      legacyOfficialIds: [],
    },
  },
};
