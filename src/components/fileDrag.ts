import type { GestureResponderEvent, MouseEvent } from "nsh";
import type { FileEntry } from "explorer-fs";
import {
  activeFileDrag,
  cancelFileDrag,
  fileDragEnabled,
  finishFileDrag,
  hoverFileDrop,
  isArchiveView,
  isDropTargetHovered,
  paneState,
  paneVisibleEntries,
  selectOnly,
  startFileDrag,
  updateFileDrag,
  type FileDragSource,
  type FileDropAction,
  type PaneId,
  type ResolvedDropTarget,
} from "../store";
import { cancelPendingRename } from "./file-list/fileListInteractions";

// Keep dragValue small. Only a file-list source expands to the current selection.
export function entryDragValue(pane: PaneId, entry: FileEntry, ancestor = false): FileDragSource | undefined {
  if (!fileDragEnabled()) return undefined;
  return { kind: "file-entry", pane, ancestor, path: entry.path, name: entry.name, isDir: entry.isDir };
}

export function shelfDragValue(entry: FileEntry): FileDragSource | undefined {
  if (!fileDragEnabled()) return undefined;
  return { kind: "shelf-item", path: entry.path, name: entry.name, isDir: entry.isDir };
}

function isFileSource(value: unknown): value is FileDragSource {
  return !!value && typeof value === "object" && "kind" in value &&
    (value.kind === "file-entry" || value.kind === "sidebar-shortcut" || value.kind === "shelf-item");
}

function matchesSource(value: FileDragSource) {
  const source = activeFileDrag()?.source;
  if (source?.kind !== value.kind || source.path !== value.path) return false;
  if (source.kind === "file-entry") return value.kind === "file-entry" && source.pane === value.pane;
  if (source.kind === "sidebar-shortcut") {
    return value.kind === "sidebar-shortcut" && source.zone === value.zone;
  }
  return true;
}

// NSH drop events carry the payload and local coordinates, but no modifiers.
let control = false;
let cancelled = false;
let releaseControl: boolean | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;

function begin(source: FileDragSource) {
  cancelPendingRename();
  const { path, isDir } = source;
  let paths = [path];
  let dirs = isDir ? [path] : [];
  // Ancestor columns show a different directory and never own the pane selection.
  if (source.kind === "file-entry" && !source.ancestor) {
    const selected = paneState(source.pane).selectedPaths;
    if (selected.includes(path)) paths = selected;
    else selectOnly(path, source.pane);
    if (paths.length > 1 && !isArchiveView(path)) {
      const directories = new Set(dirs);
      for (const entry of paneVisibleEntries(source.pane)) {
        if (entry.isDir) directories.add(entry.path);
      }
      dirs = paths.filter((p) => directories.has(p));
    }
  }
  startFileDrag(source, paths, dirs, control);
}

function enter(source: FileDragSource, target: ResolvedDropTarget | null) {
  if (cancelled || !fileDragEnabled()) return;
  if (leaveTimer !== undefined) clearTimeout(leaveTimer);
  leaveTimer = undefined;
  if (!activeFileDrag()) begin(source);
  if (matchesSource(source)) hoverFileDrop(target);
}

function leave({ value }: { value: unknown }) {
  if (!isFileSource(value)) return;
  // NSH emits leave then enter on a target change. A lone leave cancels.
  if (leaveTimer !== undefined) clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    leaveTimer = undefined;
    if (matchesSource(value)) cancelFileDrag();
  }, 0);
}

export function createFileDropTarget(
  id: string,
  resolve: (source: FileDragSource) => FileDropAction | null,
  accepts: (source: FileDragSource) => boolean = () => true,
) {
  const target = (value: FileDragSource) => {
    const action = resolve(value);
    return action ? { ...action, id } : null;
  };
  return {
    hovered: () => isDropTargetHovered(id),
    canDrop: (value: unknown) => isFileSource(value) && accepts(value),
    enter: ({ value }: { value: unknown }) => {
      if (isFileSource(value)) enter(value, target(value));
    },
    leave,
    drop: ({ value }: { value: unknown }) => {
      // Read the destination again in case a row was rebound or a tab navigated.
      if (isFileSource(value) && matchesSource(value)) {
        finishFileDrag(target(value), releaseControl ?? control);
      }
    },
  };
}

export function createFolderDropTarget(
  id: string,
  getDestPath: () => string,
  getLabel: () => string,
  kind: "folder" | "pane" | "sidebar" | "tab" = "folder",
) {
  return createFileDropTarget(
    id,
    () => ({ kind, destPath: getDestPath(), label: getLabel() }),
    () => !!getDestPath(),
  );
}

export function createShelfDropTarget(id: string) {
  return createFileDropTarget(id, () => ({ kind: "shelf" }), (v) => v.kind !== "shelf-item");
}

// Catch drags over blank space, including the first move outside a row.
export const fileDragWindow = {
  ...createFileDropTarget("window", () => null),
  start(e: GestureResponderEvent) {
    cancelled = false;
    releaseControl = undefined;
    control = e.modifiers.control;
  },
  move(e: GestureResponderEvent) {
    control = e.modifiers.control;
    updateFileDrag(e.pageX, e.pageY, control);
  },
  mouseUp(e: MouseEvent) {
    // On Windows touch end can report the previous move's Ctrl state.
    if (e.button === "left") releaseControl = e.modifiers.control;
  },
  end(e: GestureResponderEvent) {
    control = e.modifiers.control;
  },
  cancel() {
    if (!activeFileDrag()) return;
    // A modified Escape can leave NSH tracking the pointer. Ignore subsequent
    // target changes until a new press instead of starting the copy again.
    cancelled = true;
    cancelFileDrag();
  },
};
