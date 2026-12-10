import type { ViewRef } from "nsh";
import { batch, cleanup, computed, effect, keymap, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FileSystem } from "explorer-fs";
import type { DriveInfo } from "os-shell";
import { folderTitleFromPath, formatBytes, quickAccessIcon } from "../format";
import { localizedDriveLabel, localizedQuickAccessLabel, localizedTagLabel, t } from "../i18n";
import {
  activeDialog,
  activePane,
  applyUpdateNow,
  availableUpdate,
  cancelFileDrag,
  cloudDrives,
  currentPath,
  customFavorites,
  diskTreeEnabled,
  downloadAvailableUpdate,
  drives,
  FAVORITES_DROP_SENTINEL,
  fileTagsEnabled,
  finishFileDrag,
  HOME_VIEW_PATH,
  hoveredDropTarget,
  importDroppedFiles,
  isDraggingFolders,
  isDropTargetHovered,
  isFavorite,
  isFileDragFromSidebar,
  isHomeView,
  isSettingsView,
  isTrashView,
  keyboardZone,
  launcherOpen,
  moveSidebarShortcut,
  navigate,
  openDiskTree,
  openExplorerWindow,
  openInTerminal,
  openNewTab,
  openSettings,
  openTrash,
  openUpdateDownloadPage,
  pinDroppedFolders,
  propertiesEntry,
  quickGridItems,
  quickLookEntry,
  registerDropTarget,
  removeFavorite,
  setKeyboardZone,
  settingsOpen,
  showHidden,
  startFileDrag,
  TAG_COLORS,
  tagCounts,
  tagDroppedUrisWithColor,
  TAGS_TAB_DROP_SENTINEL,
  tagViewPath,
  toggleFavorite,
  TRASH_VIEW_PATH,
  unregisterDropTarget,
  updateFileDrag,
  updateProgressPercent,
  updateStatus,
  windowBackdrop,
  wslDistros,
  type FavoriteFolder,
  type ShortcutZone,
  type TagColor,
} from "../store";
import { requestSettingsSection } from "./settings/settingsShared";
import {
  ContextMenu,
  Icon,
  type IconTone,
  MenuItem,
  MenuSeparator,
  MOTION_CLASSES,
  ProgressBar,
  Separator,
  Text,
  TooltipBubble,
  TruncatedText,
} from "../ui";

const LOADING_SUFFIX = "::__loading";

interface ActiveDrag {
  zone: ShortcutZone;
  item: FavoriteFolder;
  x: number;
  y: number;
}

interface DropTarget {
  zone: ShortcutZone;
  index: number;
}

interface MeasuredRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MeasuredItemRect extends MeasuredRect {
  zone: ShortcutZone;
  index: number;
  path: string;
}

function quickTone(id?: string): IconTone {
  switch (id) {
    case "desktop":
      return "primary";
    case "downloads":
      return "success";
    case "documents":
      return "code";
    case "pictures":
      return "archive";
    case "music":
      return "media";
    case "videos":
      return "destructive";
    default:
      return "folder";
  }
}

function cloudTone(provider: string): IconTone {
  switch (provider) {
    case "onedrive":
    case "icloud":
    case "dropbox":
    case "baidu":
      return "primary";
    case "google-drive":
    case "synology":
      return "success";
    case "proton":
    case "nextcloud":
    case "owncloud":
    case "aliyun":
      return "code";
    case "mega":
    case "nutstore":
      return "archive";
    default:
      return "primary";
  }
}

function pointInRect(x: number, y: number, r: MeasuredRect): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function SectionHeader(props: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  onPressTitle?: () => void;
  toggleTestID?: string;
  titleTestID?: string;
}) {
  return (
    <If
      when={Boolean(props.onPressTitle)}
      else={
        <BaseButton
          accessibilityLabel={t("sidebar.section", { title: props.title })}
          onPress={props.onToggle}
          class={`h-7 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-2 hover:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon
            name={props.expanded ? "chevron-down" : "chevron-right"}
            size={12}
            tone="muted"
          />
          <Text class="text-xs font-semibold text-muted-foreground">{props.title}</Text>
        </BaseButton>
      }
    >
      <View
        class={`h-7 flex-1 flex-row items-stretch rounded-(--radius) border border-transparent hover:bg-sidebar-accent active:bg-accent ${MOTION_CLASSES.hoverWash}`}
      >
        <BaseButton
          testID={props.toggleTestID}
          accessibilityLabel={t("sidebar.section", { title: props.title })}
          onPress={props.onToggle}
          class="w-6 shrink-0 items-center justify-center ps-1 focus-visible:outline-none"
        >
          <View class="size-4 items-center justify-center rounded-sm hover:bg-muted">
            <Icon
              name={props.expanded ? "chevron-down" : "chevron-right"}
              size={12}
              tone="muted"
            />
          </View>
        </BaseButton>
        <BaseButton
          testID={props.titleTestID}
          accessibilityLabel={props.title}
          onPress={() => props.onPressTitle?.()}
          class="flex-1 min-w-0 flex-row items-center ps-0.5 pe-2 focus-visible:outline-none"
        >
          <Text class="text-xs font-semibold text-muted-foreground">{props.title}</Text>
        </BaseButton>
      </View>
    </If>
  );
}

function SidebarShortcutsKeymap(props: {
  focusedPath: () => string | null;
  setFocusedPath: (path: string | null) => void;
}) {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

  const stepList = (items: FavoriteFolder[], delta: number) => {
    if (items.length === 0) return;
    const anchor = props.focusedPath() ?? currentPath();
    const cur = norm(anchor);
    const idx = items.findIndex((item) => norm(item.path) === cur);
    const nextIdx =
      idx === -1
        ? delta >= 0
          ? 0
          : items.length - 1
        : Math.max(0, Math.min(items.length - 1, idx + delta));
    const target = items[nextIdx];
    if (target) props.setFocusedPath(target.path);
  };

  const jumpToEdge = (items: FavoriteFolder[], edge: "first" | "last") => {
    if (items.length === 0) return;
    const target = edge === "first" ? items[0] : items[items.length - 1];
    if (target) props.setFocusedPath(target.path);
  };

  const openFocused = () => {
    const target = props.focusedPath();
    if (target) {
      navigate(target, undefined, { keepZone: true });
    }
  };

  keymap.bind(
    {
      up: () => {
        if (keyboardZone() === "sidebar-favorites") {
          stepList(customFavorites(), -1);
        } else if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), -3);
        }
      },
      down: () => {
        if (keyboardZone() === "sidebar-favorites") {
          stepList(customFavorites(), 1);
        } else if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), 3);
        }
      },
      left: () => {
        if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), -1);
        }
      },
      right: () => {
        if (keyboardZone() === "sidebar-grid") {
          stepList(quickGridItems(), 1);
        }
      },
    },
    { when: "notEditing", repeat: true, overFocused: true },
  );

  keymap.bind(
    {
      home: () => {
        if (keyboardZone() === "sidebar-favorites") {
          jumpToEdge(customFavorites(), "first");
        } else if (keyboardZone() === "sidebar-grid") {
          jumpToEdge(quickGridItems(), "first");
        }
      },
      end: () => {
        if (keyboardZone() === "sidebar-favorites") {
          jumpToEdge(customFavorites(), "last");
        } else if (keyboardZone() === "sidebar-grid") {
          jumpToEdge(quickGridItems(), "last");
        }
      },
      enter: () => openFocused(),
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );

  return null;
}

interface VisibleTreeRow {
  id: string;
  label: string;
  depth: number;
  parentId: string | null;
  folder: boolean;
  disabled?: boolean;
}

function SidebarTreeKeymap(props: {
  rows: () => VisibleTreeRow[];
  getSelected: () => string;
  setSelected: (id: string) => void;
  isExpanded: (id: string) => boolean;
  setExpanded: (id: string, open: boolean) => void;
}) {
  const navigable = () => props.rows().filter((r) => !r.disabled);

  const step = (delta: number) => {
    const list = navigable();
    if (list.length === 0) return;
    const cur = props.getSelected().replace(/[\\/]+$/, "").toLowerCase();
    const idx = list.findIndex((r) => r.id.replace(/[\\/]+$/, "").toLowerCase() === cur);
    const next = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    props.setSelected(list[next].id);
  };

  const jump = (edge: "first" | "last") => {
    const list = navigable();
    if (list.length === 0) return;
    props.setSelected(edge === "first" ? list[0].id : list[list.length - 1].id);
  };

  const currentRow = () => {
    const cur = props.getSelected().replace(/[\\/]+$/, "").toLowerCase();
    return navigable().find((r) => r.id.replace(/[\\/]+$/, "").toLowerCase() === cur) ?? null;
  };

  keymap.bind(
    {
      up: () => step(-1),
      down: () => step(1),
    },
    { when: "notEditing", repeat: true, overFocused: true },
  );

  keymap.bind(
    {
      home: () => jump("first"),
      end: () => jump("last"),
      right: () => {
        const row = currentRow();
        if (!row) return;
        if (row.folder && !props.isExpanded(row.id)) {
          props.setExpanded(row.id, true);
        } else if (row.folder) {
          const list = navigable();
          const idx = list.findIndex((r) => r.id === row.id);
          const child = idx >= 0 ? list[idx + 1] : undefined;
          if (child && child.parentId === row.id) {
            props.setSelected(child.id);
          }
        }
      },
      left: () => {
        const row = currentRow();
        if (!row) return;
        if (row.folder && props.isExpanded(row.id)) {
          props.setExpanded(row.id, false);
        } else if (row.parentId) {
          props.setSelected(row.parentId);
        }
      },
      enter: () => {
        const target = props.getSelected();
        if (target && !target.endsWith(LOADING_SUFFIX)) {
          navigate(target, undefined, { keepZone: true });
        }
      },
    },
    { when: "notEditing", forFocus: true, overFocused: true },
  );

  return null;
}

export function Sidebar() {
  const favoritesOpen = signal(true);
  const favTab = signal<"favorites" | "tags">("favorites");
  const cloudOpen = signal(true);
  const drivesOpen = signal(true);
  const wslOpen = signal(true);
  const subdirsByPath = signal<Record<string, { name: string; path: string }[]>>({});
  const expandedIds = signal<string[]>([]);
  const focusedShortcutPath = signal<string | null>(null);
  const treeSelectedId = signal<string>(currentPath());
  const loadingPaths = new Set<string>();

  // Keep This PC tree selection aligned with currentPath when navigating from outside the tree.
  effect(() => {
    const path = currentPath();
    if (keyboardZone() !== "sidebar-tree") {
      treeSelectedId.set(path);
    }
  });

  // Drag-and-drop state for reordering within & between Icon Grid and Favorites
  const dragState = signal<ActiveDrag | null>(null);
  const dropTarget = signal<DropTarget | null>(null);
  const itemRefs = new Map<string, ViewRef>();
  let gridZoneRef: ViewRef | undefined;
  let favZoneRef: ViewRef | undefined;
  let measuredItems: MeasuredItemRect[] = [];
  let measuredGridZone: MeasuredRect | null = null;
  let measuredFavZone: MeasuredRect | null = null;

  const normalize = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const refKey = (zone: ShortcutZone, path: string) => `${zone}::${normalize(path)}`;

  const setItemRef = (zone: ShortcutZone, path: string, ref: ViewRef | undefined) => {
    const key = refKey(zone, path);
    const dropId = `sidebar-${key}`;
    if (ref) {
      itemRefs.set(key, ref);
      registerDropTarget({
        id: dropId,
        kind: "sidebar",
        priority: 20,
        ref,
        getDestPath: () => path,
        getLabel: () => folderTitleFromPath(path),
      });
    } else {
      itemRefs.delete(key);
      unregisterDropTarget(dropId);
    }
  };

  const captureMeasurements = async () => {
    const gridList = quickGridItems();
    const favList = customFavorites();
    const nextItems: MeasuredItemRect[] = [];

    const jobs: Promise<void>[] = [];
    if (gridZoneRef) {
      jobs.push(
        gridZoneRef
          .measure()
          .then((m) => {
            measuredGridZone = m
              ? {
                  x: m.pagePosition.x,
                  y: m.pagePosition.y,
                  w: m.bounds.size.width,
                  h: m.bounds.size.height,
                }
              : null;
          })
          .catch(() => {}),
      );
    } else {
      measuredGridZone = null;
    }

    if (favZoneRef) {
      jobs.push(
        favZoneRef
          .measure()
          .then((m) => {
            measuredFavZone = m
              ? {
                  x: m.pagePosition.x,
                  y: m.pagePosition.y,
                  w: m.bounds.size.width,
                  h: m.bounds.size.height,
                }
              : null;
          })
          .catch(() => {}),
      );
    } else {
      measuredFavZone = null;
    }

    gridList.forEach((item, index) => {
      const r = itemRefs.get(refKey("grid", item.path));
      if (!r) return;
      jobs.push(
        r
          .measure()
          .then((m) => {
            if (m) {
              nextItems.push({
                zone: "grid",
                index,
                path: item.path,
                x: m.pagePosition.x,
                y: m.pagePosition.y,
                w: m.bounds.size.width,
                h: m.bounds.size.height,
              });
            }
          })
          .catch(() => {}),
      );
    });

    favList.forEach((item, index) => {
      const r = itemRefs.get(refKey("favorites", item.path));
      if (!r) return;
      jobs.push(
        r
          .measure()
          .then((m) => {
            if (m) {
              nextItems.push({
                zone: "favorites",
                index,
                path: item.path,
                x: m.pagePosition.x,
                y: m.pagePosition.y,
                w: m.bounds.size.width,
                h: m.bounds.size.height,
              });
            }
          })
          .catch(() => {}),
      );
    });

    await Promise.all(jobs);
    measuredItems = nextItems;
  };

  const computeDropTarget = (x: number, y: number): DropTarget | null => {
    for (const rect of measuredItems) {
      if (pointInRect(x, y, rect)) {
        return { zone: rect.zone, index: rect.index };
      }
    }
    if (measuredGridZone && pointInRect(x, y, measuredGridZone)) {
      return { zone: "grid", index: quickGridItems().length };
    }
    if (measuredFavZone && pointInRect(x, y, measuredFavZone)) {
      return { zone: "favorites", index: customFavorites().length };
    }
    return null;
  };

  const startDrag = (
    zone: ShortcutZone,
    item: FavoriteFolder,
    pageX: number,
    pageY: number,
    copyMode = false,
  ) => {
    if (!favoritesOpen()) favoritesOpen.set(true);
    dragState.set({ zone, item, x: pageX, y: pageY });
    dropTarget.set(null);
    startFileDrag(
      [item.path],
      localizedQuickAccessLabel(item.id, item.label),
      activePane(),
      pageX,
      pageY,
      copyMode,
      [item.path],
      { fromSidebarShortcut: true },
    );
    // Defer one tick so empty drop zones mount before measuring
    setTimeout(() => {
      void captureMeasurements();
    }, 0);
  };

  const updateDrag = (pageX: number, pageY: number, copyMode = false) => {
    const cur = dragState();
    if (!cur) return;
    dragState.set({ ...cur, x: pageX, y: pageY });
    updateFileDrag(pageX, pageY, copyMode);
    const hoveredKind = hoveredDropTarget()?.kind;
    if (hoveredKind === "tag" || hoveredKind === "tags-tab") {
      dropTarget.set(null);
    } else {
      dropTarget.set(computeDropTarget(pageX, pageY));
    }
  };

  const finishDrag = () => {
    const cur = dragState();
    const sidebarTarget = dropTarget();
    const globalTarget = hoveredDropTarget();
    dragState.set(null);
    dropTarget.set(null);
    measuredItems = [];
    if (
      globalTarget &&
      globalTarget.kind !== "favorites" &&
      globalTarget.kind !== "sidebar" &&
      globalTarget.kind !== "tags-tab"
    ) {
      finishFileDrag();
      return;
    }
    if (cur && sidebarTarget) {
      cancelFileDrag();
      moveSidebarShortcut(cur.zone, cur.item.path, sidebarTarget.zone, sidebarTarget.index);
      return;
    }
    finishFileDrag();
  };

  const cancelDrag = () => {
    dragState.set(null);
    dropTarget.set(null);
    measuredItems = [];
    cancelFileDrag();
  };

  const isDraggingItem = (zone: ShortcutZone, path: string) => {
    const cur = dragState();
    return cur !== null && cur.zone === zone && normalize(cur.item.path) === normalize(path);
  };

  const isDropSlot = (zone: ShortcutZone, index: number) => {
    const t = dropTarget();
    return t !== null && t.zone === zone && t.index === index;
  };

  const driveByPath = computed<Record<string, DriveInfo>>(() => {
    const map: Record<string, DriveInfo> = {};
    for (const d of drives()) {
      map[d.path] = d;
    }
    return map;
  });

  const loadChildren = async (dirPath: string) => {
    if (dirPath.endsWith(LOADING_SUFFIX)) return;
    if (subdirsByPath()[dirPath] !== undefined || loadingPaths.has(dirPath)) return;
    loadingPaths.add(dirPath);
    try {
      const listing = await FileSystem.listDir(dirPath, showHidden());
      const dirs = listing.entries
        .filter((e) => e.isDir)
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
        )
        .map((e) => ({ name: e.name, path: e.path }));
      subdirsByPath.update((map) => ({ ...map, [dirPath]: dirs }));
    } catch {
      subdirsByPath.update((map) => ({ ...map, [dirPath]: [] }));
    } finally {
      loadingPaths.delete(dirPath);
    }
  };

  const setExpanded = (dirPath: string, open: boolean) => {
    const currentlyOpen = expandedIds().includes(dirPath);
    if (open && !currentlyOpen) {
      expandedIds.update((list) => [...list, dirPath]);
      void loadChildren(dirPath);
    } else if (!open && currentlyOpen) {
      expandedIds.update((list) => list.filter((id) => id !== dirPath));
    }
  };

  const toggleExpand = (dirPath: string) => {
    setExpanded(dirPath, !expandedIds().includes(dirPath));
  };

  const visibleTreeRows = computed<VisibleTreeRow[]>(() => {
    const expandedSet = new Set(expandedIds());
    const subdirs = subdirsByPath();
    const out: VisibleTreeRow[] = [];

    const visit = (path: string, label: string, depth: number, parentId: string | null) => {
      const loaded = subdirs[path];
      const hasChildren = depth < 8 && (loaded === undefined || loaded.length > 0);
      out.push({ id: path, label, depth, parentId, folder: hasChildren });
      if (!hasChildren || !expandedSet.has(path)) return;
      if (loaded === undefined) {
        out.push({
          id: `${path}${LOADING_SUFFIX}`,
          label: t("common.loading"),
          depth: depth + 1,
          parentId: path,
          folder: false,
          disabled: true,
        });
        return;
      }
      for (const child of loaded) {
        visit(child.path, child.name, depth + 1, path);
      }
    };

    const home = FileSystem.homeDir();
    const homeName = home.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || t("common.home");
    visit(home, homeName, 0, null);
    for (const d of drives()) {
      visit(d.path, localizedDriveLabel(d.label), 0, null);
    }
    return out;
  });

  // Chunk quickGridItems into rows of 3 so any count (0..N) lays out cleanly
  const gridRows = computed(() => {
    const items = quickGridItems();
    const rows: { rowIndex: number; items: { item: FavoriteFolder; index: number }[] }[] = [];
    for (let i = 0; i < items.length; i += 3) {
      rows.push({
        rowIndex: i / 3,
        items: items.slice(i, i + 3).map((item, offset) => ({ item, index: i + offset })),
      });
    }
    return rows;
  });

  const extDropFolder = signal<string | null>(null);
  const extDropFavorites = signal(false);
  const extDropTag = signal<TagColor | null>(null);
  const extDragOverSidebar = signal(false);

  const FAVORITES_DROP_ID = "sidebar:favorites";
  const FAV_TAB_DROP_ID = "sidebar:fav-tab";
  const TAGS_TAB_DROP_ID = "sidebar:tags-tab";
  const draggingFolders = () => !isFileDragFromSidebar() && isDraggingFolders();
  const internalFavDropHovered = () =>
    isDropTargetHovered(FAVORITES_DROP_ID) || isDropTargetHovered(FAV_TAB_DROP_ID);

  const showGridZone = () => quickGridItems().length > 0 || dragState()?.zone === "favorites";
  const activeFavTab = () => (fileTagsEnabled() ? favTab() : "favorites");
  const totalTaggedCount = () => {
    const counts = tagCounts();
    return TAG_COLORS.reduce((sum, t) => sum + counts[t.id], 0);
  };
  const showFavZone = () =>
    customFavorites().length > 0 ||
    fileTagsEnabled() ||
    dragState()?.zone === "grid" ||
    extDropFavorites() ||
    extDragOverSidebar() ||
    draggingFolders();

  effect(() => {
    if (!showFavZone() || activeFavTab() !== "favorites") {
      unregisterDropTarget(FAVORITES_DROP_ID);
    } else if (favZoneRef) {
      registerDropTarget({
        id: FAVORITES_DROP_ID,
        kind: "favorites",
        priority: 15,
        ref: favZoneRef,
        getDestPath: () => FAVORITES_DROP_SENTINEL,
        getLabel: () => t("common.favorites"),
      });
    }
  });

  effect(() => {
    if (!showFavZone() || !fileTagsEnabled()) {
      unregisterDropTarget(FAV_TAB_DROP_ID);
      unregisterDropTarget(TAGS_TAB_DROP_ID);
    }
  });

  let tabSwitchTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTabSwitchTimer = () => {
    if (tabSwitchTimer !== null) {
      clearTimeout(tabSwitchTimer);
      tabSwitchTimer = null;
    }
  };

  effect(() => {
    const overFavTab = isDropTargetHovered(FAV_TAB_DROP_ID);
    const overTagsTab = isDropTargetHovered(TAGS_TAB_DROP_ID);
    clearTabSwitchTimer();
    if (overFavTab && (favTab() !== "favorites" || !favoritesOpen())) {
      tabSwitchTimer = setTimeout(() => {
        tabSwitchTimer = null;
        if (isDropTargetHovered(FAV_TAB_DROP_ID)) {
          favTab.set("favorites");
          favoritesOpen.set(true);
        }
      }, 320);
    } else if (overTagsTab && (favTab() !== "tags" || !favoritesOpen())) {
      tabSwitchTimer = setTimeout(() => {
        tabSwitchTimer = null;
        if (isDropTargetHovered(TAGS_TAB_DROP_ID)) {
          favTab.set("tags");
          favoritesOpen.set(true);
        }
      }, 320);
    }
  });

  cleanup(() => {
    clearTabSwitchTimer();
    unregisterDropTarget(FAVORITES_DROP_ID);
    unregisterDropTarget(FAV_TAB_DROP_ID);
    unregisterDropTarget(TAGS_TAB_DROP_ID);
  });

  const sidebarOverlaysIdle = () =>
    !activeDialog() &&
    !settingsOpen() &&
    !quickLookEntry() &&
    !propertiesEntry() &&
    !launcherOpen();

  const sidebarShortcutKeysActive = () =>
    sidebarOverlaysIdle() &&
    (keyboardZone() === "sidebar-favorites" || keyboardZone() === "sidebar-grid");

  const sidebarTreeEnterActive = () =>
    sidebarOverlaysIdle() && keyboardZone() === "sidebar-tree";

  const isShortcutCursor = (zone: "sidebar-favorites" | "sidebar-grid", path: string) =>
    keyboardZone() === zone &&
    focusedShortcutPath() !== null &&
    normalize(focusedShortcutPath()!) === normalize(path);

  return (
    <View
      onFileDragEnter={() => extDragOverSidebar.set(true)}
      onFileDragLeave={() => extDragOverSidebar.set(false)}
      onFileDrop={() => extDragOverSidebar.set(false)}
      class={windowBackdrop() !== "none" ? "flex-1 bg-sidebar/45" : "flex-1 bg-sidebar"}
    >
      <If when={sidebarShortcutKeysActive()}>
        <SidebarShortcutsKeymap
          focusedPath={() => focusedShortcutPath()}
          setFocusedPath={(p) => focusedShortcutPath.set(p)}
        />
      </If>
      <If when={sidebarTreeEnterActive()}>
        <SidebarTreeKeymap
          rows={() => visibleTreeRows()}
          getSelected={() => treeSelectedId()}
          setSelected={(id) => treeSelectedId.set(id)}
          isExpanded={(id) => expandedIds().includes(id)}
          setExpanded={setExpanded}
        />
      </If>
      <Scroll class="flex-1" contentClass="p-2 gap-2.5">
        {/* Arke-style Home pill button */}
        <BaseButton
          selected={isHomeView(currentPath())}
          accessibilityLabel={t("common.home")}
          onPress={() => navigate(HOME_VIEW_PATH)}
          class={`h-9 flex-row items-center gap-2.5 rounded-lg px-3 hover:bg-sidebar-accent active:bg-accent selected:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon
            name="home"
            size={16}
            tone={isHomeView(currentPath()) ? "primary" : "folder"}
          />
          <Text
            class={`text-sm ${
              isHomeView(currentPath())
                ? "font-semibold text-foreground"
                : "text-sidebar-foreground"
            }`}
          >
            {t("common.home")}
          </Text>
        </BaseButton>

        {/* Draggable Quick Access Icon Grid (3 per row, interoperable with Favorites below) */}
        <If when={showGridZone()}>
          <View
            ref={(r) => (gridZoneRef = r)}
            testID="sidebar-quick-grid"
            class={`gap-1 rounded-lg p-0.5 ${
              dropTarget()?.zone === "grid" ? "bg-accent/35" : ""
            }`}
          >
            <If
              when={gridRows().length > 0}
              else={
                <View class="h-12 items-center justify-center rounded-(--radius) border border-dashed border-primary/50">
                  <Text class="text-xs text-muted-foreground">{t("sidebar.dropPinIcon")}</Text>
                </View>
              }
            >
              <Each of={gridRows()} key={(row) => String(row.rowIndex)}>
                {(row) => (
                  <View class="flex-row gap-1">
                    <Each of={row().items} key={(cell) => cell.item.path}>
                      {(cell) => {
                        const active = () =>
                          normalize(currentPath()) === normalize(cell().item.path);
                        const dragging = () => isDraggingItem("grid", cell().item.path);
                        const targeted = () =>
                          isDropSlot("grid", cell().index) ||
                          extDropFolder() === cell().item.path ||
                          isDropTargetHovered(`sidebar-${refKey("grid", cell().item.path)}`);
                        return (
                          <View
                            ref={(r) => setItemRef("grid", cell().item.path, r)}
                            onMoveShouldSetResponder={(_e, g) => Math.hypot(g.dx, g.dy) > 8}
                            onResponderGrant={(e) => {
                              startDrag(
                                "grid",
                                cell().item,
                                e.pageX,
                                e.pageY,
                                Boolean(e.modifiers?.control),
                              );
                              return true;
                            }}
                            onResponderMove={(e) =>
                              updateDrag(e.pageX, e.pageY, Boolean(e.modifiers?.control))
                            }
                            onResponderRelease={finishDrag}
                            onResponderTerminate={cancelDrag}
                            onFileDragEnter={() => extDropFolder.set(cell().item.path)}
                            onFileDragLeave={() => {
                              if (extDropFolder() === cell().item.path) extDropFolder.set(null);
                            }}
                            onFileDrop={(e) => {
                              extDropFolder.set(null);
                              importDroppedFiles(e.uris, cell().item.path);
                            }}
                            class={`flex-1 min-w-0 rounded-(--radius) ${
                              dragging() ? "opacity-40" : ""
                            } ${targeted() ? "border border-primary bg-accent/60" : ""}`}
                          >
                            <ContextMenu
                              trigger={
                                <BaseButton
                                  selected={active()}
                                  accessibilityLabel={localizedQuickAccessLabel(cell().item.id, cell().item.label)}
                                  onPress={() => {
                                    batch(() => {
                                      focusedShortcutPath.set(cell().item.path);
                                      setKeyboardZone("sidebar-grid");
                                      navigate(cell().item.path, undefined, { keepZone: true });
                                    });
                                  }}
                                  class={`w-full items-center justify-center gap-1 rounded-(--radius) border py-2 focus-visible:outline-none ${
                                    active()
                                      ? isShortcutCursor("sidebar-grid", cell().item.path)
                                        ? "border-primary/70 bg-accent"
                                        : "border-transparent bg-accent"
                                      : isShortcutCursor("sidebar-grid", cell().item.path)
                                        ? "border-primary/70 bg-sidebar-accent"
                                        : "border-transparent hover:bg-sidebar-accent active:bg-accent"
                                  } ${MOTION_CLASSES.hoverWash}`}
                                >
                                  <Icon
                                    name={quickAccessIcon(cell().item.id ?? "folder")}
                                    size={18}
                                    tone={quickTone(cell().item.id)}
                                  />
                                  <Text class="truncate text-xs text-sidebar-foreground">
                                    {localizedQuickAccessLabel(cell().item.id, cell().item.label)}
                                  </Text>
                                </BaseButton>
                              }
                            >
                              <MenuItem
                                label={t("common.open")}
                                icon="folder"
                                onSelect={() => navigate(cell().item.path)}
                              />
                              <MenuItem
                                label={t("common.openInNewTab")}
                                icon="plus"
                                onSelect={() => openNewTab(cell().item.path)}
                              />
                              <MenuSeparator />
                              <MenuItem
                                label={t("sidebar.moveToFavorites")}
                                icon="pin"
                                onSelect={() =>
                                  moveSidebarShortcut(
                                    "grid",
                                    cell().item.path,
                                    "favorites",
                                    customFavorites().length,
                                  )
                                }
                              />
                            </ContextMenu>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </If>
          </View>
        </If>

        <Separator class="my-0" />

        {/* Draggable Favorites / Tags Tabbed Section */}
        <If when={showFavZone()}>
          <View
            testID="sidebar-favorites-drop"
            ref={(r) => {
              favZoneRef = r;
              if (activeFavTab() === "favorites") {
                registerDropTarget({
                  id: FAVORITES_DROP_ID,
                  kind: "favorites",
                  priority: 15,
                  ref: r,
                  getDestPath: () => FAVORITES_DROP_SENTINEL,
                  getLabel: () => t("common.favorites"),
                });
              }
            }}
            onFileDragEnter={() => {
              if (activeFavTab() === "favorites") extDropFavorites.set(true);
            }}
            onFileDragLeave={() => extDropFavorites.set(false)}
            onFileDrop={(e) => {
              extDropFavorites.set(false);
              if (activeFavTab() === "favorites") {
                void pinDroppedFolders(e.uris);
              }
            }}
            class={`gap-0.5 rounded-lg p-0.5 ${
              dropTarget()?.zone === "favorites" || extDropFavorites() || internalFavDropHovered()
                ? "border border-dashed border-primary/70 bg-accent/45"
                : ""
            }`}
          >
            <If
              when={fileTagsEnabled()}
              else={
                <View class="flex-row items-center">
                  <SectionHeader
                    title={t("common.favorites")}
                    expanded={favoritesOpen()}
                    onToggle={() => favoritesOpen.update((v) => !v)}
                  />
                </View>
              }
            >
              <View class="h-7 flex-row items-center gap-1 px-1">
                <BaseButton
                  accessibilityLabel={t("sidebar.toggleFavTags")}
                  onPress={() => favoritesOpen.update((v) => !v)}
                  class={`size-5 items-center justify-center rounded-sm hover:bg-sidebar-accent focus-visible:outline-none ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon
                    name={favoritesOpen() ? "chevron-down" : "chevron-right"}
                    size={12}
                    tone="muted"
                  />
                </BaseButton>
                <View class="flex-1 flex-row items-center gap-0.5 rounded-(--radius) bg-muted/50 p-0.5">
                  <View
                    ref={(r) =>
                      registerDropTarget({
                        id: FAV_TAB_DROP_ID,
                        kind: "favorites",
                        priority: 23,
                        ref: r,
                        getDestPath: () => FAVORITES_DROP_SENTINEL,
                        getLabel: () => t("common.favorites"),
                      })
                    }
                    onFileDragEnter={() => {
                      favTab.set("favorites");
                      favoritesOpen.set(true);
                      extDropFavorites.set(true);
                    }}
                    class="flex-1"
                  >
                    <BaseButton
                      testID="sidebar-favorites-tab-btn"
                      selected={activeFavTab() === "favorites"}
                      accessibilityLabel={t("sidebar.favoritesTab")}
                      onPress={() => {
                        favTab.set("favorites");
                        favoritesOpen.set(true);
                      }}
                      class={`h-5 w-full items-center justify-center rounded-sm px-1.5 focus-visible:outline-none ${
                        isDropTargetHovered(FAV_TAB_DROP_ID)
                          ? "bg-primary/20"
                          : activeFavTab() === "favorites"
                            ? "bg-card shadow-2xs"
                            : "hover:bg-sidebar-accent"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          activeFavTab() === "favorites"
                            ? "font-semibold text-foreground"
                            : "font-medium text-muted-foreground"
                        }`}
                      >
                        {t("common.favorites")}
                      </Text>
                    </BaseButton>
                  </View>
                  <View
                    ref={(r) =>
                      registerDropTarget({
                        id: TAGS_TAB_DROP_ID,
                        kind: "tags-tab",
                        priority: 23,
                        ref: r,
                        getDestPath: () => TAGS_TAB_DROP_SENTINEL,
                        getLabel: () => t("common.tags"),
                      })
                    }
                    onFileDragEnter={() => {
                      favTab.set("tags");
                      favoritesOpen.set(true);
                    }}
                    class="flex-1"
                  >
                    <BaseButton
                      testID="sidebar-tags-tab-btn"
                      selected={activeFavTab() === "tags"}
                      accessibilityLabel={t("sidebar.tagsTab")}
                      onPress={() => {
                        favTab.set("tags");
                        favoritesOpen.set(true);
                      }}
                      class={`h-5 w-full flex-row items-center justify-center gap-1 rounded-sm px-1.5 focus-visible:outline-none ${
                        isDropTargetHovered(TAGS_TAB_DROP_ID)
                          ? "bg-primary/20"
                          : activeFavTab() === "tags"
                            ? "bg-card shadow-2xs"
                            : "hover:bg-sidebar-accent"
                      } ${MOTION_CLASSES.hoverWash}`}
                    >
                      <Text
                        class={`text-xs ${
                          activeFavTab() === "tags"
                            ? "font-semibold text-foreground"
                            : "font-medium text-muted-foreground"
                        }`}
                      >
                        {t("common.tags")}
                      </Text>
                      <If when={totalTaggedCount() > 0}>
                        <Text class="text-[10px] text-muted-foreground tabular-nums">
                          {totalTaggedCount()}
                        </Text>
                      </If>
                    </BaseButton>
                  </View>
                </View>
              </View>
            </If>
            <If when={favoritesOpen()}>
              <If
                when={activeFavTab() === "tags"}
                else={
                  <If
                    when={customFavorites().length > 0}
                    else={
                      <If
                        when={dragState() !== null || extDropFavorites() || draggingFolders()}
                        else={
                          <View class="h-7 flex-row items-center px-2">
                            <Text class="text-xs text-muted-foreground">{t("sidebar.noPinnedFolders")}</Text>
                          </View>
                        }
                      >
                        <View
                          testID="sidebar-favorites-drop-hint"
                          class={`h-9 items-center justify-center rounded-(--radius) border border-dashed mt-0.5 ${
                            internalFavDropHovered() || extDropFavorites()
                              ? "border-primary bg-primary/10"
                              : "border-primary/50"
                          }`}
                        >
                          <Text class="text-xs text-muted-foreground">{t("sidebar.dropForFavorites")}</Text>
                        </View>
                      </If>
                    }
                  >
                <View testID="sidebar-favorites" class="gap-0.5 pt-0.5">
                  <Each
                    of={customFavorites().map((item, index) => ({ item, index }))}
                    key={(entry) => entry.item.path}
                  >
                    {(entry) => {
                      const active = () =>
                        normalize(currentPath()) === normalize(entry().item.path);
                      const dragging = () => isDraggingItem("favorites", entry().item.path);
                      const targeted = () =>
                        isDropSlot("favorites", entry().index) ||
                        extDropFolder() === entry().item.path ||
                        isDropTargetHovered(`sidebar-${refKey("favorites", entry().item.path)}`);
                      return (
                        <View
                          ref={(r) => setItemRef("favorites", entry().item.path, r)}
                          onMoveShouldSetResponder={(_e, g) => Math.hypot(g.dx, g.dy) > 8}
                          onResponderGrant={(e) => {
                            startDrag(
                              "favorites",
                              entry().item,
                              e.pageX,
                              e.pageY,
                              Boolean(e.modifiers?.control),
                            );
                            return true;
                          }}
                          onResponderMove={(e) =>
                            updateDrag(e.pageX, e.pageY, Boolean(e.modifiers?.control))
                          }
                          onResponderRelease={finishDrag}
                          onResponderTerminate={cancelDrag}
                          onFileDragEnter={() => extDropFolder.set(entry().item.path)}
                          onFileDragLeave={() => {
                            if (extDropFolder() === entry().item.path) extDropFolder.set(null);
                          }}
                          onFileDrop={(e) => {
                            extDropFolder.set(null);
                            importDroppedFiles(e.uris, entry().item.path);
                          }}
                          class={`rounded-(--radius) ${
                            dragging() ? "opacity-40" : ""
                          } ${targeted() ? "border border-primary bg-accent/60" : ""}`}
                        >
                          <ContextMenu
                            trigger={
                              <BaseButton
                                selected={active()}
                                accessibilityLabel={t("sidebar.favoriteItem", {
                                  label: localizedQuickAccessLabel(entry().item.id, entry().item.label),
                                })}
                                onPress={() => {
                                  batch(() => {
                                    focusedShortcutPath.set(entry().item.path);
                                    setKeyboardZone("sidebar-favorites");
                                    navigate(entry().item.path, undefined, { keepZone: true });
                                  });
                                }}
                                class={`h-7 flex-row items-center gap-2 rounded-(--radius) border px-2 focus-visible:outline-none ${
                                  active()
                                    ? isShortcutCursor("sidebar-favorites", entry().item.path)
                                      ? "border-primary/70 bg-accent"
                                      : "border-transparent bg-accent"
                                    : isShortcutCursor("sidebar-favorites", entry().item.path)
                                      ? "border-primary/70 bg-sidebar-accent"
                                      : "border-transparent hover:bg-sidebar-accent active:bg-accent"
                                } ${MOTION_CLASSES.hoverWash}`}
                              >
                                <Icon
                                  name={quickAccessIcon(entry().item.id ?? "folder")}
                                  size={14}
                                  tone={quickTone(entry().item.id)}
                                />
                                <TruncatedText
                                  text={localizedQuickAccessLabel(entry().item.id, entry().item.label)}
                                  class="flex-1 truncate text-xs text-sidebar-foreground"
                                />
                                <Icon name="pin" size={11} tone="muted" />
                              </BaseButton>
                            }
                          >
                            <MenuItem
                              label={t("common.open")}
                              icon="folder"
                              onSelect={() => navigate(entry().item.path)}
                            />
                            <MenuItem
                              label={t("common.openInNewTab")}
                              icon="plus"
                              onSelect={() => openNewTab(entry().item.path)}
                            />
                            <MenuItem
                              label={t("sidebar.moveToIconGrid")}
                              icon="layout-grid"
                              onSelect={() =>
                                moveSidebarShortcut(
                                  "favorites",
                                  entry().item.path,
                                  "grid",
                                  quickGridItems().length,
                                )
                              }
                            />
                            <MenuSeparator />
                            <MenuItem
                              label={t("commandBar.unpinFromFavorites")}
                              icon="pin-off"
                              onSelect={() => removeFavorite(entry().item.path)}
                            />
                          </ContextMenu>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={draggingFolders() || extDropFavorites()}>
                    <View
                      testID="sidebar-favorites-drop-hint"
                      class={`mt-1 h-7 flex-row items-center justify-center gap-1 rounded-(--radius) border border-dashed px-2 ${
                        internalFavDropHovered() || extDropFavorites()
                          ? "border-primary bg-primary/10"
                          : "border-primary/45 bg-accent/20"
                      }`}
                    >
                      <Icon name="pin" size={11} tone="primary" />
                      <Text class="truncate text-xs text-primary">{t("sidebar.dropForFavorites")}</Text>
                    </View>
                  </If>
                </View>
              </If>
                }
              >
                <View testID="sidebar-tags" class="gap-0.5 pt-0.5">
                  <Each of={TAG_COLORS} key={(t) => t.id}>
                    {(tag) => {
                      const viewPath = () => tagViewPath(tag().id);
                      const active = () => currentPath() === viewPath();
                      const count = () => tagCounts()[tag().id];
                      const tagDropId = `sidebar:tag:${tag().id}`;
                      cleanup(() => unregisterDropTarget(tagDropId));
                      const tagHovered = () =>
                        isDropTargetHovered(tagDropId) || extDropTag() === tag().id;
                      return (
                        <View
                          testID={`sidebar-tag-${tag().id}`}
                          ref={(r) =>
                            registerDropTarget({
                              id: tagDropId,
                              kind: "tag",
                              priority: 22,
                              ref: r,
                              getDestPath: () => tag().id,
                              getLabel: () => localizedTagLabel(tag().id),
                            })
                          }
                          onFileDragEnter={() => extDropTag.set(tag().id)}
                          onFileDragLeave={() => {
                            if (extDropTag() === tag().id) extDropTag.set(null);
                          }}
                          onFileDrop={(e) => {
                            extDropTag.set(null);
                            tagDroppedUrisWithColor(e.uris, tag().id);
                          }}
                          class={`rounded-(--radius) ${
                            tagHovered() ? "border border-primary bg-primary/15" : ""
                          }`}
                        >
                          <BaseButton
                            selected={active()}
                            accessibilityLabel={t("sidebar.tagItem", { label: localizedTagLabel(tag().id) })}
                            onPress={() => navigate(viewPath())}
                            class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                              active()
                                ? "bg-accent"
                                : "hover:bg-sidebar-accent active:bg-accent"
                            } ${MOTION_CLASSES.hoverWash}`}
                          >
                            <View
                              style={{ backgroundColor: tag().hex }}
                              class="size-2.5 shrink-0 rounded-full"
                            />
                            <Text class="flex-1 truncate text-xs text-sidebar-foreground">
                              {localizedTagLabel(tag().id)}
                            </Text>
                            <If when={count() > 0}>
                              <Text class="text-xs text-muted-foreground tabular-nums">
                                {count()}
                              </Text>
                            </If>
                          </BaseButton>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </If>
          </View>
          <Separator class="my-0" />
        </If>

        {/* Cloud Drives (OneDrive, iCloud, Dropbox, Google Drive, Nutstore, etc.) */}
        <If when={cloudDrives().length > 0}>
          <View testID="sidebar-cloud-section" class="gap-0.5">
            <View class="flex-row items-center">
              <SectionHeader
                title={t("sidebar.cloudDrives")}
                expanded={cloudOpen()}
                onToggle={() => cloudOpen.update((v) => !v)}
              />
            </View>
            <If when={cloudOpen()}>
              <View class="gap-0.5 pt-0.5">
                <Each of={cloudDrives()} key={(item) => item.path.toLowerCase()}>
                  {(item) => {
                    const active = () => normalize(currentPath()) === normalize(item().path);
                    const dropId = `sidebar-cloud:${item().path.toLowerCase()}`;
                    cleanup(() => unregisterDropTarget(dropId));
                    const dropHovered = () => isDropTargetHovered(dropId);
                    return (
                      <ContextMenu
                        trigger={
                          <BaseButton
                            ref={(r) =>
                              registerDropTarget({
                                id: dropId,
                                kind: "sidebar",
                                priority: 20,
                                ref: r,
                                getDestPath: () => item().path,
                                getLabel: () => item().label,
                              })
                            }
                            selected={active()}
                            accessibilityLabel={item().label}
                            testID={`sidebar-cloud-${item().provider}`}
                            onPress={() => navigate(item().path)}
                            class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                              dropHovered()
                                ? "bg-primary/20 outline-1 outline-primary"
                                : active()
                                  ? "bg-accent"
                                  : "hover:bg-sidebar-accent active:bg-accent"
                            } ${MOTION_CLASSES.hoverWash}`}
                          >
                            <Icon
                              name="cloud"
                              size={14}
                              tone={active() ? "primary" : cloudTone(item().provider)}
                            />
                            <TruncatedText
                              text={item().label}
                              class={`flex-1 truncate text-xs ${
                                active()
                                  ? "font-semibold text-foreground"
                                  : "text-sidebar-foreground"
                              }`}
                            />
                            <TooltipBubble label={item().path} />
                          </BaseButton>
                        }
                      >
                        <MenuItem
                          label={t("common.open")}
                          icon="folder"
                          onSelect={() => navigate(item().path)}
                        />
                        <MenuItem
                          label={t("common.openInNewTab")}
                          icon="plus"
                          onSelect={() => openNewTab(item().path)}
                        />
                        <MenuItem
                          label={t("common.openInNewWindow")}
                          icon="app-window"
                          onSelect={() => openExplorerWindow({ initialPath: item().path })}
                        />
                        <If when={diskTreeEnabled()}>
                          <MenuItem
                            label={t("commandBar.analyzeSpaceTooltip")}
                            icon="chart-pie"
                            onSelect={() => openDiskTree(item().path)}
                          />
                        </If>
                        <MenuSeparator />
                        <MenuItem
                          label={
                            isFavorite(item().path)
                              ? t("commandBar.unpinFromFavorites")
                              : t("commandBar.pinToFavorites")
                          }
                          icon={isFavorite(item().path) ? "pin-off" : "pin"}
                          onSelect={() => toggleFavorite(item().path)}
                        />
                      </ContextMenu>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
          <Separator class="my-0" />
        </If>

        {/* This PC (user home + drives expandable folder tree) */}
        <View class="flex-1 gap-0.5">
          <View class="flex-row items-center">
            <SectionHeader
              title={t("common.thisPc")}
              expanded={drivesOpen()}
              onToggle={() => drivesOpen.update((v) => !v)}
              onPressTitle={() => navigate(HOME_VIEW_PATH)}
              toggleTestID="sidebar-this-pc-toggle"
              titleTestID="sidebar-this-pc-header"
            />
          </View>
          <If when={drivesOpen()}>
            <View testID="sidebar-this-pc" class="gap-0.5 pt-0.5">
              <Each of={visibleTreeRows()} key={(row) => row.id}>
                {(row) => {
                  const drive = () => (row().depth === 0 ? driveByPath()[row().id] : undefined);
                  const isExpanded = () => expandedIds().includes(row().id);
                  const active = () => normalize(currentPath()) === normalize(row().id);
                  const cursor = () =>
                    keyboardZone() === "sidebar-tree" &&
                    normalize(treeSelectedId()) === normalize(row().id);
                  const usedRatio = () => {
                    const d = drive();
                    if (!d || d.totalBytes <= 0) return 0;
                    return Math.max(0, Math.min(1, (d.totalBytes - d.freeBytes) / d.totalBytes));
                  };
                  const treeDropId = `sidebar-tree:${normalize(row().id)}`;
                  cleanup(() => unregisterDropTarget(treeDropId));
                  const treeDropHovered = () => isDropTargetHovered(treeDropId);
                  const selectRow = () => {
                    batch(() => {
                      treeSelectedId.set(row().id);
                      setKeyboardZone("sidebar-tree");
                      navigate(row().id, undefined, { keepZone: true });
                    });
                  };
                  return (
                    <If
                      when={!row().disabled}
                      else={
                        <View
                          style={{ paddingLeft: row().depth * 14 + 26 }}
                          class="h-6 flex-row items-center px-1.5"
                        >
                          <Text class="truncate text-xs text-muted-foreground">
                            {row().label}
                          </Text>
                        </View>
                      }
                    >
                      <ContextMenu
                        trigger={
                          <View
                            ref={(r) =>
                              registerDropTarget({
                                id: treeDropId,
                                kind: "sidebar",
                                priority: 20,
                                ref: r,
                                getDestPath: () => row().id,
                                getLabel: () => row().label,
                              })
                            }
                            onFileDragEnter={() => extDropFolder.set(row().id)}
                            onFileDragLeave={() => {
                              if (extDropFolder() === row().id) extDropFolder.set(null);
                            }}
                            onFileDrop={(e) => {
                              extDropFolder.set(null);
                              importDroppedFiles(e.uris, row().id);
                            }}
                            class={`min-h-7 flex-row items-stretch rounded-(--radius) border ${
                              extDropFolder() === row().id || treeDropHovered()
                                ? "border-primary bg-accent/60"
                                : active()
                                  ? cursor()
                                    ? "border-primary/70 bg-accent"
                                    : "border-transparent bg-accent"
                                  : cursor()
                                    ? "border-primary/70 bg-sidebar-accent"
                                    : "border-transparent hover:bg-sidebar-accent active:bg-accent"
                            } ${MOTION_CLASSES.hoverWash}`}
                          >
                            <If when={row().depth > 0}>
                              <View
                                onPress={selectRow}
                                style={{ width: row().depth * 14 }}
                                class="shrink-0"
                              />
                            </If>
                            <View class="w-6 shrink-0 flex-col items-stretch">
                              <If
                                when={row().folder}
                                else={<View onPress={selectRow} class="flex-1" />}
                              >
                                <BaseButton
                                  accessibilityLabel={
                                    isExpanded()
                                      ? t("sidebar.collapseNamed", { label: row().label })
                                      : t("sidebar.expandNamed", { label: row().label })
                                  }
                                  onPress={() => toggleExpand(row().id)}
                                  class="h-6 w-6 items-center justify-center ps-1 pt-0.5 focus-visible:outline-none"
                                >
                                  <View class="size-4 items-center justify-center rounded-sm hover:bg-muted">
                                    <Icon
                                      name={isExpanded() ? "chevron-down" : "chevron-right"}
                                      size={12}
                                      tone="muted"
                                    />
                                  </View>
                                </BaseButton>
                                <View onPress={selectRow} class="flex-1" />
                              </If>
                            </View>
                            <BaseButton
                              selected={active()}
                              accessibilityLabel={row().label}
                              tooltip={
                                drive() && (drive()?.totalBytes ?? 0) > 0 ? (
                                  <TooltipBubble
                                    label={t("home.freeOf", {
                                      free: formatBytes(drive()!.freeBytes),
                                      total: formatBytes(drive()!.totalBytes),
                                    })}
                                  />
                                ) : undefined
                              }
                              onPress={selectRow}
                              class="flex-1 min-w-0 min-h-7 justify-center gap-1 ps-0.5 pe-1.5 py-1 focus-visible:outline-none"
                            >
                              <View class="flex-row items-center gap-1.5">
                                <Icon
                                  name={drive() ? "hard-drive" : "folder"}
                                  size={14}
                                  tone={drive() ? "primary" : "folder"}
                                />
                                <TruncatedText
                                  text={row().label}
                                  disabled={Boolean(drive() && (drive()?.totalBytes ?? 0) > 0)}
                                  class="flex-1 truncate text-xs text-sidebar-foreground"
                                />
                                <If when={drive() && (drive()?.totalBytes ?? 0) > 0}>
                                  <Text class="text-xs text-muted-foreground tabular-nums">
                                    {formatBytes(drive()!.freeBytes)}
                                  </Text>
                                </If>
                              </View>
                              <If when={drive() && (drive()?.totalBytes ?? 0) > 0}>
                                <View class="pe-0.5">
                                  <ProgressBar
                                    value={usedRatio()}
                                    tone={usedRatio() >= 0.9 ? "destructive" : "primary"}
                                    class="h-1"
                                  />
                                </View>
                              </If>
                            </BaseButton>
                          </View>
                        }
                      >
                        <MenuItem
                          label={t("common.open")}
                          icon="folder"
                          onSelect={() => navigate(row().id)}
                        />
                        <MenuItem
                          label={t("common.openInNewTab")}
                          icon="plus"
                          onSelect={() => openNewTab(row().id)}
                        />
                        <If when={diskTreeEnabled()}>
                          <MenuItem
                            label={t("commandBar.analyzeSpaceTooltip")}
                            icon="chart-pie"
                            onSelect={() => openDiskTree(row().id)}
                          />
                        </If>
                        <If when={row().folder}>
                          <MenuItem
                            label={isExpanded() ? t("sidebar.collapse") : t("sidebar.expand")}
                            icon={isExpanded() ? "chevron-down" : "chevron-right"}
                            onSelect={() => toggleExpand(row().id)}
                          />
                        </If>
                      </ContextMenu>
                    </If>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Linux (WSL) distributions detected from HKCU Registry */}
          <If when={wslDistros().length > 0}>
            <View class="pt-1.5">
              <Separator class="my-0 mb-1" />
              <View testID="sidebar-wsl-section" class="gap-0.5">
                <View class="flex-row items-center">
                  <SectionHeader
                    title={t("sidebar.wsl")}
                    expanded={wslOpen()}
                    onToggle={() => wslOpen.update((v) => !v)}
                  />
                </View>
                <If when={wslOpen()}>
                  <View class="gap-0.5 pt-0.5">
                    <Each of={wslDistros()} key={(d) => d.name.toLowerCase()}>
                      {(distro) => {
                        const active = () =>
                          normalize(currentPath()) === normalize(distro().path) ||
                          normalize(currentPath()).startsWith(`${normalize(distro().path)}\\`);
                        const dropId = `sidebar-wsl:${distro().name.toLowerCase()}`;
                        cleanup(() => unregisterDropTarget(dropId));
                        const dropHovered = () => isDropTargetHovered(dropId);
                        const tooltipText = () =>
                          distro().isDefault
                            ? t("sidebar.wslDefaultTooltip", {
                                name: distro().name,
                                version: distro().version,
                              })
                            : t("sidebar.wslTooltip", {
                                name: distro().name,
                                version: distro().version,
                              });
                        return (
                          <ContextMenu
                            trigger={
                              <BaseButton
                                ref={(r) =>
                                  registerDropTarget({
                                    id: dropId,
                                    kind: "sidebar",
                                    priority: 20,
                                    ref: r,
                                    getDestPath: () => distro().path,
                                    getLabel: () => distro().name,
                                  })
                                }
                                selected={active()}
                                accessibilityLabel={distro().name}
                                testID={`sidebar-wsl-${distro().name}`}
                                onPress={() => navigate(distro().path)}
                                class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                                  dropHovered()
                                    ? "bg-primary/20 outline-1 outline-primary"
                                    : active()
                                      ? "bg-accent"
                                      : "hover:bg-sidebar-accent active:bg-accent"
                                } ${MOTION_CLASSES.hoverWash}`}
                              >
                                <Icon
                                  name="terminal"
                                  size={14}
                                  tone={active() ? "primary" : "code"}
                                />
                                <TruncatedText
                                  text={distro().name}
                                  class={`flex-1 truncate text-xs ${
                                    active()
                                      ? "font-semibold text-foreground"
                                      : "text-sidebar-foreground"
                                  }`}
                                />
                                <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">
                                  {`WSL ${distro().version}`}
                                </Text>
                                <TooltipBubble label={tooltipText()} />
                              </BaseButton>
                            }
                          >
                            <MenuItem
                              label={t("common.open")}
                              icon="folder"
                              onSelect={() => navigate(distro().path)}
                            />
                            <MenuItem
                              label={t("common.openInNewTab")}
                              icon="plus"
                              onSelect={() => openNewTab(distro().path)}
                            />
                            <MenuItem
                              label={t("common.openInNewWindow")}
                              icon="app-window"
                              onSelect={() => openExplorerWindow({ initialPath: distro().path })}
                            />
                            <MenuItem
                              label={t("sidebar.openInTerminal")}
                              icon="terminal"
                              onSelect={() => openInTerminal(distro().path)}
                            />
                            <MenuSeparator />
                            <MenuItem
                              label={
                                isFavorite(distro().path)
                                  ? t("commandBar.unpinFromFavorites")
                                  : t("commandBar.pinToFavorites")
                              }
                              icon={isFavorite(distro().path) ? "pin-off" : "pin"}
                              onSelect={() => toggleFavorite(distro().path)}
                            />
                          </ContextMenu>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </View>
            </View>
          </If>

          {/* Recycle Bin inside scrollable navigation below This PC */}
          <View class="pt-1">
            <ContextMenu
              trigger={
                <BaseButton
                  selected={isTrashView(currentPath())}
                  accessibilityLabel={t("common.recycleBin")}
                  onPress={openTrash}
                  class={`h-7 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-none ${
                    isTrashView(currentPath())
                      ? "bg-accent"
                      : "hover:bg-sidebar-accent active:bg-accent"
                  } ${MOTION_CLASSES.hoverWash}`}
                >
                  <Icon
                    name="trash-2"
                    size={14}
                    tone={isTrashView(currentPath()) ? "primary" : "muted"}
                  />
                  <Text
                    class={`flex-1 truncate text-xs ${
                      isTrashView(currentPath())
                        ? "font-semibold text-foreground"
                        : "text-sidebar-foreground"
                    }`}
                  >
                    {t("common.recycleBin")}
                  </Text>
                </BaseButton>
              }
            >
              <MenuItem label={t("common.open")} icon="trash-2" onSelect={openTrash} />
              <MenuItem
                label={t("common.openInNewTab")}
                icon="plus"
                onSelect={() => openNewTab(TRASH_VIEW_PATH)}
              />
            </ContextMenu>
          </View>
        </View>
      </Scroll>

      {/* Drag preview is rendered by the unified FileDragGhost overlay */}

      {/* Bottom Settings Footer aligned with StatusBar (h-7) and quiet update pill */}
      <View class="h-7 flex-row items-center gap-1.5 border-t border-border px-2">
        <BaseButton
          selected={isSettingsView(currentPath())}
          accessibilityLabel={t("common.settings")}
          onPress={openSettings}
          class={`h-6 flex-1 min-w-0 flex-row items-center gap-2 rounded-(--radius) px-2 focus-visible:outline-2 focus-visible:outline-ring ${
            isSettingsView(currentPath())
              ? "bg-accent"
              : "hover:bg-sidebar-accent active:bg-accent"
          } ${MOTION_CLASSES.hoverWash}`}
        >
          <Icon
            name="settings"
            size={14}
            tone={isSettingsView(currentPath()) ? "primary" : "muted"}
          />
          <Text
            class={`truncate text-xs ${
              isSettingsView(currentPath())
                ? "font-semibold text-foreground"
                : "text-muted-foreground"
            }`}
          >
            {t("common.settings")}
          </Text>
        </BaseButton>

        <If when={updateStatus() === "available"}>
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateAvailableA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={t("sidebar.updateAvailableTooltip", {
                  version: availableUpdate()?.version ?? "",
                })}
              />
            }
            onPress={() => {
              const upd = availableUpdate();
              if (upd?.canInstall) {
                void downloadAvailableUpdate({ autoQueueOnQuit: true });
              } else {
                openUpdateDownloadPage();
              }
            }}
            class={`h-5 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-transparent px-2 hover:bg-sidebar-accent active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon name="cloud-download" size={12} tone="primary" />
            <Text class="text-xs font-medium text-muted-foreground">
              {t("sidebar.updateBtn")}
            </Text>
          </BaseButton>
        </If>

        <If when={updateStatus() === "downloading"}>
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateDownloadingA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={
                  updateProgressPercent() !== null
                    ? t("sidebar.updateDownloadingPctTooltip", {
                        version: availableUpdate()?.version ?? "",
                        pct: updateProgressPercent() ?? 0,
                      })
                    : t("sidebar.updateDownloadingTooltip", {
                        version: availableUpdate()?.version ?? "",
                      })
                }
              />
            }
            onPress={() => {
              requestSettingsSection("about");
              openSettings();
            }}
            class={`h-5 shrink-0 flex-row items-center gap-1 rounded-full bg-transparent px-1.5 hover:bg-sidebar-accent active:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon
              name="loader-circle"
              size={12}
              tone="primary"
              class="animate-spin motion-reduce:animate-none"
            />
            <Text class="text-xs text-muted-foreground tabular-nums">
              {updateProgressPercent() !== null
                ? `${updateProgressPercent()}%`
                : t("sidebar.updateDownloadingShort")}
            </Text>
          </BaseButton>
        </If>

        <If when={updateStatus() === "ready"}>
          <BaseButton
            testID="sidebar-update-btn"
            accessibilityLabel={t("sidebar.updateReadyA11y", {
              version: availableUpdate()?.version ?? "",
            })}
            tooltip={
              <TooltipBubble
                placement="top"
                label={t("sidebar.updateReadyTooltip", {
                  version: availableUpdate()?.version ?? "",
                })}
              />
            }
            onPress={() => void applyUpdateNow()}
            class={`h-5 shrink-0 flex-row items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 hover:bg-primary/20 active:bg-primary/30 focus-visible:outline-2 focus-visible:outline-ring ${MOTION_CLASSES.buttonPress}`}
          >
            <Icon name="arrow-up" size={12} tone="primary" />
            <Text class="text-xs font-medium text-primary">
              {t("sidebar.updateRestartBtn")}
            </Text>
          </BaseButton>
        </If>
      </View>
    </View>
  );
}
