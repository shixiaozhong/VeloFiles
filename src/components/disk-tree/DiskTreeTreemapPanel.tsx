// Interactive squarified Treemap canvas, context menu, and bottom category/age legend bar.
import { View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Plot, Treemap } from "nsh/base/plot";
import type { DiskNodeView } from "disk-tree";
import { FileSystem } from "explorer-fs";
import { formatBytes } from "../../format";
import { localizedDiskCategoryLabel, t } from "../../i18n";
import {
  copyPathsToClipboard,
  diskTreeDepth,
  diskTreeMetric,
  openInTerminal,
  openNewTab,
  revealPathInExplorer,
  shortcutLabel,
} from "../../store";
import {
  ContextMenu,
  Icon,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Text,
  type DiskTreeVizPalette,
} from "../../ui";
import {
  AGE_BUCKETS,
  formatRelativeAge,
  itemIcon,
  type EnrichedTreemapItem,
} from "./diskTreeHelpers";

export function DiskTreeTreemapPanel(props: {
  nodeView: DiskNodeView | null;
  focusedPath: string;
  treemapRows: EnrichedTreemapItem[];
  treemapTreeKey: string;
  vizPalette: DiskTreeVizPalette;
  hoveredRow: EnrichedTreemapItem | null;
  contextRow: EnrichedTreemapItem | null;
  canStepUp: boolean;
  isAgeSort: boolean;
  selectedCategory: string | null;
  statusMsg: string | null;
  onHoverIndexChange: (idx: number | null) => void;
  onCaptureContextRow: (row: EnrichedTreemapItem | null) => void;
  onDrill: (path: string) => void;
  onGoParent: () => void;
  onRescan: () => void;
  onTrash: (path: string, name: string) => void;
  onToggleCategoryFilter: (category: string) => void;
}) {
  return (
    <View class="flex-1 min-h-0 bg-background">
      <View testID="disk-tree-treemap" class="flex-1 min-h-0 p-3">
        <If
          when={(props.nodeView?.treemapNodes.length ?? 0) > 0}
          else={
            <View class="flex-1 items-center justify-center rounded-lg border border-border bg-card/50">
              <Text class="text-xs text-muted-foreground">
                {t("diskTree.emptyFolderZero")}
              </Text>
            </View>
          }
        >
          <Each of={[props.treemapTreeKey]} key={(k) => k}>
            {() => (
              <ContextMenu
                class="flex-1 min-h-0"
                onOpenChange={(open) => {
                  if (open) props.onCaptureContextRow(props.hoveredRow);
                }}
                trigger={
                  <Plot
                    data={props.treemapRows}
                    colorScale={{
                      type: "ordinal",
                      domain: [...props.vizPalette.treemapDomain],
                      range: [...props.vizPalette.treemapRange],
                    }}
                    accessibilityLabel={t("diskTree.treemapA11y", { path: props.focusedPath })}
                    onHoverChange={({ index }) => props.onHoverIndexChange(index)}
                    onMouseUp={(e) => {
                      if (e.button === "left") {
                        const row = props.hoveredRow;
                        if (row?.drillPath) props.onDrill(row.drillPath);
                      }
                    }}
                    tooltipPlacement="pointer"
                    tooltipOffset={8}
                    tooltipContent={
                      <If when={props.hoveredRow}>
                        {(row) => (
                          <View class="max-w-72 gap-0.5 rounded-md border border-border bg-popover px-2.5 py-1.5 shadow-md">
                            <Text class="truncate text-xs font-semibold text-popover-foreground">
                              {row().name}
                            </Text>
                            <If when={row().parentName}>
                              <Text class="truncate text-[11px] text-muted-foreground">
                                {t("diskTree.inParent", { parent: row().parentName })}
                              </Text>
                            </If>
                            <Text class="text-xs text-muted-foreground tabular-nums">
                              {formatBytes(row().totalBytes)} ·{" "}
                              {t("diskTree.filesCount", { count: row().fileCount.toLocaleString() })} ·{" "}
                              {formatRelativeAge(row().modifiedSecs, Math.floor(Date.now() / 1000))}
                            </Text>
                            <If when={row().drillPath}>
                              <Text class="text-[11px] text-primary">
                                {t("diskTree.clickToOpen", {
                                  target: row().isDir ? row().name : row().parentName || row().name,
                                })}
                              </Text>
                            </If>
                          </View>
                        )}
                      </If>
                    }
                    class="flex-1 min-h-0 rounded-lg border border-border bg-card/40"
                  >
                    <Treemap
                      id="id"
                      parent="parent"
                      value="value"
                      color="colorKey"
                      label="name"
                      valueLabel={(_d, v) =>
                        diskTreeMetric() === "files"
                          ? t("diskTree.filesCount", { count: Math.round(v).toLocaleString() })
                          : formatBytes(v)
                      }
                      groupLabel="groupHeader"
                      paddingInner={diskTreeDepth() >= 3 ? [5, 3, 1] : [5, 2]}
                      paddingOuter={diskTreeDepth() >= 3 ? [4, 3, 1] : [4, 2]}
                      paddingTop={diskTreeDepth() >= 3 ? [22, 22, 0] : [22, 0]}
                      cornerRadii={4}
                      inactiveOpacity={0.38}
                      groupClass="fill-muted/85 stroke-border"
                      labelClass="p-1.5 text-xs font-medium text-foreground data-dark:text-white"
                      valueLabelClass="text-[11px] opacity-80"
                      groupLabelClass="px-2 py-0.5 text-xs font-semibold text-foreground"
                      hoverClass="rounded-sm outline-2 outline-foreground"
                    />
                  </Plot>
                }
              >
                <If
                  when={props.contextRow}
                  else={
                    <>
                      <If when={props.canStepUp}>
                        <MenuItem
                          label={t("diskTree.upToParentMenu")}
                          icon="arrow-up"
                          shortcut="Backspace"
                          onSelect={props.onGoParent}
                        />
                      </If>
                      <MenuItem
                        label={t("diskTree.openFolderInApp")}
                        icon="external-link"
                        onSelect={() => openNewTab(props.focusedPath)}
                      />
                      <MenuItem
                        label={t("diskTree.openFolderInTerminal")}
                        icon="terminal"
                        shortcut={shortcutLabel("openTerminal")}
                        onSelect={() => openInTerminal(props.focusedPath)}
                      />
                      <MenuItem
                        label={t("common.copyFolderPath")}
                        icon="copy"
                        onSelect={() => void copyPathsToClipboard([props.focusedPath])}
                      />
                      <MenuSeparator />
                      <MenuItem
                        label={t("diskTree.rescan")}
                        icon="refresh-cw"
                        shortcut="F5"
                        onSelect={props.onRescan}
                      />
                    </>
                  }
                >
                  {(row) => (
                    <If
                      when={!row().isOther}
                      else={
                        <>
                          <If when={row().drillPath}>
                            <MenuItem
                              label={t("diskTree.drillIntoNamed", {
                                name: row().parentName || t("common.folder"),
                              })}
                              icon="folder-open"
                              onSelect={() => props.onDrill(row().drillPath)}
                            />
                          </If>
                          <MenuItem
                            label={t("diskTree.openFolderInApp")}
                            icon="external-link"
                            onSelect={() => openNewTab(row().path || props.focusedPath)}
                          />
                          <MenuItem
                            label={t("diskTree.openFolderInTerminal")}
                            icon="terminal"
                            onSelect={() => openInTerminal(row().path || props.focusedPath)}
                          />
                          <MenuItem
                            label={t("diskTree.rescan")}
                            icon="refresh-cw"
                            shortcut="F5"
                            onSelect={props.onRescan}
                          />
                        </>
                      }
                    >
                      <>
                        <If when={row().drillPath}>
                          <MenuItem
                            label={t("diskTree.drillIntoNamed", {
                              name: row().isDir
                                ? row().name
                                : row().parentName || t("common.folder"),
                            })}
                            icon="folder-open"
                            onSelect={() => props.onDrill(row().drillPath)}
                          />
                        </If>
                        <MenuItem
                          label={t("diskTree.revealInApp")}
                          icon="external-link"
                          onSelect={() => void revealPathInExplorer(row().path)}
                        />
                        <MenuItem
                          label={t("diskTree.openInTerminal")}
                          icon="terminal"
                          onSelect={() =>
                            openInTerminal(
                              row().isDir
                                ? row().path
                                : (FileSystem.parentDir(row().path) ?? props.focusedPath),
                            )
                          }
                        />
                        <MenuItem
                          label={t("common.copyPath")}
                          icon="copy"
                          onSelect={() => void copyPathsToClipboard([row().path])}
                        />
                        <MenuSeparator />
                        <MenuItem
                          label={t("common.moveToRecycleBin")}
                          icon="trash-2"
                          destructive
                          onSelect={() => props.onTrash(row().path, row().name)}
                        />
                      </>
                    </If>
                  )}
                </If>
              </ContextMenu>
            )}
          </Each>
        </If>
      </View>

      {/* Bottom Category / Age Legend + Hover Readout */}
      <View class="h-9 shrink-0 flex-row items-center justify-between gap-3 border-t border-border bg-card px-3">
        <If
          when={props.isAgeSort}
          else={
            <View class="flex-row items-center gap-1.5 overflow-hidden">
              <Each
                of={(props.nodeView?.categories ?? []).slice(0, 5)}
                key={(cat) => cat.category}
              >
                {(cat) => {
                  const isSelected = () => props.selectedCategory === cat().category;
                  const catLabel = () => localizedDiskCategoryLabel(cat().category, cat().label);
                  return (
                    <BaseButton
                      selected={isSelected()}
                      accessibilityLabel={t("diskTree.filterCategoryA11y", { label: catLabel() })}
                      onPress={() => props.onToggleCategoryFilter(cat().category)}
                      class={`h-6 shrink-0 flex-row items-center gap-1.5 rounded-(--radius) border px-2 focus-visible:outline-none ${
                        isSelected()
                          ? "border-primary/40 bg-accent"
                          : "border-transparent hover:bg-muted"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Icon
                        name={itemIcon(false, cat().category)}
                        size={12}
                        tone={isSelected() ? "primary" : "muted"}
                      />
                      <Text
                        class={`text-xs ${
                          isSelected()
                            ? "font-semibold text-foreground"
                            : "text-foreground"
                        }`}
                      >
                        {catLabel()}
                      </Text>
                      <Text class="text-xs text-muted-foreground tabular-nums">
                        {(cat().share * 100).toFixed(0)}%
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
          }
        >
          <View class="flex-row items-center gap-3 overflow-hidden">
            <Each of={[...AGE_BUCKETS]} key={(b) => b.key}>
              {(bucket) => (
                <View class="flex-row items-center gap-1.5 shrink-0">
                  <View
                    style={{ backgroundColor: props.vizPalette.age[bucket().key] }}
                    class="size-2 rounded-full"
                  />
                  <Text class="text-xs text-muted-foreground">{bucket().label()}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>

        <View class="shrink-0 flex-row items-center gap-2">
          <If
            when={props.hoveredRow}
            else={
              <If when={props.statusMsg}>
                {(msg) => (
                  <Text class="truncate text-xs text-primary">{msg()}</Text>
                )}
              </If>
            }
          >
            {(row) => (
              <Text class="max-w-80 truncate font-mono text-xs text-muted-foreground tabular-nums">
                {row().path} · {formatBytes(row().totalBytes)}
              </Text>
            )}
          </If>
        </View>
      </View>
    </View>
  );
}
