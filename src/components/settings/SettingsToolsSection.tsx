import { CompactButton } from "../../ui/Button";
// Quick Launcher & Search and Disk Space Analyzer (DiskTree) settings sections.
import { View } from "nsh";
import { t } from "../../i18n";
import {
  closeAllDiskTreeTabs,
  diskTreeApparentSize,
  diskTreeDepth,
  diskTreeEnabled,
  diskTreeMetric,
  diskTreeShowHidden,
  diskTreeSort,
  diskTreeWorkerPreset,
  floatingLauncher,
  getAvailableDiskTreeWorkerPresets,
  globalHotkeyCombo,
  globalHotkeyEnabled,
  globalHotkeyError,
  indexStatus,
  installIndexService,
  quickSearchEnabled,
  rebuildSearchIndex,
  resolveDiskTreeWorkers,
  resolveEffectiveDiskTreeWorkerPreset,
  serviceUpdating,
  setDiskTreeApparentSize,
  setDiskTreeDepth,
  setDiskTreeEnabled,
  setDiskTreeMetric,
  setDiskTreeShowHidden,
  setDiskTreeSort,
  setDiskTreeWorkerPreset,
  setFloatingLauncher,
  setGlobalHotkeyCombo,
  setGlobalHotkeyEnabled,
  setQuickSearchEnabled,
  uninstallIndexService,
  type DiskTreeMetric,
  type DiskTreeSort,
  type DiskTreeWorkerPreset,
  type GlobalHotkeyCombo,
} from "../../store";
import { Switch, Badge, Icon, Separator, Text } from "../../ui";
import {
  DISK_TREE_KEYWORDS,
  formatIndexSummary,
  OptionChip,
  SettingCard,
  SETTINGS_KEYWORDS,
  type ShowCardFn,
} from "./settingsShared";

const HOTKEY_OPTIONS: { id: GlobalHotkeyCombo; label: string }[] = [
  { id: "alt+space", label: "Alt+Space" },
  { id: "ctrl+shift+space", label: "Ctrl+Shift+Space" },
  { id: "ctrl+alt+space", label: "Ctrl+Alt+Space" },
  { id: "alt+q", label: "Alt+Q" },
];

const DISK_TREE_METRIC_OPTIONS: { id: DiskTreeMetric; label: () => string }[] = [
  { id: "size", label: () => t("diskTree.metricSize") },
  { id: "files", label: () => t("diskTree.metricFiles") },
];

const DISK_TREE_SORT_OPTIONS: { id: DiskTreeSort; label: () => string }[] = [
  { id: "metric", label: () => t("diskTree.sortLargest") },
  { id: "oldest", label: () => t("diskTree.sortOldestShort") },
  { id: "newest", label: () => t("diskTree.sortNewestShort") },
];

const DISK_TREE_WORKER_PRESETS: { id: DiskTreeWorkerPreset; label: () => string }[] = [
  { id: "miser", label: () => t("diskTree.workerMiser") },
  { id: "balanced", label: () => t("diskTree.workerBalanced") },
  { id: "aggressive", label: () => t("diskTree.workerAggressive") },
  { id: "max", label: () => t("diskTree.workerMax") },
];

export function SettingsToolsSection(props: { showCard: ShowCardFn; cpuCount: number }) {
  return (
    <>
      {/* === Search & Launcher Cards === */}
      <If when={props.showCard("launcher", SETTINGS_KEYWORDS.launcher)}>
        <View class="gap-4">
          <SettingCard
            title={t("settings.launcher.title")}
            description={t("settings.launcher.desc")}
            right={
              <Switch
                checked={quickSearchEnabled()}
                onCheckedChange={(checked) => setQuickSearchEnabled(checked)}
                accessibilityLabel={t("settings.launcher.enableA11y")}
              />
            }
          >
            <If when={quickSearchEnabled()}>
              <View class="gap-3 border-t border-border pt-3">
                <View class="flex-row items-center justify-between gap-2">
                  <Text variant="detail" class="flex-1 text-muted-foreground">{formatIndexSummary()}</Text>
                  <If when={indexStatus().serviceConnected}>
                    <Badge label={t("settings.launcher.serviceActive")} />
                  </If>
                </View>

                <View class="flex-row flex-wrap gap-2">
                  <CompactButton
                    accessibilityLabel={t("launcher.rebuildIndexA11y")}
                    disabled={serviceUpdating() || indexStatus().state === "indexing"}
                    onPress={rebuildSearchIndex}
                    class="h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
                  >
                    <Icon name="refresh-cw" size={13} tone="muted" class="shrink-0" />
                    <Text class="truncate text-foreground">{t("launcher.rebuildIndex")}</Text>
                  </CompactButton>
                  <If when={!indexStatus().serviceInstalled}>
                    <CompactButton
                      accessibilityLabel={t("launcher.installServiceA11y")}
                      disabled={serviceUpdating()}
                      onPress={installIndexService}
                      kind="action"
                      class="h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
                    >
                      <Icon name="shield" size={13} tone="primary" class="shrink-0" />
                      <Text variant="control" class="truncate font-medium text-primary">
                        {t("launcher.installService")}
                      </Text>
                    </CompactButton>
                  </If>
                  <If when={indexStatus().serviceInstalled && indexStatus().serviceUpdateAvailable}>
                    <CompactButton
                      testID="settings-update-service-btn"
                      disabled={serviceUpdating()}
                      accessibilityLabel={t("launcher.updateServiceA11y")}
                      onPress={installIndexService}
                      kind="action"
                      class="h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
                    >
                      <Icon name="download" size={13} tone="primary" class="shrink-0" />
                      <Text variant="control" class="truncate font-medium text-primary">
                        {serviceUpdating() ? t("launcher.updatingServiceBtn") : t("launcher.updateService")}
                      </Text>
                    </CompactButton>
                  </If>
                  <If when={indexStatus().serviceInstalled}>
                    <CompactButton
                      accessibilityLabel={t("settings.launcher.uninstallServiceA11y")}
                      disabled={serviceUpdating()}
                      onPress={uninstallIndexService}
                      class="h-8 min-w-[140px] flex-1 flex-row items-center justify-center gap-1.5 border px-3"
                    >
                      <Icon name="trash-2" size={13} tone="destructive" class="shrink-0" />
                      <Text class="truncate text-foreground">
                        {t("settings.launcher.uninstallService")}
                      </Text>
                    </CompactButton>
                  </If>
                </View>
                <If when={indexStatus().serviceInstalled && indexStatus().serviceUpdateAvailable}>
                  <Text variant="detail" class="text-muted-foreground">
                    {t("launcher.updateServiceHint")}
                  </Text>
                </If>
              </View>
            </If>
          </SettingCard>

          <If when={quickSearchEnabled()}>
            <SettingCard
              title={t("settings.launcher.floatingTitle")}
              description={t("settings.launcher.floatingDesc")}
              right={
                <Switch
                  checked={floatingLauncher()}
                  onCheckedChange={(checked) => setFloatingLauncher(checked)}
                  accessibilityLabel={t("settings.launcher.floatingA11y")}
                />
              }
            />

            <SettingCard
              title={t("settings.launcher.hotkeyTitle")}
              description={
                floatingLauncher()
                  ? t("settings.launcher.hotkeyDescFloating")
                  : t("settings.launcher.hotkeyDescMain")
              }
              right={
                <Switch
                  checked={globalHotkeyEnabled()}
                  onCheckedChange={(checked) => setGlobalHotkeyEnabled(checked)}
                  accessibilityLabel={t("settings.launcher.hotkeyA11y")}
                />
              }
            >
              <If when={globalHotkeyEnabled()}>
                <View class="gap-2 border-t border-border pt-3">
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={HOTKEY_OPTIONS} key={(h) => h.id}>
                      {(opt) => (
                        <OptionChip
                          label={opt().label}
                          a11y={t("settings.launcher.hotkeyOptionA11y", { label: opt().label })}
                          selected={globalHotkeyCombo() === opt().id}
                          onPress={() => setGlobalHotkeyCombo(opt().id)}
                        />
                      )}
                    </Each>
                  </View>
                  <If when={globalHotkeyError()}>
                    {(err) => <Text variant="detail" class="text-destructive">{err()}</Text>}
                  </If>
                </View>
              </If>
            </SettingCard>
          </If>
        </View>
      </If>

      {/* === Disk Space Analyzer (DiskTree) Cards === */}
      <If when={props.showCard("disktree", DISK_TREE_KEYWORDS)}>
        <View class="gap-4">
          <SettingCard
            title={t("settings.diskTree.title")}
            description={t("settings.diskTree.desc")}
            right={
              <Switch
                checked={diskTreeEnabled()}
                onCheckedChange={(checked) => {
                  setDiskTreeEnabled(checked);
                  if (!checked) closeAllDiskTreeTabs();
                }}
                accessibilityLabel={t("settings.diskTree.enableA11y")}
              />
            }
          />

          <If when={diskTreeEnabled()}>
            <SettingCard
              title={t("settings.diskTree.metricTitle")}
              description={t("settings.diskTree.metricDesc")}
            >
              <View class="gap-3">
                <View class="gap-1.5">
                  <Text variant="detail" class="font-medium text-muted-foreground">
                    {t("settings.diskTree.metricLabel")}
                  </Text>
                  <View class="flex-row gap-2">
                    <Each of={DISK_TREE_METRIC_OPTIONS} key={(opt) => opt.id}>
                      {(opt) => (
                        <OptionChip
                          label={opt().label()}
                          a11y={t("settings.diskTree.metricA11y", { label: opt().label() })}
                          selected={diskTreeMetric() === opt().id}
                          onPress={() => setDiskTreeMetric(opt().id)}
                        />
                      )}
                    </Each>
                  </View>
                </View>

                <Separator class="my-0" />

                <View class="gap-1.5">
                  <Text variant="detail" class="font-medium text-muted-foreground">
                    {t("settings.diskTree.sortLabel")}
                  </Text>
                  <View class="flex-row gap-2">
                    <Each of={DISK_TREE_SORT_OPTIONS} key={(opt) => opt.id}>
                      {(opt) => {
                        const label = () =>
                          opt().id === "metric"
                            ? diskTreeMetric() === "files"
                              ? t("diskTree.sortMostFiles")
                              : t("diskTree.sortLargest")
                            : opt().label();
                        return (
                          <OptionChip
                            label={label()}
                            a11y={t("settings.diskTree.sortA11y", { label: label() })}
                            selected={diskTreeSort() === opt().id}
                            onPress={() => setDiskTreeSort(opt().id)}
                          />
                        );
                      }}
                    </Each>
                  </View>
                </View>
              </View>
            </SettingCard>

            <SettingCard
              title={t("settings.diskTree.scopeTitle")}
              description={t("settings.diskTree.scopeDesc")}
            >
              <View class="gap-3">
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text class="font-medium text-foreground">
                      {t("settings.diskTree.includeHiddenTitle")}
                    </Text>
                    <Text variant="detail" class="text-muted-foreground">
                      {t("settings.diskTree.includeHiddenDesc")}
                    </Text>
                  </View>
                  <Switch
                    checked={diskTreeShowHidden()}
                    onCheckedChange={(checked) => setDiskTreeShowHidden(checked)}
                    accessibilityLabel={t("settings.diskTree.includeHiddenA11y")}
                  />
                </View>

                <Separator class="my-0" />

                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text class="font-medium text-foreground">
                      {t("settings.diskTree.apparentTitle")}
                    </Text>
                    <Text variant="detail" class="text-muted-foreground">
                      {t("settings.diskTree.apparentDesc")}
                    </Text>
                  </View>
                  <Switch
                    checked={diskTreeApparentSize()}
                    onCheckedChange={(checked) => setDiskTreeApparentSize(checked)}
                    accessibilityLabel={t("settings.diskTree.apparentA11y")}
                  />
                </View>
              </View>
            </SettingCard>

            <SettingCard
              title={t("settings.diskTree.depthTitle")}
              description={t("settings.diskTree.depthDesc")}
            >
              <View class="flex-row gap-2">
                <Each of={[1, 2, 3]} key={(d) => String(d)}>
                  {(d) => (
                    <OptionChip
                      label={t("diskTree.depthValue", { depth: d() })}
                      a11y={t("settings.diskTree.depthA11y", { depth: d() })}
                      selected={diskTreeDepth() === d()}
                      onPress={() => setDiskTreeDepth(d())}
                    />
                  )}
                </Each>
              </View>
            </SettingCard>

            <SettingCard
              title={t("settings.diskTree.workersTitle")}
              description={t("settings.diskTree.workersDesc")}
              right={<Badge label={t("diskTree.cpusBadge", { count: props.cpuCount })} />}
            >
              <View class="gap-1.5">
                <Each
                  of={DISK_TREE_WORKER_PRESETS.filter((p) =>
                    getAvailableDiskTreeWorkerPresets(props.cpuCount).includes(p.id),
                  )}
                  key={(p) => p.id}
                >
                  {(preset) => {
                    const workers = () => resolveDiskTreeWorkers(preset().id, props.cpuCount);
                    const fillWidth = (): `${number}%` =>
                      `${Math.max(8, Math.round((workers() / Math.max(1, props.cpuCount)) * 100))}%`;
                    const selected = () =>
                      resolveEffectiveDiskTreeWorkerPreset(
                        diskTreeWorkerPreset(),
                        props.cpuCount,
                      ) === preset().id;
                    return (
                      <CompactButton
                        selected={selected()}
                        accessibilityLabel={t("settings.diskTree.workersA11y", { label: preset().label() })}
                        onPress={() => setDiskTreeWorkerPreset(preset().id)}
                        class="h-9 flex-row items-center gap-3 border px-3"
                      >
                        <Icon
                          name="check"
                          size={13}
                          tone={selected() ? "primary" : "muted"}
                          class={selected() ? "opacity-100" : "opacity-0"}
                        />
                        <Text
                          variant="control" class={`w-36 truncate ${
                            selected()
                              ? "font-semibold text-foreground"
                              : "font-medium text-foreground"
                          }`}
                        >
                          {preset().label()}
                        </Text>
                        <View class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                          <View
                            style={{ width: fillWidth() }}
                            class="h-full rounded-full bg-primary"
                          />
                        </View>
                        <Text variant="detail" class="w-20 text-right text-muted-foreground tabular-nums">
                          {workers() === 1
                            ? t("diskTree.workerCountOne")
                            : t("diskTree.workerCountMany", { count: workers() })}
                        </Text>
                      </CompactButton>
                    );
                  }}
                </Each>
              </View>
            </SettingCard>
          </If>
        </View>
      </If>
    </>
  );
}
