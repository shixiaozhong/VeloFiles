// Dedicated rich settings sub-page for the official `official.ambient-wallpaper` plugin,
// rendered inside Settings -> Plugin Marketplace -> Ambient Wallpaper settings.
import { Image, signal, View } from "nsh";
import { Button as BaseButton, Slider, Switch } from "nsh/base";
import { OsShell } from "os-shell";
import { t } from "../../i18n";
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
  showNotice,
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
} from "../../store";
import { Badge, Button, Icon, IconButton, MOTION_CLASSES, Text } from "../../ui";
import { SettingGroupRow } from "./settingsShared";

const SWITCH_TRACK_CLASS =
  "w-10 rounded-full border border-input bg-muted p-0.5 checked:border-primary checked:bg-primary";
const SWITCH_THUMB_CLASS =
  "size-4 rounded-full bg-foreground/80 shadow-xs transition-transform checked:translate-x-4.5 checked:bg-primary-foreground";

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

function sliderNumeric(value: number | [number, number]): number {
  return Array.isArray(value) ? value[0] : value;
}

export function AmbientWallpaperPluginSettings() {
  const picking = signal(false);

  const handlePickImage = async () => {
    if (picking()) return;
    picking.set(true);
    try {
      const picked = await OsShell.pickFile(
        wallpaperImagePath(),
        t("settings.ambientWallpaper.pickImageTitle"),
        t("settings.ambientWallpaper.imageFilterName"),
        "*.png;*.jpg;*.jpeg;*.webp;*.bmp;*.gif;*.avif",
      );
      if (picked && picked.trim()) {
        setWallpaperImagePath(picked.trim());
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      picking.set(false);
    }
  };

  const handlePickFolder = async () => {
    if (picking()) return;
    picking.set(true);
    try {
      const picked = await OsShell.pickFolder(
        wallpaperFolderPath(),
        t("settings.ambientWallpaper.pickFolderTitle"),
      );
      if (picked && picked.trim()) {
        setWallpaperFolderPath(picked.trim());
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      picking.set(false);
    }
  };

  return (
    <View testID="ambient-wallpaper-settings" class="gap-3.5">
      {/* Live Wallpaper Preview Card (shown whenever an active image is selected) */}
      <If when={wallpaperActiveImageUri()}>
        {(uri) => (
          <View class="relative h-32 overflow-hidden rounded-xl border border-border bg-background">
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
            <View class="absolute inset-x-3 bottom-2.5 flex-row items-center justify-between gap-2 rounded-lg border border-border/70 bg-popover/85 px-2.5 py-1.5">
              <View class="flex-1 min-w-0 flex-row items-center gap-2">
                <Icon name="image" size={13} tone="primary" />
                <Text class="flex-1 truncate text-xs font-medium text-foreground">
                  {extractFileName(wallpaperActiveImagePath())}
                </Text>
              </View>
              <View class="flex-row items-center gap-1">
                <If when={wallpaperSourceMode() === "folder" && wallpaperFolderImagesCount() > 1}>
                  <Button
                    testID="wallpaper-next-btn"
                    label={t("settings.ambientWallpaper.nextImageBtn")}
                    icon="refresh-cw"
                    variant="ghost"
                    size="xs"
                    onPress={() => nextRandomWallpaperImage()}
                  />
                </If>
                <IconButton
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
      <View class="overflow-hidden rounded-xl border border-border bg-background/50">
        <SettingGroupRow
          icon="image"
          title={t("settings.ambientWallpaper.sourceTitle")}
          description={t("settings.ambientWallpaper.sourceDesc")}
          right={
            <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card/75 p-0.5">
              <Each of={SOURCE_MODES} key={(m) => m.id}>
                {(opt) => {
                  const active = () => wallpaperSourceMode() === opt().id;
                  return (
                    <BaseButton
                      testID={`wallpaper-mode-${opt().id}`}
                      selected={active()}
                      accessibilityLabel={opt().label()}
                      onPress={() => setWallpaperSourceMode(opt().id)}
                      class={`h-7 rounded-md px-2.5 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                        active()
                          ? "bg-primary text-primary-foreground"
                          : "bg-transparent text-muted-foreground hover:bg-muted"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          active() ? "font-semibold text-primary-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {opt().label()}
                      </Text>
                    </BaseButton>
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
              <SettingGroupRow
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
                    <Button
                      testID="wallpaper-pick-folder-btn"
                      label={t("settings.ambientWallpaper.pickFolderBtn")}
                      icon="folder-open"
                      variant="outline"
                      size="sm"
                      disabled={picking()}
                      onPress={() => void handlePickFolder()}
                    />
                    <If when={wallpaperFolderImagesCount() > 1}>
                      <IconButton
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
              <SettingGroupRow
                icon="timer"
                title={t("settings.ambientWallpaper.autoRotateTitle")}
                description={t("settings.ambientWallpaper.autoRotateDesc")}
                last={!wallpaperAutoRotate()}
                right={
                  <Switch
                    testID="wallpaper-auto-rotate-switch"
                    checked={wallpaperAutoRotate()}
                    onChange={({ checked }) => setWallpaperAutoRotate(checked)}
                    accessibilityLabel={t("settings.ambientWallpaper.autoRotateTitle")}
                    trackClass={SWITCH_TRACK_CLASS}
                    thumbClass={SWITCH_THUMB_CLASS}
                  />
                }
              />
              <If when={wallpaperAutoRotate()}>
                <SettingGroupRow
                  icon="repeat"
                  title={t("settings.ambientWallpaper.rotateIntervalTitle")}
                  description={t("settings.ambientWallpaper.rotateIntervalDesc")}
                  last
                  right={
                    <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card/75 p-0.5">
                      <Each of={WALLPAPER_ROTATE_INTERVAL_OPTIONS} key={(m) => String(m)}>
                        {(mins) => {
                          const active = () => wallpaperRotateMinutes() === mins();
                          return (
                            <BaseButton
                              selected={active()}
                              accessibilityLabel={t("settings.ambientWallpaper.minutesUnit", {
                                count: mins(),
                              })}
                              onPress={() => setWallpaperRotateMinutes(mins())}
                              class={`h-7 rounded-md px-2 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                                active()
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-transparent text-muted-foreground hover:bg-muted"
                              } ${MOTION_CLASSES.hoverWash}`}
                            >
                              <Text
                                class={`text-xs tabular-nums ${
                                  active()
                                    ? "font-semibold text-primary-foreground"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {t("settings.ambientWallpaper.minutesUnit", { count: mins() })}
                              </Text>
                            </BaseButton>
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
          <SettingGroupRow
            icon="file-image"
            title={t("settings.ambientWallpaper.imageTitle")}
            description={wallpaperImagePath() || t("settings.ambientWallpaper.imageEmpty")}
            last
            right={
              <View class="flex-row items-center gap-1.5">
                <Button
                  testID="wallpaper-pick-image-btn"
                  label={t("settings.ambientWallpaper.pickImageBtn")}
                  icon="folder-open"
                  variant="outline"
                  size="sm"
                  disabled={picking()}
                  onPress={() => void handlePickImage()}
                />
                <If when={wallpaperImagePath().length > 0}>
                  <IconButton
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
      <View class="overflow-hidden rounded-xl border border-border bg-background/50">
        {/* Wallpaper Opacity */}
        <View class="gap-2 border-b border-border/60 px-4 py-3">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-[13px] font-medium text-foreground">
                {t("settings.ambientWallpaper.imageOpacityTitle")}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {t("settings.ambientWallpaper.imageOpacityDesc")}
              </Text>
            </View>
            <Badge label={`${wallpaperImageOpacity()}%`} />
          </View>
          <Slider
            testID="wallpaper-image-opacity-slider"
            value={wallpaperImageOpacity()}
            min={0}
            max={100}
            step={1}
            accessibilityLabel={t("settings.ambientWallpaper.imageOpacityTitle")}
            onChange={(e) => setWallpaperImageOpacity(sliderNumeric(e.value), false)}
            onChangeEnd={(e) => setWallpaperImageOpacity(sliderNumeric(e.value), true)}
            trackClass="h-6 justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full border-2 border-primary bg-card shadow-xs focus-visible:outline-2 focus-visible:outline-ring"
          />
        </View>

        {/* Wallpaper Blur */}
        <View class="gap-2 border-b border-border/60 px-4 py-3">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-[13px] font-medium text-foreground">
                {t("settings.ambientWallpaper.imageBlurTitle")}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {t("settings.ambientWallpaper.imageBlurDesc")}
              </Text>
            </View>
            <Badge label={`${wallpaperImageBlur()}px`} />
          </View>
          <Slider
            testID="wallpaper-image-blur-slider"
            value={wallpaperImageBlur()}
            min={0}
            max={24}
            step={1}
            accessibilityLabel={t("settings.ambientWallpaper.imageBlurTitle")}
            onChange={(e) => setWallpaperImageBlur(sliderNumeric(e.value), false)}
            onChangeEnd={(e) => setWallpaperImageBlur(sliderNumeric(e.value), true)}
            trackClass="h-6 justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full border-2 border-primary bg-card shadow-xs focus-visible:outline-2 focus-visible:outline-ring"
          />
        </View>

        {/* Wallpaper Fit Mode */}
        <SettingGroupRow
          icon="layout-grid"
          title={t("settings.ambientWallpaper.fitTitle")}
          description={t("settings.ambientWallpaper.fitDesc")}
          right={
            <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card/75 p-0.5">
              <Each of={FIT_MODES} key={(f) => f.id}>
                {(opt) => {
                  const active = () => wallpaperImageFit() === opt().id;
                  return (
                    <BaseButton
                      testID={`wallpaper-fit-${opt().id}`}
                      selected={active()}
                      accessibilityLabel={opt().label()}
                      onPress={() => setWallpaperImageFit(opt().id)}
                      class={`h-7 rounded-md px-2.5 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                        active()
                          ? "bg-primary text-primary-foreground"
                          : "bg-transparent text-muted-foreground hover:bg-muted"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          active() ? "font-semibold text-primary-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {opt().label()}
                      </Text>
                    </BaseButton>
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
              <Text class="text-[13px] font-medium text-foreground">
                {t("settings.ambientWallpaper.surfaceOpacityTitle")}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {t("settings.ambientWallpaper.surfaceOpacityDesc")}
              </Text>
            </View>
            <Badge label={`${wallpaperSurfaceOpacity()}%`} />
          </View>
          <Slider
            testID="wallpaper-surface-opacity-slider"
            value={wallpaperSurfaceOpacity()}
            min={0}
            max={100}
            step={1}
            accessibilityLabel={t("settings.ambientWallpaper.surfaceOpacityTitle")}
            onChange={(e) => setWallpaperSurfaceOpacity(sliderNumeric(e.value), false)}
            onChangeEnd={(e) => setWallpaperSurfaceOpacity(sliderNumeric(e.value), true)}
            trackClass="h-6 justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full border-2 border-primary bg-card shadow-xs focus-visible:outline-2 focus-visible:outline-ring"
          />
        </View>
      </View>

      {/* Footer Tip & Reset */}
      <View class="flex-row items-center justify-between gap-3 px-1">
        <Text class="flex-1 text-xs text-muted-foreground">
          {t("settings.ambientWallpaper.contextMenuTip")}
        </Text>
        <Button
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
}
