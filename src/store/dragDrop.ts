// Internal drag-and-drop coordinator for moving/copying entries onto folders, tabs, sidebar, and dual panes.
import type { ViewRef } from "nsh";
import { signal } from "nsh";
import { FileSystem, type TransferKind } from "explorer-fs";
import { isArchiveView } from "../archivePath";
import { t } from "../i18n";
import { dropEntriesToFolder } from "./actions";
import {
  activeTabId,
  canTabAcceptSplit,
  isNonDirectoryPath,
  mergeTabIntoDualPane,
  splitPaneToNewTab,
  swapDualPanes,
  tabs,
  tabTitle,
  type PaneId,
} from "./tabs";

export type DropTargetKind = "folder" | "tab" | "sidebar" | "pane";

export interface RegisteredDropTarget {
  id: string;
  kind: DropTargetKind;
  priority: number;
  ref: ViewRef;
  getDestPath: () => string;
  getLabel: () => string;
}

export interface ActiveFileDrag {
  paths: string[];
  primaryName: string;
  sourcePane: PaneId;
  mode: TransferKind;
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

const _targets = new Map<string, RegisteredDropTarget>();
const _activeFileDrag = signal<ActiveFileDrag | null>(null);
const _hoveredDropTarget = signal<ResolvedDropTarget | null>(null);

let measuredTargets: MeasuredDropTarget[] = [];
let measureGen = 0;
let pendingMeasure: Promise<void> | null = null;

export const activeFileDrag = () => _activeFileDrag();
export const hoveredDropTarget = () => _hoveredDropTarget();
export const isDropTargetHovered = (id: string) => _hoveredDropTarget()?.id === id;
export const isPathBeingDragged = (path: string) => {
  const drag = _activeFileDrag();
  if (!drag) return false;
  const key = path.toLowerCase();
  return drag.paths.some((p) => p.toLowerCase() === key);
};

export function registerDropTarget(target: RegisteredDropTarget) {
  _targets.set(target.id, target);
}

export function unregisterDropTarget(id: string) {
  _targets.delete(id);
}

function normalizePathKey(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) return `${clean.toLowerCase()}\\`;
  return clean.toLowerCase();
}

function canDropOnTarget(drag: ActiveFileDrag, destPath: string): boolean {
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
    if (!canDropOnTarget(drag, t.destPath)) continue;
    return { id: t.id, kind: t.kind, destPath: t.destPath, label: t.label };
  }
  return null;
}

async function captureDropMeasurements(gen: number): Promise<void> {
  const collected: MeasuredDropTarget[] = [];
  const jobs: Promise<void>[] = [];

  for (const target of _targets.values()) {
    const destPath = target.getDestPath();
    if (!destPath || isNonDirectoryPath(destPath)) continue;
    const label = target.getLabel();
    jobs.push(
      target.ref
        .measure()
        .then((m) => {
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
        })
        .catch(() => {}),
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
) {
  if (paths.length === 0) return;
  const gen = ++measureGen;
  measuredTargets = [];
  _hoveredDropTarget.set(null);
  _activeFileDrag.set({
    paths,
    primaryName,
    sourcePane,
    mode: copyMode ? "copy" : "move",
    x: pageX,
    y: pageY,
  });
  pendingMeasure = captureDropMeasurements(gen);
}

export function updateFileDrag(pageX: number, pageY: number, copyMode: boolean) {
  const cur = _activeFileDrag();
  if (!cur) return;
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

  _activeFileDrag.set(null);
  _hoveredDropTarget.set(null);
  if (!cur) return;

  void (async () => {
    if (!target && measureJob) {
      await measureJob;
      target = hitTestTarget(cur.x, cur.y, cur);
    }
    measuredTargets = [];
    pendingMeasure = null;
    if (target) {
      dropEntriesToFolder(cur.mode, cur.paths, target.destPath);
    }
  })();
}

export function cancelFileDrag() {
  measureGen += 1;
  pendingMeasure = null;
  measuredTargets = [];
  _activeFileDrag.set(null);
  _hoveredDropTarget.set(null);
}

// ---------------------------------------------------------------------------
// Tab-to-Dual-Pane Drag & Drop
// ---------------------------------------------------------------------------

export interface ActiveTabDrag {
  sourceTabId: string;
  title: string;
  x: number;
  y: number;
}

export interface ResolvedTabDropTarget {
  kind: "tab" | "workspace";
  targetTabId: string;
  side: PaneId;
  label: string;
}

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

const _tabRefs = new Map<string, ViewRef>();
let _workspaceDropRef: ViewRef | null = null;

const _activeTabDrag = signal<ActiveTabDrag | null>(null);
const _hoveredTabDropTarget = signal<ResolvedTabDropTarget | null>(null);

let measuredTabBoxes: MeasuredTabBox[] = [];
let measuredWorkspaceBox: MeasuredBox | null = null;
let tabMeasureGen = 0;
let pendingTabMeasure: Promise<void> | null = null;

export const activeTabDrag = () => _activeTabDrag();
export const hoveredTabDropTarget = () => _hoveredTabDropTarget();
export const isTabBeingDragged = (tabId: string) => _activeTabDrag()?.sourceTabId === tabId;
export const isTabSplitDropHovered = (tabId: string) => {
  const target = _hoveredTabDropTarget();
  return target?.kind === "tab" && target.targetTabId === tabId;
};
export const workspaceSplitDropSide = (): PaneId | null => {
  const target = _hoveredTabDropTarget();
  return target?.kind === "workspace" ? target.side : null;
};

export function registerTabElement(tabId: string, ref: ViewRef) {
  _tabRefs.set(tabId, ref);
}

export function unregisterTabElement(tabId: string) {
  _tabRefs.delete(tabId);
}

export function registerWorkspaceDropRef(ref: ViewRef | null) {
  _workspaceDropRef = ref;
}

function hitTestTabDrop(
  x: number,
  y: number,
  drag: ActiveTabDrag,
): ResolvedTabDropTarget | null {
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

  return null;
}

async function captureTabDropMeasurements(gen: number, sourceTabId: string): Promise<void> {
  const allTabs = tabs();
  const collectedTabs: MeasuredTabBox[] = [];
  let wsBox: MeasuredBox | null = null;
  const jobs: Promise<void>[] = [];

  for (const tab of allTabs) {
    if (tab.id === sourceTabId || !canTabAcceptSplit(tab)) continue;
    const ref = _tabRefs.get(tab.id);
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

  const active = allTabs.find((t) => t.id === activeTabId());
  if (_workspaceDropRef && active && active.id !== sourceTabId && canTabAcceptSplit(active)) {
    jobs.push(
      _workspaceDropRef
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
  if (gen !== tabMeasureGen) return;

  measuredTabBoxes = collectedTabs;
  measuredWorkspaceBox = wsBox;

  const cur = _activeTabDrag();
  if (cur) {
    _hoveredTabDropTarget.set(hitTestTabDrop(cur.x, cur.y, cur));
  }
}

export function startTabDrag(sourceTabId: string, title: string, pageX: number, pageY: number) {
  const gen = ++tabMeasureGen;
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  _hoveredTabDropTarget.set(null);
  _activeTabDrag.set({ sourceTabId, title, x: pageX, y: pageY });
  pendingTabMeasure = captureTabDropMeasurements(gen, sourceTabId);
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
    measuredTabBoxes = [];
    measuredWorkspaceBox = null;
    pendingTabMeasure = null;
    if (target) {
      mergeTabIntoDualPane(cur.sourceTabId, target.targetTabId, target.side);
    }
  })();
}

export function cancelTabDrag() {
  tabMeasureGen += 1;
  pendingTabMeasure = null;
  measuredTabBoxes = [];
  measuredWorkspaceBox = null;
  _activeTabDrag.set(null);
  _hoveredTabDropTarget.set(null);
}

// ---------------------------------------------------------------------------
// Dual-Pane Header Drag & Drop (Detach up to Tab Bar / Swap across Workspace)
// ---------------------------------------------------------------------------

export interface ActivePaneDrag {
  sourcePane: PaneId;
  title: string;
  x: number;
  y: number;
}

export interface ResolvedPaneDropTarget {
  kind: "tabbar" | "swap";
  label: string;
}

let _tabBarDropRef: ViewRef | null = null;
const _activePaneDrag = signal<ActivePaneDrag | null>(null);
const _hoveredPaneDropTarget = signal<ResolvedPaneDropTarget | null>(null);

let measuredTabBarBox: MeasuredBox | null = null;
let measuredPaneWorkspaceBox: MeasuredBox | null = null;
let paneMeasureGen = 0;
let pendingPaneMeasure: Promise<void> | null = null;

export const activePaneDrag = () => _activePaneDrag();
export const hoveredPaneDropTarget = () => _hoveredPaneDropTarget();
export const isPaneBeingDragged = (pane: PaneId) => _activePaneDrag()?.sourcePane === pane;
export const isTabBarDetachHovered = () => _hoveredPaneDropTarget()?.kind === "tabbar";
export const workspaceSwapDropSide = (): PaneId | null => {
  const drag = _activePaneDrag();
  const target = _hoveredPaneDropTarget();
  if (!drag || target?.kind !== "swap") return null;
  return drag.sourcePane === "left" ? "right" : "left";
};

export function registerTabBarDropRef(ref: ViewRef | null) {
  _tabBarDropRef = ref;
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

async function capturePaneDropMeasurements(gen: number): Promise<void> {
  let barBox: MeasuredBox | null = null;
  let wsBox: MeasuredBox | null = null;
  const jobs: Promise<void>[] = [];

  if (_tabBarDropRef) {
    jobs.push(
      _tabBarDropRef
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

  if (_workspaceDropRef) {
    jobs.push(
      _workspaceDropRef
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
  const gen = ++paneMeasureGen;
  measuredTabBarBox = null;
  measuredPaneWorkspaceBox = null;
  _hoveredPaneDropTarget.set(null);
  _activePaneDrag.set({ sourcePane, title, x: pageX, y: pageY });
  pendingPaneMeasure = capturePaneDropMeasurements(gen);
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
