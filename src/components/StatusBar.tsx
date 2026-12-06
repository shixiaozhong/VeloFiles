import { View } from "nsh";
import { formatBytes } from "../format";
import { t } from "../i18n";
import {
  activePane,
  clipboard,
  detailsOpen,
  dismissNotice,
  dualPaneEnabled,
  folderSizeFor,
  notice,
  paneIsGlobalSearch,
  rawEntries,
  selectedEntries,
  setViewMode,
  toggleDetailsPane,
  toggleDualPane,
  viewMode,
  visibleEntries,
} from "../store";
import { IconButton, Separator, Text } from "../ui";

export function StatusBar() {
  const totalCount = () => rawEntries().length;
  const shownCount = () => visibleEntries().length;
  const selCount = () => selectedEntries().length;
  const selBytes = () =>
    selectedEntries().reduce(
      (acc, e) => acc + (e.isDir ? (folderSizeFor(e.path, e.modifiedMs)?.bytes ?? 0) : e.size),
      0,
    );

  return (
    <View class="h-7 flex-row items-center justify-between border-t border-border bg-background px-3">
      {/* Left: counts & selection size */}
      <View class="flex-1 min-w-0 flex-row items-center gap-2 pe-2">
        <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
          {paneIsGlobalSearch(activePane()) || shownCount() === totalCount()
            ? shownCount() === 1
              ? t("statusBar.countSingle")
              : t("statusBar.countMany", { count: shownCount() })
            : t("statusBar.filteredCount", { shown: shownCount(), total: totalCount() })}
        </Text>

        <If when={selCount() > 0}>
          <Separator vertical class="h-3 shrink-0" />
          <Text class="shrink-0 text-xs text-foreground tabular-nums">
            {t("statusBar.selectedCount", { count: selCount() })}
            {selBytes() > 0 ? ` (${formatBytes(selBytes())})` : ""}
          </Text>
        </If>

        <If when={clipboard()}>
          {(clip) => (
            <>
              <Separator vertical class="h-3 shrink-0" />
              <Text class="shrink-0 text-xs text-muted-foreground">
                {clip().mode === "cut"
                  ? t("statusBar.cutCount", { count: clip().paths.length })
                  : t("statusBar.copiedCount", { count: clip().paths.length })}
              </Text>
            </>
          )}
        </If>

        <If when={notice()}>
          {(n) => (
            <>
              <Separator vertical class="h-3 shrink-0" />
              <View class="flex-1 min-w-0 flex-row items-center gap-1">
                <Text
                  class={`min-w-0 truncate text-xs ${
                    n().isError ? "text-destructive" : "text-primary"
                  }`}
                >
                  {n().message}
                </Text>
                <IconButton
                  icon="x"
                  size="xs"
                  accessibilityLabel={t("statusBar.dismissNotice")}
                  onPress={dismissNotice}
                  class="size-4 shrink-0"
                />
              </View>
            </>
          )}
        </If>
      </View>

      {/* Right: compact view & details toggles */}
      <View class="shrink-0 flex-row items-center gap-1">
        <IconButton
          icon="list"
          size="xs"
          accessibilityLabel={t("statusBar.detailsView")}
          selected={viewMode() === "details"}
          onPress={() => setViewMode("details")}
        />
        <IconButton
          icon="layout-grid"
          size="xs"
          accessibilityLabel={t("statusBar.gridView")}
          selected={viewMode() === "grid"}
          onPress={() => setViewMode("grid")}
        />
        <IconButton
          icon="columns-3"
          size="xs"
          accessibilityLabel={t("statusBar.columnsView")}
          selected={viewMode() === "columns"}
          onPress={() => setViewMode("columns")}
        />
        <IconButton
          icon="columns-2"
          size="xs"
          accessibilityLabel={t("statusBar.dualPane")}
          selected={dualPaneEnabled()}
          onPress={toggleDualPane}
        />
        <IconButton
          icon="panel-right"
          size="xs"
          accessibilityLabel={t("statusBar.toggleDetailsPane")}
          selected={detailsOpen()}
          onPress={toggleDetailsPane}
        />
      </View>
    </View>
  );
}
