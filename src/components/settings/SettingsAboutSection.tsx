// About section (application metadata, copyable environment diagnostics, native Rust modules list).
import { cleanup, Clipboard, Image, signal, View } from "nsh";
import { OsShell } from "os-shell";
import appIcon from "../../../assets/icon.png";
import nshManifest from "../../../nsh.json";
import { t } from "../../i18n";
import { Badge, Button, Text } from "../../ui";
import {
  ABOUT_KEYWORDS,
  formatIndexSummary,
  formatPlatformName,
  SettingCard,
  type ShowCardFn,
} from "./settingsShared";

const GITHUB_REPO_URL = "https://github.com/shixiaozhong/VeloFiles";

const NATIVE_MODULES: { name: string; desc: () => string }[] = [
  { name: "explorer-fs", desc: () => t("settings.about.modExplorerFs") },
  { name: "file-preview", desc: () => t("settings.about.modFilePreview") },
  { name: "os-shell", desc: () => t("settings.about.modOsShell") },
  { name: "quick-search", desc: () => t("settings.about.modQuickSearch") },
  { name: "disk-tree", desc: () => t("settings.about.modDiskTree") },
];

export function SettingsAboutSection(props: { showCard: ShowCardFn; cpuCount: number }) {
  const copiedAboutInfo = signal(false);
  let copiedInfoTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
  });

  const copyAboutInfo = () => {
    const lines = [
      `${nshManifest.name} v${nshManifest.version} (Build ${nshManifest.build})`,
      `App ID: ${nshManifest.id}`,
      `Platform: ${formatPlatformName()}`,
      `CPU: ${props.cpuCount} logical cores`,
      `Search Index: ${formatIndexSummary()}`,
      `Native Modules: ${NATIVE_MODULES.map((m) => m.name).join(", ")}`,
    ].join("\n");
    void Clipboard.writeText(lines);
    copiedAboutInfo.set(true);
    if (copiedInfoTimer !== null) clearTimeout(copiedInfoTimer);
    copiedInfoTimer = setTimeout(() => {
      copiedAboutInfo.set(false);
      copiedInfoTimer = null;
    }, 2000);
  };

  return (
    <If when={props.showCard("about", ABOUT_KEYWORDS)}>
      <View testID="settings-about-section" class="gap-4">
        <View
          testID="about-hero-card"
          class="gap-4 rounded-xl border border-border bg-background/50 p-5"
        >
          <View class="flex-row items-center gap-4">
            <View class="size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-card p-1.5">
              <Image
                src={appIcon}
                accessibilityElementsHidden
                class="size-full object-contain"
              />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <View class="flex-row flex-wrap items-center gap-2">
                <Text class="text-lg font-semibold text-foreground">
                  {nshManifest.name}
                </Text>
                <Badge label={`v${nshManifest.version}`} />
                <Badge label={`Build ${nshManifest.build}`} />
              </View>
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.tagline")}
              </Text>
            </View>
          </View>

          <View class="flex-row flex-wrap gap-2 border-t border-border pt-3">
            <Button
              label={
                copiedAboutInfo()
                  ? t("settings.about.copied")
                  : t("settings.about.copyInfo")
              }
              icon={copiedAboutInfo() ? "check" : "copy"}
              variant="outline"
              size="sm"
              testID="about-copy-info-btn"
              onPress={copyAboutInfo}
            />
            <Button
              label={t("settings.about.openGithub")}
              icon="external-link"
              variant="ghost"
              size="sm"
              testID="about-github-btn"
              onPress={() => OsShell.openExternal(GITHUB_REPO_URL)}
            />
          </View>
        </View>

        <SettingCard
          title={t("settings.about.envTitle")}
          description={t("settings.about.envDesc")}
        >
          <View class="gap-2 border-t border-border pt-3">
            <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.versionLabel")}
              </Text>
              <Text class="font-mono text-xs font-medium text-foreground">
                {`v${nshManifest.version} (Build ${nshManifest.build})`}
              </Text>
            </View>
            <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.appIdLabel")}
              </Text>
              <Text class="font-mono text-xs text-foreground">
                {nshManifest.id}
              </Text>
            </View>
            <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.platformLabel")}
              </Text>
              <Text class="text-xs text-foreground">
                {formatPlatformName()}
              </Text>
            </View>
            <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.cpuLabel")}
              </Text>
              <Text class="text-xs text-foreground">
                {t("settings.about.cpuValue", { count: props.cpuCount })}
              </Text>
            </View>
            <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.searchEngineLabel")}
              </Text>
              <Text class="flex-1 text-right text-xs text-foreground">
                {formatIndexSummary()}
              </Text>
            </View>
            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs text-muted-foreground">
                {t("settings.about.stackLabel")}
              </Text>
              <Text class="text-xs text-foreground">
                {t("settings.about.stackValue")}
              </Text>
            </View>
          </View>
        </SettingCard>

        <SettingCard
          title={t("settings.about.modulesTitle")}
          description={t("settings.about.modulesDesc")}
        >
          <View class="gap-2 border-t border-border pt-3">
            <Each of={NATIVE_MODULES} key={(m) => m.name}>
              {(mod) => (
                <View class="flex-row items-center justify-between gap-4 border-b border-border/50 pb-2">
                  <Badge label={mod().name} />
                  <Text class="flex-1 text-right text-xs text-muted-foreground">
                    {mod().desc()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </SettingCard>
      </View>
    </If>
  );
}
