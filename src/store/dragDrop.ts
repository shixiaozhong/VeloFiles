// Internal drag-and-drop coordinator for moving/copying entries onto folders, tabs, sidebar, and dual panes.
import type { ViewRef } from "nsh";
import { signal } from "nsh";
import { FileSystem, type TransferKind } from "explorer-fs";
import { isArchiveView } from "../archivePath";
import { dropEntriesToFolder } from "./actions";
import { isNonDirectoryPath, type PaneId } from "./tabs";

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

  if (drag.mode === "move") {
    const allAlreadyInDest = drag.paths.every((src) => {
      const parent = FileSystem.parentDir(src);
      return parent ? normalizePathKey(parent) === dstKey : false;
    });
    if (allAlreadyInDest) return false;
  }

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
