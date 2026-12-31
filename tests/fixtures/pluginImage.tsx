import { mount, signal, View, type ViewRef } from "nsh";
import { QuickLookModal } from "../../src/components/QuickLookModal";
import { thumbnailKey, trackThumbnail } from "../../src/components/preview/imageTransition";
import { imageRevision } from "../../src/components/preview/rasterSource";
import { activePane, applyCurrentAppearance, currentWindowId, openQuickLook } from "../../src/store";

// Headless does not decode images. Supply the load callback explicitly while measuring real views.
applyCurrentAppearance();
mount(() => {
  const entry = {
    path: "C:\\sample.photo", name: "sample.photo", extension: "photo", isDir: false,
    isHidden: false, modifiedMs: 100, size: 10, kind: "file" as const,
  };
  const viewport = signal<ViewRef | undefined>();
  const source = signal("first");
  const tile = trackThumbnail(
    () => thumbnailKey(currentWindowId(), activePane(), imageRevision(entry)), viewport, source,
  );
  return (
    <View class="flex-1" ref={(ref) => viewport.set(ref)}>
      <View testID="tile-loaded" ref={tile.ref} onPress={tile.onLoad} class="size-24" />
      <View testID="open-image" onPress={() => openQuickLook(entry)} class="size-12" />
      <View testID="recycle" onPress={() => source.set("second")} class="size-12" />
      <QuickLookModal />
    </View>
  );
});
