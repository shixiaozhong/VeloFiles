// File Preview settings section (Quick Look Space shortcut, media playback defaults, code/Markdown, Details pane).
import { View } from "nsh";
import { Button as BaseButton, Switch } from "nsh/base";
import { t } from "../../i18n";
import {
  PREVIEW_TEXT_LIMIT_PRESETS,
  previewCodeWrap,
  previewDetailsPane3d,
  previewDetailsPaneText,
  previewMarkdownMode,
  previewMediaAutoPlay,
  previewMediaLoop,
  previewMediaMuted,
  previewSpaceQuickLook,
  previewTextMaxKb,
  setPreviewCodeWrap,
  setPreviewDetailsPane3d,
  setPreviewDetailsPaneText,
  setPreviewMarkdownMode,
  setPreviewMediaAutoPlay,
  setPreviewMediaLoop,
  setPreviewMediaMuted,
  setPreviewSpaceQuickLook,
  setPreviewTextMaxKb,
  type PreviewMarkdownMode,
  type PreviewTextLimitKb,
} from "../../store";
import { MOTION_CLASSES, Text } from "../../ui";
import { PREVIEW_KEYWORDS, SettingGroupRow, type ShowCardFn } from "./settingsShared";

const MARKDOWN_MODES: { id: PreviewMarkdownMode; label: () => string }[] = [
  { id: "rendered", label: () => t("settings.preview.mdRendered") },
  { id: "source", label: () => t("settings.preview.mdSource") },
];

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
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
            <SettingGroupRow
              icon="file-text"
              title={t("settings.preview.detailsTextTitle")}
              description={t("settings.preview.detailsTextDesc")}
              right={
                <Switch
                  checked={previewDetailsPaneText()}
                  onChange={({ checked }) => setPreviewDetailsPaneText(checked)}
                  accessibilityLabel={t("settings.preview.detailsTextTitle")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
            <SettingGroupRow
              icon="panel-right"
              title={t("settings.preview.details3dTitle")}
              description={t("settings.preview.details3dDesc")}
              last
              right={
                <Switch
                  checked={previewDetailsPane3d()}
                  onChange={({ checked }) => setPreviewDetailsPane3d(checked)}
                  accessibilityLabel={t("settings.preview.details3dTitle")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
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
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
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
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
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
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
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
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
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
      </View>
    </If>
  );
}
