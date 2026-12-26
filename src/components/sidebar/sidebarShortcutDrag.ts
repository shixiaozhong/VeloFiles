import { folderTitleFromPath } from "../../format";
import { localizedQuickAccessLabel } from "../../i18n";
import {
  draggingShortcut,
  fileDragEnabled,
  type FavoriteFolder,
  type FileDragSource,
  type ShortcutZone,
} from "../../store";
import { createFileDropTarget } from "../fileDrag";
import { sidebarShortcutRefKey } from "./sidebarShared";

// A shortcut is an insertion slot for other shortcuts, a folder for files.
export function createShortcutDrag(
  zone: ShortcutZone,
  item: () => FavoriteFolder,
  index: () => number,
) {
  const drop = createFileDropTarget(
    `sidebar-${sidebarShortcutRefKey(zone, item().path)}`,
    (source) => source.kind === "sidebar-shortcut"
      ? { kind: "shortcut", zone, index: index() }
      : { kind: "sidebar", destPath: item().path, label: folderTitleFromPath(item().path) },
  );
  return {
    drop,
    dragging: () => {
      const source = draggingShortcut();
      return source?.zone === zone && source.path === item().path;
    },
    value: (): FileDragSource | undefined => {
      if (!fileDragEnabled()) return undefined;
      const { id, path, label } = item();
      return { kind: "sidebar-shortcut", zone, path, name: localizedQuickAccessLabel(id, label), isDir: true };
    },
  };
}
