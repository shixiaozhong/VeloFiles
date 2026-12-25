// Internal drag-and-drop coordinator for moving/copying entries onto folders, tabs, sidebar, and dual panes.
import type { Point, ViewRef } from "nsh";
import { signal, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { FileSystem, type TransferKind } from "explorer-fs";
import { OsShell } from "os-shell";
import { isArchiveView } from "../archivePath";
import { t } from "../i18n";
import { reservePaths } from "./pathConflicts";
import {
  captureActionOrigin,
  dropEntriesToFolder,
  openFolderPathsInTabs,
  pinFolderPaths,
  tagPathsWithColor,
  showNotice,
} from "./actions";
import { invalidateFolderSizesForPaths } from "./folderSizes";
import { moveSidebarShortcut } from "./preferences/shortcuts";
import type { ShortcutZone } from "./preferences/model";
import { addPathsToShelf } from "./shelf";
import { isTagColor } from "./tags";
import { currentWindowId, openWindows } from "./windows";
import {
  activeTabId,
  bumpRefreshTickAllWindows,
  canTabAcceptSplit,
  canTabMergeIntoDualPane,
  getTabsStore,
  isNonDirectoryPath,
  isVirtualView,
  mergeTabIntoDualPane,
  moveTabToNewWindow,
  moveTabToWindow,
  reorderTab,
  splitPaneToNewTab,
  swapDualPanes,
  tabs,
  tabTitle,
  type PaneId,
} from "./tabs";

export type FileDragSource = {
  path: string;
  name: string;
  isDir: boolean;
} & (
  | { kind: "file-entry"; pane: PaneId }
  | { kind: "sidebar-shortcut"; zone: ShortcutZone }
  | { kind: "shelf-item" }
);

export interface ActiveFileDrag {
  windowId: string;
  source: FileDragSource;
  paths: string[];
  dirPaths: string[];
  mode: TransferKind;
}

export type FileDropAction =
  | { kind: "folder" | "tab" | "sidebar" | "pane" | "tag"; destPath: string; label: string }
  | { kind: "shortcut"; zone: ShortcutZone; index: number }
  | { kind: "shelf" | "favorites" | "tab-bar" | "tags-tab" };

export type ResolvedDropTarget = FileDropAction & { id: string };

const _activeFileDrag = signal<ActiveFileDrag | null>(null);
const _hoveredDropTarget = signal<ResolvedDropTarget | null>(null);
let fileDragWindowBounds: { width: number; height: number } | null = null;
const externalDragInFlight = signal(false);
export const fileDragEnabled = () => !externalDragInFlight();
let activeExternalDragDone: Promise<void> | null = null;
let recentExternalDrag: { paths: Set<string>; finishedAt: number | null } | null = null;

/** True when `path` was just handed off to an outbound OS drag (used to ignore accidental self-drops). */
export function isRecentExternalDragPath(path: string): boolean {
  if (!recentExternalDrag) return false;
  if (
    recentExternalDrag.finishedAt !== null &&
    Date.now() - recentExternalDrag.finishedAt > 500
  ) {
    recentExternalDrag = null;
    return false;
  }
  return recentExternalDrag.paths.has(normalizePathKey(path));
}

/**
 * When a file dragged out of one VeloFiles window is dropped onto another window
 * of the same instance, OLE DoDragDrop still holds the outbound write reservation
 * until the Drop callback returns. Wait for that reservation to settle first.
 */
export function waitForExternalDragIfActive(paths: readonly string[]): Promise<void> | null {
  if (!activeExternalDragDone || !recentExternalDrag || recentExternalDrag.finishedAt !== null) {
    return null;
  }
  if (!paths.some((p) => recentExternalDrag!.paths.has(normalizePathKey(p)))) {
    return null;
  }
  return activeExternalDragDone;
}

export const activeFileDrag = () => {
  const drag = _activeFileDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
export const isDraggingFolders = () => !!activeFileDrag()?.dirPaths.length;
export const draggingShortcut = () => {
  const source = activeFileDrag()?.source;
  return source?.kind === "sidebar-shortcut" ? source : null;
};
export const shortcutDropSlot = () => {
  const target = hoveredDropTarget();
  return target?.kind === "shortcut" ? target : null;
};
function canStage(drag: ActiveFileDrag) {
  return drag.source.kind !== "shelf-item" &&
    drag.paths.some((p) => !isArchiveView(p) && !isVirtualView(p));
}
export const isDraggingForShelf = () => {
  const drag = activeFileDrag();
  return !!drag && canStage(drag);
};
export const hoveredDropTarget = () => {
  const drag = _activeFileDrag();
  return drag && drag.windowId === currentWindowId() ? _hoveredDropTarget() : null;
};
export const isDropTargetHovered = (id: string) => hoveredDropTarget()?.id === id;
export const isPathBeingDragged = (path: string) => {
  const drag = activeFileDrag();
  if (!drag) return false;
  const key = path.toLowerCase();
  return drag.paths.some((p) => p.toLowerCase() === key);
};

function normalizePathKey(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) return `${clean.toLowerCase()}\\`;
  return clean.toLowerCase();
}

function canDropOnTarget(drag: ActiveFileDrag, target: ResolvedDropTarget): boolean {
  const source = drag.source.kind;
  switch (target.kind) {
    case "shortcut":
      return source === "sidebar-shortcut";
    case "sidebar":
      if (source === "sidebar-shortcut") return false;
      break;
    case "favorites":
      return source !== "sidebar-shortcut" && drag.dirPaths.length > 0;
    case "tab-bar":
      return drag.dirPaths.length > 0;
    case "shelf":
      return canStage(drag);
    case "tag":
    case "tags-tab":
      return drag.paths.some((p) => !isArchiveView(p) && !isVirtualView(p));
  }
  const destPath = target.destPath;
  if (!destPath || isNonDirectoryPath(destPath)) return false;

  // Dragging entries out of a read-only archive extracts into any real filesystem directory
  if (drag.paths.every((p) => isArchiveView(p))) {
    return true;
  }

  const dstKey = normalizePathKey(destPath);
  if (!dstKey) return false;

  for (const src of drag.paths) {
    if (isArchiveView(src)) return false;
    const srcKey = normalizePathKey(src);
    if (!srcKey) return false;
    if (dstKey === srcKey) return false;
    const prefix = srcKey.endsWith("\\") ? srcKey : `${srcKey}\\`;
    const prefixSlash = srcKey.endsWith("/") ? srcKey : `${srcKey}/`;
    if (dstKey.startsWith(prefix) || dstKey.startsWith(prefixSlash)) {
      return false;
    }
  }

  const allAlreadyInDest = drag.paths.every((src) => {
    const parent = FileSystem.parentDir(src);
    return parent ? normalizePathKey(parent) === dstKey : false;
  });
  if (allAlreadyInDest) return false;

  return true;
}

export function startFileDrag(
  source: FileDragSource,
  paths: string[],
  dirPaths: string[],
  copy: boolean,
) {
  const winId = currentWindowId();
  const rawWinBounds = Window.get(winId)?.state()?.bounds;
  const fallbackSize = windowSize();
  fileDragWindowBounds =
    rawWinBounds && rawWinBounds.size.width > 0 && rawWinBounds.size.height > 0
      ? { width: rawWinBounds.size.width, height: rawWinBounds.size.height }
      : fallbackSize.width > 0 && fallbackSize.height > 0
        ? { width: fallbackSize.width, height: fallbackSize.height }
        : null;
  _hoveredDropTarget.set(null);
  _activeFileDrag.set({
    windowId: winId,
    source,
    paths,
    dirPaths: dirPaths.filter((p) => !isArchiveView(p) && !isVirtualView(p)),
    mode: copy ? "copy" : "move",
  });
}

function handoffToExternalFileDrag(paths: string[]) {
  if (externalDragInFlight() || paths.length === 0) return;
  if (typeof OsShell.startExternalFileDrag !== "function") return;

  // The receiving application can choose MOVE until the drag loop ends.
  const release = reservePaths({ write: paths });
  if (typeof release === "string") {
    cancelFileDrag();
    showNotice(release, true);
    return;
  }
  // Removing dragValue ends NSH's drag before OLE takes mouse capture.
  externalDragInFlight.set(true);
  recentExternalDrag = {
    paths: new Set(paths.map(normalizePathKey)),
    finishedAt: null,
  };
  cancelFileDrag();

  const done = Promise.resolve()
    .then(() => OsShell.startExternalFileDrag(paths))
    .then((result) => {
      if (result && !result.cancelled) {
        invalidateFolderSizesForPaths(paths);
        bumpRefreshTickAllWindows();
      }
    })
    .catch(() => {})
    .finally(() => {
      release();
      externalDragInFlight.set(false);
      if (activeExternalDragDone === done) activeExternalDragDone = null;
      if (recentExternalDrag) {
        recentExternalDrag.finishedAt = Date.now();
      }
    });
  activeExternalDragDone = done;
}

// NSH owns all in-window hit testing. Only Windows OLE needs window coordinates.
export function updateFileDrag(pageX: number, pageY: number, copy: boolean) {
  const drag = activeFileDrag();
  if (!drag) return;
  setFileDragCopyMode(copy);
  const bounds = fileDragWindowBounds;
  if (!bounds || drag.source.kind === "sidebar-shortcut") return;
  if (pageX < 0 || pageY < 0 || pageX > bounds.width || pageY > bounds.height) {
    handoffToExternalFileDrag(drag.paths.filter((p) => !!p && !isNonDirectoryPath(p)));
  }
}

export function hoverFileDrop(target: ResolvedDropTarget | null) {
  const drag = activeFileDrag();
  _hoveredDropTarget.set(drag && target && canDropOnTarget(drag, target) ? target : null);
}

/** Keep the action badge in sync even when the pointer is stationary. */
export function setFileDragCopyMode(copy: boolean) {
  const drag = activeFileDrag();
  const mode = copy ? "copy" : "move";
  if (drag && drag.mode !== mode) _activeFileDrag.set({ ...drag, mode });
}

export function finishFileDrag(target: ResolvedDropTarget | null, copy: boolean) {
  const drag = activeFileDrag();
  cancelFileDrag();
  if (!drag || !target || !canDropOnTarget(drag, target)) return;

  const origin = captureActionOrigin();
  switch (target.kind) {
    case "shortcut":
      if (drag.source.kind === "sidebar-shortcut") {
        moveSidebarShortcut(drag.source.zone, drag.source.path, target.zone, target.index);
      }
      return;
    case "shelf":
      void addPathsToShelf(drag.paths, origin);
      return;
    case "favorites":
      void pinFolderPaths(drag.dirPaths, origin);
      return;
    case "tab-bar":
      void openFolderPathsInTabs(drag.dirPaths, origin);
      return;
    case "tag":
      if (isTagColor(target.destPath)) tagPathsWithColor(drag.paths, target.destPath, origin);
      return;
    case "tags-tab":
      return; // Hovering the tab only reveals the color rows.
    default:
      dropEntriesToFolder(copy ? "copy" : "move", drag.paths, target.destPath, origin);
  }
}

export function cancelFileDrag() {
  fileDragWindowBounds = null;
  _activeFileDrag.set(null);
  _hoveredDropTarget.set(null);
}

function measureWithTimeout(ref: ViewRef, timeoutMs = 400) {
  return new Promise<Awaited<ReturnType<ViewRef["measure"]>> | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    ref
      .measure()
      .then((m) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(m);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

// ---------------------------------------------------------------------------
// Tab-to-Dual-Pane Drag & Drop
// ---------------------------------------------------------------------------

export interface ActiveTabDrag {
  windowId: string;
  sourceTabId: string;
  title: string;
  x: number;
  y: number;
  shiftKey: boolean;
}

export type ResolvedTabDropTarget =
  | {
      kind: "tab";
      targetTabId: string;
      side: PaneId;
      label: string;
    }
  | {
      kind: "reorder";
      insertIndex: number;
      indicatorTabId: string;
      indicatorSide: "left" | "right";
      label: string;
    }
  | {
      kind: "workspace";
      targetTabId: string;
      side: PaneId;
      label: string;
    }
  | {
      kind: "other-window";
      targetWindowId: string;
      label: string;
    }
  | {
      kind: "detach-window";
      label: string;
    };

interface MeasuredOtherWindow {
  windowId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MeasuredTabBox {
  tabId: string;
  index: number;
  label: string;
  canAcceptSplit: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MeasuredBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const _tabRefsByWindow = new Map<string, Map<string, ViewRef>>();
const _workspaceDropRefs = new Map<string, ViewRef>();

function tabRefsForWindow(winId: string): Map<string, ViewRef> {
  let map = _tabRefsByWindow.get(winId);
  if (!map) {
    map = new Map();
    _tabRefsByWindow.set(winId, map);
  }
  return map;
}

const _activeTabDrag = signal<ActiveTabDrag | null>(null);
const _hoveredTabDropTarget = signal<ResolvedTabDropTarget | null>(null);

let measuredTabBoxes: MeasuredTabBox[] = [];
let measuredWorkspaceBox: MeasuredBox | null = null;
let measuredTabDragBarBox: MeasuredBox | null = null;
let measuredWindowBounds: { originX: number; originY: number; width: number; height: number } | null =
  null;
let measuredOtherWindows: MeasuredOtherWindow[] = [];
let sourceTabCountOnDrag = 1;
let sourceTabIndexOnDrag = -1;
let canSplitSourceOnDrag = false;
let tabMeasureGen = 0;
let pendingTabMeasure: Promise<void> | null = null;

const TAB_SPLIT_DWELL_MS = 400;
const TAB_SPLIT_DWELL_MOVE_TOLERANCE = 8;
let splitDwellTabId: string | null = null;
let splitDwellAnchorX = 0;
let splitDwellAnchorY = 0;
let splitDwellTimer: ReturnType<typeof setTimeout> | null = null;
let splitDwellArmedTabId: string | null = null;

export const activeTabDrag = () => {
  const drag = _activeTabDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
export const hoveredTabDropTarget = () => {
  const drag = _activeTabDrag();
  return drag && drag.windowId === currentWindowId() ? _hoveredTabDropTarget() : null;
};
export const isTabBeingDragged = (tabId: string) => activeTabDrag()?.sourceTabId === tabId;
export const isTabSplitDropHovered = (tabId: string) => {
  const target = hoveredTabDropTarget();
  return target?.kind === "tab" && target.targetTabId === tabId;
};
export const tabReorderIndicator = (tabId: string): "left" | "right" | null => {
  const target = hoveredTabDropTarget();
  return target?.kind === "reorder" && target.indicatorTabId === tabId
    ? target.indicatorSide
    : null;
};
export const workspaceSplitDropSide = (): PaneId | null => {
  const target = hoveredTabDropTarget();
  return target?.kind === "workspace" ? target.side : null;
};
export const isTabDetachToWindowHovered = () =>
  hoveredTabDropTarget()?.kind === "detach-window";
export const isCrossWindowTabDropHovered = () => {
  const target = _hoveredTabDropTarget();
  return target?.kind === "other-window" && target.targetWindowId === currentWindowId();
};

export function registerTabElement(tabId: string, ref: ViewRef) {
  tabRefsForWindow(currentWindowId()).set(tabId, ref);
}

export function unregisterTabElement(tabId: string) {
  tabRefsForWindow(currentWindowId()).delete(tabId);
}

export function registerWorkspaceDropRef(ref: ViewRef | null) {
  const winId = currentWindowId();
  if (ref) _workspaceDropRefs.set(winId, ref);
  else _workspaceDropRefs.delete(winId);
}

function clearTabSplitDwell(resetArmed = true) {
  if (splitDwellTimer !== null) {
    clearTimeout(splitDwellTimer);
    splitDwellTimer = null;
  }
  splitDwellTabId = null;
  if (resetArmed) {
    splitDwellArmedTabId = null;
  }
}

function findHoveredTabForSplitDwell(
  x: number,
  y: number,
  drag: ActiveTabDrag,
): MeasuredTabBox | null {
  if (!canSplitSourceOnDrag) return null;
  const bar = measuredTabDragBarBox;
  const tabBarBottom = bar ? bar.y + bar.h : 44;
  if (y < -32 || y > tabBarBottom + 18) return null;
  for (const box of measuredTabBoxes) {
    if (box.tabId === drag.sourceTabId || !box.canAcceptSplit) continue;
    const edgeMargin = drag.shiftKey ? 0 : Math.min(14, box.w * 0.15);
    if (x >= box.x + edgeMargin && x <= box.x + box.w - edgeMargin) {
      return box;
    }
  }
  return null;
}

function syncTabSplitDwell(x: number, y: number, drag: ActiveTabDrag) {
  if (drag.shiftKey) {
    clearTabSplitDwell();
    return;
  }
  const candidate = findHoveredTabForSplitDwell(x, y, drag);
  if (!candidate) {
    clearTabSplitDwell();
    return;
  }
  if (splitDwellArmedTabId === candidate.tabId) {
    return;
  }
  if (splitDwellArmedTabId && splitDwellArmedTabId !== candidate.tabId) {
    splitDwellArmedTabId = null;
  }
  if (
    splitDwellTabId === candidate.tabId &&
    splitDwellTimer !== null &&
    Math.hypot(x - splitDwellAnchorX, y - splitDwellAnchorY) <= TAB_SPLIT_DWELL_MOVE_TOLERANCE
  ) {
    return;
  }
  clearTabSplitDwell(false);
  const targetId = candidate.tabId;
  const dragGen = tabMeasureGen;
  splitDwellTabId = targetId;
  splitDwellAnchorX = x;
  splitDwellAnchorY = y;
  splitDwellTimer = setTimeout(() => {
    splitDwellTimer = null;
    if (dragGen !== tabMeasureGen) return;
    const cur = _activeTabDrag();
    if (!cur || cur.sourceTabId !== drag.sourceTabId) return;
    const stillOver = findHoveredTabForSplitDwell(cur.x, cur.y, cur);
    if (!stillOver || stillOver.tabId !== targetId) return;
    splitDwellArmedTabId = targetId;
    _hoveredTabDropTarget.set(hitTestTabDrop(cur.x, cur.y, cur));
  }, TAB_SPLIT_DWELL_MS);
}

function hitTestTabDrop(
  x: number,
  y: number,
  drag: ActiveTabDrag,
): ResolvedTabDropTarget | null {
  const win = measuredWindowBounds;
  const bar = measuredTabDragBarBox;
  const tabBarBottom = bar ? bar.y + bar.h : 44;

  // Give horizontal tab reordering a generous top corridor (-32px) so slight upward drift
  // near the top of the title bar never accidentally detaches a window.
  const outsideWindow =
    win !== null &&
    (x < -24 || y < -32 || x > win.width + 24 || y > win.height + 24);
  if (outsideWindow && win !== null) {
    const sx = win.originX + x;
    const sy = win.originY + y;
    for (const ow of measuredOtherWindows) {
      if (sx >= ow.x - 8 && sx <= ow.x + ow.w + 8 && sy >= ow.y - 8 && sy <= ow.y + ow.h + 8) {
        return {
          kind: "other-window",
          targetWindowId: ow.windowId,
          label: t("dragGhost.moveToWindow"),
        };
      }
    }
    if (sourceTabCountOnDrag > 1) {
      return {
        kind: "detach-window",
        label: t("dragGhost.detachToNewWindow"),
      };
    }
    return null;
  }

  // Horizontal drag inside/near the tab bar reorders tabs with zero dead half-tab zone.
  if (y >= -32 && y <= tabBarBottom + 18) {
    if (measuredTabBoxes.length > 1 && sourceTabIndexOnDrag >= 0) {
      const sourceBox = measuredTabBoxes.find((b) => b.tabId === drag.sourceTabId);
      if (sourceBox && x >= sourceBox.x && x <= sourceBox.x + sourceBox.w) {
        return null;
      }

      let hoveredBox: MeasuredTabBox | null = null;
      for (const box of measuredTabBoxes) {
        if (x >= box.x - 4 && x <= box.x + box.w + 4) {
          hoveredBox = box;
          break;
        }
      }
      if (!hoveredBox) {
        const first = measuredTabBoxes[0];
        const last = measuredTabBoxes[measuredTabBoxes.length - 1];
        if (x < first.x) {
          hoveredBox = first;
        } else if (x > last.x + last.w) {
          hoveredBox = last;
        }
      }

      if (hoveredBox && hoveredBox.tabId !== drag.sourceTabId) {
        const splitTarget = findHoveredTabForSplitDwell(x, y, drag);
        if (
          splitTarget &&
          splitTarget.tabId === hoveredBox.tabId &&
          (drag.shiftKey || splitDwellArmedTabId === hoveredBox.tabId)
        ) {
          return {
            kind: "tab",
            targetTabId: hoveredBox.tabId,
            side: "right",
            label: t("dragGhost.splitWith", { label: hoveredBox.label }),
          };
        }
        if (hoveredBox.index < sourceTabIndexOnDrag) {
          return {
            kind: "reorder",
            insertIndex: hoveredBox.index,
            indicatorTabId: hoveredBox.tabId,
            indicatorSide: "left",
            label: "",
          };
        }
        return {
          kind: "reorder",
          insertIndex: hoveredBox.index + 1,
          indicatorTabId: hoveredBox.tabId,
          indicatorSide: "right",
          label: "",
        };
      }
    }
    return null;
  }

  const ws = measuredWorkspaceBox;
  const curTabId = getTabsStore(drag.windowId)?.activeTabId() ?? activeTabId();
  if (
    ws &&
    curTabId !== drag.sourceTabId &&
    x >= ws.x &&
    x <= ws.x + ws.w &&
    y >= ws.y &&
    y <= ws.y + ws.h
  ) {
    const side: PaneId = x < ws.x + ws.w / 2 ? "left" : "right";
    return {
      kind: "workspace",
      targetTabId: curTabId,
      side,
      label: side === "left" ? t("dragGhost.splitLeft") : t("dragGhost.splitRight"),
    };
  }

  if (sourceTabCountOnDrag > 1 && (y < -32 || y > tabBarBottom + 44)) {
    return {
      kind: "detach-window",
      label: t("dragGhost.detachToNewWindow"),
    };
  }

  return null;
}

async function captureTabDropMeasurements(
  gen: number,
  winId: string,
  sourceTabId: string,
): Promise<void> {
  const store = getTabsStore(winId);
  const allTabs = store ? store.tabs() : tabs();
  const currentActiveTabId = store ? store.activeTabId() : activeTabId();
  const sourceTab = allTabs.find((item) => item.id === sourceTabId);
  const canSplitSource = Boolean(sourceTab && canTabMergeIntoDualPane(sourceTab));
  const collectedTabs: MeasuredTabBox[] = [];
  let wsBox: MeasuredBox | null = null;
  let barBox: MeasuredBox | null = null;
  const jobs: Promise<void>[] = [];
  const winTabRefs = tabRefsForWindow(winId);
  const wsRef = _workspaceDropRefs.get(winId) ?? null;
  const barRef = _tabBarDropRefs.get(winId) ?? null;

  const rawWinBounds = Window.get(winId)?.state()?.bounds;
  const surfaceSize = windowSize();
  const nextWinBounds =
    rawWinBounds && rawWinBounds.size.width > 0 && rawWinBounds.size.height > 0
      ? {
          originX: rawWinBounds.origin.x,
          originY: rawWinBounds.origin.y,
          width: surfaceSize.width > 0 ? surfaceSize.width : rawWinBounds.size.width,
          height: surfaceSize.height > 0 ? surfaceSize.height : rawWinBounds.size.height,
        }
      : surfaceSize.width > 0 && surfaceSize.height > 0
        ? {
            originX: 0,
            originY: 0,
            width: surfaceSize.width,
            height: surfaceSize.height,
          }
        : null;

  for (let index = 0; index < allTabs.length; index++) {
    const tab = allTabs[index];
    const ref = winTabRefs.get(tab.id);
    if (!ref) continue;
    const label = tabTitle(tab);
    const canAcceptSplit = tab.id !== sourceTabId && canTabAcceptSplit(tab);
    jobs.push(
      measureWithTimeout(ref, 250).then((m) => {
        if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
        collectedTabs.push({
          tabId: tab.id,
          index,
          label,
          canAcceptSplit,
          x: m.pagePosition.x,
          y: m.pagePosition.y,
          w: m.bounds.size.width,
          h: m.bounds.size.height,
        });
      }),
    );
  }

  if (canSplitSource) {
    const active = allTabs.find((t) => t.id === currentActiveTabId);
    if (wsRef && active && active.id !== sourceTabId && canTabAcceptSplit(active)) {
      jobs.push(
        measureWithTimeout(wsRef, 250).then((m) => {
          if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
          wsBox = {
            x: m.pagePosition.x,
            y: m.pagePosition.y,
            w: m.bounds.size.width,
            h: m.bounds.size.height,
          };
        }),
      );
    }
  }

  if (barRef) {
    jobs.push(
      measureWithTimeout(barRef, 250).then((m) => {
        if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
        barBox = {
          x: m.pagePosition.x,
          y: m.pagePosition.y,
          w: m.bounds.size.width,
          h: m.bounds.size.height,
        };
      }),
    );
  }

  const nextOtherWindows: MeasuredOtherWindow[] = [];
  for (const w of openWindows()) {
    if (w.id === winId) continue;
    const st = Window.get(w.id)?.state();
    if (st && st.visible !== false && st.bounds.size.width > 0 && st.bounds.size.height > 0) {
      nextOtherWindows.push({
        windowId: w.id,
        x: st.bounds.origin.x,
        y: st.bounds.origin.y,
        w: st.bounds.size.width,
        h: st.bounds.size.height,
      });
    }
  }

  await Promise.all(jobs);
  if (gen !== tabMeasureGen) return;

  collectedTabs.sort((a, b) => a.index - b.index);
  measuredTabBoxes = collectedTabs;
  measuredWorkspaceBox = wsBox;
  measuredTabDragBarBox = barBox;
  measuredWindowBounds = nextWinBounds;
  measuredOtherWindows = nextOtherWindows;
  sourceTabCountOnDrag = allTabs.length;
  sourceTabIndexOnDrag = allTabs.findIndex((t) => t.id === sourceTabId);
  canSplitSourceOnDrag = canSplitSource;

  const cur = _activeTabDrag();
  if (cur) {
    syncTabSplitDwell(cur.x, cur.y, cur);
    _hoveredTabDropTarget.set(hitTestTabDrop(cur.x, cur.y, cur));
  }
}

export function startTabDrag(
  sourceTabId: string,
  title: string,
  pageX: number,
  pageY: number,
  shiftKey = false,
) {
  const winId = currentWindowId();
  const gen = ++tabMeasureGen;
  clearTabSplitDwell();
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  measuredTabDragBarBox = null;
  measuredWindowBounds = null;
  measuredOtherWindows = [];
  const initialList = getTabsStore(winId)?.tabs() ?? tabs();
  sourceTabCountOnDrag = initialList.length;
  sourceTabIndexOnDrag = initialList.findIndex((t) => t.id === sourceTabId);
  const srcTab = initialList[sourceTabIndexOnDrag];
  canSplitSourceOnDrag = Boolean(srcTab && canTabMergeIntoDualPane(srcTab));
  _hoveredTabDropTarget.set(null);
  _activeTabDrag.set({ windowId: winId, sourceTabId, title, x: pageX, y: pageY, shiftKey });
  pendingTabMeasure = captureTabDropMeasurements(gen, winId, sourceTabId);
}

export function updateTabDrag(pageX: number, pageY: number, shiftKey = false) {
  const cur = _activeTabDrag();
  if (!cur) return;
  const next: ActiveTabDrag = { ...cur, x: pageX, y: pageY, shiftKey };
  _activeTabDrag.set(next);
  syncTabSplitDwell(pageX, pageY, next);
  _hoveredTabDropTarget.set(hitTestTabDrop(pageX, pageY, next));
}

export function finishTabDrag() {
  const cur = _activeTabDrag();
  let target = _hoveredTabDropTarget();
  const measureJob = pendingTabMeasure;

  clearTabSplitDwell();
  _activeTabDrag.set(null);
  _hoveredTabDropTarget.set(null);
  if (!cur) return;

  void (async () => {
    if (!target && measureJob) {
      await measureJob;
      target = hitTestTabDrop(cur.x, cur.y, cur);
    }
    const winBounds = measuredWindowBounds;
    measuredTabBoxes = [];
    measuredWorkspaceBox = null;
    measuredTabDragBarBox = null;
    measuredWindowBounds = null;
    measuredOtherWindows = [];
    sourceTabIndexOnDrag = -1;
    canSplitSourceOnDrag = false;
    pendingTabMeasure = null;
    if (!target) return;
    if (target.kind === "reorder") {
      const store = getTabsStore(cur.windowId);
      if (store) {
        store.reorderTab(cur.sourceTabId, target.insertIndex);
      } else {
        reorderTab(cur.sourceTabId, target.insertIndex);
      }
    } else if (target.kind === "other-window") {
      moveTabToWindow(cur.sourceTabId, cur.windowId, target.targetWindowId);
    } else if (target.kind === "detach-window") {
      const dropPosition: Point | undefined = winBounds
        ? {
            x: Math.round(winBounds.originX + cur.x - 100),
            y: Math.round(winBounds.originY + cur.y - 20),
          }
        : undefined;
      moveTabToNewWindow(cur.sourceTabId, dropPosition, cur.windowId);
    } else {
      const store = getTabsStore(cur.windowId);
      if (store) {
        store.mergeTabIntoDualPane(cur.sourceTabId, target.targetTabId, target.side);
      } else {
        mergeTabIntoDualPane(cur.sourceTabId, target.targetTabId, target.side);
      }
    }
  })();
}

export function cancelTabDrag() {
  tabMeasureGen += 1;
  clearTabSplitDwell();
  pendingTabMeasure = null;
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  measuredTabDragBarBox = null;
  measuredWindowBounds = null;
  measuredOtherWindows = [];
  sourceTabIndexOnDrag = -1;
  canSplitSourceOnDrag = false;
  _activeTabDrag.set(null);
  _hoveredTabDropTarget.set(null);
}

// ---------------------------------------------------------------------------
// Dual-Pane Header Drag & Drop (Detach up to Tab Bar / Swap across Workspace)
// ---------------------------------------------------------------------------

export interface ActivePaneDrag {
  windowId: string;
  sourcePane: PaneId;
  title: string;
  x: number;
  y: number;
}

export interface ResolvedPaneDropTarget {
  kind: "tabbar" | "swap";
  label: string;
}

const _tabBarDropRefs = new Map<string, ViewRef>();
const _activePaneDrag = signal<ActivePaneDrag | null>(null);
const _hoveredPaneDropTarget = signal<ResolvedPaneDropTarget | null>(null);

let measuredTabBarBox: MeasuredBox | null = null;
let measuredPaneWorkspaceBox: MeasuredBox | null = null;
let paneMeasureGen = 0;
let pendingPaneMeasure: Promise<void> | null = null;

export const activePaneDrag = () => {
  const drag = _activePaneDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
export const hoveredPaneDropTarget = () => {
  const drag = _activePaneDrag();
  return drag && drag.windowId === currentWindowId() ? _hoveredPaneDropTarget() : null;
};
export const isPaneBeingDragged = (pane: PaneId) => activePaneDrag()?.sourcePane === pane;
export const isTabBarDetachHovered = () => hoveredPaneDropTarget()?.kind === "tabbar";
export const workspaceSwapDropSide = (): PaneId | null => {
  const drag = activePaneDrag();
  const target = hoveredPaneDropTarget();
  if (!drag || target?.kind !== "swap") return null;
  return drag.sourcePane === "left" ? "right" : "left";
};

export function registerTabBarDropRef(ref: ViewRef | null) {
  const winId = currentWindowId();
  if (ref) _tabBarDropRefs.set(winId, ref);
  else _tabBarDropRefs.delete(winId);
}

/** Releases all registered drag-drop refs when a window unmounts. */
export function cleanupWindowDragRefs(winId: string) {
  _tabRefsByWindow.delete(winId);
  _workspaceDropRefs.delete(winId);
  _tabBarDropRefs.delete(winId);
  if (_activeFileDrag()?.windowId === winId) {
    cancelFileDrag();
  }
  if (_activeTabDrag()?.windowId === winId) {
    cancelTabDrag();
  }
  if (_activePaneDrag()?.windowId === winId) {
    cancelPaneDrag();
  }
}

function hitTestPaneDrop(
  x: number,
  y: number,
  drag: ActivePaneDrag,
): ResolvedPaneDropTarget | null {
  const bar = measuredTabBarBox;
  const ws = measuredPaneWorkspaceBox;
  // Match anywhere across the full top tab/title bar band (including empty space right of the last tab).
  const tabBarBottom = bar
    ? Math.max(bar.y + bar.h + 24, 60)
    : ws
      ? Math.max(ws.y - 48, 60)
      : 60;
  if (y <= tabBarBottom) {
    return { kind: "tabbar", label: t("dragGhost.detachToNewTab") };
  }

  if (ws && x >= ws.x && x <= ws.x + ws.w && y >= ws.y && y <= ws.y + ws.h) {
    const overSide: PaneId = x < ws.x + ws.w / 2 ? "left" : "right";
    if (overSide !== drag.sourcePane) {
      return { kind: "swap", label: t("dragGhost.swapPanes") };
    }
  }

  return null;
}

async function capturePaneDropMeasurements(gen: number, winId: string): Promise<void> {
  let barBox: MeasuredBox | null = null;
  let wsBox: MeasuredBox | null = null;
  const jobs: Promise<void>[] = [];
  const barRef = _tabBarDropRefs.get(winId) ?? null;
  const wsRef = _workspaceDropRefs.get(winId) ?? null;

  if (barRef) {
    jobs.push(
      barRef
        .measure()
        .then((m) => {
          if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
          barBox = {
            x: m.pagePosition.x,
            y: m.pagePosition.y,
            w: m.bounds.size.width,
            h: m.bounds.size.height,
          };
        })
        .catch(() => {}),
    );
  }

  if (wsRef) {
    jobs.push(
      wsRef
        .measure()
        .then((m) => {
          if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
          wsBox = {
            x: m.pagePosition.x,
            y: m.pagePosition.y,
            w: m.bounds.size.width,
            h: m.bounds.size.height,
          };
        })
        .catch(() => {}),
    );
  }

  await Promise.all(jobs);
  if (gen !== paneMeasureGen) return;

  measuredTabBarBox = barBox;
  measuredPaneWorkspaceBox = wsBox;

  const cur = _activePaneDrag();
  if (cur) {
    _hoveredPaneDropTarget.set(hitTestPaneDrop(cur.x, cur.y, cur));
  }
}

export function startPaneDrag(sourcePane: PaneId, title: string, pageX: number, pageY: number) {
  const winId = currentWindowId();
  const gen = ++paneMeasureGen;
  measuredTabBarBox = null;
  measuredPaneWorkspaceBox = null;
  _hoveredPaneDropTarget.set(null);
  _activePaneDrag.set({ windowId: winId, sourcePane, title, x: pageX, y: pageY });
  pendingPaneMeasure = capturePaneDropMeasurements(gen, winId);
}

export function updatePaneDrag(pageX: number, pageY: number) {
  const cur = _activePaneDrag();
  if (!cur) return;
  const next: ActivePaneDrag = { ...cur, x: pageX, y: pageY };
  _activePaneDrag.set(next);
  _hoveredPaneDropTarget.set(hitTestPaneDrop(pageX, pageY, next));
}

export function finishPaneDrag() {
  const cur = _activePaneDrag();
  let target = _hoveredPaneDropTarget();
  const measureJob = pendingPaneMeasure;

  _activePaneDrag.set(null);
  _hoveredPaneDropTarget.set(null);
  if (!cur) return;

  void (async () => {
    if (!target && measureJob) {
      await measureJob;
      target = hitTestPaneDrop(cur.x, cur.y, cur);
    }
    measuredTabBarBox = null;
    measuredPaneWorkspaceBox = null;
    pendingPaneMeasure = null;
    if (!target) return;
    if (target.kind === "tabbar") {
      splitPaneToNewTab(cur.sourcePane);
    } else if (target.kind === "swap") {
      swapDualPanes();
    }
  })();
}

export function cancelPaneDrag() {
  paneMeasureGen += 1;
  pendingPaneMeasure = null;
  measuredTabBarBox = null;
  measuredPaneWorkspaceBox = null;
  _activePaneDrag.set(null);
  _hoveredPaneDropTarget.set(null);
}
