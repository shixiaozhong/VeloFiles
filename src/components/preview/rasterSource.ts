import { computed, effect, linkedSignal, untracked } from "nsh";
import type { FileEntry } from "explorer-fs";
import { FilePreview } from "file-preview";
import { pathToFileUrl } from "../../format";

export function imageRevision(entry: FileEntry): string {
  return `${entry.modifiedMs}:${entry.size}:${entry.path}`;
}

// A replacement can be large. The grid, Details and Quick Look share its
// read and Blob URL, and release it when the last view stops showing it.
interface RasterRead {
  users: number;
  ready: Promise<string>;
  timer?: ReturnType<typeof setTimeout>;
  blobUrl?: string;
}

const active = new Map<string, RasterRead>();

function acquire(key: string, path: string) {
  const existing = active.get(key);
  if (existing) {
    existing.users++;
    return existing;
  }

  const read: RasterRead = { users: 1, ready: Promise.resolve().then(load) };
  active.set(key, read);
  return read;

  async function load(): Promise<string> {
    try {
      for (let attempt = 0; read.users > 0; attempt++) {
        const bytes = await FilePreview.prepareRaster(path, false);
        if (!read.users) return "";
        if (bytes !== null) {
          if (!bytes.length) return pathToFileUrl(path);
          read.blobUrl = URL.createObjectURL(new Blob([bytes]));
          return read.blobUrl;
        }
        // Retry an unfinished write briefly. Later revisions are picked up
        // by the directory watcher, even if this attempt has timed out.
        if (attempt === 5) return "";
        await new Promise<void>((resolve) => {
          read.timer = setTimeout(resolve, 120 * 2 ** attempt);
        });
      }
      return "";
    } catch {
      return "";
    }
  }
}

/** Undefined while loading, an empty URL on failure, otherwise a usable image source. */
export function createRasterSource(getEntry: () => FileEntry | null) {
  const revision = computed(() => {
    const entry = getEntry();
    return entry ? imageRevision(entry) : "";
  });
  const result = linkedSignal<string | undefined>(() => {
    void revision();
    return undefined;
  });

  effect(() => {
    const key = revision();
    const entry = untracked(getEntry);
    if (!entry || !key) return;
    const read = acquire(key, entry.path);
    let disposed = false;
    void read.ready.then((url) => {
      // A retry on re-selection must not reuse a transient failure from a grid cell.
      if (!url && active.get(key) === read) active.delete(key);
      if (!disposed) result.set(url);
    });
    return () => {
      disposed = true;
      if (--read.users > 0) return;
      if (active.get(key) === read) active.delete(key);
      clearTimeout(read.timer);
      if (read.blobUrl) URL.revokeObjectURL(read.blobUrl);
    };
  });
  return result;
}
