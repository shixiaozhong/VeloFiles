import { cleanup, type GestureResponderEvent, type MouseEvent, type ViewRef } from "nsh";
import type { FileEntry } from "explorer-fs";
import {
  activeFileDrag,
  cancelFileDrag,
  finishFileDrag,
  isArchiveView,
  isDropTargetHovered,
  listDragEnabled,
  paneState,
  paneVisibleEntries,
  registerDropTarget,
  selectOnly,
  startFileDrag,
  unregisterDropTarget,
  updateFileDrag,
  type PaneId,
  type ResolvedDropTarget,
} from "../../store";
import { cancelPendingRename } from "./fileListInteractions";

// NSH serializes dragValue for every mounted source. Carry just the row identity
// and snapshot the selection once, when NSH turns the press into a drag.
export function entryDragValue(pane: PaneId, entry: FileEntry) {
  if (!listDragEnabled()) return undefined;
  return { kind: "file-entry" as const, pane, path: entry.path, name: entry.name, isDir: entry.isDir };
}

type EntryDragValue = NonNullable<ReturnType<typeof entryDragValue>>;

function isEntry(value: unknown): value is EntryDragValue {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "file-entry";
}

// NSH supplies the drop target but not the pointer modifiers on onDrop.
let pointerX = 0;
let pointerY = 0;
let control = false;
let releaseControl: boolean | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;

function rememberPointer(e: GestureResponderEvent) {
  pointerX = e.pageX;
  pointerY = e.pageY;
  control = e.modifiers.control;
}

function enter(value: unknown, target: ResolvedDropTarget | null) {
  if (!isEntry(value) || !listDragEnabled()) return;
  if (leaveTimer !== undefined) clearTimeout(leaveTimer);
  leaveTimer = undefined;
  const active = activeFileDrag();
  if (active && (active.listSourcePath !== value.path || active.sourcePane !== value.pane)) return;
  if (!active) {
    cancelPendingRename();
    const { pane, path, name, isDir } = value;
    const selected = paneState(pane).selectedPaths;
    const included = selected.includes(path);
    const paths = included ? selected : [path];
    if (!included) selectOnly(path, pane);
    let dirs = isDir ? [path] : [];
    if (paths.length > 1 && !isArchiveView(path)) {
      // Preserve selection order for pinning and opening folders in tabs.
      const directories = new Set(dirs);
      for (const entry of paneVisibleEntries(pane)) {
        if (entry.isDir) directories.add(entry.path);
      }
      dirs = paths.filter((p) => directories.has(p));
    }
    startFileDrag(paths, name, pane, pointerX, pointerY, control, dirs, { listSourcePath: path });
  }
  updateFileDrag(pointerX, pointerY, control, target);
}

function leave({ value }: { value: unknown }) {
  if (!isEntry(value)) return;
  // NSH emits leave followed by enter when switching targets. A lone leave
  // means Escape, a removed source or a drag leaving the window.
  if (leaveTimer !== undefined) clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    leaveTimer = undefined;
    if (activeFileDrag()?.listSourcePath === value.path) cancelFileDrag();
  }, 0);
}

function drop(value: unknown, target: ResolvedDropTarget | null) {
  const active = activeFileDrag();
  if (!isEntry(value) || active?.listSourcePath !== value.path || active.sourcePane !== value.pane) return;
  // Revalidate the current directory, including rows rebound by a virtual list.
  updateFileDrag(pointerX, pointerY, releaseControl ?? control, target);
  finishFileDrag();
}

/** The window is the fallback destination for targets still using measured bounds. */
export const listDragWindow = {
  start(e: GestureResponderEvent) {
    releaseControl = undefined;
    rememberPointer(e);
  },
  move(e: GestureResponderEvent) {
    rememberPointer(e);
    if (activeFileDrag()?.listSourcePath) updateFileDrag(pointerX, pointerY, control);
  },
  mouseUp(e: MouseEvent) {
    // Windows reports the last move's modifiers on touch end. MouseUp has
    // the actual key state even when Ctrl changed over a stationary pointer.
    if (e.button === "left") releaseControl = e.modifiers.control;
  },
  end: rememberPointer,
  cancel() {
    if (activeFileDrag()?.listSourcePath) cancelFileDrag();
  },
  canDrop: isEntry,
  enter: ({ value }: { value: unknown }) => enter(value, null),
  leave,
  drop: ({ value }: { value: unknown }) => drop(value, null),
};

/** Keep old source types (shelf items and sidebar shortcuts) able to drop here. */
export function createFolderDropTarget(
  id: string,
  getDestPath: () => string,
  getLabel: () => string,
  kind: "folder" | "pane" = "folder",
) {
  const target = () => ({ id, kind, destPath: getDestPath(), label: getLabel() });
  cleanup(() => unregisterDropTarget(id));
  return {
    ref: (ref: ViewRef) => registerDropTarget({
      id, kind, ref, getDestPath, getLabel, priority: kind === "pane" ? 10 : 30,
    }),
    hovered: () => isDropTargetHovered(id),
    canDrop: (value: unknown) => isEntry(value) && !!getDestPath(),
    enter: ({ value }: { value: unknown }) => enter(value, target()),
    leave,
    drop: ({ value }: { value: unknown }) => drop(value, target()),
  };
}
