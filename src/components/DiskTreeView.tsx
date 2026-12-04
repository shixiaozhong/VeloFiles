// Full-tab DiskTree-style storage analyzer backed by the standalone `disk-tree` Rust nshm crate.
import {
  batch,
  cleanup,
  computed,
  effect,
  List,
  type ListRef,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Button as BaseButton, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Plot, Treemap } from "nsh/base/plot";
import {
  DiskTree,
  type DiskChildItem,
  type DiskNodeView,
  type LargestFileItem,
  type ScanProgress,
  type TreemapItem,
} from "disk-tree";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { formatBytes } from "../format";
import {
  closeDiskTree,
  copyPathsToClipboard,
  openInTerminal,
  openNewTab,
  revealPathInExplorer,
} from "../store";
import {
  Button,
  ContextMenu,
  Icon,
  IconButton,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  type IconName,
} from "../ui";

const ITEM_PALETTE = [
  "#2563eb",
  "#0d9488",
  "#4f46e5",
  "#d97706",
  "#e11d48",
  "#0891b2",
  "#7c3aed",
  "#059669",
  "#ea580c",
  "#db2777",
];
const OTHER_COLOR = "#64748b";
const PALETTE_DOMAIN = [...ITEM_PALETTE.map((_, i) => `slot-${i}`), "other"];
const PALETTE_RANGE = [...ITEM_PALETTE, OTHER_COLOR];

const CATEGORY_HEX: Record<string, string> = {
  folder: "#3b82f6",
  media: "#0d9488",
  code: "#6366f1",
  archive: "#ea580c",
  document: "#ca8a04",
  app: "#db2777",
  other: OTHER_COLOR,
};

interface EnrichedTreemapItem extends TreemapItem {
  colorKey: string;
  groupHeader: string;
  parentName: string;
}

function itemIcon(isDir: boolean, category: string): IconName {
  if (isDir) return "folder";
  switch (category) {
    case "media":
      return "film";
    case "code":
      return "file-code";
    case "archive":
      return "file-archive";
    case "document":
      return "file-text";
    case "app":
      return "file-terminal";
    default:
      return "file";
  }
}

export function DiskTreeView(props: { rootPath: string }) {
  let activeScanId: number | null = null;
  const progress = signal<ScanProgress | null>(null);
  const focusedPath = signal(props.rootPath);
  const nodeView = signal<DiskNodeView | null>(null);
  const listTab = signal<"items" | "largest">("items");
  const hoveredIndex = signal<number | null>(null);
  const statusMsg = signal<string | null>(null);
  const busyTrash = signal(false);

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let itemsListRef: ListRef | undefined;
  let largestListRef: ListRef | undefined;

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const inspectCurrent = (id: number, targetPath: string) => {
    try {
      const view = DiskTree.inspectNode(id, targetPath, 150, 2, 120);
      batch(() => {
        focusedPath.set(view.path);
        nodeView.set(view);
        hoveredIndex.set(null);
      });
      itemsListRef?.scrollToOffset({ offset: 0, animated: false });
      largestListRef?.scrollToOffset({ offset: 0, animated: false });
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const pollOnce = (fallbackRoot: string): ScanProgress | null => {
    const id = activeScanId;
    if (id === null) {
      stopPolling();
      return null;
    }
    const snap = DiskTree.pollStatus(id);
    progress.set(snap);
    if (snap.state === "done") {
      stopPolling();
      inspectCurrent(id, snap.rootPath || fallbackRoot);
    } else if (snap.state === "cancelled" || snap.state === "error") {
      stopPolling();
    }
    return snap;
  };

  const startNewScan = (root: string) => {
    if (activeScanId !== null) {
      DiskTree.cancelScan(activeScanId);
      activeScanId = null;
    }
    stopPolling();
    batch(() => {
      progress.set(null);
      nodeView.set(null);
      focusedPath.set(root);
      hoveredIndex.set(null);
      statusMsg.set(null);
    });
    try {
      activeScanId = DiskTree.startScan(root);
      const snap = pollOnce(root);
      if (snap?.state === "scanning") {
        pollTimer = setInterval(() => {
          pollOnce(root);
        }, 100);
      }
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  effect(() => {
    const root = props.rootPath;
    if (root) {
      startNewScan(root);
    }
  });

  cleanup(() => {
    stopPolling();
    if (activeScanId !== null) {
      DiskTree.cancelScan(activeScanId);
      activeScanId = null;
    }
  });

  const drillTo = (targetPath: string) => {
    if (activeScanId === null || !targetPath) return;
    statusMsg.set(null);
    inspectCurrent(activeScanId, targetPath);
  };

  const goParentNode = () => {
    const crumbs = nodeView()?.breadcrumbs ?? [];
    if (crumbs.length <= 1) return;
    drillTo(crumbs[crumbs.length - 2].path);
  };

  const cancelCurrentScan = () => {
    if (activeScanId === null) return;
    DiskTree.cancelScan(activeScanId);
    pollOnce(props.rootPath);
  };

  const trashFromAnalyzer = (itemPath: string, itemName: string) => {
    if (activeScanId === null || busyTrash()) return;
    const id = activeScanId;
    busyTrash.set(true);
    try {
      const movedCount = OsShell.trashEntries([itemPath]);
      if (movedCount > 0) {
        DiskTree.removePath(id, itemPath);
        const curFocused = focusedPath();
        const fallback =
          curFocused.toLowerCase() === itemPath.toLowerCase()
            ? (FileSystem.parentDir(itemPath) ?? props.rootPath)
            : curFocused;
        inspectCurrent(id, fallback);
        statusMsg.set(`Moved “${itemName}” to Recycle Bin`);
      } else {
        statusMsg.set(`Could not move “${itemName}” to Recycle Bin`);
      }
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busyTrash.set(false);
    }
  };

  const childColorMap = computed(() => {
    const map = new Map<string, { slot: string; hex: string }>();
    const list = nodeView()?.children ?? [];
    for (let i = 0; i < list.length; i++) {
      const slotIdx = i % ITEM_PALETTE.length;
      map.set(list[i].path, {
        slot: `slot-${slotIdx}`,
        hex: ITEM_PALETTE[slotIdx],
      });
    }
    return map;
  });

  const childColorHex = (path: string): string =>
    childColorMap().get(path)?.hex ?? OTHER_COLOR;

  const treemapRows = computed<EnrichedTreemapItem[]>(() => {
    const raw = nodeView()?.treemapNodes ?? [];
    const colors = childColorMap();
    const nameById = new Map<string, string>();
    for (const node of raw) {
      nameById.set(node.id, node.name);
    }
    return raw.map((node) => {
      const topId = node.parent || node.path;
      const colorKey = node.isOther ? "other" : (colors.get(topId)?.slot ?? "other");
      const parentName = node.parent ? (nameById.get(node.parent) ?? "") : "";
      return {
        ...node,
        colorKey,
        groupHeader: `${node.name} · ${formatBytes(node.totalBytes)}`,
        parentName,
      };
    });
  });

  const hoveredRow = (): EnrichedTreemapItem | null => {
    const idx = hoveredIndex();
    const nodes = treemapRows();
    if (idx === null || idx < 0 || idx >= nodes.length) return null;
    return nodes[idx];
  };

  const hoveredTopPath = (): string | null => {
    const row = hoveredRow();
    return row ? (row.parent || row.path) : null;
  };

  const canStepUp = () => (nodeView()?.breadcrumbs.length ?? 0) > 1;
  const maxChildSize = () => {
    const first = nodeView()?.children[0];
    return first && first.size > 0 ? first.size : 1;
  };
  const maxLargestSize = () => {
    const first = nodeView()?.largestFiles[0];
    return first && first.size > 0 ? first.size : 1;
  };

  return (
    <View testID="disk-tree-view" class="flex-1 min-h-0 bg-card">
      {/* Top Header & Breadcrumbs */}
      <View class="h-11 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
          <IconButton
            icon="arrow-up"
            size="xs"
            accessibilityLabel="Up to parent scanned folder"
            tooltip="Parent folder"
            disabled={!canStepUp()}
            onPress={goParentNode}
          />
          <Icon name="chart-pie" size={15} tone="primary" />
          <If
            when={(nodeView()?.breadcrumbs.length ?? 0) > 0}
            else={
              <Text class="truncate text-xs font-medium text-foreground">
                {props.rootPath}
              </Text>
            }
          >
            <Scroll
              horizontal
              scrollbar={false}
              class="flex-1 min-w-0"
              contentClass="flex-row items-center gap-0.5"
            >
              <Each of={nodeView()?.breadcrumbs ?? []} key={(c) => c.path}>
                {(crumb, idx) => (
                  <View class="flex-row items-center gap-0.5 shrink-0">
                    <If when={idx() > 0}>
                      <Icon name="chevron-right" size={12} tone="muted" />
                    </If>
                    <BaseButton
                      accessibilityLabel={`Navigate to ${crumb().name}`}
                      onPress={() => drillTo(crumb().path)}
                      class={`h-6 flex-row items-center gap-1 rounded-(--radius) px-1.5 hover:bg-muted focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          crumb().path.toLowerCase() === focusedPath().toLowerCase()
                            ? "font-semibold text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {crumb().name}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground tabular-nums">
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
          <If when={nodeView()}>
            {(nv) => (
              <Text class="text-xs text-muted-foreground tabular-nums">
                {formatBytes(nv().totalBytes)} · {nv().fileCount.toLocaleString()} files ·{" "}
                {nv().dirCount.toLocaleString()} folders
              </Text>
            )}
          </If>
          <Button
            label="Rescan"
            icon="refresh-cw"
            variant="outline"
            size="xs"
            onPress={() => startNewScan(props.rootPath)}
          />
          <Button
            label="Open folder"
            icon="folder-open"
            variant="outline"
            size="xs"
            onPress={() => openNewTab(focusedPath())}
          />
          <IconButton
            icon="x"
            size="xs"
            accessibilityLabel="Close DiskTree tab"
            tooltip="Close DiskTree"
            onPress={closeDiskTree}
          />
        </View>
      </View>

      {/* Main Analyzer Body */}
      <If
        when={progress()?.state === "done" && nodeView() !== null}
        else={
          <View class="flex-1 min-h-0 items-center justify-center gap-3 p-6 bg-background">
            <Icon name="chart-pie" size={32} tone="primary" />
            <If
              when={progress()?.state === "error"}
              else={
                <If
                  when={progress()?.state === "cancelled"}
                  else={
                    <>
                      <Text class="text-sm font-semibold text-foreground">
                        Scanning {props.rootPath}…
                      </Text>
                      <If when={progress()}>
                        {(p) => (
                          <Text class="text-xs text-muted-foreground tabular-nums">
                            {p().scannedFiles.toLocaleString()} files ·{" "}
                            {p().scannedDirs.toLocaleString()} folders ·{" "}
                            {formatBytes(p().scannedBytes)}
                          </Text>
                        )}
                      </If>
                      <Button
                        label="Cancel scan"
                        variant="outline"
                        size="sm"
                        onPress={cancelCurrentScan}
                      />
                    </>
                  }
                >
                  <Text class="text-sm font-medium text-foreground">Scan cancelled</Text>
                  <Button
                    label="Retry scan"
                    icon="refresh-cw"
                    variant="outline"
                    size="sm"
                    onPress={() => startNewScan(props.rootPath)}
                  />
                </If>
              }
            >
              <Text class="text-sm font-medium text-destructive">
                {progress()?.error ?? statusMsg() ?? "Failed to scan folder."}
              </Text>
              <Button
                label="Retry scan"
                icon="refresh-cw"
                variant="outline"
                size="sm"
                onPress={() => startNewScan(props.rootPath)}
              />
            </If>
          </View>
        }
      >
        <ResizablePanelGroup
          axis="horizontal"
          class="flex-1 min-h-0"
          handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary transition-colors"
          handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50 transition"
          handleAccessibilityLabel="Resize DiskTree list"
        >
          {/* Left Panel: Ranked Folders / Files & Largest Files */}
          <ResizablePanel fixed size={360} minSize={260} maxSize={520}>
            <View class="flex-1 min-h-0 border-r border-border bg-card">
              <View class="h-9 shrink-0 flex-row items-center gap-1 border-b border-border px-2.5">
                <View class="flex-1 flex-row items-center gap-0.5 rounded-(--radius) bg-muted/60 p-0.5">
                  <BaseButton
                    selected={listTab() === "items"}
                    accessibilityLabel="DiskTree Items tab"
                    onPress={() => listTab.set("items")}
                    class={`h-6 flex-1 items-center justify-center rounded-sm px-2 focus-visible:outline-none ${
                      listTab() === "items"
                        ? "bg-card shadow-2xs"
                        : "hover:bg-muted"
                    } ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Text
                      class={`text-xs ${
                        listTab() === "items"
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      Items
                    </Text>
                  </BaseButton>
                  <BaseButton
                    selected={listTab() === "largest"}
                    accessibilityLabel="DiskTree Largest files tab"
                    onPress={() => listTab.set("largest")}
                    class={`h-6 flex-1 items-center justify-center rounded-sm px-2 focus-visible:outline-none ${
                      listTab() === "largest"
                        ? "bg-card shadow-2xs"
                        : "hover:bg-muted"
                    } ${MOTION_CLASSES.hoverWash}`}
                  >
                    <Text
                      class={`text-xs ${
                        listTab() === "largest"
                          ? "font-semibold text-foreground"
                          : "font-medium text-muted-foreground"
                      }`}
                    >
                      Largest files
                    </Text>
                  </BaseButton>
                </View>
              </View>

              <View class="flex-1 min-h-0">
                <If
                  when={listTab() === "items"}
                  else={
                    <If
                      when={(nodeView()?.largestFiles.length ?? 0) > 0}
                      else={
                        <View class="flex-1 py-8 items-center justify-center">
                          <Text class="text-xs text-muted-foreground">No files found</Text>
                        </View>
                      }
                    >
                      <List
                        ref={(r) => (largestListRef = r)}
                        each={nodeView()?.largestFiles ?? []}
                        keyExtractor={(f) => f.path}
                        estimatedItemSize={54}
                        class="flex-1 min-h-0"
                        contentClass="p-2 gap-1"
                      >
                        {(file) => {
                          const barWidth = (): `${number}%` =>
                            `${Math.max(4, Math.round((file().size / maxLargestSize()) * 100))}%`;
                          const barColor = () => CATEGORY_HEX[file().category] ?? CATEGORY_HEX.other;
                          return (
                            <DiskLargestRow
                              file={file()}
                              barWidth={barWidth()}
                              barColor={barColor()}
                              onReveal={() => void revealPathInExplorer(file().path)}
                              onOpenTerminal={() => openInTerminal(file().parentPath)}
                              onCopyPath={() => void copyPathsToClipboard([file().path])}
                              onTrash={() => trashFromAnalyzer(file().path, file().name)}
                            />
                          );
                        }}
                      </List>
                    </If>
                  }
                >
                  <If
                    when={(nodeView()?.children.length ?? 0) > 0}
                    else={
                      <View class="flex-1 py-8 items-center justify-center">
                        <Text class="text-xs text-muted-foreground">This folder is empty</Text>
                      </View>
                    }
                  >
                    <List
                      ref={(r) => (itemsListRef = r)}
                      each={nodeView()?.children ?? []}
                      keyExtractor={(c) => c.path}
                      estimatedItemSize={44}
                      class="flex-1 min-h-0"
                      contentClass="p-2 gap-1"
                    >
                      {(child) => {
                        const barWidth = (): `${number}%` =>
                          `${Math.max(3, Math.round((child().size / maxChildSize()) * 100))}%`;
                        const barColor = () => childColorHex(child().path);
                        return (
                          <DiskChildRow
                            item={child()}
                            barWidth={barWidth()}
                            barColor={barColor()}
                            highlighted={hoveredTopPath() === child().path}
                            onPress={() => {
                              if (child().isDir) {
                                drillTo(child().path);
                              } else {
                                void revealPathInExplorer(child().path);
                              }
                            }}
                            onDrill={() => drillTo(child().path)}
                            onReveal={() => void revealPathInExplorer(child().path)}
                            onOpenTerminal={() => openInTerminal(child().path)}
                            onCopyPath={() => void copyPathsToClipboard([child().path])}
                            onTrash={() => trashFromAnalyzer(child().path, child().name)}
                          />
                        );
                      }}
                    </List>
                  </If>
                </If>
              </View>
            </View>
          </ResizablePanel>

          {/* Right Panel: Interactive Squarified Treemap + Category Strip */}
          <ResizablePanel minSize={360}>
            <View class="flex-1 min-h-0 bg-background">
              <View testID="disk-tree-treemap" class="flex-1 min-h-0 p-3">
                <If
                  when={(nodeView()?.treemapNodes.length ?? 0) > 0}
                  else={
                    <View class="flex-1 items-center justify-center rounded-lg border border-border bg-card/50">
                      <Text class="text-xs text-muted-foreground">
                        This folder is empty (0 bytes)
                      </Text>
                    </View>
                  }
                >
                  <Plot
                    data={treemapRows()}
                    colorScale={{
                      type: "ordinal",
                      domain: PALETTE_DOMAIN,
                      range: PALETTE_RANGE,
                    }}
                    accessibilityLabel={`Disk usage treemap for ${focusedPath()}`}
                    onHoverChange={({ index }) => hoveredIndex.set(index)}
                    onMouseUp={(e) => {
                      if (e.button === "left") {
                        const row = hoveredRow();
                        if (row?.drillPath) drillTo(row.drillPath);
                      }
                    }}
                    tooltipPlacement="pointer"
                    tooltipOffset={8}
                    tooltipContent={
                      <If when={hoveredRow()}>
                        {(row) => (
                          <View class="max-w-72 gap-0.5 rounded-md border border-border bg-popover px-2.5 py-1.5 shadow-md">
                            <Text class="truncate text-xs font-semibold text-popover-foreground">
                              {row().name}
                            </Text>
                            <If when={row().parentName}>
                              <Text class="truncate text-[11px] text-muted-foreground">
                                in {row().parentName}
                              </Text>
                            </If>
                            <Text class="text-xs text-muted-foreground tabular-nums">
                              {formatBytes(row().totalBytes)}
                              {row().isDir
                                ? ` · ${row().fileCount.toLocaleString()} files`
                                : ""}
                            </Text>
                            <If when={row().drillPath}>
                              <Text class="text-[11px] text-primary">
                                Click to open {row().isDir ? row().name : row().parentName || row().name}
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
                      valueLabel={(_d, v) => formatBytes(v)}
                      groupLabel="groupHeader"
                      paddingInner={[5, 2]}
                      paddingOuter={[4, 2]}
                      paddingTop={[22, 0]}
                      cornerRadii={4}
                      inactiveOpacity={0.38}
                      groupClass="fill-muted/85 stroke-border"
                      labelClass="p-1.5 text-xs font-medium text-foreground data-dark:text-white"
                      valueLabelClass="text-[11px] opacity-80"
                      groupLabelClass="px-2 py-0.5 text-xs font-semibold text-foreground"
                      hoverClass="rounded-sm outline-2 outline-foreground"
                    />
                  </Plot>
                </If>
              </View>

              {/* Bottom Category Legend + Hover Readout */}
              <View class="h-9 shrink-0 flex-row items-center justify-between gap-3 border-t border-border bg-card px-3">
                <View class="flex-row items-center gap-3 overflow-hidden">
                  <Each of={(nodeView()?.categories ?? []).slice(0, 5)} key={(cat) => cat.category}>
                    {(cat) => (
                      <View class="flex-row items-center gap-1.5 shrink-0">
                        <Icon name={itemIcon(false, cat().category)} size={12} tone="muted" />
                        <Text class="text-xs text-foreground">{cat().label}</Text>
                        <Text class="text-xs text-muted-foreground tabular-nums">
                          {(cat().share * 100).toFixed(0)}%
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>

                <View class="shrink-0 flex-row items-center gap-2">
                  <If
                    when={hoveredRow()}
                    else={
                      <If when={statusMsg()}>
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
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>
  );
}

function DiskChildRow(props: {
  item: DiskChildItem;
  barWidth: `${number}%`;
  barColor: string;
  highlighted: boolean;
  onPress: () => void;
  onDrill: () => void;
  onReveal: () => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onTrash: () => void;
}) {
  return (
    <ContextMenu
      trigger={
        <BaseButton
          accessibilityLabel={
            props.item.isDir ? `Drill into ${props.item.name}` : props.item.name
          }
          onPress={props.onPress}
          class={`gap-1 rounded-(--radius) border px-2 py-1.5 focus-visible:outline-none ${
            props.highlighted
              ? "border-primary/50 bg-accent"
              : "border-transparent hover:bg-muted active:bg-accent"
          } ${MOTION_CLASSES.hoverWash}`}
        >
          <View class="flex-row items-center gap-2">
            <View
              style={{ backgroundColor: props.barColor }}
              class="size-2 shrink-0 rounded-full"
            />
            <Icon
              name={itemIcon(props.item.isDir, props.item.category)}
              size={14}
              tone={props.item.isDir ? "folder" : "muted"}
            />
            <Text class="flex-1 truncate text-xs font-medium text-foreground">
              {props.item.name}
            </Text>
            <Text class="shrink-0 text-xs text-foreground tabular-nums">
              {formatBytes(props.item.size)}
            </Text>
            <Text class="w-11 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
              {(props.item.shareOfParent * 100).toFixed(1)}%
            </Text>
          </View>
          <View class="h-1.5 overflow-hidden rounded-full bg-muted">
            <View
              style={{ width: props.barWidth, backgroundColor: props.barColor }}
              class="h-full rounded-full"
            />
          </View>
        </BaseButton>
      }
    >
      <If when={props.item.isDir}>
        <MenuItem
          label="Drill into folder"
          icon="folder-open"
          onSelect={props.onDrill}
        />
      </If>
      <MenuItem
        label="Reveal in VeloFiles"
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label="Open in Terminal"
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label="Copy path" icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label="Move to Recycle Bin"
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}

function DiskLargestRow(props: {
  file: LargestFileItem;
  barWidth: `${number}%`;
  barColor: string;
  onReveal: () => void;
  onOpenTerminal: () => void;
  onCopyPath: () => void;
  onTrash: () => void;
}) {
  return (
    <ContextMenu
      trigger={
        <BaseButton
          accessibilityLabel={props.file.name}
          onPress={props.onReveal}
          class={`gap-1 rounded-(--radius) px-2 py-1.5 hover:bg-muted active:bg-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
        >
          <View class="flex-row items-center gap-2">
            <Icon name={itemIcon(false, props.file.category)} size={14} tone="muted" />
            <View class="flex-1 min-w-0">
              <Text class="truncate text-xs font-medium text-foreground">
                {props.file.name}
              </Text>
              <Text class="truncate text-[11px] text-muted-foreground">
                {props.file.parentPath}
              </Text>
            </View>
            <Text class="shrink-0 text-xs text-foreground tabular-nums">
              {formatBytes(props.file.size)}
            </Text>
          </View>
          <View class="h-1 overflow-hidden rounded-full bg-muted">
            <View
              style={{ width: props.barWidth, backgroundColor: props.barColor }}
              class="h-full rounded-full"
            />
          </View>
        </BaseButton>
      }
    >
      <MenuItem
        label="Reveal in VeloFiles"
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label="Open folder in Terminal"
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label="Copy path" icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label="Move to Recycle Bin"
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}
