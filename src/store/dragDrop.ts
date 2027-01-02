// Internal drag-and-drop coordinator for moving/copying entries onto folders, tabs, sidebar, and dual panes.
import type { Point } from "nsh";
import { signal, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { FileSystem, type TransferKind } from "explorer-fs";
import { OsShell, type ExternalDragResult } from "os-shell";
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
  bumpRefreshTickAllWindows,
  canTabAcceptSplit,
  canTabMergeIntoDualPane,
  getTabsStore,
  isNonDirectoryPath,
  isVirtualView,
  moveTabToNewWindow,
  moveTabToWindow,
  tabTitle,
  type PaneId,
} from "./tabs";

export type FileDragSource = {
  path: string;
  name: string;
  isDir: boolean;
} & (
  | { kind: "file-entry"; pane: PaneId; ancestor?: boolean }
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
const externalDragInFlight = signal<ActiveFileDrag | null>(null);
export const isExternalDragInFlight = () => !!externalDragInFlight();
export const nativeDragHasFolders = () => !!externalDragInFlight()?.dirPaths.length;
export const fileDragEnabled = () => !externalDragInFlight();
type ExternalDrag = {
  paths: Set<string>;
  finishedAt: number | null;
  result: Promise<ExternalDragResult | null>;
};
let recentExternalDrag: ExternalDrag | null = null;

// Keep the native preview separate from activeFileDrag. Re-enabling NSH's
// drag source while OLE owns capture would allow two drops for one gesture.
const externalHover = signal<{
  owner: object;
  windowId: string;
  target: (ResolvedDropTarget & { kind: "folder" }) | null;
} | null>(null);

type ExternalDragPointerListener = (x: number, y: number, control: boolean) => void;
const externalPointerListeners = new Map<string, ExternalDragPointerListener>();
let lastExternalPointer: { windowId: string; x: number; y: number; control: boolean } | null = null;

export function bindExternalDragPointer(windowId: string, fn: ExternalDragPointerListener) {
  externalPointerListeners.set(windowId, fn);
  if (lastExternalPointer?.windowId === windowId) {
    fn(lastExternalPointer.x, lastExternalPointer.y, lastExternalPointer.control);
  }
  return () => {
    if (externalPointerListeners.get(windowId) === fn) {
      externalPointerListeners.delete(windowId);
    }
  };
}

export function updateExternalDragPointer(
  windowId: string,
  x: number,
  y: number,
  control: boolean,
) {
  if (!externalDragInFlight()) return;
  lastExternalPointer = { windowId, x, y, control };
  externalPointerListeners.get(windowId)?.(x, y, control);
}

export function externalFolderDestination(owner: object) {
  const hover = externalHover();
  return hover?.owner === owner ? hover.target?.destPath ?? "" : "";
}

export function hoverExternalFolder(owner: object, windowId: string, destPath: string, label: string) {
  const drag = externalDragInFlight();
  if (!drag) return;
  // OLE tracks Ctrl even when the pointer is stationary. Publish only the folder policy.
  OsShell.setExternalDragMoveTarget(nativeDragMode(drag.paths, destPath, false) === "move");
  externalHover.set({
    owner,
    windowId,
    target: destPath ? { id: destPath, kind: "folder", destPath, label } : null,
  });
}

function clearExternalHover() {
  if (!externalHover()) return;
  OsShell.setExternalDragMoveTarget(false);
  externalHover.set(null);
}

export function leaveExternalFolder(owner: object) {
  if (externalHover()?.owner === owner) clearExternalHover();
}

export function externalFilePreview() {
  const drag = externalDragInFlight();
  const hover = externalHover();
  return drag && hover?.windowId === currentWindowId() ? { drag, target: hover.target } : null;
}

function pathVolumeRoot(path: string): string {
  const norm = path.trim().replace(/\//g, "\\");
  if (/^[a-zA-Z]:/.test(norm)) return norm.slice(0, 2).toLowerCase();
  if (norm.startsWith("\\\\")) {
    const parts = norm.slice(2).split("\\").filter(Boolean);
    if (parts.length >= 2) return `\\\\${parts[0].toLowerCase()}\\${parts[1].toLowerCase()}`;
  }
  return "";
}

/** Shared by the native drag badge and the final transfer. */
export function nativeDragMode(paths: readonly string[], destDir: string, control: boolean): TransferKind {
  const volume = pathVolumeRoot(destDir);
  return !control && volume && paths.every((p) => pathVolumeRoot(p) === volume) ? "move" : "copy";
}

/**
 * Returns `false` when an outbound VeloFiles OLE drag is hovering its own source directory,
 * a dragged folder itself, or a descendant of a dragged folder so UI drop overlays stay clean.
 */
export function canReceiveActiveExternalDrag(destDir: string): boolean {
  if (!destDir || isNonDirectoryPath(destDir)) return false;
  if (!externalDragInFlight() || !recentExternalDrag) return true;
  const dstKey = normalizePathKey(destDir);
  if (!dstKey) return false;
  let allSameParent = true;
  for (const srcKey of recentExternalDrag.paths) {
    if (dstKey === srcKey) return false;
    const prefix = srcKey.endsWith("\\") ? srcKey : `${srcKey}\\`;
    if (dstKey.startsWith(prefix)) return false;
    const parent = FileSystem.parentDir(srcKey);
    if (!parent || normalizePathKey(parent) !== dstKey) {
      allSameParent = false;
    }
  }
  return !allSameParent;
}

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
 * until the Drop callback returns. Keep the result with its paths so a queued
 * onFileDrop gets the same button-up modifiers even if OLE has already returned.
 */
export function externalDragResultFor(paths: readonly string[]) {
  return paths.some(isRecentExternalDragPath) ? recentExternalDrag?.result : undefined;
}

export const activeFileDrag = () => {
  const drag = _activeFileDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
// Show both folder destinations as soon as a drag starts. OLE takes over
// before the pointer reaches either target and clears the internal drag.
export const isDraggingFolders = () => {
  const drag = externalDragInFlight() ?? _activeFileDrag();
  return !!drag?.dirPaths.length && drag.windowId === currentWindowId();
};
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
  const native = externalDragInFlight();
  if (native) return canStage(native);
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
  const nextDrag: ActiveFileDrag = {
    windowId: winId,
    source,
    paths,
    dirPaths: dirPaths.filter((p) => !isArchiveView(p) && !isVirtualView(p)),
    mode: copy ? "copy" : "move",
  };
  // On a real Windows desktop drag of local files/folders, start native OLE SHDoDragDrop
  // immediately (like Windows Explorer) so Alt+Tab switching and drops onto overlapping
  // windows work without racing the OS task switcher or needing to leave the window edge.
  if (
    source.kind !== "sidebar-shortcut" &&
    typeof OsShell.canContinueExternalDrag === "function" &&
    OsShell.canContinueExternalDrag() === true &&
    typeof OsShell.startExternalFileDrag === "function"
  ) {
    const localPaths = extractExternalDragPaths(nextDrag);
    if (localPaths.length > 0 && localPaths.length === paths.length) {
      if (handoffToExternalFileDrag(nextDrag)) {
        return;
      }
    }
  }
  _activeFileDrag.set(nextDrag);
}

function extractExternalDragPaths(drag: ActiveFileDrag): string[] {
  if (drag.source.kind === "sidebar-shortcut") return [];
  return drag.paths.filter((p) => !!p && !isNonDirectoryPath(p));
}

function handoffToExternalFileDrag(drag: ActiveFileDrag) {
  const { paths } = drag;
  if (externalDragInFlight() || paths.length === 0) return false;
  if (typeof OsShell.startExternalFileDrag !== "function") return false;

  // The receiving application can choose MOVE until the drag loop ends.
  const release = reservePaths({ write: paths });
  if (typeof release === "string") {
    cancelFileDrag();
    showNotice(release, true);
    return false;
  }
  // Removing dragValue ends NSH's drag before OLE takes mouse capture.
  externalDragInFlight.set(drag);
  cancelFileDrag();

  let dragPromise: Promise<ExternalDragResult>;
  try {
    dragPromise = Promise.resolve(OsShell.startExternalFileDrag(paths));
  } catch {
    release();
    clearExternalHover();
    lastExternalPointer = null;
    externalDragInFlight.set(null);
    recentExternalDrag = null;
    return false;
  }

  const result = dragPromise
    .then((result) => {
      if (result && !result.cancelled) {
        invalidateFolderSizesForPaths(paths);
        bumpRefreshTickAllWindows();
      }
      return result;
    })
    .catch(() => null)
    .finally(() => {
      release();
      clearExternalHover();
      lastExternalPointer = null;
      externalDragInFlight.set(null);
      dragRecord.finishedAt = Date.now();
    });
  const dragRecord: ExternalDrag = {
    paths: new Set(paths.map(normalizePathKey)),
    finishedAt: null,
    result,
  };
  recentExternalDrag = dragRecord;
  return true;
}

function handoffDragToExternal(drag: ActiveFileDrag): boolean {
  const paths = extractExternalDragPaths(drag);
  if (paths.length === 0) return false;
  return handoffToExternalFileDrag({ ...drag, paths });
}

/**
 * Hands off an active in-window file drag to Windows OLE (e.g. when pressing Alt+Tab,
 * Win+Tab, or Win+D while dragging inside VeloFiles so the user can drop onto a window
 * that overlaps the same screen area).
 */
export function handoffActiveFileDrag(windowId?: string): boolean {
  const drag = windowId ? _activeFileDrag() : activeFileDrag();
  if (!drag) return false;
  if (windowId && drag.windowId !== windowId) return false;
  return handoffDragToExternal(drag);
}

/**
 * Clears any stale in-window file drag when a VeloFiles window loses focus without having
 * handed off to OLE (a background process cannot safely start Windows `SHDoDragDrop`).
 */
export function handleFileDragWindowBlur(windowId: string): void {
  const drag = _activeFileDrag();
  if (!drag || drag.windowId !== windowId) return;
  cancelFileDrag();
}

// NSH owns all in-window hit testing. Only Windows OLE needs window coordinates.
export function updateFileDrag(
  pageX: number,
  pageY: number,
  copy: boolean,
  switchingApp = false,
) {
  const drag = activeFileDrag();
  if (!drag) return;
  setFileDragCopyMode(copy);
  if (drag.source.kind === "sidebar-shortcut") return;
  const bounds = fileDragWindowBounds;
  const outsideBounds =
    !!bounds && (pageX < 0 || pageY < 0 || pageX > bounds.width || pageY > bounds.height);
  const overOtherWindow =
    !switchingApp &&
    !outsideBounds &&
    typeof OsShell.isCursorOverOtherWindow === "function" &&
    OsShell.isCursorOverOtherWindow() === true;
  if (switchingApp || outsideBounds || overOtherWindow) {
    handoffDragToExternal(drag);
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

// NSH resolves the destination and local position. The store owns the
// reorder/split policy and the only screen-space operation, window transfer.
export interface TabDragSource {
  kind: "explorer-tab";
  windowId: string;
  sourceTabId: string;
}

export type TabDropLocation =
  | { kind: "tab"; tabId: string; x: number; y: number; width: number }
  | { kind: "workspace"; side: PaneId }
  | { kind: "window"; x: number; y: number; width: number; height: number };

type TabDropTarget =
  | { kind: "tab" | "workspace"; targetTabId: string; side: PaneId; label: string }
  | { kind: "reorder"; insertIndex: number; indicatorTabId: string; indicatorSide: PaneId }
  | { kind: "other-window"; targetWindowId: string; label: string }
  | { kind: "detach-window"; position: Point; label: string }
  | { kind: "preview"; label: "" };

const _activeTabDrag = signal<TabDragSource | null>(null);
// Only repaint the indicators when the visible action changes. The final
// window position and insertion index are resolved again on release.
const _hoveredTabDropTarget = signal<TabDropTarget | null>(null, {
  equals(a, b) {
    if (!a || !b || a.kind !== b.kind) return a === b;
    if (a.kind === "reorder" && b.kind === "reorder") {
      return a.indicatorTabId === b.indicatorTabId && a.indicatorSide === b.indicatorSide;
    }
    if (a.kind === "other-window" && b.kind === "other-window") {
      return a.targetWindowId === b.targetWindowId;
    }
    if ("targetTabId" in a && "targetTabId" in b) {
      return a.targetTabId === b.targetTabId && a.side === b.side && a.label === b.label;
    }
    return true;
  },
});
export const TAB_DROP_ABOVE_WINDOW = 32;
export const TAB_DROP_BELOW_BAR = 18;
const TAB_BAR_HEIGHT = 40;
const TAB_SPLIT_DWELL_MS = 400;
const TAB_SPLIT_DWELL_MOVE_TOLERANCE = 8;
let dwell: { tabId: string; x: number; y: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
let lastLocation: TabDropLocation | null = null;
let shiftDown = false;

export interface TabStripGeometry {
  left: number;
  right: number;
  tabWidth: number;
  gap: number;
  scrollX: number;
}

const tabStripGeometries = new Map<string, TabStripGeometry>();

export function setTabStripGeometry(windowId: string, geom: TabStripGeometry | null) {
  if (!geom) {
    tabStripGeometries.delete(windowId);
  } else {
    tabStripGeometries.set(windowId, geom);
  }
}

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
export const isCrossWindowTabDropHovered = () => {
  const target = _hoveredTabDropTarget();
  return target?.kind === "other-window" && target.targetWindowId === currentWindowId();
};

function clearTabSplitDwell() {
  if (dwell && dwell.timer !== null) clearTimeout(dwell.timer);
  dwell = null;
}

function splitAfterDwell(hit: Extract<TabDropLocation, { kind: "tab" }>): boolean {
  if (dwell?.tabId === hit.tabId) {
    if (dwell.timer === null) return true;
    if (Math.hypot(hit.x - dwell.x, hit.y - dwell.y) <= TAB_SPLIT_DWELL_MOVE_TOLERANCE) {
      return false;
    }
  }
  clearTabSplitDwell();
  const { tabId, x, y } = hit;
  const timer = setTimeout(() => {
    const source = _activeTabDrag();
    if (!source || !lastLocation || dwell?.timer !== timer) return;
    dwell.timer = null;
    _hoveredTabDropTarget.set(resolveTabDrop(source, lastLocation));
  }, TAB_SPLIT_DWELL_MS);
  dwell = { tabId, x, y, timer };
  return false;
}

export function setTabDragShift(shift: boolean) {
  if (shiftDown === shift) return;
  shiftDown = shift;
  const source = _activeTabDrag();
  if (source && lastLocation?.kind === "tab") {
    _hoveredTabDropTarget.set(resolveTabDrop(source, lastLocation));
  }
}

export function canDropTabOnWorkspace(source: TabDragSource) {
  const store = getTabsStore(source.windowId);
  if (!store || store.activeTabId() === source.sourceTabId) return false;
  const from = store.tabs().find((tab) => tab.id === source.sourceTabId);
  return !!from && canTabMergeIntoDualPane(from) && canTabAcceptSplit(store.activeTab());
}

function resolveTabDrop(source: TabDragSource, hit: TabDropLocation): TabDropTarget | null {
  const store = getTabsStore(source.windowId);
  if (!store) return null;
  const list = store.tabs();
  const from = list.findIndex((tab) => tab.id === source.sourceTabId);
  if (from < 0) return null;

  if (hit.kind !== "tab") clearTabSplitDwell();
  if (hit.kind === "workspace") {
    if (!canDropTabOnWorkspace(source)) return null;
    return {
      kind: "workspace",
      targetTabId: store.activeTabId(),
      side: hit.side,
      label: hit.side === "left" ? t("dragGhost.splitLeft") : t("dragGhost.splitRight"),
    };
  }

  let to: number;
  if (hit.kind === "window") {
    const { x, y, width, height } = hit;
    // Preserve the title-bar drift allowance before detaching near the edges.
    const outside = x < -24 || y < -TAB_DROP_ABOVE_WINDOW || x > width + 24 || y > height + 24;
    const origin = Window.get(source.windowId)?.state()?.bounds.origin;
    const sx = (origin?.x ?? 0) + x;
    const sy = (origin?.y ?? 0) + y;
    if (outside) {
      for (const { id } of openWindows()) {
        if (id === source.windowId) continue;
        const state = Window.get(id)?.state();
        if (!state?.visible) continue;
        const { origin, size } = state.bounds;
        if (size.width <= 0 || size.height <= 0) continue;
        if (sx >= origin.x - 8 && sx <= origin.x + size.width + 8 &&
            sy >= origin.y - 8 && sy <= origin.y + size.height + 8) {
          return { kind: "other-window", targetWindowId: id, label: t("dragGhost.moveToWindow") };
        }
      }
    }
    if ((outside || y > TAB_BAR_HEIGHT + 44) && list.length > 1) {
      return {
        kind: "detach-window",
        position: { x: Math.round(sx - 100), y: Math.round(sy - 20) },
        label: t("dragGhost.detachToNewWindow"),
      };
    }
    if (y > TAB_BAR_HEIGHT + TAB_DROP_BELOW_BAR) return { kind: "preview", label: "" };
    if (outside) return null;
    // Map vertical drift above/below the clipped tab Scroll back to the tab under `x`.
    const geom = tabStripGeometries.get(source.windowId);
    if (geom && geom.tabWidth > 0 && x >= geom.left && x <= geom.right) {
      const idx = Math.floor((x - geom.left + geom.scrollX) / (geom.tabWidth + geom.gap));
      to = Math.max(0, Math.min(list.length - 1, idx));
    } else {
      // Empty space before the first tab or beyond the last tab.
      to = x < (geom?.left ?? 44) ? 0 : list.length - 1;
    }
  } else {
    to = list.findIndex((tab) => tab.id === hit.tabId);
    const edge = shiftDown ? 0 : Math.min(14, hit.width * 0.15);
    if (to < 0 || to === from || hit.x < edge || hit.x > hit.width - edge ||
        !canTabMergeIntoDualPane(list[from]) || !canTabAcceptSplit(list[to])) {
      clearTabSplitDwell();
    } else if (shiftDown || splitAfterDwell(hit)) {
      if (shiftDown) clearTabSplitDwell();
      return {
        kind: "tab", targetTabId: hit.tabId, side: "right",
        label: t("dragGhost.splitWith", { label: tabTitle(list[to]) }),
      };
    }
  }
  if (to < 0 || to === from) return null;
  return {
    kind: "reorder",
    insertIndex: to < from ? to : to + 1,
    indicatorTabId: list[to].id,
    indicatorSide: to < from ? "left" : "right",
  };
}

export function hoverTabDrop(source: TabDragSource, hit: TabDropLocation) {
  if (!_activeTabDrag()) _activeTabDrag.set(source);
  lastLocation = hit;
  _hoveredTabDropTarget.set(resolveTabDrop(source, hit));
}

export function finishTabDrag(source: TabDragSource, hit: TabDropLocation) {
  // Re-read tab order, split eligibility and window bounds at release.
  const target = resolveTabDrop(source, hit);
  cancelTabDrag();
  if (!target || target.kind === "preview") return;
  const { sourceTabId, windowId } = source;
  const store = getTabsStore(windowId);
  if (target.kind === "reorder") {
    store?.reorderTab(sourceTabId, target.insertIndex);
  } else if (target.kind === "other-window") {
    moveTabToWindow(sourceTabId, windowId, target.targetWindowId);
  } else if (target.kind === "detach-window") {
    moveTabToNewWindow(sourceTabId, target.position, windowId);
  } else {
    store?.mergeTabIntoDualPane(sourceTabId, target.targetTabId, target.side);
  }
}

export function cancelTabDrag() {
  clearTabSplitDwell();
  lastLocation = null;
  _activeTabDrag.set(null);
  _hoveredTabDropTarget.set(null);
}

// ---------------------------------------------------------------------------
// Dual-Pane Header Drag & Drop (Detach up to Tab Bar / Swap across Workspace)
// ---------------------------------------------------------------------------

export interface PaneDragSource {
  kind: "explorer-pane";
  windowId: string;
  tabId: string;
  sourcePane: PaneId;
}

export type PaneDropZone = PaneId | "tabbar" | null;
const _activePaneDrag = signal<(PaneDragSource & { over: PaneDropZone }) | null>(null);

export const activePaneDrag = () => {
  const drag = _activePaneDrag();
  return drag && drag.windowId === currentWindowId() ? drag : null;
};
export const isPaneBeingDragged = (pane: PaneId) => activePaneDrag()?.sourcePane === pane;
export const isTabBarDetachHovered = () => activePaneDrag()?.over === "tabbar";
export function workspaceSwapDropSide(): PaneId | null {
  const drag = activePaneDrag();
  if (!drag || drag.over === drag.sourcePane || drag.over === "tabbar") return null;
  return drag.over;
}

export function hoverPaneDrop(source: PaneDragSource, over: PaneDropZone) {
  _activePaneDrag.set({ ...source, over });
}

export function cancelPaneDrag() {
  _activePaneDrag.set(null);
}

export function finishPaneDrag(source: PaneDragSource, over: PaneDropZone) {
  cancelPaneDrag();
  const store = getTabsStore(source.windowId);
  if (!store || store.activeTabId() !== source.tabId || !store.activeTab().dualPane) return;
  if (over === "tabbar") store.splitPaneToNewTab(source.sourcePane);
  else if (over && over !== source.sourcePane) store.swapDualPanes();
}

export function cleanupWindowDrags(winId: string) {
  if (externalHover()?.windowId === winId) clearExternalHover();
  if (lastExternalPointer?.windowId === winId) lastExternalPointer = null;
  externalPointerListeners.delete(winId);
  if (_activeFileDrag()?.windowId === winId) cancelFileDrag();
  if (_activeTabDrag()?.windowId === winId) cancelTabDrag();
  if (_activePaneDrag()?.windowId === winId) cancelPaneDrag();
}
