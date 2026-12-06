import { Image } from "nsh";
import type { FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { isArchiveView } from "../archivePath";
import { fileIconForEntry } from "../format";
import { iconStyle } from "../store";
import { Icon } from "../ui";

// Client-side cache so repeated rows of the same extension never cross FFI twice.
const jsIconCache = new Map<string, string | null>();
const PER_FILE_EXTS = new Set(["exe", "ico", "lnk", "url", "cur", "scr", "appref-ms"]);

function resolveSystemIcon(entry: FileEntry): string | null {
  const ext = entry.extension.toLowerCase();
  const isPerFile = !entry.isDir && PER_FILE_EXTS.has(ext);
  if (isPerFile && isArchiveView(entry.path)) {
    return null;
  }
  const key = entry.isDir
    ? "__dir__"
    : isPerFile
      ? `file:${entry.path}`
      : ext
        ? `ext:${ext}`
        : "__file__";

  if (jsIconCache.has(key)) {
    return jsIconCache.get(key) ?? null;
  }
  const uri = OsShell.systemIcon(entry.path, entry.isDir, entry.extension);
  jsIconCache.set(key, uri);
  return uri;
}

/**
 * Renders a file/folder icon using either the OS native shell icon (default) or Lucide vectors.
 * Executable & shortcut files (`.exe`, `.lnk`, `.url`, `.ico`, etc.) always prefer their
 * real Windows application icon so desktop/app folders match Windows File Explorer.
 */
export function FileEntryIcon(props: { entry: FileEntry; size?: number }) {
  const size = () => props.size ?? 16;
  const lucide = () => fileIconForEntry(props.entry);
  const sysUri = () => {
    const entry = props.entry;
    const isPerFile = !entry.isDir && PER_FILE_EXTS.has(entry.extension.toLowerCase());
    if (iconStyle() === "system" || isPerFile) {
      return resolveSystemIcon(entry);
    }
    return null;
  };

  return (
    <If
      when={sysUri()}
      else={<Icon name={lucide().name} size={size()} tone={lucide().tone} />}
    >
      {(uri) => (
        <Image
          src={uri()}
          accessibilityElementsHidden
          class="object-contain"
          style={{ width: size(), height: size() }}
        />
      )}
    </If>
  );
}
