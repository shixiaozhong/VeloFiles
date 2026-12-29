import { extension } from "./plugin";
import { t } from "./i18n";
import {
  clearWallpaperImage,
  nextRandomWallpaperImage,
  resetWallpaperDefaults,
  setWallpaperAutoRotate,
  setWallpaperFolderPath,
  setWallpaperImageBlur,
  setWallpaperImageFit,
  setWallpaperImageOpacity,
  setWallpaperImagePath,
  setWallpaperRotateMinutes,
  setWallpaperSourceMode,
  setWallpaperSurfaceOpacity,
  WALLPAPER_IMAGE_EXTS,
  WALLPAPER_ROTATE_INTERVAL_OPTIONS,
  wallpaperActiveImagePath,
  wallpaperActiveImageUri,
  wallpaperAutoRotate,
  wallpaperFolderImagesCount,
  wallpaperFolderPath,
  wallpaperImageBlur,
  wallpaperImageFit,
  wallpaperImageOpacity,
  wallpaperImagePath,
  wallpaperRotateMinutes,
  wallpaperSourceMode,
  wallpaperSurfaceOpacity,
  type AmbientWallpaperFit,
  type AmbientWallpaperSourceMode,
} from "./ambientWallpaper";
import { Image, signal, View } from "nsh";

export function createPanel() {

  const SOURCE_MODES: { id: AmbientWallpaperSourceMode; label: () => string }[] = [
    { id: "image", label: () => t("settings.ambientWallpaper.modeImage") },
    { id: "folder", label: () => t("settings.ambientWallpaper.modeFolder") },
  ];

  const FIT_MODES: { id: AmbientWallpaperFit; label: () => string }[] = [
    { id: "cover", label: () => t("settings.ambientWallpaper.fitCover") },
    { id: "contain", label: () => t("settings.ambientWallpaper.fitContain") },
    { id: "fill", label: () => t("settings.ambientWallpaper.fitFill") },
  ];

  function extractFileName(p: string): string {
    const trimmed = p.trim();
    if (!trimmed) return "";
    const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  }

  return function AmbientWallpaperPluginSettings() {
    const picking = signal(false);

    const handlePickImage = async () => {
      if (picking()) return;
      picking.set(true);
      try {
        const picked = await extension.api.window.pickFile(
          wallpaperImagePath(),
          t("settings.ambientWallpaper.pickImageTitle"),
          {
            label: t("dialogs.supportedFiles"),
            extensions: WALLPAPER_IMAGE_EXTS,
            allowAll: false,
            mismatchMessage: t("settings.ambientWallpaper.unsupportedImage"),
          },
        );
        if (picked && picked.trim()) {
          setWallpaperImagePath(picked.trim());
        }
      } catch (err) {
        extension.api.window.notify(err instanceof Error ? err.message : String(err), true);
      } finally {
        picking.set(false);
      }
    };

    const handlePickFolder = async () => {
      if (picking()) return;
      picking.set(true);
      try {
        const picked = await extension.api.window.pickFolder(
          wallpaperFolderPath(),
          t("settings.ambientWallpaper.pickFolderTitle"),
        );
        if (picked && picked.trim()) {
          setWallpaperFolderPath(picked.trim());
        }
      } catch (err) {
        extension.api.window.notify(err instanceof Error ? err.message : String(err), true);
      } finally {
        picking.set(false);
      }
    };

    return (
      <View testID="ambient-wallpaper-settings" class="gap-3.5">
        {/* Live Wallpaper Preview Card (shown whenever an active image is selected) */}
        <If when={wallpaperActiveImageUri()}>
          {(uri) => (
            <View style={extension.api.theme.containerShape()} class="relative h-32 overflow-hidden border border-border bg-background">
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
                style={{ opacity: Math.max(0.15, wallpaperImageOpacity() / 100) }}
              />
              <View style={extension.api.theme.rowShape()} class="absolute inset-x-3 bottom-2.5 flex-row items-center justify-between gap-2 border border-border/70 bg-popover/85 px-2.5 py-1.5">
                <View class="flex-1 min-w-0 flex-row items-center gap-2">
                  <extension.ui.Icon name="image" size={13} tone="primary" />
                  <extension.ui.Text class="flex-1 truncate font-medium text-foreground">
                    {extractFileName(wallpaperActiveImagePath())}
                  </extension.ui.Text>
                </View>
                <View class="flex-row items-center gap-1">
                  <If when={wallpaperSourceMode() === "folder" && wallpaperFolderImagesCount() > 1}>
                    <extension.ui.Button
                      testID="wallpaper-next-btn"
                      label={t("settings.ambientWallpaper.nextImageBtn")}
                      icon="refresh-cw"
                      variant="ghost"
                      size="xs"
                      onPress={() => nextRandomWallpaperImage()}
                    />
                  </If>
                  <extension.ui.IconButton
                    testID="wallpaper-clear-btn"
                    icon="trash-2"
                    size="xs"
                    tooltip={t("settings.ambientWallpaper.clearBtn")}
                    accessibilityLabel={t("settings.ambientWallpaper.clearBtn")}
                    onPress={() => clearWallpaperImage()}
                  />
                </View>
              </View>
            </View>
          )}
        </If>

        {/* Group 1: Wallpaper Source & Rotation */}
        <View style={extension.api.theme.panelStyle("card")} class="overflow-hidden border">
          <extension.ui.SettingGroupRow
            icon="image"
            title={t("settings.ambientWallpaper.sourceTitle")}
            description={t("settings.ambientWallpaper.sourceDesc")}
            right={
              <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
                <Each of={SOURCE_MODES} key={(m) => m.id}>
                  {(opt) => {
                    const active = () => wallpaperSourceMode() === opt().id;
                    return (
                      <extension.ui.CompactButton
                        testID={`wallpaper-mode-${opt().id}`}
                        selected={active()}
                        accessibilityLabel={opt().label()}
                        onPress={() => setWallpaperSourceMode(opt().id)}
                        kind="segment"
                        class="h-7 px-2.5 items-center justify-center"
                      >
                        <extension.ui.Text variant="control" class={`${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                          {opt().label()}
                        </extension.ui.Text>
                      </extension.ui.CompactButton>
                    );
                  }}
                </Each>
              </View>
            }
          />

          <If
            when={wallpaperSourceMode() === "image"}
            else={
              <>
                <extension.ui.SettingGroupRow
                  icon="folder-open"
                  title={t("settings.ambientWallpaper.folderTitle")}
                  description={
                    wallpaperFolderPath()
                      ? `${wallpaperFolderPath()} · ${t("settings.ambientWallpaper.folderCount", {
                          count: wallpaperFolderImagesCount(),
                        })}`
                      : t("settings.ambientWallpaper.folderEmpty")
                  }
                  right={
                    <View class="flex-row items-center gap-1.5">
                      <extension.ui.Button
                        testID="wallpaper-pick-folder-btn"
                        label={t("settings.ambientWallpaper.pickFolderBtn")}
                        icon="folder-open"
                        variant="outline"
                        size="sm"
                        disabled={picking()}
                        onPress={() => void handlePickFolder()}
                      />
                      <If when={wallpaperFolderImagesCount() > 1}>
                        <extension.ui.IconButton
                          icon="refresh-cw"
                          size="sm"
                          tooltip={t("settings.ambientWallpaper.nextImageBtn")}
                          accessibilityLabel={t("settings.ambientWallpaper.nextImageBtn")}
                          onPress={() => nextRandomWallpaperImage()}
                        />
                      </If>
                    </View>
                  }
                />
                <extension.ui.SettingGroupRow
                  icon="timer"
                  title={t("settings.ambientWallpaper.autoRotateTitle")}
                  description={t("settings.ambientWallpaper.autoRotateDesc")}
                  last={!wallpaperAutoRotate()}
                  right={
                    <extension.ui.Switch
                      testID="wallpaper-auto-rotate-switch"
                      checked={wallpaperAutoRotate()}
                      onCheckedChange={(checked) => setWallpaperAutoRotate(checked)}
                      accessibilityLabel={t("settings.ambientWallpaper.autoRotateTitle")}
                    />
                  }
                />
                <If when={wallpaperAutoRotate()}>
                  <extension.ui.SettingGroupRow
                    icon="repeat"
                    title={t("settings.ambientWallpaper.rotateIntervalTitle")}
                    description={t("settings.ambientWallpaper.rotateIntervalDesc")}
                    last
                    right={
                      <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
                        <Each of={WALLPAPER_ROTATE_INTERVAL_OPTIONS} key={(m) => String(m)}>
                          {(mins) => {
                            const active = () => wallpaperRotateMinutes() === mins();
                            return (
                              <extension.ui.CompactButton
                                selected={active()}
                                accessibilityLabel={t("settings.ambientWallpaper.minutesUnit", {
                                  count: mins(),
                                })}
                                onPress={() => setWallpaperRotateMinutes(mins())}
                                kind="segment"
                                class="h-7 px-2 items-center justify-center"
                              >
                                <extension.ui.Text variant="control" class={`tabular-nums ${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                                  {t("settings.ambientWallpaper.minutesUnit", { count: mins() })}
                                </extension.ui.Text>
                              </extension.ui.CompactButton>
                            );
                          }}
                        </Each>
                      </View>
                    }
                  />
                </If>
              </>
            }
          >
            <extension.ui.SettingGroupRow
              icon="file-image"
              title={t("settings.ambientWallpaper.imageTitle")}
              description={wallpaperImagePath() || t("settings.ambientWallpaper.imageEmpty")}
              last
              right={
                <View class="flex-row items-center gap-1.5">
                  <extension.ui.Button
                    testID="wallpaper-pick-image-btn"
                    label={t("settings.ambientWallpaper.pickImageBtn")}
                    icon="folder-open"
                    variant="outline"
                    size="sm"
                    disabled={picking()}
                    onPress={() => void handlePickImage()}
                  />
                  <If when={wallpaperImagePath().length > 0}>
                    <extension.ui.IconButton
                      icon="x"
                      size="sm"
                      tooltip={t("settings.ambientWallpaper.clearBtn")}
                      accessibilityLabel={t("settings.ambientWallpaper.clearBtn")}
                      onPress={() => clearWallpaperImage()}
                    />
                  </If>
                </View>
              }
            />
          </If>
        </View>

        {/* Group 2: Live Opacity, Blur & Fit Controls */}
        <View style={extension.api.theme.panelStyle("card")} class="overflow-hidden border">
          {/* Wallpaper Opacity */}
          <View class="gap-2 border-b border-border/60 px-4 py-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 min-w-0 gap-0.5">
                <extension.ui.Text variant="setting" class="text-foreground">
                  {t("settings.ambientWallpaper.imageOpacityTitle")}
                </extension.ui.Text>
                <extension.ui.Text variant="detail" class="text-muted-foreground">
                  {t("settings.ambientWallpaper.imageOpacityDesc")}
                </extension.ui.Text>
              </View>
              <extension.ui.Badge label={`${wallpaperImageOpacity()}%`} />
            </View>
            <extension.ui.Slider
              testID="wallpaper-image-opacity-slider"
              value={wallpaperImageOpacity()}
              min={0}
              max={100}
              step={1}
              accessibilityLabel={t("settings.ambientWallpaper.imageOpacityTitle")}
              onValueChange={(value) => setWallpaperImageOpacity(value, false)}
              onValueCommit={(value) => setWallpaperImageOpacity(value, true)}
            />
          </View>

          {/* Wallpaper Blur */}
          <View class="gap-2 border-b border-border/60 px-4 py-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 min-w-0 gap-0.5">
                <extension.ui.Text variant="setting" class="text-foreground">
                  {t("settings.ambientWallpaper.imageBlurTitle")}
                </extension.ui.Text>
                <extension.ui.Text variant="detail" class="text-muted-foreground">
                  {t("settings.ambientWallpaper.imageBlurDesc")}
                </extension.ui.Text>
              </View>
              <extension.ui.Badge label={`${wallpaperImageBlur()}px`} />
            </View>
            <extension.ui.Slider
              testID="wallpaper-image-blur-slider"
              value={wallpaperImageBlur()}
              min={0}
              max={24}
              step={1}
              accessibilityLabel={t("settings.ambientWallpaper.imageBlurTitle")}
              onValueChange={(value) => setWallpaperImageBlur(value, false)}
              onValueCommit={(value) => setWallpaperImageBlur(value, true)}
            />
          </View>

          {/* Wallpaper Fit Mode */}
          <extension.ui.SettingGroupRow
            icon="layout-grid"
            title={t("settings.ambientWallpaper.fitTitle")}
            description={t("settings.ambientWallpaper.fitDesc")}
            right={
              <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
                <Each of={FIT_MODES} key={(f) => f.id}>
                  {(opt) => {
                    const active = () => wallpaperImageFit() === opt().id;
                    return (
                      <extension.ui.CompactButton
                        testID={`wallpaper-fit-${opt().id}`}
                        selected={active()}
                        accessibilityLabel={opt().label()}
                        onPress={() => setWallpaperImageFit(opt().id)}
                        kind="segment"
                        class="h-7 px-2.5 items-center justify-center"
                      >
                        <extension.ui.Text variant="control" class={`${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                          {opt().label()}
                        </extension.ui.Text>
                      </extension.ui.CompactButton>
                    );
                  }}
                </Each>
              </View>
            }
          />

          {/* Workspace Surface Opacity */}
          <View class="gap-2 px-4 py-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 min-w-0 gap-0.5">
                <extension.ui.Text variant="setting" class="text-foreground">
                  {t("settings.ambientWallpaper.surfaceOpacityTitle")}
                </extension.ui.Text>
                <extension.ui.Text variant="detail" class="text-muted-foreground">
                  {t("settings.ambientWallpaper.surfaceOpacityDesc")}
                </extension.ui.Text>
              </View>
              <extension.ui.Badge label={`${wallpaperSurfaceOpacity()}%`} />
            </View>
            <extension.ui.Slider
              testID="wallpaper-surface-opacity-slider"
              value={wallpaperSurfaceOpacity()}
              min={0}
              max={100}
              step={1}
              accessibilityLabel={t("settings.ambientWallpaper.surfaceOpacityTitle")}
              onValueChange={(value) => setWallpaperSurfaceOpacity(value, false)}
              onValueCommit={(value) => setWallpaperSurfaceOpacity(value, true)}
            />
          </View>
        </View>

        {/* Footer Tip & Reset */}
        <View class="flex-row items-center justify-between gap-3 px-1">
          <extension.ui.Text variant="detail" class="flex-1 text-muted-foreground">
            {t("settings.ambientWallpaper.contextMenuTip")}
          </extension.ui.Text>
          <extension.ui.Button
            testID="wallpaper-reset-btn"
            label={t("settings.ambientWallpaper.resetBtn")}
            icon="rotate-ccw"
            variant="ghost"
            size="xs"
            onPress={() => resetWallpaperDefaults()}
          />
        </View>
      </View>
    );
  };
}
