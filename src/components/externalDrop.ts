import { signal, type MouseEvent } from "nsh";
import { FileSystem, type FileEntry } from "explorer-fs";
import { fileUrlsToPaths, folderTitleFromPath } from "../format";
import {
  canReceiveActiveExternalDrag,
  currentWindowId,
  externalFolderDestination,
  hoverExternalFolder,
  importDroppedFiles,
  isExternalDragInFlight,
  leaveExternalFolder,
  nativeDragHasFolders,
  updateExternalDragPointer,
} from "../store";

// Creating tabs and pinning favorites require folders. Existing tabs and
// favorite folders remain ordinary transfer targets for files.
export function createFolderOnlyHover() {
  const source = signal<"native" | "external" | null>(null);
  let revision = 0;
  const leave = () => {
    revision++;
    source.set(null);
  };
  const enter = async ({ uris }: { uris: string[] }) => {
    leave();
    if (isExternalDragInFlight()) {
      if (nativeDragHasFolders()) source.set("native");
      return;
    }
    // For drags from other apps, don't guess from extensions or flash a
    // hint while metadata is pending. Ignore late results after leaving.
    const paths = fileUrlsToPaths(uris);
    if (!paths.length) return;
    const current = revision;
    const entries = await FileSystem.statEntries(paths).catch(() => []);
    if (current === revision && entries.some((entry) => entry.isDir)) source.set("external");
  };
  return {
    enter,
    leave,
    hovered: () => source() === "native" ? nativeDragHasFolders() : source() === "external",
  };
}

// NSH dispatches an OS file drop to the nearest listening view. One controller
// serves the pane and its recycled rows, or a standalone folder in the chrome.
export function createExternalDrop(currentPath: () => string, label?: () => string) {
  const windowId = currentWindowId();
  // Inbound drags have local hover state. For our OLE drag the preview owns
  // the highlight too, since Windows can finish without a final leave event.
  const incoming = signal<string | null>("");
  const target = () => incoming() ?? externalFolderDestination(incoming);
  const destination = (entry?: FileEntry) => {
    const path = entry?.isDir ? entry.path : currentPath();
    return canReceiveActiveExternalDrag(path) ? path : "";
  };
  const leave = () => {
    incoming.set("");
    leaveExternalFolder(incoming);
  };
  return {
    target,
    enter(entry?: FileEntry) {
      const dest = destination(entry);
      if (isExternalDragInFlight()) {
        incoming.set(null);
        hoverExternalFolder(incoming, windowId, dest, entry?.isDir ? entry.name : label?.() ?? folderTitleFromPath(dest));
      } else {
        incoming.set(dest);
      }
    },
    over(e: MouseEvent) {
      updateExternalDragPointer(windowId, e.pagePosition.x, e.pagePosition.y, e.modifiers.control);
    },
    leave,
    hovered: (entry: FileEntry) => entry.isDir && target() === entry.path,
    drop(uris: string[], entry?: FileEntry) {
      leave();
      // Rows can be rebound and tabs can navigate before release.
      const dest = destination(entry);
      if (dest) importDroppedFiles(uris, dest);
    },
  };
}

export type ExternalDrop = ReturnType<typeof createExternalDrop>;

export function createExternalFolderTarget(path: () => string, label?: () => string) {
  const drop = createExternalDrop(path, label);
  return {
    hovered: () => !!drop.target() && drop.target() === path(),
    enter: () => drop.enter(),
    over: drop.over,
    leave: drop.leave,
    drop: (e: { uris: string[] }) => drop.drop(e.uris),
  };
}
