import { extension } from "./plugin";
import { Background } from "./Background";
import {
  syncWallpaper,
  wallpaperHasImage,
  wallpaperPluginActive,
  wallpaperSurfaceOpacity,
  cleanupAmbientWallpaperTimers,
} from "./ambientWallpaper";
import { createPanel } from "./Settings";
import { batch } from "nsh";

export default extension.activate((plugin) => {
  plugin.ui.registerSettings(createPanel());
  plugin.ui.registerView({ id: "wallpaper", slot: "window.background", render: Background });
  plugin.contribute({
    sync: syncWallpaper,
    stop: cleanupAmbientWallpaperTimers,
    translucent: wallpaperHasImage,
    tint: () => wallpaperPluginActive() ? wallpaperSurfaceOpacity() / 100 : undefined,
    onResult({ action, entries }, result) {
      const mode = result.wallpaperMode;
      if (action.effect === "wallpaper" && entries.length === 1 &&
          ((mode === "folder" && entries[0].isDir) || (mode === "image" && !entries[0].isDir))) {
        batch(() => {
          extension.api.settings.set(mode === "folder" ? "folderPath" : "imagePath",
            entries[0].path, { persist: false });
          extension.api.settings.set("sourceMode", mode);
        });
      }
    },
  });
});
