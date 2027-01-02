import { PluginViews } from "./ExtensionSlots";
import { dropFeedback, focusRing, rowFeedback, rowShape, rowState } from "../ui/chrome";
import { signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { formatBytes } from "../format";
import { t } from "../i18n";
import {
  activePane,
  addDroppedUrisToShelf,
  autoCalculateFolderSizes,
  clipboard,
  currentPath,
  detailsOpen,
  dualPaneEnabled,
  folderSizeFor,
  isDraggingForShelf,
  isNonDirectoryPath,
  paneIsGlobalSearch,
  rawEntries,
  selectedEntries,
  setViewMode,
  shelfCount,
  shelfOpen,
  shortcutLabel,
  supportsColumnsViewForPath,
  chromeTranslucent,
  toggleDetailsPane,
  toggleDualPane,
  toggleShelf,
  viewMode,
  visibleEntries,
} from "../store";
import { Icon, IconButton, Separator, Text, TooltipBubble } from "../ui";
import { createShelfDropTarget } from "./fileDrag";

export function statusBarClass() {
  return chromeTranslucent()
    ? "h-8 flex-row items-center justify-between border-t border-border/60 bg-transparent px-3"
    : "h-8 flex-row items-center justify-between border-t border-border bg-background px-3";
}

export function SelectionSummary(props: {
  shown: number;
  total: number;
  selected: number;
  selectedBytes: number | null;
  totalBytes?: number;
}) {
  return (
    <>
      <Text variant="detail" class="shrink-0 text-muted-foreground tabular-nums">
        {props.shown === props.total
          ? props.shown === 1
            ? t("statusBar.countSingle")
            : t("statusBar.countMany", { count: props.shown })
          : t("statusBar.filteredCount", { shown: props.shown, total: props.total })}
        {props.totalBytes !== undefined ? ` · ${formatBytes(props.totalBytes)}` : ""}
      </Text>
      <If when={props.selected > 0}>
        <Separator vertical class="h-3 shrink-0" />
        <Text variant="detail" class="shrink-0 text-foreground tabular-nums">
          {t("statusBar.selectedCount", { count: props.selected })}
          {props.selectedBytes === null ? " (—)" : props.selectedBytes > 0 ? ` (${formatBytes(props.selectedBytes)})` : ""}
        </Text>
      </If>
    </>
  );
}

export function StatusBar() {
  const shelfDrop = createShelfDropTarget("shelf:statusbar");
  const extShelfHovered = signal(false);
  const shelfDropHovered = () => shelfDrop.hovered() || extShelfHovered();
  const draggingForShelf = () => isDraggingForShelf();
  const totalCount = () => rawEntries().length;
  const shownCount = () => visibleEntries().length;
  const selCount = () => selectedEntries().length;
  const selectionSize = () => {
    let bytes = 0;
    for (const entry of selectedEntries()) {
      if (!entry.isDir) {
        bytes += entry.size;
        continue;
      }
      if (!autoCalculateFolderSizes()) return null;
      const size = folderSizeFor(entry.path, entry.modifiedMs);
      if (!size) return null;
      bytes += size.bytes;
    }
    return bytes;
  };

  return (
    <View class={statusBarClass()}>
      {/* Left: counts & selection size */}
      <View class="flex-1 min-w-0 flex-row items-center gap-2 pe-2">
        <SelectionSummary
          shown={shownCount()} total={paneIsGlobalSearch(activePane()) ? shownCount() : totalCount()}
          selected={selCount()} selectedBytes={selectionSize()}
        />
        <PluginViews slot="statusbar.left" />
        <If when={clipboard()}>
          {(clip) => (
            <>
              <Separator vertical class="h-3 shrink-0" />
              <Text variant="detail" class="shrink-0 text-muted-foreground">
                {clip().mode === "cut"
                  ? t("statusBar.cutCount", { count: clip().paths.length })
                  : t("statusBar.copiedCount", { count: clip().paths.length })}
              </Text>
            </>
          )}
        </If>
      </View>

      <PluginViews slot="statusbar.right" />
      {/* Right: Shelf toggle + compact view & details toggles */}
      <View class="shrink-0 flex-row items-center gap-1">
        <View
          canDrop={shelfDrop.canDrop}
          onDragEnter={shelfDrop.enter}
          onDragLeave={shelfDrop.leave}
          onDrop={shelfDrop.drop}
          onFileDragEnter={() => extShelfHovered.set(true)}
          onFileDragLeave={() => extShelfHovered.set(false)}
          onFileDrop={(e) => {
            extShelfHovered.set(false);
            addDroppedUrisToShelf(e.uris);
          }}
        >
          <BaseButton
            testID="statusbar-shelf-btn"
            selected={shelfOpen()}
            accessibilityLabel={t("shelf.toggleTooltip")}
            onPress={toggleShelf}
            style={rowShape()}
            focusVisibleStyle={focusRing()}
            class={`h-6 shrink-0 flex-row items-center gap-1 border px-1.5 ${
              shelfDropHovered()
                ? dropFeedback()
                : draggingForShelf()
                  ? `border-dashed ${dropFeedback(false)}`
                  : rowState(shelfOpen())
            }`}
          >
            <Icon
              name="inbox"
              size={12}
              tone={
                shelfDropHovered() || draggingForShelf() || shelfOpen() || shelfCount() > 0
                  ? "primary"
                  : "muted"
              }
            />
            <If when={shelfCount() > 0}>
              <Text variant="detail" class="font-medium text-foreground tabular-nums">
                {String(shelfCount())}
              </Text>
            </If>
            <If when={!draggingForShelf()}>
              <TooltipBubble label={t("shelf.toggleTooltip")} shortcut={shortcutLabel("fileShelf")} placement="top" />
            </If>
          </BaseButton>
        </View>
        <Separator vertical class="h-3 shrink-0" />
        <IconButton
          icon="list"
          size="xs"
          accessibilityLabel={t("statusBar.detailsView")}
          selected={viewMode() === "details"}
          onPress={() => setViewMode("details")}
        />
        <IconButton
          icon="layout-list"
          size="xs"
          accessibilityLabel={t("statusBar.listView")}
          selected={viewMode() === "list"}
          onPress={() => setViewMode("list")}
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
          disabled={
            !supportsColumnsViewForPath(currentPath()) ||
            dualPaneEnabled() ||
            paneIsGlobalSearch(activePane())
          }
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
