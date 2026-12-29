import { extension } from "./plugin";
import { t } from "./i18n";
import {
  previewDetailsPane3d,
  previewModel3dAutoRotate,
  previewModel3dBackground,
  previewModel3dCamera,
  previewModel3dColor,
  previewModel3dDetail,
  previewModel3dGrid,
  previewModel3dProjection,
  previewModel3dWireframe,
  setPreviewDetailsPane3d,
  setPreviewModel3dAutoRotate,
  setPreviewModel3dBackground,
  setPreviewModel3dCamera,
  setPreviewModel3dColor,
  setPreviewModel3dDetail,
  setPreviewModel3dGrid,
  setPreviewModel3dProjection,
  setPreviewModel3dWireframe,
  type PreviewModel3dBackground,
  type PreviewModel3dCamera,
  type PreviewModel3dColor,
  type PreviewModel3dDetail,
  type PreviewModel3dProjection,
} from "./preferences";
import { View } from "nsh";

export function createPanel() {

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

  return function Model3dPluginSettings() {
    return (
      <View
        testID="preview-3d-group"
        style={extension.api.theme.panelStyle("card")}
        class="overflow-hidden border"
      >
        <extension.ui.SettingGroupRow
          icon="panel-right"
          title={t("settings.preview.details3dTitle")}
          description={t("settings.preview.details3dDesc")}
          right={
            <extension.ui.Switch
              checked={previewDetailsPane3d()}
              onCheckedChange={(checked) => setPreviewDetailsPane3d(checked)}
              accessibilityLabel={t("settings.preview.details3dTitle")}
            />
          }
        />
        <extension.ui.SettingGroupRow
          icon="eye"
          title={t("settings.preview.model3dCameraTitle")}
          description={t("settings.preview.model3dCameraDesc")}
          right={
            <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
              <Each of={MODEL3D_CAMERAS} key={(c) => c.id}>
                {(opt) => {
                  const active = () => previewModel3dCamera() === opt().id;
                  return (
                    <extension.ui.CompactButton
                      selected={active()}
                      testID={`preview-3d-camera-${opt().id}`}
                      accessibilityLabel={opt().label()}
                      onPress={() => setPreviewModel3dCamera(opt().id)}
                      kind="segment"
                      class="h-6 px-2 items-center justify-center"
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
        <extension.ui.SettingGroupRow
          icon="app-window"
          title={t("settings.preview.model3dProjTitle")}
          description={t("settings.preview.model3dProjDesc")}
          right={
            <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
              <Each of={MODEL3D_PROJECTIONS} key={(p) => p.id}>
                {(opt) => {
                  const active = () => previewModel3dProjection() === opt().id;
                  return (
                    <extension.ui.CompactButton
                      selected={active()}
                      testID={`preview-3d-proj-${opt().id}`}
                      accessibilityLabel={opt().label()}
                      onPress={() => setPreviewModel3dProjection(opt().id)}
                      kind="segment"
                      class="h-6 px-2.5 items-center justify-center"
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
        <extension.ui.SettingGroupRow
          icon="contrast"
          title={t("settings.preview.model3dBgTitle")}
          description={t("settings.preview.model3dBgDesc")}
          right={
            <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
              <Each of={MODEL3D_BACKGROUNDS} key={(b) => b.id}>
                {(opt) => {
                  const active = () => previewModel3dBackground() === opt().id;
                  return (
                    <extension.ui.CompactButton
                      selected={active()}
                      testID={`preview-3d-bg-${opt().id}`}
                      accessibilityLabel={opt().label()}
                      onPress={() => setPreviewModel3dBackground(opt().id)}
                      kind="segment"
                      class="h-6 px-2.5 items-center justify-center"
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
        <extension.ui.SettingGroupRow
          icon="sun"
          title={t("settings.preview.model3dColorTitle")}
          description={t("settings.preview.model3dColorDesc")}
          right={
            <View class="flex-row items-center gap-2">
              <extension.ui.Text variant="detail" class="font-medium text-muted-foreground">
                {model3dColorLabel(previewModel3dColor())}
              </extension.ui.Text>
              <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-1">
                <Each of={MODEL3D_COLORS} key={(c) => c.id}>
                  {(opt) => {
                    const active = () => previewModel3dColor() === opt().id;
                    return (
                      <extension.ui.CompactButton
                        selected={active()}
                        testID={`preview-3d-color-${opt().id}`}
                        accessibilityLabel={opt().label()}
                        tooltip={<extension.ui.TooltipBubble label={opt().label()} />}
                        onPress={() => setPreviewModel3dColor(opt().id)}
                        kind="swatch"
                        class="size-6 rounded-full items-center justify-center border-2"
                      >
                        <View
                          class="size-3.5 rounded-full border border-foreground/20"
                          style={{ backgroundColor: opt().swatch }}
                        />
                      </extension.ui.CompactButton>
                    );
                  }}
                </Each>
              </View>
            </View>
          }
        />
        <extension.ui.SettingGroupRow
          icon="zap"
          title={t("settings.preview.model3dDetailTitle")}
          description={t("settings.preview.model3dDetailDesc")}
          right={
            <View style={extension.api.theme.segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
              <Each of={MODEL3D_DETAILS} key={(d) => d.id}>
                {(opt) => {
                  const active = () => previewModel3dDetail() === opt().id;
                  return (
                    <extension.ui.CompactButton
                      selected={active()}
                      testID={`preview-3d-detail-${opt().id}`}
                      accessibilityLabel={opt().label()}
                      onPress={() => setPreviewModel3dDetail(opt().id)}
                      kind="segment"
                      class="h-6 px-2 items-center justify-center"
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
        <extension.ui.SettingGroupRow
          icon="layout-grid"
          title={t("settings.preview.model3dGridTitle")}
          description={t("settings.preview.model3dGridDesc")}
          right={
            <extension.ui.Switch
              checked={previewModel3dGrid()}
              onCheckedChange={(checked) => setPreviewModel3dGrid(checked)}
              accessibilityLabel={t("settings.preview.model3dGridTitle")}
            />
          }
        />
        <extension.ui.SettingGroupRow
          icon="globe"
          title={t("settings.preview.model3dWireframeTitle")}
          description={t("settings.preview.model3dWireframeDesc")}
          right={
            <extension.ui.Switch
              checked={previewModel3dWireframe()}
              onCheckedChange={(checked) => setPreviewModel3dWireframe(checked)}
              accessibilityLabel={t("settings.preview.model3dWireframeTitle")}
            />
          }
        />
        <extension.ui.SettingGroupRow
          icon="rotate-cw"
          title={t("settings.preview.model3dAutoRotateTitle")}
          description={t("settings.preview.model3dAutoRotateDesc")}
          last
          right={
            <extension.ui.Switch
              checked={previewModel3dAutoRotate()}
              onCheckedChange={(checked) => setPreviewModel3dAutoRotate(checked)}
              accessibilityLabel={t("settings.preview.model3dAutoRotateTitle")}
            />
          }
        />
      </View>
    );
  };
}
