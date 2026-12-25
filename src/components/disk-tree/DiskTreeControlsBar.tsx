import { CompactButton } from "../../ui/Button";
import { disabledFade, focusRing, rowFeedback, rowShape, segmentTrack } from "../../ui/chrome";
// Top breadcrumb header and secondary metric/sort/depth/worker control bar for DiskTreeView.
import { Scroll, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { DiskNodeView } from "disk-tree";
import { formatBytes } from "../../format";
import { t } from "../../i18n";
import {
  closeDiskTree,
  diskTreeApparentSize,
  diskTreeDepth,
  diskTreeMetric,
  diskTreeShowHidden,
  diskTreeSort,
  diskTreeWorkerPreset,
  getAvailableDiskTreeWorkerPresets,
  openNewTab,
  resolveDiskTreeWorkers,
  resolveEffectiveDiskTreeWorkerPreset,
  setDiskTreeApparentSize,
  setDiskTreeDepth,
  setDiskTreeMetric,
  setDiskTreeShowHidden,
  setDiskTreeSort,
  setDiskTreeWorkerPreset,
  type DiskTreeViewMode,
} from "../../store";
import {
  Button,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Separator,
  Text,
} from "../../ui";
import {
  METRIC_OPTIONS,
  SORT_OPTIONS,
  sortMenuLabel,
  sortShortLabel,
  WORKER_PRESETS,
  workerPresetLabel,
} from "./diskTreeHelpers";

export function DiskTreeControlsBar(props: {
  rootPath: string;
  focusedPath: string;
  nodeView: DiskNodeView | null;
  canStepUp: boolean;
  cpuCount: number;
  viewMode: DiskTreeViewMode;
  busy?: boolean;
  onSelectViewMode: (mode: DiskTreeViewMode) => void;
  onGoParent: () => void;
  onDrill: (path: string) => void;
  onRescan: () => void;
}) {
  return (
    <>
      {/* Top Header & Breadcrumbs */}
      <View class="h-11 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
          <IconButton
            icon="arrow-up"
            size="xs"
            accessibilityLabel={t("diskTree.upToParent")}
            tooltip={t("diskTree.parentFolder")}
            shortcut="Backspace"
            disabled={!props.canStepUp || Boolean(props.busy)}
            onPress={props.onGoParent}
          />
          <Icon name="chart-pie" size={15} tone="primary" />
          <If
            when={(props.nodeView?.breadcrumbs.length ?? 0) > 0}
            else={
              <Text class="truncate font-medium text-foreground">
                {props.rootPath}
              </Text>
            }
          >
            <Scroll
              horizontal
              scrollbar={false}
              fadingEdgeLength={20}
              class="flex-1 min-w-0"
              contentClass="flex-row items-center gap-0.5"
            >
              <Each of={props.nodeView?.breadcrumbs ?? []} key={(c) => c.path}>
                {(crumb, idx) => (
                  <View class="flex-row items-center gap-0.5 shrink-0">
                    <If when={idx() > 0}>
                      <Icon name="chevron-right" size={12} tone="muted" />
                    </If>
                    <BaseButton
                      disabled={Boolean(props.busy)}
                      accessibilityLabel={t("addressBar.navigateTo", { label: crumb().name })}
                      onPress={() => props.onDrill(crumb().path)}
                      style={rowShape()}
                      focusVisibleStyle={focusRing()}
                      class={`h-6 flex-row items-center gap-1 px-1.5 ${rowFeedback()} ${disabledFade()}`}
                    >
                      <Text
                        variant="control" class={`${
                          crumb().path.toLowerCase() === props.focusedPath.toLowerCase()
                            ? "font-semibold text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {crumb().name}
                      </Text>
                      <Text variant="caption" class="text-muted-foreground tabular-nums">
                        ({formatBytes(crumb().totalBytes)})
                      </Text>
                    </BaseButton>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>

        <View class="shrink-0 flex-row items-center gap-1.5">
          <If when={props.nodeView}>
            {(nv) => (
              <Text variant="detail" class="text-muted-foreground tabular-nums">
                {t("diskTree.summary", {
                  size: formatBytes(nv().totalBytes),
                  files: nv().fileCount.toLocaleString(),
                  dirs: nv().dirCount.toLocaleString(),
                })}
              </Text>
            )}
          </If>
          <Button
            label={t("diskTree.rescan")}
            icon="refresh-cw"
            variant="outline"
            size="xs"
            disabled={Boolean(props.busy)}
            tooltip={t("diskTree.rescanTooltip")}
            shortcut="F5"
            onPress={props.onRescan}
          />
          <Button
            label={t("diskTree.openFolder")}
            icon="folder-open"
            variant="outline"
            size="xs"
            onPress={() => openNewTab(props.focusedPath)}
          />
          <IconButton
            icon="x"
            size="xs"
            accessibilityLabel={t("diskTree.closeTab")}
            tooltip={t("diskTree.closeTooltip")}
            onPress={closeDiskTree}
          />
        </View>
      </View>

      {/* Secondary DiskTree Controls (View Mode + Analyzer Metric/Sort/Hidden/Apparent/Depth/Workers) */}
      <View class="h-9 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-background/60 px-3">
        <View class="flex-row items-center gap-2">
          {/* Top-level DiskTree Workspace Mode Switcher */}
          <View style={segmentTrack()} class="flex-row items-center gap-0.5 p-0.5">
            <CompactButton
              testID="disk-tree-mode-analyzer"
              selected={props.viewMode === "analyzer"}
              disabled={Boolean(props.busy)}
              accessibilityLabel={t("diskTree.viewAnalyzerA11y")}
              onPress={() => props.onSelectViewMode("analyzer")}
              kind="segment"
              class="h-6 flex-row items-center gap-1 px-2"
            >
              <Icon
                name="chart-pie"
                size={12}
                tone={props.viewMode === "analyzer" ? "primary" : "muted"}
              />
              <Text
                variant="control" class={`${
                  props.viewMode === "analyzer"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("diskTree.viewAnalyzer")}
              </Text>
            </CompactButton>
            <CompactButton
              testID="disk-tree-mode-duplicates"
              selected={props.viewMode === "duplicates"}
              disabled={Boolean(props.busy)}
              accessibilityLabel={t("diskTree.viewDuplicatesA11y")}
              onPress={() => props.onSelectViewMode("duplicates")}
              kind="segment"
              class="h-6 flex-row items-center gap-1 px-2"
            >
              <Icon
                name="copy"
                size={12}
                tone={props.viewMode === "duplicates" ? "primary" : "muted"}
              />
              <Text
                variant="control" class={`${
                  props.viewMode === "duplicates"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("diskTree.viewDuplicates")}
              </Text>
            </CompactButton>
            <CompactButton
              testID="disk-tree-mode-health"
              selected={props.viewMode === "health"}
              disabled={Boolean(props.busy)}
              accessibilityLabel={t("diskTree.viewHealthA11y")}
              onPress={() => props.onSelectViewMode("health")}
              kind="segment"
              class="h-6 flex-row items-center gap-1 px-2"
            >
              <Icon
                name="shield"
                size={12}
                tone={props.viewMode === "health" ? "primary" : "muted"}
              />
              <Text
                variant="control" class={`${
                  props.viewMode === "health"
                    ? "font-semibold text-foreground"
                    : "font-medium text-muted-foreground"
                }`}
              >
                {t("diskTree.viewHealth")}
              </Text>
            </CompactButton>
          </View>

          <If when={props.viewMode === "analyzer"}>
            <>
              <Separator vertical class="mx-0.5" />
              <View style={segmentTrack()} class="flex-row items-center gap-0.5 p-0.5">
                <Each of={METRIC_OPTIONS} key={(m) => m.id}>
                  {(opt) => (
                    <CompactButton
                      selected={diskTreeMetric() === opt().id}
                      disabled={Boolean(props.busy)}
                      accessibilityLabel={t("diskTree.modeA11y", { label: opt().label() })}
                      onPress={() => setDiskTreeMetric(opt().id)}
                      kind="segment"
                      class="h-6 items-center justify-center px-2.5"
                    >
                      <Text
                        variant="control" class={`${
                          diskTreeMetric() === opt().id
                            ? "font-semibold text-foreground"
                            : "font-medium text-muted-foreground"
                        }`}
                      >
                        {opt().label()}
                      </Text>
                    </CompactButton>
                  )}
                </Each>
              </View>

              <Menu
                align="start"
                trigger={
                  <CompactButton
                    disabled={Boolean(props.busy)}
                    accessibilityLabel={t("diskTree.sortOrderA11y")}
                    class="h-6 flex-row items-center gap-1 border px-2"
                  >
                    <Icon name="arrow-up-down" size={12} tone="muted" />
                    <Text class="text-foreground">
                      {t("diskTree.sortPrefix", { label: sortShortLabel(diskTreeSort(), diskTreeMetric()) })}
                    </Text>
                    <Icon name="chevron-down" size={11} tone="muted" />
                  </CompactButton>
                }
              >
                <Each of={SORT_OPTIONS} key={(opt) => opt.id}>
                  {(opt) => (
                    <MenuItem
                      label={sortMenuLabel(opt().id, diskTreeMetric())}
                      checked={diskTreeSort() === opt().id}
                      onSelect={() => {
                        if (!props.busy) setDiskTreeSort(opt().id);
                      }}
                    />
                  )}
                </Each>
              </Menu>

              <CompactButton
                selected={diskTreeShowHidden()}
                disabled={Boolean(props.busy)}
                accessibilityLabel={t("diskTree.toggleHiddenA11y")}
                onPress={() => setDiskTreeShowHidden(!diskTreeShowHidden())}
                class="h-6 flex-row items-center gap-1.5 border px-2"
              >
                <Icon
                  name={diskTreeShowHidden() ? "check" : "eye-off"}
                  size={12}
                  tone={diskTreeShowHidden() ? "primary" : "muted"}
                />
                <Text class="text-foreground">{t("diskTree.hiddenFiles")}</Text>
              </CompactButton>

              <CompactButton
                selected={diskTreeApparentSize()}
                disabled={Boolean(props.busy)}
                accessibilityLabel={t("diskTree.toggleApparentA11y")}
                onPress={() => setDiskTreeApparentSize(!diskTreeApparentSize())}
                class="h-6 flex-row items-center gap-1.5 border px-2"
              >
                <Icon
                  name={diskTreeApparentSize() ? "check" : "file"}
                  size={12}
                  tone={diskTreeApparentSize() ? "primary" : "muted"}
                />
                <Text class="text-foreground">{t("diskTree.apparentSize")}</Text>
              </CompactButton>
            </>
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={props.viewMode === "analyzer"}>
            <View class="h-6 flex-row items-center gap-1 rounded-(--radius) border border-border bg-card px-2">
              <Text variant="detail" class="text-foreground tabular-nums">
                {t("diskTree.depthValue", { depth: diskTreeDepth() })}
              </Text>
              <IconButton
                icon="chevron-down"
                size="xs"
                accessibilityLabel={t("diskTree.decreaseDepthA11y")}
                tooltip={t("diskTree.decreaseDepth")}
                disabled={diskTreeDepth() <= 1 || Boolean(props.busy)}
                onPress={() => setDiskTreeDepth(diskTreeDepth() - 1)}
              />
              <IconButton
                icon="chevron-up"
                size="xs"
                accessibilityLabel={t("diskTree.increaseDepthA11y")}
                tooltip={t("diskTree.increaseDepth")}
                disabled={diskTreeDepth() >= 3 || Boolean(props.busy)}
                onPress={() => setDiskTreeDepth(diskTreeDepth() + 1)}
              />
            </View>
          </If>

          <Menu
            align="end"
            trigger={
              <CompactButton
                disabled={Boolean(props.busy)}
                accessibilityLabel={t("diskTree.workersA11y")}
                class="h-6 flex-row items-center gap-1.5 border px-2"
              >
                <Icon name="zap" size={12} tone="muted" />
                <Text variant="detail" class="text-foreground tabular-nums">
                  {t("diskTree.workerShort", {
                    preset: workerPresetLabel(
                      resolveEffectiveDiskTreeWorkerPreset(diskTreeWorkerPreset(), props.cpuCount),
                    ),
                    count: resolveDiskTreeWorkers(diskTreeWorkerPreset(), props.cpuCount),
                  })}
                </Text>
                <Icon name="chevron-down" size={11} tone="muted" />
              </CompactButton>
            }
          >
            <View class="flex-row items-center justify-between gap-4 px-2.5 py-1">
              <Text variant="caption" class="font-medium text-muted-foreground">
                {t("diskTree.scanWorkers")}
              </Text>
              <Text variant="caption" class="text-muted-foreground tabular-nums">
                {t("diskTree.cpusBadge", { count: props.cpuCount })}
              </Text>
            </View>
            <MenuSeparator />
            <Each
              of={WORKER_PRESETS.filter((p) =>
                getAvailableDiskTreeWorkerPresets(props.cpuCount).includes(p.id),
              )}
              key={(p) => p.id}
            >
              {(preset) => {
                const count = () => resolveDiskTreeWorkers(preset().id, props.cpuCount);
                const effective = () =>
                  resolveEffectiveDiskTreeWorkerPreset(diskTreeWorkerPreset(), props.cpuCount);
                return (
                  <MenuItem
                    label={preset().label()}
                    shortcut={
                      count() === 1
                        ? t("diskTree.workerCountOne")
                        : t("diskTree.workerCountMany", { count: count() })
                    }
                    checked={effective() === preset().id}
                    onSelect={() => {
                      if (!props.busy) setDiskTreeWorkerPreset(preset().id);
                    }}
                  />
                );
              }}
            </Each>
          </Menu>
        </View>
      </View>
    </>
  );
}
