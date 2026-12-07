// Full-tab DiskTree-style storage analyzer backed by the standalone `disk-tree` Rust nshm crate.
import {
  batch,
  cleanup,
  computed,
  effect,
  keymap,
  List,
  type InputRef,
  type ListRef,
  Scroll,
  signal,
  View,
} from "nsh";
import {
  Button as BaseButton,
  Input as BaseInput,
  ResizablePanel,
  ResizablePanelGroup,
} from "nsh/base";
import { Plot, Treemap } from "nsh/base/plot";
import {
  DiskTree,
  type CrowdedFolderItem,
  type DiskChildItem,
  type DiskNodeView,
  type DiskSearchResult,
  type LargestFileItem,
  type ScanProgress,
  type TreemapItem,
} from "disk-tree";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { formatBytes } from "../format";
import { localizedDiskCategoryLabel, t } from "../i18n";
import {
  activeDialog,
  bumpTrashVersion,
  closeDiskTree,
  copyPathsToClipboard,
  diskTreeApparentSize,
  diskTreeDepth,
  diskTreeMetric,
  diskTreeShowHidden,
  diskTreeSort,
  diskTreeWorkerPreset,
  getDiskTreeSession,
  launcherOpen,
  openInTerminal,
  openNewTab,
  propertiesEntry,
  quickLookEntry,
  releaseDiskTreeSession,
  resolveDiskTreeWorkers,
  revealPathInExplorer,
  setDiskTreeApparentSize,
  setDiskTreeDepth,
  setDiskTreeMetric,
  setDiskTreeShowHidden,
  setDiskTreeSession,
  setDiskTreeSort,
  setDiskTreeWorkerPreset,
  updateDiskTreeSession,
  type DiskTreeMetric,
  type DiskTreeSort,
  type DiskTreeWorkerPreset,
} from "../store";
import {
  Button,
  ContextMenu,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  Text,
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
const AGE_PALETTE = [
  { key: "age-recent", label: () => t("diskTree.ageBucketRecent"), hex: "#10b981", maxSecs: 7 * 86400 },
  { key: "age-month", label: () => t("diskTree.ageBucketMonth"), hex: "#06b6d4", maxSecs: 30 * 86400 },
  { key: "age-quarter", label: () => t("diskTree.ageBucketQuarter"), hex: "#3b82f6", maxSecs: 180 * 86400 },
  { key: "age-year", label: () => t("diskTree.ageBucketYear"), hex: "#f59e0b", maxSecs: 365 * 86400 },
  { key: "age-old", label: () => t("diskTree.ageBucketOld"), hex: "#ea580c", maxSecs: 3 * 365 * 86400 },
  { key: "age-ancient", label: () => t("diskTree.ageBucketAncient"), hex: "#e11d48", maxSecs: Number.POSITIVE_INFINITY },
] as const;

const OTHER_COLOR = "#64748b";
const PALETTE_DOMAIN = [
  ...ITEM_PALETTE.map((_, i) => `slot-${i}`),
  "other",
  ...AGE_PALETTE.map((a) => a.key),
];
const PALETTE_RANGE = [
  ...ITEM_PALETTE,
  OTHER_COLOR,
  ...AGE_PALETTE.map((a) => a.hex),
];

const METRIC_OPTIONS: { id: DiskTreeMetric; label: () => string }[] = [
  { id: "size", label: () => t("diskTree.metricSize") },
  { id: "files", label: () => t("diskTree.metricFiles") },
];

const SORT_OPTIONS: { id: DiskTreeSort; label: () => string; shortLabel: () => string }[] = [
  { id: "metric", label: () => t("diskTree.sortLargestDefault"), shortLabel: () => t("diskTree.sortLargest") },
  { id: "oldest", label: () => t("diskTree.sortOldestMenu"), shortLabel: () => t("diskTree.sortOldest") },
  { id: "newest", label: () => t("diskTree.sortNewestMenu"), shortLabel: () => t("diskTree.sortNewest") },
];

function sortShortLabel(sort: DiskTreeSort, metric: DiskTreeMetric): string {
  if (sort === "metric") {
    return metric === "files" ? t("diskTree.sortMostFiles") : t("diskTree.sortLargest");
  }
  return SORT_OPTIONS.find((s) => s.id === sort)?.shortLabel() ?? t("diskTree.sortLargest");
}

function sortMenuLabel(sort: DiskTreeSort, metric: DiskTreeMetric): string {
  if (sort === "metric") {
    return metric === "files" ? t("diskTree.sortMostFilesDefault") : t("diskTree.sortLargestDefault");
  }
  return SORT_OPTIONS.find((s) => s.id === sort)?.label() ?? t("diskTree.sortLargestDefault");
}

const WORKER_PRESETS: { id: DiskTreeWorkerPreset; label: () => string }[] = [
  { id: "miser", label: () => t("diskTree.workerMiser") },
  { id: "balanced", label: () => t("diskTree.workerBalanced") },
  { id: "aggressive", label: () => t("diskTree.workerAggressive") },
  { id: "max", label: () => t("diskTree.workerMax") },
];

function ageBucket(modifiedSecs: number, nowSecs: number) {
  if (!modifiedSecs || modifiedSecs <= 0) return AGE_PALETTE[AGE_PALETTE.length - 1];
  const age = Math.max(0, nowSecs - modifiedSecs);
  for (const bucket of AGE_PALETTE) {
    if (age <= bucket.maxSecs) return bucket;
  }
  return AGE_PALETTE[AGE_PALETTE.length - 1];
}

function formatRelativeAge(modifiedSecs: number, nowSecs: number): string {
  if (!modifiedSecs || modifiedSecs <= 0) return t("diskTree.ageUnknown");
  const age = Math.max(0, Math.floor(nowSecs - modifiedSecs));
  if (age < 3600) return t("diskTree.ageMin", { n: Math.max(1, Math.floor(age / 60)) });
  if (age < 86400) return t("diskTree.ageHour", { n: Math.floor(age / 3600) });
  const days = Math.floor(age / 86400);
  if (days < 30) return t("diskTree.ageDay", { n: days });
  const months = Math.floor(days / 30);
  if (months < 12) return t("diskTree.ageMonth", { n: months });
  const years = Math.floor(days / 365);
  return t("diskTree.ageYear", { n: years });
}

function workerPresetLabel(preset: DiskTreeWorkerPreset): string {
  return WORKER_PRESETS.find((p) => p.id === preset)?.label() ?? t("diskTree.workerBalanced");
}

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
  topPath: string;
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

function DiskTreeKeymap(props: {
  onGoParent: () => void;
  onRescan: () => void;
  onOpenTerminal: () => void;
  onFocusFilter: () => void;
}) {
  keymap.bind(
    {
      backspace: () => props.onGoParent(),
      "alt+up": () => props.onGoParent(),
      f5: () => props.onRescan(),
      "mod+r": () => props.onRescan(),
      "mod+`": () => props.onOpenTerminal(),
      "mod+f": () => props.onFocusFilter(),
    },
    { when: "notEditing", overFocused: true },
  );
  return null;
}

export function DiskTreeView(props: { tabId: string; rootPath: string }) {
  const cpuCount = DiskTree.cpuCount();
  let activeTabKey: string | null = null;
  let activeScanId: number | null = null;
  let scanDone = false;
  let lastInspectedPath: string | null = null;
  let liveMetric: DiskTreeMetric = diskTreeMetric();
  let liveSort: DiskTreeSort = diskTreeSort();
  let liveDepth: number = diskTreeDepth();
  let liveWorkers: number = resolveDiskTreeWorkers(diskTreeWorkerPreset(), cpuCount);
  let liveFilterQuery = "";
  let liveCategory: string | null = null;

  const progress = signal<ScanProgress | null>(null);
  const focusedPath = signal(props.rootPath);
  const nodeView = signal<DiskNodeView | null>(null);
  const listTab = signal<"items" | "largest">("items");
  const filterQuery = signal("");
  const selectedCategory = signal<string | null>(null);
  const searchResult = signal<DiskSearchResult | null>(null);
  const hoveredIndex = signal<number | null>(null);
  const contextRow = signal<EnrichedTreemapItem | null>(null);
  const statusMsg = signal<string | null>(null);
  const busyTrash = signal(false);

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let filterTimer: ReturnType<typeof setTimeout> | null = null;
  let filterInputRef: InputRef | undefined;
  let itemsListRef: ListRef | undefined;
  let largestListRef: ListRef | undefined;
  let crowdedListRef: ListRef | undefined;

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const clearFilterTimer = () => {
    if (filterTimer !== null) {
      clearTimeout(filterTimer);
      filterTimer = null;
    }
  };

  const isFilterActive = () =>
    filterQuery().trim().length > 0 || selectedCategory() !== null;

  const runFilterSearch = (
    id: number,
    targetPath: string,
    query: string,
    category: string | null,
  ) => {
    if (query.trim().length === 0 && category === null) {
      searchResult.set(null);
      return;
    }
    try {
      const res = DiskTree.searchFiles(id, targetPath, query, category ?? "", 100);
      if (activeScanId === id) {
        searchResult.set(res);
      }
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const setFilterQueryValue = (next: string) => {
    liveFilterQuery = next;
    filterQuery.set(next);
    if (activeTabKey) {
      updateDiskTreeSession(activeTabKey, { filterQuery: next });
    }
    clearFilterTimer();
    const id = activeScanId;
    if (next.trim().length === 0 && liveCategory === null) {
      searchResult.set(null);
      return;
    }
    if (id === null || !scanDone) return;
    if (next.trim().length === 0) {
      runFilterSearch(id, lastInspectedPath ?? props.rootPath, "", liveCategory);
      return;
    }
    filterTimer = setTimeout(() => {
      filterTimer = null;
      if (activeScanId === id && scanDone) {
        runFilterSearch(id, lastInspectedPath ?? props.rootPath, liveFilterQuery, liveCategory);
      }
    }, 100);
  };

  const toggleCategoryFilter = (cat: string) => {
    const next = liveCategory === cat ? null : cat;
    liveCategory = next;
    selectedCategory.set(next);
    if (activeTabKey) {
      updateDiskTreeSession(activeTabKey, { selectedCategory: next });
    }
    clearFilterTimer();
    if (activeScanId !== null && scanDone) {
      runFilterSearch(
        activeScanId,
        lastInspectedPath ?? props.rootPath,
        liveFilterQuery,
        next,
      );
    }
  };

  const clearFilters = () => {
    clearFilterTimer();
    liveFilterQuery = "";
    liveCategory = null;
    batch(() => {
      filterQuery.set("");
      selectedCategory.set(null);
      searchResult.set(null);
    });
    if (activeTabKey) {
      updateDiskTreeSession(activeTabKey, { filterQuery: "", selectedCategory: null });
    }
  };

  const selectListTab = (next: "items" | "largest") => {
    if (activeTabKey) {
      updateDiskTreeSession(activeTabKey, { listTab: next });
    }
    listTab.set(next);
  };

  const inspectCurrent = (
    id: number,
    targetPath: string,
    metric: DiskTreeMetric,
    sort: DiskTreeSort,
    depth: number,
  ) => {
    try {
      const view = DiskTree.inspectNode(id, targetPath, 150, depth, 120, metric, sort);
      lastInspectedPath = view.path;
      if (activeTabKey) {
        updateDiskTreeSession(activeTabKey, { focusedPath: view.path });
      }
      batch(() => {
        focusedPath.set(view.path);
        nodeView.set(view);
        hoveredIndex.set(null);
        contextRow.set(null);
      });
      itemsListRef?.scrollToOffset({ offset: 0, animated: false });
      largestListRef?.scrollToOffset({ offset: 0, animated: false });
      crowdedListRef?.scrollToOffset({ offset: 0, animated: false });
      if (liveFilterQuery.trim().length > 0 || liveCategory !== null) {
        runFilterSearch(id, view.path, liveFilterQuery, liveCategory);
      } else {
        searchResult.set(null);
      }
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const pollOnce = (expectedScanId: number, fallbackRoot: string): ScanProgress | null => {
    if (activeScanId !== expectedScanId) {
      return null;
    }
    const snap = DiskTree.pollStatus(expectedScanId);
    if (activeScanId !== expectedScanId) {
      return null;
    }
    progress.set(snap);
    if (snap.state === "done") {
      scanDone = true;
      stopPolling();
      const target =
        (activeTabKey ? getDiskTreeSession(activeTabKey)?.focusedPath : null) ||
        snap.rootPath ||
        fallbackRoot;
      inspectCurrent(expectedScanId, target, liveMetric, liveSort, liveDepth);
    } else if (snap.state === "cancelled" || snap.state === "error") {
      stopPolling();
    }
    return snap;
  };

  const startNewScan = (
    tabId: string,
    root: string,
    includeHidden: boolean,
    apparentSize: boolean,
    workers: number,
    initialListTab: "items" | "largest" = "items",
    initialFilterQuery = "",
    initialCategory: string | null = null,
  ) => {
    releaseDiskTreeSession(tabId);
    activeTabKey = tabId;
    activeScanId = null;
    scanDone = false;
    lastInspectedPath = null;
    liveFilterQuery = initialFilterQuery;
    liveCategory = initialCategory;
    stopPolling();
    clearFilterTimer();
    batch(() => {
      progress.set(null);
      nodeView.set(null);
      focusedPath.set(root);
      filterQuery.set(initialFilterQuery);
      selectedCategory.set(initialCategory);
      searchResult.set(null);
      hoveredIndex.set(null);
      contextRow.set(null);
      statusMsg.set(null);
    });
    try {
      const scanId = DiskTree.startScan(root, includeHidden, apparentSize, workers);
      activeScanId = scanId;
      setDiskTreeSession(tabId, {
        scanId,
        rootPath: root,
        includeHidden,
        apparentSize,
        focusedPath: root,
        listTab: initialListTab,
        filterQuery: initialFilterQuery,
        selectedCategory: initialCategory,
      });
      const snap = pollOnce(scanId, root);
      if (snap?.state === "scanning") {
        pollTimer = setInterval(() => {
          pollOnce(scanId, root);
        }, 100);
      }
    } catch (err) {
      statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  };

  const attachOrStartScan = (
    tabId: string,
    root: string,
    includeHidden: boolean,
    apparentSize: boolean,
    workers: number,
  ) => {
    stopPolling();
    clearFilterTimer();
    activeTabKey = tabId;
    scanDone = false;
    lastInspectedPath = null;

    const existing = getDiskTreeSession(tabId);
    if (
      existing &&
      existing.rootPath.toLowerCase() === root.toLowerCase() &&
      existing.includeHidden === includeHidden &&
      existing.apparentSize === apparentSize
    ) {
      const snap = DiskTree.pollStatus(existing.scanId);
      if (!(snap.state === "error" && !snap.rootPath)) {
        activeScanId = existing.scanId;
        liveFilterQuery = existing.filterQuery;
        liveCategory = existing.selectedCategory;
        batch(() => {
          listTab.set(existing.listTab);
          filterQuery.set(existing.filterQuery);
          selectedCategory.set(existing.selectedCategory);
          searchResult.set(null);
          progress.set(snap);
          hoveredIndex.set(null);
          statusMsg.set(null);
          if (snap.state !== "done") {
            nodeView.set(null);
            focusedPath.set(existing.focusedPath || root);
          }
        });
        if (snap.state === "done") {
          scanDone = true;
          inspectCurrent(
            existing.scanId,
            existing.focusedPath || snap.rootPath || root,
            liveMetric,
            liveSort,
            liveDepth,
          );
        } else if (snap.state === "scanning") {
          pollTimer = setInterval(() => {
            pollOnce(existing.scanId, root);
          }, 100);
        }
        return;
      }
    }

    listTab.set("items");
    startNewScan(tabId, root, includeHidden, apparentSize, workers, "items", "", null);
  };

  const triggerRescan = () => {
    startNewScan(
      props.tabId,
      props.rootPath,
      diskTreeShowHidden(),
      diskTreeApparentSize(),
      liveWorkers,
      listTab(),
      liveFilterQuery,
      liveCategory,
    );
  };

  effect(() => {
    liveWorkers = resolveDiskTreeWorkers(diskTreeWorkerPreset(), cpuCount);
  });

  effect(() => {
    const metric = diskTreeMetric();
    const sort = diskTreeSort();
    const depth = diskTreeDepth();
    liveMetric = metric;
    liveSort = sort;
    liveDepth = depth;
    if (activeScanId !== null && scanDone && lastInspectedPath !== null) {
      inspectCurrent(activeScanId, lastInspectedPath, metric, sort, depth);
    }
  });

  effect(() => {
    const tabId = props.tabId;
    const root = props.rootPath;
    const includeHidden = diskTreeShowHidden();
    const apparentSize = diskTreeApparentSize();
    if (tabId && root) {
      attachOrStartScan(tabId, root, includeHidden, apparentSize, liveWorkers);
    }
  });

  cleanup(() => {
    stopPolling();
    clearFilterTimer();
    activeScanId = null;
    activeTabKey = null;
    liveFilterQuery = "";
    liveCategory = null;
    nodeView.set(null);
    progress.set(null);
    searchResult.set(null);
    contextRow.set(null);
  });

  const drillTo = (targetPath: string) => {
    if (activeScanId === null || !targetPath) return;
    statusMsg.set(null);
    inspectCurrent(activeScanId, targetPath, liveMetric, liveSort, liveDepth);
  };

  const goParentNode = () => {
    const crumbs = nodeView()?.breadcrumbs ?? [];
    if (crumbs.length <= 1) return;
    drillTo(crumbs[crumbs.length - 2].path);
  };

  const cancelCurrentScan = () => {
    if (activeScanId === null) return;
    const id = activeScanId;
    DiskTree.cancelScan(id);
    pollOnce(id, props.rootPath);
  };

  const trashFromAnalyzer = (itemPath: string, itemName: string) => {
    if (activeScanId === null || busyTrash()) return;
    const id = activeScanId;
    busyTrash.set(true);
    void (async () => {
      try {
        const movedCount = await OsShell.trashEntriesAsync([itemPath]);
        if (movedCount > 0) {
          bumpTrashVersion();
          DiskTree.removePath(id, itemPath);
          const curFocused = focusedPath();
          const fallback =
            curFocused.toLowerCase() === itemPath.toLowerCase()
              ? (FileSystem.parentDir(itemPath) ?? props.rootPath)
              : curFocused;
          inspectCurrent(id, fallback, liveMetric, liveSort, liveDepth);
          statusMsg.set(t("diskTree.trashedOk", { name: itemName }));
        } else {
          statusMsg.set(t("diskTree.trashedFail", { name: itemName }));
        }
      } catch (err) {
        statusMsg.set(err instanceof Error ? err.message : String(err));
      } finally {
        busyTrash.set(false);
      }
    })();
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

  const isAgeSort = () => diskTreeSort() === "oldest" || diskTreeSort() === "newest";

  const treemapRows = computed<EnrichedTreemapItem[]>(() => {
    const raw = nodeView()?.treemapNodes ?? [];
    const metric = diskTreeMetric();
    const ageMode = isAgeSort();
    const nowSecs = Math.floor(Date.now() / 1000);
    const colors = childColorMap();
    const nameById = new Map<string, string>();
    const parentById = new Map<string, string>();
    for (const node of raw) {
      nameById.set(node.id, node.name);
      if (node.parent) {
        parentById.set(node.id, node.parent);
      }
    }
    return raw.map((node) => {
      let topId = node.id;
      while (parentById.has(topId)) {
        const nextParent = parentById.get(topId);
        if (!nextParent || nextParent === topId) break;
        topId = nextParent;
      }
      const colorKey = node.isOther
        ? "other"
        : ageMode
          ? ageBucket(node.modifiedSecs, nowSecs).key
          : (colors.get(topId)?.slot ?? "other");
      const parentName = node.parent ? (nameById.get(node.parent) ?? "") : "";
      const groupHeader =
        metric === "files"
          ? `${node.name} · ${t("diskTree.filesCount", { count: node.fileCount.toLocaleString() })}`
          : `${node.name} · ${formatBytes(node.totalBytes)}`;
      return {
        ...node,
        colorKey,
        groupHeader,
        parentName,
        topPath: node.isOther && !node.parent ? node.path : topId,
      };
    });
  });

  const treemapTreeKey = computed(() => {
    const view = nodeView();
    if (!view || view.treemapNodes.length === 0) return "";
    const groupIds = new Set<string>();
    for (const n of view.treemapNodes) {
      if (n.parent) groupIds.add(n.parent);
    }
    return `${view.scanId}|${view.path}|${diskTreeMetric()}|${diskTreeDepth()}|${view.treemapNodes.length}|${Array.from(groupIds).join(",")}`;
  });

  const hoveredRow = (): EnrichedTreemapItem | null => {
    const idx = hoveredIndex();
    const nodes = treemapRows();
    if (idx === null || idx < 0 || idx >= nodes.length) return null;
    return nodes[idx];
  };

  const hoveredTopPath = (): string | null => {
    const row = hoveredRow();
    return row ? row.topPath : null;
  };

  const canStepUp = () => (nodeView()?.breadcrumbs.length ?? 0) > 1;
  const canUseDiskTreeKeys = () =>
    !activeDialog() && !launcherOpen() && !quickLookEntry() && !propertiesEntry();
  const maxChildWeight = () => {
    const list = nodeView()?.children ?? [];
    const isFiles = diskTreeMetric() === "files";
    if (diskTreeSort() === "metric") {
      const first = list[0];
      const w = first ? (isFiles ? first.fileCount : first.size) : 1;
      return w > 0 ? w : 1;
    }
    let max = 1;
    for (const item of list) {
      const w = isFiles ? item.fileCount : item.size;
      if (w > max) max = w;
    }
    return max;
  };
  const maxLargestSize = () => {
    const first = nodeView()?.largestFiles[0];
    return first && first.size > 0 ? first.size : 1;
  };
  const maxSearchResultSize = () => {
    const first = searchResult()?.items[0];
    return first && first.size > 0 ? first.size : 1;
  };
  const maxCrowdedDirectFiles = () => {
    const first = nodeView()?.crowdedFolders[0];
    return first && first.directFiles > 0 ? first.directFiles : 1;
  };

  return (
    <View testID="disk-tree-view" class="flex-1 min-h-0 bg-card">
      <If when={canUseDiskTreeKeys()}>
        <DiskTreeKeymap
          onGoParent={goParentNode}
          onRescan={triggerRescan}
          onOpenTerminal={() => openInTerminal(focusedPath())}
          onFocusFilter={() => filterInputRef?.focus()}
        />
      </If>
      {/* Top Header & Breadcrumbs */}
      <View class="h-11 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-card px-3">
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
          <IconButton
            icon="arrow-up"
            size="xs"
            accessibilityLabel={t("diskTree.upToParent")}
            tooltip={t("diskTree.parentFolder")}
            shortcut="Backspace"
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
                      accessibilityLabel={t("addressBar.navigateTo", { label: crumb().name })}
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
            tooltip={t("diskTree.rescanTooltip")}
            shortcut="F5"
            onPress={triggerRescan}
          />
          <Button
            label={t("diskTree.openFolder")}
            icon="folder-open"
            variant="outline"
            size="xs"
            onPress={() => openNewTab(focusedPath())}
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

      {/* Secondary DiskTree Controls (Size / Files / Age, Hidden, Apparent size, Depth, Workers) */}
      <View class="h-9 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-background/60 px-3">
        <View class="flex-row items-center gap-2">
          <View class="flex-row items-center gap-0.5 rounded-(--radius) bg-muted/60 p-0.5">
            <Each of={METRIC_OPTIONS} key={(m) => m.id}>
              {(opt) => (
                <BaseButton
                  selected={diskTreeMetric() === opt().id}
                  accessibilityLabel={t("diskTree.modeA11y", { label: opt().label() })}
                  onPress={() => setDiskTreeMetric(opt().id)}
                  class={`h-6 items-center justify-center rounded-sm px-2.5 focus-visible:outline-none ${
                    diskTreeMetric() === opt().id
                      ? "bg-card shadow-2xs"
                      : "hover:bg-muted"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Text
                    class={`text-xs ${
                      diskTreeMetric() === opt().id
                        ? "font-semibold text-foreground"
                        : "font-medium text-muted-foreground"
                    }`}
                  >
                    {opt().label()}
                  </Text>
                </BaseButton>
              )}
            </Each>
          </View>

          <Menu
            align="start"
            trigger={
              <BaseButton
                accessibilityLabel={t("diskTree.sortOrderA11y")}
                class={`h-6 flex-row items-center gap-1 rounded-(--radius) border border-border bg-card px-2 hover:bg-muted focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
              >
                <Icon name="arrow-up-down" size={12} tone="muted" />
                <Text class="text-xs text-foreground">
                  {t("diskTree.sortPrefix", { label: sortShortLabel(diskTreeSort(), diskTreeMetric()) })}
                </Text>
                <Icon name="chevron-down" size={11} tone="muted" />
              </BaseButton>
            }
          >
            <Each of={SORT_OPTIONS} key={(opt) => opt.id}>
              {(opt) => (
                <MenuItem
                  label={sortMenuLabel(opt().id, diskTreeMetric())}
                  checked={diskTreeSort() === opt().id}
                  onSelect={() => setDiskTreeSort(opt().id)}
                />
              )}
            </Each>
          </Menu>

          <BaseButton
            selected={diskTreeShowHidden()}
            accessibilityLabel={t("diskTree.toggleHiddenA11y")}
            onPress={() => setDiskTreeShowHidden(!diskTreeShowHidden())}
            class={`h-6 flex-row items-center gap-1.5 rounded-(--radius) border px-2 focus-visible:outline-none ${
              diskTreeShowHidden()
                ? "border-primary/40 bg-accent"
                : "border-border bg-card hover:bg-muted"
            } ${MOTION_CLASSES.hoverWash}`}
          >
            <Icon
              name={diskTreeShowHidden() ? "check" : "eye-off"}
              size={12}
              tone={diskTreeShowHidden() ? "primary" : "muted"}
            />
            <Text class="text-xs text-foreground">{t("diskTree.hiddenFiles")}</Text>
          </BaseButton>

          <BaseButton
            selected={diskTreeApparentSize()}
            accessibilityLabel={t("diskTree.toggleApparentA11y")}
            onPress={() => setDiskTreeApparentSize(!diskTreeApparentSize())}
            class={`h-6 flex-row items-center gap-1.5 rounded-(--radius) border px-2 focus-visible:outline-none ${
              diskTreeApparentSize()
                ? "border-primary/40 bg-accent"
                : "border-border bg-card hover:bg-muted"
            } ${MOTION_CLASSES.hoverWash}`}
          >
            <Icon
              name={diskTreeApparentSize() ? "check" : "file"}
              size={12}
              tone={diskTreeApparentSize() ? "primary" : "muted"}
            />
            <Text class="text-xs text-foreground">{t("diskTree.apparentSize")}</Text>
          </BaseButton>
        </View>

        <View class="flex-row items-center gap-1.5">
          <View class="h-6 flex-row items-center gap-1 rounded-(--radius) border border-border bg-card px-2">
            <Text class="text-xs text-foreground tabular-nums">
              {t("diskTree.depthValue", { depth: diskTreeDepth() })}
            </Text>
            <IconButton
              icon="chevron-down"
              size="xs"
              accessibilityLabel={t("diskTree.decreaseDepthA11y")}
              tooltip={t("diskTree.decreaseDepth")}
              disabled={diskTreeDepth() <= 1}
              onPress={() => setDiskTreeDepth(diskTreeDepth() - 1)}
            />
            <IconButton
              icon="chevron-up"
              size="xs"
              accessibilityLabel={t("diskTree.increaseDepthA11y")}
              tooltip={t("diskTree.increaseDepth")}
              disabled={diskTreeDepth() >= 3}
              onPress={() => setDiskTreeDepth(diskTreeDepth() + 1)}
            />
          </View>

          <Menu
            align="end"
            trigger={
              <BaseButton
                accessibilityLabel={t("diskTree.workersA11y")}
                class={`h-6 flex-row items-center gap-1.5 rounded-(--radius) border border-border bg-card px-2 hover:bg-muted focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
              >
                <Icon name="zap" size={12} tone="muted" />
                <Text class="text-xs text-foreground tabular-nums">
                  {t("diskTree.workerShort", {
                    preset: workerPresetLabel(diskTreeWorkerPreset()),
                    count: resolveDiskTreeWorkers(diskTreeWorkerPreset(), cpuCount),
                  })}
                </Text>
                <Icon name="chevron-down" size={11} tone="muted" />
              </BaseButton>
            }
          >
            <View class="flex-row items-center justify-between gap-4 px-2.5 py-1">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {t("diskTree.scanWorkers")}
              </Text>
              <Text class="text-[11px] text-muted-foreground tabular-nums">
                {t("diskTree.cpusBadge", { count: cpuCount })}
              </Text>
            </View>
            <MenuSeparator />
            <Each of={WORKER_PRESETS} key={(p) => p.id}>
              {(preset) => {
                const count = () => resolveDiskTreeWorkers(preset().id, cpuCount);
                return (
                  <MenuItem
                    label={preset().label()}
                    shortcut={
                      count() === 1
                        ? t("diskTree.workerCountOne")
                        : t("diskTree.workerCountMany", { count: count() })
                    }
                    checked={diskTreeWorkerPreset() === preset().id}
                    onSelect={() => setDiskTreeWorkerPreset(preset().id)}
                  />
                );
              }}
            </Each>
          </Menu>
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
                        {t("diskTree.scanning", { path: props.rootPath })}
                      </Text>
                      <If when={progress()}>
                        {(p) => (
                          <Text class="text-xs text-muted-foreground tabular-nums">
                            {t("diskTree.scanProgress", {
                              files: p().scannedFiles.toLocaleString(),
                              dirs: p().scannedDirs.toLocaleString(),
                              size: formatBytes(p().scannedBytes),
                            })}
                          </Text>
                        )}
                      </If>
                      <Button
                        label={t("diskTree.cancelScan")}
                        variant="outline"
                        size="sm"
                        onPress={cancelCurrentScan}
                      />
                    </>
                  }
                >
                  <Text class="text-sm font-medium text-foreground">
                    {t("diskTree.scanCancelled")}
                  </Text>
                  <Button
                    label={t("diskTree.retryScan")}
                    icon="refresh-cw"
                    variant="outline"
                    size="sm"
                    onPress={triggerRescan}
                  />
                </If>
              }
            >
              <Text class="text-sm font-medium text-destructive">
                {progress()?.error ?? statusMsg() ?? t("diskTree.scanFailed")}
              </Text>
              <Button
                label={t("diskTree.retryScan")}
                icon="refresh-cw"
                variant="outline"
                size="sm"
                onPress={triggerRescan}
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
          handleAccessibilityLabel={t("diskTree.resizeList")}
        >
          {/* Left Panel: Ranked Folders / Files & Largest Files */}
          <ResizablePanel fixed size={360} minSize={260} maxSize={520}>
            <View class="flex-1 min-h-0 border-r border-border bg-card">
              <View class="h-9 shrink-0 flex-row items-center gap-1 border-b border-border px-2.5">
                <View class="flex-1 flex-row items-center gap-0.5 rounded-(--radius) bg-muted/60 p-0.5">
                  <BaseButton
                    selected={listTab() === "items"}
                    accessibilityLabel={t("diskTree.itemsTabA11y")}
                    onPress={() => selectListTab("items")}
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
                      {t("diskTree.itemsTab")}
                    </Text>
                  </BaseButton>
                  <BaseButton
                    selected={listTab() === "largest"}
                    accessibilityLabel={
                      diskTreeMetric() === "files"
                        ? t("diskTree.mostFilesTabA11y")
                        : t("diskTree.largestTabA11y")
                    }
                    onPress={() => selectListTab("largest")}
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
                      {diskTreeMetric() === "files"
                        ? t("diskTree.sortMostFiles")
                        : t("diskTree.largestTab")}
                    </Text>
                  </BaseButton>
                </View>
              </View>

              <View class="h-9 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5">
                <Icon name="search" size={13} tone="muted" />
                <BaseInput
                  ref={(r) => (filterInputRef = r)}
                  testID="disk-tree-filter-input"
                  accessibilityLabel={t("diskTree.filterA11y")}
                  placeholder={t("diskTree.filterPlaceholder")}
                  returnKeyType="search"
                  value={filterQuery()}
                  onChange={({ value }) => setFilterQueryValue(value)}
                  class="flex-1 h-7 bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <If when={isFilterActive()}>
                  <IconButton
                    icon="x"
                    size="xs"
                    accessibilityLabel={t("diskTree.clearFilterA11y")}
                    tooltip={t("common.clearFilter")}
                    onPress={clearFilters}
                  />
                </If>
              </View>

              <View class="flex-1 min-h-0">
                <If
                  when={isFilterActive()}
                  else={
                    <If
                      when={listTab() === "items"}
                  else={
                    <If
                      when={diskTreeMetric() === "files"}
                      else={
                        <If
                          when={(nodeView()?.largestFiles.length ?? 0) > 0}
                          else={
                            <View class="flex-1 py-8 items-center justify-center">
                              <Text class="text-xs text-muted-foreground">
                                {t("diskTree.noFilesFound")}
                              </Text>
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
                              const barColor = () =>
                                CATEGORY_HEX[file().category] ?? CATEGORY_HEX.other;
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
                        when={(nodeView()?.crowdedFolders.length ?? 0) > 0}
                        else={
                          <View class="flex-1 py-8 items-center justify-center">
                            <Text class="text-xs text-muted-foreground">
                              {t("diskTree.noSubfoldersWithFiles")}
                            </Text>
                          </View>
                        }
                      >
                        <List
                          ref={(r) => (crowdedListRef = r)}
                          each={nodeView()?.crowdedFolders ?? []}
                          keyExtractor={(f) => f.path}
                          estimatedItemSize={54}
                          class="flex-1 min-h-0"
                          contentClass="p-2 gap-1"
                        >
                          {(folder) => {
                            const nowSecs = Math.floor(Date.now() / 1000);
                            const barWidth = (): `${number}%` =>
                              `${Math.max(4, Math.round((folder().directFiles / maxCrowdedDirectFiles()) * 100))}%`;
                            const barColor = () =>
                              isAgeSort()
                                ? ageBucket(folder().modifiedSecs, nowSecs).hex
                                : "#3b82f6";
                            return (
                              <DiskCrowdedFolderRow
                                folder={folder()}
                                barWidth={barWidth()}
                                barColor={barColor()}
                                onDrill={() => drillTo(folder().path)}
                                onReveal={() => void revealPathInExplorer(folder().path)}
                                onOpenTerminal={() => openInTerminal(folder().path)}
                                onCopyPath={() => void copyPathsToClipboard([folder().path])}
                                onTrash={() => trashFromAnalyzer(folder().path, folder().name)}
                              />
                            );
                          }}
                        </List>
                      </If>
                    </If>
                  }
                >
                  <If
                    when={(nodeView()?.children.length ?? 0) > 0}
                    else={
                      <View class="flex-1 py-8 items-center justify-center">
                        <Text class="text-xs text-muted-foreground">{t("diskTree.emptyFolder")}</Text>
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
                        const nowSecs = Math.floor(Date.now() / 1000);
                        const metric = () => diskTreeMetric();
                        const ageSorted = () => isAgeSort();
                        const itemWeight = () =>
                          metric() === "files" ? child().fileCount : child().size;
                        const barWidth = (): `${number}%` =>
                          `${Math.max(3, Math.round((itemWeight() / maxChildWeight()) * 100))}%`;
                        const barColor = () =>
                          ageSorted()
                            ? ageBucket(child().modifiedSecs, nowSecs).hex
                            : childColorHex(child().path);
                        const primaryStat = () =>
                          metric() === "files"
                            ? t("diskTree.filesCount", { count: child().fileCount.toLocaleString() })
                            : formatBytes(child().size);
                        const secondaryStat = () =>
                          ageSorted()
                            ? formatRelativeAge(child().modifiedSecs, nowSecs)
                            : `${(child().shareOfParent * 100).toFixed(1)}%`;
                        return (
                          <DiskChildRow
                            item={child()}
                            primaryStat={primaryStat()}
                            secondaryStat={secondaryStat()}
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
                  }
                >
                  <View class="flex-1 min-h-0">
                    <View class="h-7 shrink-0 flex-row items-center justify-between gap-2 border-b border-border bg-muted/35 px-2.5">
                      <Text class="truncate text-[11px] text-muted-foreground tabular-nums">
                        {(searchResult()?.totalMatches ?? 0) === 1
                          ? t("diskTree.matchOne", { size: formatBytes(searchResult()?.totalBytes ?? 0) })
                          : t("diskTree.matchMany", {
                              count: (searchResult()?.totalMatches ?? 0).toLocaleString(),
                              size: formatBytes(searchResult()?.totalBytes ?? 0),
                            })}
                      </Text>
                      <View class="flex-row items-center gap-1.5">
                        <If when={selectedCategory()}>
                          {(cat) => (
                            <View class="rounded-sm bg-accent px-1.5 py-0.5">
                              <Text class="text-[11px] font-medium text-foreground capitalize">
                                {localizedDiskCategoryLabel(cat(), cat())}
                              </Text>
                            </View>
                          )}
                        </If>
                        <BaseButton
                          accessibilityLabel={t("diskTree.resetFiltersA11y")}
                          onPress={clearFilters}
                          class="rounded-sm px-1.5 py-0.5 hover:bg-muted focus-visible:outline-none"
                        >
                          <Text class="text-[11px] text-primary">{t("common.clear")}</Text>
                        </BaseButton>
                      </View>
                    </View>
                    <If
                      when={(searchResult()?.items.length ?? 0) > 0}
                      else={
                        <View class="flex-1 gap-2 py-8 items-center justify-center">
                          <Text class="text-xs text-muted-foreground">
                            {t("diskTree.noMatchingFiles")}
                          </Text>
                          <Button
                            label={t("common.clearFilter")}
                            variant="outline"
                            size="xs"
                            onPress={clearFilters}
                          />
                        </View>
                      }
                    >
                      <List
                        each={searchResult()?.items ?? []}
                        keyExtractor={(f) => f.path}
                        estimatedItemSize={54}
                        class="flex-1 min-h-0"
                        contentClass="p-2 gap-1"
                      >
                        {(file) => {
                          const barWidth = (): `${number}%` =>
                            `${Math.max(4, Math.round((file().size / maxSearchResultSize()) * 100))}%`;
                          const barColor = () =>
                            CATEGORY_HEX[file().category] ?? CATEGORY_HEX.other;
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
                  </View>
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
                        {t("diskTree.emptyFolderZero")}
                      </Text>
                    </View>
                  }
                >
                  <Each of={[treemapTreeKey()]} key={(k) => k}>
                    {() => (
                      <ContextMenu
                        class="flex-1 min-h-0"
                        onOpenChange={(open) => {
                          if (open) contextRow.set(hoveredRow());
                        }}
                        trigger={
                          <Plot
                            data={treemapRows()}
                            colorScale={{
                              type: "ordinal",
                              domain: PALETTE_DOMAIN,
                              range: PALETTE_RANGE,
                            }}
                            accessibilityLabel={t("diskTree.treemapA11y", { path: focusedPath() })}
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
                          when={contextRow()}
                          else={
                            <>
                              <If when={canStepUp()}>
                                <MenuItem
                                  label={t("diskTree.upToParentMenu")}
                                  icon="arrow-up"
                                  shortcut="Backspace"
                                  onSelect={goParentNode}
                                />
                              </If>
                              <MenuItem
                                label={t("diskTree.openFolderInApp")}
                                icon="external-link"
                                onSelect={() => openNewTab(focusedPath())}
                              />
                              <MenuItem
                                label={t("diskTree.openFolderInTerminal")}
                                icon="terminal"
                                shortcut="Ctrl+`"
                                onSelect={() => openInTerminal(focusedPath())}
                              />
                              <MenuItem
                                label={t("common.copyFolderPath")}
                                icon="copy"
                                onSelect={() => void copyPathsToClipboard([focusedPath()])}
                              />
                              <MenuSeparator />
                              <MenuItem
                                label={t("diskTree.rescan")}
                                icon="refresh-cw"
                                shortcut="F5"
                                onSelect={triggerRescan}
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
                                      onSelect={() => drillTo(row().drillPath)}
                                    />
                                  </If>
                                  <MenuItem
                                    label={t("diskTree.openFolderInApp")}
                                    icon="external-link"
                                    onSelect={() => openNewTab(row().path || focusedPath())}
                                  />
                                  <MenuItem
                                    label={t("diskTree.openFolderInTerminal")}
                                    icon="terminal"
                                    onSelect={() => openInTerminal(row().path || focusedPath())}
                                  />
                                  <MenuItem
                                    label={t("diskTree.rescan")}
                                    icon="refresh-cw"
                                    shortcut="F5"
                                    onSelect={triggerRescan}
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
                                    onSelect={() => drillTo(row().drillPath)}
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
                                        : (FileSystem.parentDir(row().path) ?? focusedPath()),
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
                                  onSelect={() => trashFromAnalyzer(row().path, row().name)}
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
                  when={isAgeSort()}
                  else={
                    <View class="flex-row items-center gap-1.5 overflow-hidden">
                      <Each
                        of={(nodeView()?.categories ?? []).slice(0, 5)}
                        key={(cat) => cat.category}
                      >
                        {(cat) => {
                          const isSelected = () => selectedCategory() === cat().category;
                          const catLabel = () => localizedDiskCategoryLabel(cat().category, cat().label);
                          return (
                            <BaseButton
                              selected={isSelected()}
                              accessibilityLabel={t("diskTree.filterCategoryA11y", { label: catLabel() })}
                              onPress={() => toggleCategoryFilter(cat().category)}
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
                    <Each of={[...AGE_PALETTE]} key={(b) => b.key}>
                      {(bucket) => (
                        <View class="flex-row items-center gap-1.5 shrink-0">
                          <View
                            style={{ backgroundColor: bucket().hex }}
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
  primaryStat: string;
  secondaryStat: string;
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
            props.item.isDir
              ? t("diskTree.drillIntoA11y", { name: props.item.name })
              : props.item.name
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
              {props.primaryStat}
            </Text>
            <Text class="w-12 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
              {props.secondaryStat}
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
          label={t("diskTree.drillIntoFolder")}
          icon="folder-open"
          onSelect={props.onDrill}
        />
      </If>
      <MenuItem
        label={t("diskTree.revealInApp")}
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label={t("diskTree.openInTerminal")}
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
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
        label={t("diskTree.revealInApp")}
        icon="external-link"
        onSelect={props.onReveal}
      />
      <MenuItem
        label={t("diskTree.openFolderInTerminal")}
        icon="terminal"
        onSelect={props.onOpenTerminal}
      />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}

function DiskCrowdedFolderRow(props: {
  folder: CrowdedFolderItem;
  barWidth: `${number}%`;
  barColor: string;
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
          accessibilityLabel={props.folder.name}
          onPress={props.onDrill}
          class={`gap-1 rounded-(--radius) px-2 py-1.5 hover:bg-muted active:bg-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
        >
          <View class="flex-row items-center gap-2">
            <Icon name="folder" size={14} tone="folder" />
            <View class="flex-1 min-w-0">
              <Text class="truncate text-xs font-medium text-foreground">
                {props.folder.name}
              </Text>
              <Text class="truncate text-[11px] text-muted-foreground">
                {props.folder.parentPath}
              </Text>
            </View>
            <View class="shrink-0 items-end">
              <Text class="text-xs text-foreground tabular-nums">
                {t("diskTree.filesCount", { count: props.folder.directFiles.toLocaleString() })}
              </Text>
              <Text class="text-[11px] text-muted-foreground tabular-nums">
                {formatBytes(props.folder.size)}
              </Text>
            </View>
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
      <MenuItem label={t("diskTree.drillIntoFolder")} icon="folder-open" onSelect={props.onDrill} />
      <MenuItem label={t("diskTree.revealInApp")} icon="external-link" onSelect={props.onReveal} />
      <MenuItem label={t("diskTree.openInTerminal")} icon="terminal" onSelect={props.onOpenTerminal} />
      <MenuItem label={t("common.copyPath")} icon="copy" onSelect={props.onCopyPath} />
      <MenuSeparator />
      <MenuItem
        label={t("common.moveToRecycleBin")}
        icon="trash-2"
        destructive
        onSelect={props.onTrash}
      />
    </ContextMenu>
  );
}
