// File Preview settings section (Quick Look Space shortcut, media playback defaults, code/Markdown, 3D models).
import { View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { t } from "../../i18n";
import {
  isModel3dPluginActive,
  PREVIEW_TEXT_LIMIT_PRESETS,
  previewCodeWrap,
  previewDetailsPane3d,
  previewDetailsPaneText,
  previewMarkdownMode,
  previewMediaAutoPlay,
  previewMediaLoop,
  previewMediaMuted,
  previewModel3dAutoRotate,
  previewModel3dBackground,
  previewModel3dCamera,
  previewModel3dColor,
  previewModel3dDetail,
  previewModel3dGrid,
  previewModel3dProjection,
  previewModel3dWireframe,
  previewSpaceQuickLook,
  previewTextMaxKb,
  setPreviewCodeWrap,
  setPreviewDetailsPane3d,
  setPreviewDetailsPaneText,
  setPreviewMarkdownMode,
  setPreviewMediaAutoPlay,
  setPreviewMediaLoop,
  setPreviewMediaMuted,
  setPreviewModel3dAutoRotate,
  setPreviewModel3dBackground,
  setPreviewModel3dCamera,
  setPreviewModel3dColor,
  setPreviewModel3dDetail,
  setPreviewModel3dGrid,
  setPreviewModel3dProjection,
  setPreviewModel3dWireframe,
  setPreviewSpaceQuickLook,
  setPreviewTextMaxKb,
  type PreviewMarkdownMode,
  type PreviewModel3dBackground,
  type PreviewModel3dCamera,
  type PreviewModel3dColor,
  type PreviewModel3dDetail,
  type PreviewModel3dProjection,
  type PreviewTextLimitKb,
} from "../../store";
import { Button, MOTION_CLASSES, Text, TooltipBubble } from "../../ui";
import {
  PREVIEW_KEYWORDS,
  requestSettingsSection,
  SettingGroupRow,
  type ShowCardFn,
} from "./settingsShared";

const SWITCH_TRACK_CLASS =
  "w-10 rounded-full border border-input bg-muted p-0.5 checked:border-primary checked:bg-primary";
const SWITCH_THUMB_CLASS =
  "size-4 rounded-full bg-foreground/80 shadow-xs transition-transform checked:translate-x-4.5 checked:bg-primary-foreground";

const MARKDOWN_MODES: { id: PreviewMarkdownMode; label: () => string }[] = [
  { id: "rendered", label: () => t("settings.preview.mdRendered") },
  { id: "source", label: () => t("settings.preview.mdSource") },
];

const MODEL3D_CAMERAS: { id: PreviewModel3dCamera; label: () => string }[] = [
  { id: "iso", label: () => t("quickLook.modelIso") },
  { id: "front", label: () => t("quickLook.modelFront") },
  { id: "top", label: () => t("quickLook.modelTop") },
  { id: "right", label: () => t("quickLook.modelRight") },
];

const MODEL3D_BACKGROUNDS: { id: PreviewModel3dBackground; label: () => string }[] = [
  { id: "theme", label: () => t("settings.preview.model3dBgTheme") },
  { id: "light", label: () => t("settings.preview.model3dBgLight") },
  { id: "dark", label: () => t("settings.preview.model3dBgDark") },
];

const MODEL3D_PROJECTIONS: { id: PreviewModel3dProjection; label: () => string }[] = [
  { id: "perspective", label: () => t("settings.preview.model3dProjPerspective") },
  { id: "orthographic", label: () => t("settings.preview.model3dProjOrthographic") },
];

const MODEL3D_COLORS: { id: PreviewModel3dColor; swatch: string; label: () => string }[] = [
  { id: "blue", swatch: "#4a8fe3", label: () => t("settings.preview.model3dColorBlue") },
  { id: "clay", swatch: "#c2bdb5", label: () => t("settings.preview.model3dColorClay") },
  { id: "amber", swatch: "#e88c3d", label: () => t("settings.preview.model3dColorAmber") },
  { id: "teal", swatch: "#3db88f", label: () => t("settings.preview.model3dColorTeal") },
  { id: "silver", swatch: "#8c99ad", label: () => t("settings.preview.model3dColorSilver") },
];

const MODEL3D_DETAILS: { id: PreviewModel3dDetail; label: () => string }[] = [
  { id: "fast", label: () => t("settings.preview.model3dDetailFast") },
  { id: "balanced", label: () => t("settings.preview.model3dDetailBalanced") },
  { id: "high", label: () => t("settings.preview.model3dDetailHigh") },
  { id: "original", label: () => t("settings.preview.model3dDetailOriginal") },
];

function model3dColorLabel(id: PreviewModel3dColor): string {
  return (MODEL3D_COLORS.find((c) => c.id === id) ?? MODEL3D_COLORS[0]).label();
}

function formatLimitLabel(kb: PreviewTextLimitKb): string {
  return kb >= 1024 ? `${kb / 1024} MB` : `${kb} KB`;
}

export function SettingsPreviewSection(props: { showCard: ShowCardFn }) {
  return (
    <If when={props.showCard("preview", PREVIEW_KEYWORDS)}>
      <View class="gap-5">
        {/* Group 1: Quick Look & Details Pane */}
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.preview.generalGroup")}
          </Text>
          <View
            testID="preview-general-group"
            class="overflow-hidden rounded-xl border border-border bg-background/50"
          >
            <SettingGroupRow
              icon="keyboard"
              title={t("settings.preview.spaceTitle")}
              description={t("settings.preview.spaceDesc")}
              right={
                <Switch
                  checked={previewSpaceQuickLook()}
                  onChange={({ checked }) => setPreviewSpaceQuickLook(checked)}
                  accessibilityLabel={t("settings.preview.spaceTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="file-text"
              title={t("settings.preview.detailsTextTitle")}
              description={t("settings.preview.detailsTextDesc")}
              last
              right={
                <Switch
                  checked={previewDetailsPaneText()}
                  onChange={({ checked }) => setPreviewDetailsPaneText(checked)}
                  accessibilityLabel={t("settings.preview.detailsTextTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
          </View>
        </View>

        {/* Group 2: Video & Audio */}
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.preview.mediaGroup")}
          </Text>
          <View
            testID="preview-media-group"
            class="overflow-hidden rounded-xl border border-border bg-background/50"
          >
            <SettingGroupRow
              icon="play"
              title={t("settings.preview.autoPlayTitle")}
              description={t("settings.preview.autoPlayDesc")}
              right={
                <Switch
                  checked={previewMediaAutoPlay()}
                  onChange={({ checked }) => setPreviewMediaAutoPlay(checked)}
                  accessibilityLabel={t("settings.preview.autoPlayTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="volume-x"
              title={t("settings.preview.mutedTitle")}
              description={t("settings.preview.mutedDesc")}
              right={
                <Switch
                  checked={previewMediaMuted()}
                  onChange={({ checked }) => setPreviewMediaMuted(checked)}
                  accessibilityLabel={t("settings.preview.mutedTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="repeat"
              title={t("settings.preview.loopTitle")}
              description={t("settings.preview.loopDesc")}
              last
              right={
                <Switch
                  checked={previewMediaLoop()}
                  onChange={({ checked }) => setPreviewMediaLoop(checked)}
                  accessibilityLabel={t("settings.preview.loopTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
          </View>
        </View>

        {/* Group 3: Code, Text & Markdown */}
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.preview.codeGroup")}
          </Text>
          <View
            testID="preview-code-group"
            class="overflow-hidden rounded-xl border border-border bg-background/50"
          >
            <SettingGroupRow
              icon="file-code"
              title={t("settings.preview.codeWrapTitle")}
              description={t("settings.preview.codeWrapDesc")}
              right={
                <Switch
                  checked={previewCodeWrap()}
                  onChange={({ checked }) => setPreviewCodeWrap(checked)}
                  accessibilityLabel={t("settings.preview.codeWrapTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="eye"
              title={t("settings.preview.markdownModeTitle")}
              description={t("settings.preview.markdownModeDesc")}
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={MARKDOWN_MODES} key={(m) => m.id}>
                    {(opt) => {
                      const active = () => previewMarkdownMode() === opt().id;
                      return (
                        <BaseButton
                          selected={active()}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewMarkdownMode(opt().id)}
                          class={`h-6 rounded-md px-2.5 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              active() ? "text-primary-foreground" : "text-foreground"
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
            <SettingGroupRow
              icon="file-text"
              title={t("settings.preview.textLimitTitle")}
              description={t("settings.preview.textLimitDesc")}
              last
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={[...PREVIEW_TEXT_LIMIT_PRESETS]} key={(kb) => String(kb)}>
                    {(kb) => {
                      const active = () => previewTextMaxKb() === kb();
                      const label = () => formatLimitLabel(kb());
                      return (
                        <BaseButton
                          selected={active()}
                          accessibilityLabel={label()}
                          onPress={() => setPreviewTextMaxKb(kb())}
                          class={`h-6 rounded-md px-2 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium tabular-nums ${
                              active() ? "text-primary-foreground" : "text-foreground"
                            }`}
                          >
                            {label()}
                          </Text>
                        </BaseButton>
                      );
                    }}
                  </Each>
                </View>
              }
            />
          </View>
        </View>

        {/* Group 4: 3D Models (shown in full when the optional 3D Model Preview plugin is active) */}
        <View class="gap-2.5">
          <Text class="text-sm font-semibold text-foreground">
            {t("settings.preview.model3dGroup")}
          </Text>
          <If
            when={isModel3dPluginActive()}
            else={
              <View
                testID="preview-3d-plugin-callout"
                class="overflow-hidden rounded-xl border border-border bg-background/50"
              >
                <SettingGroupRow
                  icon="box"
                  title={t("settings.plugins.optional3dTitle")}
                  description={t("settings.plugins.optional3dDesc")}
                  last
                  right={
                    <Button
                      testID="preview-go-to-plugins-btn"
                      label={t("settings.plugins.openManagerBtn")}
                      icon="puzzle"
                      variant="outline"
                      size="sm"
                      onPress={() => requestSettingsSection("plugins")}
                    />
                  }
                />
              </View>
            }
          >
            <View
              testID="preview-3d-group"
              class="overflow-hidden rounded-xl border border-border bg-background/50"
            >
            <SettingGroupRow
              icon="panel-right"
              title={t("settings.preview.details3dTitle")}
              description={t("settings.preview.details3dDesc")}
              right={
                <Switch
                  checked={previewDetailsPane3d()}
                  onChange={({ checked }) => setPreviewDetailsPane3d(checked)}
                  accessibilityLabel={t("settings.preview.details3dTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="eye"
              title={t("settings.preview.model3dCameraTitle")}
              description={t("settings.preview.model3dCameraDesc")}
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={MODEL3D_CAMERAS} key={(c) => c.id}>
                    {(opt) => {
                      const active = () => previewModel3dCamera() === opt().id;
                      return (
                        <BaseButton
                          selected={active()}
                          testID={`preview-3d-camera-${opt().id}`}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewModel3dCamera(opt().id)}
                          class={`h-6 rounded-md px-2 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              active() ? "text-primary-foreground" : "text-foreground"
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
            <SettingGroupRow
              icon="app-window"
              title={t("settings.preview.model3dProjTitle")}
              description={t("settings.preview.model3dProjDesc")}
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={MODEL3D_PROJECTIONS} key={(p) => p.id}>
                    {(opt) => {
                      const active = () => previewModel3dProjection() === opt().id;
                      return (
                        <BaseButton
                          selected={active()}
                          testID={`preview-3d-proj-${opt().id}`}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewModel3dProjection(opt().id)}
                          class={`h-6 rounded-md px-2.5 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              active() ? "text-primary-foreground" : "text-foreground"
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
            <SettingGroupRow
              icon="contrast"
              title={t("settings.preview.model3dBgTitle")}
              description={t("settings.preview.model3dBgDesc")}
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={MODEL3D_BACKGROUNDS} key={(b) => b.id}>
                    {(opt) => {
                      const active = () => previewModel3dBackground() === opt().id;
                      return (
                        <BaseButton
                          selected={active()}
                          testID={`preview-3d-bg-${opt().id}`}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewModel3dBackground(opt().id)}
                          class={`h-6 rounded-md px-2.5 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              active() ? "text-primary-foreground" : "text-foreground"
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
            <SettingGroupRow
              icon="sun"
              title={t("settings.preview.model3dColorTitle")}
              description={t("settings.preview.model3dColorDesc")}
              right={
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs font-medium text-muted-foreground">
                    {model3dColorLabel(previewModel3dColor())}
                  </Text>
                  <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-1">
                    <Each of={MODEL3D_COLORS} key={(c) => c.id}>
                      {(opt) => {
                        const active = () => previewModel3dColor() === opt().id;
                        return (
                          <BaseButton
                            selected={active()}
                            testID={`preview-3d-color-${opt().id}`}
                            accessibilityLabel={opt().label()}
                            tooltip={<TooltipBubble label={opt().label()} />}
                            onPress={() => setPreviewModel3dColor(opt().id)}
                            class={`size-6 rounded-full items-center justify-center border-2 focus-visible:outline-2 focus-visible:outline-ring ${
                              active()
                                ? "border-primary bg-accent/50"
                                : "border-transparent hover:bg-muted"
                            } ${MOTION_CLASSES.hoverWash}`}
                          >
                            <View
                              class="size-3.5 rounded-full border border-foreground/20"
                              style={{ backgroundColor: opt().swatch }}
                            />
                          </BaseButton>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              }
            />
            <SettingGroupRow
              icon="zap"
              title={t("settings.preview.model3dDetailTitle")}
              description={t("settings.preview.model3dDetailDesc")}
              right={
                <View class="flex-row items-center gap-1 rounded-lg border border-border bg-card p-0.5">
                  <Each of={MODEL3D_DETAILS} key={(d) => d.id}>
                    {(opt) => {
                      const active = () => previewModel3dDetail() === opt().id;
                      return (
                        <BaseButton
                          selected={active()}
                          testID={`preview-3d-detail-${opt().id}`}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewModel3dDetail(opt().id)}
                          class={`h-6 rounded-md px-2 items-center justify-center focus-visible:outline-2 focus-visible:outline-ring ${
                            active()
                              ? "bg-primary"
                              : "bg-transparent hover:bg-muted/70"
                          } ${MOTION_CLASSES.hoverWash}`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              active() ? "text-primary-foreground" : "text-foreground"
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
            <SettingGroupRow
              icon="layout-grid"
              title={t("settings.preview.model3dGridTitle")}
              description={t("settings.preview.model3dGridDesc")}
              right={
                <Switch
                  checked={previewModel3dGrid()}
                  onChange={({ checked }) => setPreviewModel3dGrid(checked)}
                  accessibilityLabel={t("settings.preview.model3dGridTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="globe"
              title={t("settings.preview.model3dWireframeTitle")}
              description={t("settings.preview.model3dWireframeDesc")}
              right={
                <Switch
                  checked={previewModel3dWireframe()}
                  onChange={({ checked }) => setPreviewModel3dWireframe(checked)}
                  accessibilityLabel={t("settings.preview.model3dWireframeTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            <SettingGroupRow
              icon="rotate-cw"
              title={t("settings.preview.model3dAutoRotateTitle")}
              description={t("settings.preview.model3dAutoRotateDesc")}
              last
              right={
                <Switch
                  checked={previewModel3dAutoRotate()}
                  onChange={({ checked }) => setPreviewModel3dAutoRotate(checked)}
                  accessibilityLabel={t("settings.preview.model3dAutoRotateTitle")}
                  trackClass={SWITCH_TRACK_CLASS}
                  thumbClass={SWITCH_THUMB_CLASS}
                />
              }
            />
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}
