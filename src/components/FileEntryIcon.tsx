import { Image } from "nsh";
import type { FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { fileIconForEntry } from "../format";
import { iconStyle } from "../store";
import { Icon } from "../ui";

// Client-side cache so repeated rows of the same extension never cross FFI twice.
const jsIconCache = new Map<string, string | null>();
const PER_FILE_EXTS = new Set(["exe", "ico", "lnk", "cur", "scr"]);

function resolveSystemIcon(entry: FileEntry): string | null {
  const ext = entry.extension.toLowerCase();
  const key = entry.isDir
    ? "__dir__"
    : PER_FILE_EXTS.has(ext)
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

/** Renders a file/folder icon using either Lucide (default) or the OS native shell icon. */
export function FileEntryIcon(props: { entry: FileEntry; size?: number }) {
  const size = () => props.size ?? 16;
  const lucide = () => fileIconForEntry(props.entry);
  const sysUri = () => (iconStyle() === "system" ? resolveSystemIcon(props.entry) : null);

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
