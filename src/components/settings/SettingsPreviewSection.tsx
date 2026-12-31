import { CompactButton } from "../../ui/Button";
import { panelStyle, segmentTrack } from "../../ui/chrome";
// File Preview settings section (Quick Look Space shortcut, media playback defaults, code/Markdown).
import { View } from "nsh";
import { t } from "../../i18n";
import {
  PREVIEW_TEXT_LIMIT_PRESETS,
  PREVIEW_TABLE_ROW_PRESETS,
  previewCodeWrap,
  previewDetailsPaneText,
  previewMarkdownMode,
  previewMediaAutoPlay,
  previewMediaLoop,
  previewMediaMuted,
  previewSpaceQuickLook,
  previewTextMaxKb,
  previewTableRows,
  setPreviewCodeWrap,
  setPreviewDetailsPaneText,
  setPreviewMarkdownMode,
  setPreviewMediaAutoPlay,
  setPreviewMediaLoop,
  setPreviewMediaMuted,
  setPreviewSpaceQuickLook,
  setPreviewTextMaxKb,
  setPreviewTableRows,
  type PreviewMarkdownMode,
  type PreviewTextLimitKb,
} from "../../store";
import { Switch, Text } from "../../ui";
import {
  PREVIEW_KEYWORDS,
  SettingGroupRow,
  type ShowCardFn,
} from "./settingsShared";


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
          <Text variant="section" class="text-foreground">
            {t("settings.preview.generalGroup")}
          </Text>
          <View
            testID="preview-general-group"
            style={panelStyle("card")}
            class="overflow-hidden border"
          >
            <SettingGroupRow
              icon="keyboard"
              title={t("settings.preview.spaceTitle")}
              description={t("settings.preview.spaceDesc")}
              right={
                <Switch
                  checked={previewSpaceQuickLook()}
                  onCheckedChange={(checked) => setPreviewSpaceQuickLook(checked)}
                  accessibilityLabel={t("settings.preview.spaceTitle")}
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
                  onCheckedChange={(checked) => setPreviewDetailsPaneText(checked)}
                  accessibilityLabel={t("settings.preview.detailsTextTitle")}
                />
              }
            />
          </View>
        </View>

        {/* Group 2: Video & Audio */}
        <View class="gap-2.5">
          <Text variant="section" class="text-foreground">
            {t("settings.preview.mediaGroup")}
          </Text>
          <View
            testID="preview-media-group"
            style={panelStyle("card")}
            class="overflow-hidden border"
          >
            <SettingGroupRow
              icon="play"
              title={t("settings.preview.autoPlayTitle")}
              description={t("settings.preview.autoPlayDesc")}
              right={
                <Switch
                  checked={previewMediaAutoPlay()}
                  onCheckedChange={(checked) => setPreviewMediaAutoPlay(checked)}
                  accessibilityLabel={t("settings.preview.autoPlayTitle")}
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
                  onCheckedChange={(checked) => setPreviewMediaMuted(checked)}
                  accessibilityLabel={t("settings.preview.mutedTitle")}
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
                  onCheckedChange={(checked) => setPreviewMediaLoop(checked)}
                  accessibilityLabel={t("settings.preview.loopTitle")}
                />
              }
            />
          </View>
        </View>

        {/* Group 3: Code, Text & Markdown */}
        <View class="gap-2.5">
          <Text variant="section" class="text-foreground">
            {t("settings.preview.codeGroup")}
          </Text>
          <View
            testID="preview-code-group"
            style={panelStyle("card")}
            class="overflow-hidden border"
          >
            <SettingGroupRow
              icon="file-code"
              title={t("settings.preview.codeWrapTitle")}
              description={t("settings.preview.codeWrapDesc")}
              right={
                <Switch
                  checked={previewCodeWrap()}
                  onCheckedChange={(checked) => setPreviewCodeWrap(checked)}
                  accessibilityLabel={t("settings.preview.codeWrapTitle")}
                />
              }
            />
            <SettingGroupRow
              icon="eye"
              title={t("settings.preview.markdownModeTitle")}
              description={t("settings.preview.markdownModeDesc")}
              right={
                <View style={segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
                  <Each of={MARKDOWN_MODES} key={(m) => m.id}>
                    {(opt) => {
                      const active = () => previewMarkdownMode() === opt().id;
                      return (
                        <CompactButton
                          selected={active()}
                          accessibilityLabel={opt().label()}
                          onPress={() => setPreviewMarkdownMode(opt().id)}
                          kind="segment"
                          class="h-6 px-2.5 items-center justify-center"
                        >
                          <Text variant="control" class={`${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                            {opt().label()}
                          </Text>
                        </CompactButton>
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
              right={
                <PreviewLimit
                  presets={PREVIEW_TEXT_LIMIT_PRESETS}
                  current={previewTextMaxKb()}
                  label={formatLimitLabel}
                  onSelect={setPreviewTextMaxKb}
                />
              }
            />
            <SettingGroupRow
              icon="file-spreadsheet"
              title={t("settings.preview.tableRowsTitle")}
              description={t("settings.preview.tableRowsDesc")}
              last
              right={
                <PreviewLimit
                  presets={PREVIEW_TABLE_ROW_PRESETS}
                  current={previewTableRows()}
                  label={(rows) => t("settings.preview.tableRowsLabel", { rows })}
                  onSelect={setPreviewTableRows}
                />
              }
            />
          </View>
        </View>

      </View>
    </If>
  );
}

function PreviewLimit<T extends number>(props: {
  presets: readonly T[];
  current: T;
  label: (value: T) => string;
  onSelect: (value: T) => void;
}) {
  return (
    <View style={segmentTrack()} class="flex-row items-center gap-1 border border-border p-0.5">
      <Each of={[...props.presets]} key={(value) => String(value)}>
        {(value) => {
          const active = () => props.current === value();
          const label = () => props.label(value());
          return (
            <CompactButton
              selected={active()}
              accessibilityLabel={label()}
              onPress={() => props.onSelect(value())}
              kind="segment"
              class="h-6 px-2 items-center justify-center"
            >
              <Text variant="control" class={`tabular-nums ${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                {label()}
              </Text>
            </CompactButton>
          );
        }}
      </Each>
    </View>
  );
}
