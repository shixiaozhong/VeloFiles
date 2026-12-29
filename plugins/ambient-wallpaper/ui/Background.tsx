import {
  wallpaperPluginActive,
  wallpaperActiveImageUri,
  wallpaperImageBlur,
  wallpaperImageFit,
  wallpaperImageOpacity,
} from "./ambientWallpaper";
import { View, Image } from "nsh";

export function Background() {
  return (
      <If when={wallpaperPluginActive() ? wallpaperActiveImageUri() : null}>
        {(uri) => (
          <View
            testID="ambient-wallpaper-layer"
            class="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <Image
              src={uri()}
              blurRadius={wallpaperImageBlur()}
              accessibilityElementsHidden
              class={
                wallpaperImageFit() === "contain"
                  ? "size-full object-contain"
                  : wallpaperImageFit() === "fill"
                    ? "size-full object-fill"
                    : "size-full object-cover"
              }
              style={{ opacity: wallpaperImageOpacity() / 100 }}
            />
          </View>
        )}
      </If>
  );
}
