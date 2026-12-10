// Internal drag-and-drop coordinator for moving/copying entries onto folders, tabs, sidebar, and dual panes.
import type { Point, ViewRef } from "nsh";
import { signal, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { FileSystem, type TransferKind } from "explorer-fs";
import { OsShell } from "os-shell";
import { isArchiveView } from "../archivePath";
import { t } from "../i18n";
import {
  captureActionOrigin,
  dropEntriesToFolder,
  openFolderPathsInTabs,
  pinFolderPaths,
  tagPathsWithColor,
} from "./actions";
import { invalidateFolderSizesForDir } from "./folderSizes";
import { addPathsToShelf, SHELF_DROP_SENTINEL } from "./shelf";
import { isTagColor } from "./tags";
import { currentWindowId } from "./windows";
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
  splitPaneToNewTab,
  swapDualPanes,
  tabs,
  tabTitle,
  type PaneId,
} from "./tabs";

export type DropTargetKind =
  | "folder"
  | "tab"
  | "sidebar"
  | "pane"
  | "shelf"
  | "favorites"
  | "tab-bar"
  | "tag"
  | "tags-tab";

export const FAVORITES_DROP_SENTINEL = "__favorites__";
export const TAB_BAR_DROP_SENTINEL = "__tabbar__";
export const TAGS_TAB_DROP_SENTINEL = "__tags_tab__";

function isSpecialDropKind(kind: DropTargetKind): boolean {
  return (
    kind === "shelf" ||
    kind === "favorites" ||
    kind === "tab-bar" ||
    kind === "tag" ||
    kind === "tags-tab"
  );
}

export interface RegisteredDropTarget {
  id: string;
  kind: DropTargetKind;
  priority: number;
  ref: ViewRef;
  getDestPath: () => string;
  getLabel: () => string;
}

export interface ActiveFileDrag {
  windowId: string;
  paths: string[];
  dirPaths: string[];
  primaryName: string;
  sourcePane: PaneId;
  mode: TransferKind;
  fromSidebarShortcut?: boolean;
  x: number;
  y: number;
}

export interface ResolvedDropTarget {
  id: string;
  kind: DropTargetKind;
  destPath: string;
  label: string;
}

interface MeasuredDropTarget extends ResolvedDropTarget {
  priority: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

const _targetsByWindow = new Map<string, Map<string, RegisteredDropTarget>>();
const _activeFileDrag = signal<ActiveFileDrag | null>(null);
const _hoveredDropTarget = signal<ResolvedDropTarget | null>(null);
const _draggingFoldersWindowId = signal<string | null>(null);
const _dragFromSidebarWindowId = signal<string | null>(null);

function targetsForWindow(winId: string): Map<string, RegisteredDropTarget> {
  let map = _targetsByWindow.get(winId);
  if (!map) {
    map = new Map();
    _targetsByWindow.set(winId, map);
  }
  return map;
}

let activeFileDragWindowId: string | null = null;
let fileDragWindowBounds: { width: number; height: number } | null = null;
let externalDragInFlight = false;
let recentExternalDrag: { paths: Set<string>; finishedAt: number | null } | null = null;
let measuredTargets: MeasuredDropTarget[] = [];
let measureGen = 0;
let pendingMeasure: Promise<void> | null = null;
let remeasureTimer: ReturnType<typeof setTimeout> | null = null;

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

function clearRemeasureTimer() {
  if (remeasureTimer !== null) {
    clearTimeout(remeasureTimer);
    remeasureTimer = null;
  }
}

function scheduleDragRemeasure(winId: string) {
  if (remeasureTimer !== null) return;
  remeasureTimer = setTimeout(() => {
    remeasureTimer = null;
    if (activeFileDragWindowId !== winId) return;
    const gen = ++measureGen;
    pendingMeasure = captureDropMeasurements(gen, winId);
  }, 16);
}

export const activeFileDrag = () => {
  const drag = _activeFileDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
export const isDraggingFolders = () => _draggingFoldersWindowId() === currentWindowId();
export const isFileDragFromSidebar = () => _dragFromSidebarWindowId() === currentWindowId();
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

export function registerDropTarget(target: RegisteredDropTarget) {
  const winId = currentWindowId();
  const map = targetsForWindow(winId);
  const prev = map.get(target.id);
  map.set(target.id, target);
  // Only re-measure when a new or remounted target appears mid-drag (never subscribe to _activeFileDrag).
  if (activeFileDragWindowId === winId && (!prev || prev.ref !== target.ref)) {
    scheduleDragRemeasure(winId);
  }
}

export function unregisterDropTarget(id: string) {
  targetsForWindow(currentWindowId()).delete(id);
}

function normalizePathKey(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) return `${clean.toLowerCase()}\\`;
  return clean.toLowerCase();
}

function canDropOnTarget(drag: ActiveFileDrag, target: MeasuredDropTarget): boolean {
  if (
    drag.fromSidebarShortcut &&
    (target.kind === "favorites" || target.kind === "sidebar")
  ) {
    return false;
  }
  if (target.kind === "shelf" || target.destPath === SHELF_DROP_SENTINEL) {
    return drag.paths.some((p) => !isArchiveView(p) && !isVirtualView(p));
  }
  if (
    target.kind === "tag" ||
    target.kind === "tags-tab" ||
    target.destPath === TAGS_TAB_DROP_SENTINEL
  ) {
    return drag.paths.some((p) => !isArchiveView(p) && !isVirtualView(p));
  }
  if (
    target.kind === "favorites" ||
    target.destPath === FAVORITES_DROP_SENTINEL ||
    target.kind === "tab-bar" ||
    target.destPath === TAB_BAR_DROP_SENTINEL
  ) {
    return drag.dirPaths.length > 0;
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

function pointInTarget(x: number, y: number, t: MeasuredDropTarget): boolean {
  return x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h;
}

function hitTestTarget(
  x: number,
  y: number,
  drag: ActiveFileDrag,
): ResolvedDropTarget | null {
  for (const t of measuredTargets) {
    if (!pointInTarget(x, y, t)) continue;
    if (!canDropOnTarget(drag, t)) continue;
    return { id: t.id, kind: t.kind, destPath: t.destPath, label: t.label };
  }
  return null;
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

async function captureDropMeasurements(gen: number, winId: string): Promise<void> {
  const collected: MeasuredDropTarget[] = [];
  const jobs: Promise<void>[] = [];

  for (const target of targetsForWindow(winId).values()) {
    const destPath = target.getDestPath();
    if (!isSpecialDropKind(target.kind) && (!destPath || isNonDirectoryPath(destPath))) continue;
    const label = target.getLabel();
    jobs.push(
      measureWithTimeout(target.ref).then((m) => {
        if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
        collected.push({
          id: target.id,
          kind: target.kind,
          priority: target.priority,
          destPath,
          label,
          x: m.pagePosition.x,
          y: m.pagePosition.y,
          w: m.bounds.size.width,
          h: m.bounds.size.height,
        });
      }),
    );
  }

  await Promise.all(jobs);
  if (gen !== measureGen) return;

  collected.sort((a, b) => b.priority - a.priority);
  measuredTargets = collected;

  const cur = _activeFileDrag();
  if (cur) {
    _hoveredDropTarget.set(hitTestTarget(cur.x, cur.y, cur));
  }
}

export function startFileDrag(
  paths: string[],
  primaryName: string,
  sourcePane: PaneId,
  pageX: number,
  pageY: number,
  copyMode: boolean,
  dirPaths: string[] = [],
  options?: { fromSidebarShortcut?: boolean },
) {
  if (paths.length === 0) return;
  const winId = currentWindowId();
  const cleanDirPaths = dirPaths.filter((p) => !isArchiveView(p) && !isVirtualView(p));
  const fromSidebar = Boolean(options?.fromSidebarShortcut);
  clearRemeasureTimer();
  activeFileDragWindowId = winId;
  const rawWinBounds = Window.get(winId)?.state()?.bounds;
  const fallbackSize = windowSize();
  fileDragWindowBounds =
    rawWinBounds && rawWinBounds.size.width > 0 && rawWinBounds.size.height > 0
      ? { width: rawWinBounds.size.width, height: rawWinBounds.size.height }
      : fallbackSize.width > 0 && fallbackSize.height > 0
        ? { width: fallbackSize.width, height: fallbackSize.height }
        : null;
  const gen = ++measureGen;
  measuredTargets = [];
  _hoveredDropTarget.set(null);
  _draggingFoldersWindowId.set(cleanDirPaths.length > 0 ? winId : null);
  _dragFromSidebarWindowId.set(fromSidebar ? winId : null);
  _activeFileDrag.set({
    windowId: winId,
    paths,
    dirPaths: cleanDirPaths,
    primaryName,
    sourcePane,
    mode: copyMode ? "copy" : "move",
    fromSidebarShortcut: fromSidebar,
    x: pageX,
    y: pageY,
  });
  pendingMeasure = captureDropMeasurements(gen, winId);
}

function handoffToExternalFileDrag(paths: string[]) {
  if (externalDragInFlight || paths.length === 0) return;
  if (typeof OsShell.startExternalFileDrag !== "function") return;

  externalDragInFlight = true;
  recentExternalDrag = {
    paths: new Set(paths.map(normalizePathKey)),
    finishedAt: null,
  };
  cancelFileDrag();

  void Promise.resolve(OsShell.startExternalFileDrag(paths))
    .then((result) => {
      if (result && !result.cancelled) {
        const parents = new Set<string>();
        for (const p of paths) {
          const parent = FileSystem.parentDir(p);
          if (parent) parents.add(parent);
        }
        for (const dir of parents) {
          invalidateFolderSizesForDir(dir);
        }
        bumpRefreshTickAllWindows();
      }
    })
    .catch(() => {})
    .finally(() => {
      externalDragInFlight = false;
      if (recentExternalDrag) {
        recentExternalDrag.finishedAt = Date.now();
      }
    });
}

export function updateFileDrag(pageX: number, pageY: number, copyMode: boolean) {
  const cur = _activeFileDrag();
  if (!cur) return;

  const outsideWindow =
    fileDragWindowBounds !== null &&
    (pageX < -4 ||
      pageY < -4 ||
      pageX > fileDragWindowBounds.width + 4 ||
      pageY > fileDragWindowBounds.height + 4);

  if (outsideWindow && !cur.fromSidebarShortcut && !externalDragInFlight) {
    const localPaths = cur.paths.filter(
      (p) => Boolean(p) && !isArchiveView(p) && !isNonDirectoryPath(p),
    );
    if (localPaths.length > 0 && typeof OsShell.startExternalFileDrag === "function") {
      handoffToExternalFileDrag(localPaths);
      return;
    }
  }

  const next: ActiveFileDrag = {
    ...cur,
    mode: copyMode ? "copy" : "move",
    x: pageX,
    y: pageY,
  };
  _activeFileDrag.set(next);
  _hoveredDropTarget.set(hitTestTarget(pageX, pageY, next));
}

export function finishFileDrag() {
  const cur = _activeFileDrag();
  let target = _hoveredDropTarget();
  const measureJob = pendingMeasure;

  clearRemeasureTimer();
  activeFileDragWindowId = null;
  fileDragWindowBounds = null;
  _draggingFoldersWindowId.set(null);
  _dragFromSidebarWindowId.set(null);
  _activeFileDrag.set(null);
  _hoveredDropTarget.set(null);
  if (!cur) return;

  const origin = captureActionOrigin();

  void (async () => {
    if (!target && measureJob) {
      await measureJob;
      target = hitTestTarget(cur.x, cur.y, cur);
    }
    measuredTargets = [];
    pendingMeasure = null;
    if (target) {
      if (target.kind === "shelf") {
        void addPathsToShelf(cur.paths, origin);
      } else if (target.kind === "favorites") {
        void pinFolderPaths(cur.dirPaths, origin);
      } else if (target.kind === "tab-bar") {
        void openFolderPathsInTabs(cur.dirPaths, origin);
      } else if (target.kind === "tag" && isTagColor(target.destPath)) {
        tagPathsWithColor(cur.paths, target.destPath, origin);
      } else if (target.kind === "tags-tab") {
        // Hovering the Tags tab switcher only reveals the tag list; drop onto a color row to tag.
      } else {
        dropEntriesToFolder(cur.mode, cur.paths, target.destPath, origin);
      }
    }
  })();
}

export function cancelFileDrag() {
  clearRemeasureTimer();
  activeFileDragWindowId = null;
  fileDragWindowBounds = null;
  measureGen += 1;
  pendingMeasure = null;
  measuredTargets = [];
  _draggingFoldersWindowId.set(null);
  _dragFromSidebarWindowId.set(null);
  _activeFileDrag.set(null);
  _hoveredDropTarget.set(null);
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
}

export type ResolvedTabDropTarget =
  | {
      kind: "tab" | "workspace";
      targetTabId: string;
      side: PaneId;
      label: string;
    }
  | {
      kind: "detach-window";
      label: string;
    };

interface MeasuredTabBox {
  tabId: string;
  label: string;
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
let tabMeasureGen = 0;
let pendingTabMeasure: Promise<void> | null = null;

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
export const workspaceSplitDropSide = (): PaneId | null => {
  const target = hoveredTabDropTarget();
  return target?.kind === "workspace" ? target.side : null;
};
export const isTabDetachToWindowHovered = () =>
  hoveredTabDropTarget()?.kind === "detach-window";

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

function hitTestTabDrop(
  x: number,
  y: number,
  drag: ActiveTabDrag,
): ResolvedTabDropTarget | null {
  const win = measuredWindowBounds;
  const outsideWindow =
    win !== null &&
    (x < -8 || y < -8 || x > win.width + 8 || y > win.height + 8);
  if (outsideWindow) {
    return {
      kind: "detach-window",
      label: t("dragGhost.detachToNewWindow"),
    };
  }

  for (const box of measuredTabBoxes) {
    if (box.tabId === drag.sourceTabId) continue;
    if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
      return {
        kind: "tab",
        targetTabId: box.tabId,
        side: "right",
        label: box.label,
      };
    }
  }

  const ws = measuredWorkspaceBox;
  const curTabId = activeTabId();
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

  const bar = measuredTabDragBarBox;
  const tabBarBottom = bar ? bar.y + bar.h : 44;
  if (y < -6 || y > tabBarBottom + 44) {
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
  const nextWinBounds =
    rawWinBounds && rawWinBounds.size.width > 0 && rawWinBounds.size.height > 0
      ? {
          originX: rawWinBounds.origin.x,
          originY: rawWinBounds.origin.y,
          width: rawWinBounds.size.width,
          height: rawWinBounds.size.height,
        }
      : null;

  if (canSplitSource) {
    for (const tab of allTabs) {
      if (tab.id === sourceTabId || !canTabAcceptSplit(tab)) continue;
      const ref = winTabRefs.get(tab.id);
      if (!ref) continue;
      const label = tabTitle(tab);
      jobs.push(
        ref
          .measure()
          .then((m) => {
            if (!m || m.bounds.size.width <= 0 || m.bounds.size.height <= 0) return;
            collectedTabs.push({
              tabId: tab.id,
              label,
              x: m.pagePosition.x,
              y: m.pagePosition.y,
              w: m.bounds.size.width,
              h: m.bounds.size.height,
            });
          })
          .catch(() => {}),
      );
    }

    const active = allTabs.find((t) => t.id === currentActiveTabId);
    if (wsRef && active && active.id !== sourceTabId && canTabAcceptSplit(active)) {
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
  }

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

  await Promise.all(jobs);
  if (gen !== tabMeasureGen) return;

  measuredTabBoxes = collectedTabs;
  measuredWorkspaceBox = wsBox;
  measuredTabDragBarBox = barBox;
  measuredWindowBounds = nextWinBounds;

  const cur = _activeTabDrag();
  if (cur) {
    _hoveredTabDropTarget.set(hitTestTabDrop(cur.x, cur.y, cur));
  }
}

export function startTabDrag(sourceTabId: string, title: string, pageX: number, pageY: number) {
  const winId = currentWindowId();
  const gen = ++tabMeasureGen;
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  measuredTabDragBarBox = null;
  measuredWindowBounds = null;
  _hoveredTabDropTarget.set(null);
  _activeTabDrag.set({ windowId: winId, sourceTabId, title, x: pageX, y: pageY });
  pendingTabMeasure = captureTabDropMeasurements(gen, winId, sourceTabId);
}

export function updateTabDrag(pageX: number, pageY: number) {
  const cur = _activeTabDrag();
  if (!cur) return;
  const next: ActiveTabDrag = { ...cur, x: pageX, y: pageY };
  _activeTabDrag.set(next);
  _hoveredTabDropTarget.set(hitTestTabDrop(pageX, pageY, next));
}

export function finishTabDrag() {
  const cur = _activeTabDrag();
  let target = _hoveredTabDropTarget();
  const measureJob = pendingTabMeasure;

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
    pendingTabMeasure = null;
    if (!target) return;
    if (target.kind === "detach-window") {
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
  pendingTabMeasure = null;
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  measuredTabDragBarBox = null;
  measuredWindowBounds = null;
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
  _targetsByWindow.delete(winId);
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
