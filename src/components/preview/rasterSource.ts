import { computed, effect, linkedSignal } from "nsh";
import type { FileEntry } from "explorer-fs";
import { FilePreview } from "file-preview";
import { pathToFileUrl } from "../../format";

export function imageRevision(entry: FileEntry): string {
  return `${entry.modifiedMs}:${entry.size}:${entry.path}`;
}

// A listing refresh gives us new entries even when size and mtime are identical.
// Share concurrent checks across the grid, Details, Quick Look and prefetch.
const checking = new Map<string, Promise<string | null>>();

export function checkRaster(entry: FileEntry) {
  const key = imageRevision(entry);
  const pending = checking.get(key);
  if (pending) return pending;
  const read = FilePreview.rasterStamp(entry.path).finally(() => checking.delete(key));
  checking.set(key, read);
  return read;
}

interface Snapshot {
  users: number;
  ready: Promise<string>;
  url?: string;
}

const snapshots = new Map<string, Snapshot>();

function acquireSnapshot(path: string, stamp: string) {
  const key = stamp + ":" + path;
  let item = snapshots.get(key);
  if (!item) {
    const read: Snapshot = {
      users: 0,
      ready: FilePreview.rasterSnapshot(path, stamp).then((bytes) => {
        if (!bytes?.length || !read.users) return "";
        read.url = URL.createObjectURL(new Blob([bytes]));
        return read.url;
      }).catch(() => ""),
    };
    snapshots.set(key, read);
    item = read;
  }
  const snapshot = item;
  snapshot.users++;
  return {
    ready: snapshot.ready,
    release() {
      if (--snapshot.users) return;
      snapshots.delete(key);
      if (snapshot.url) URL.revokeObjectURL(snapshot.url);
    },
  };
}

/** Undefined while loading, an empty URL on failure, otherwise a usable image source. */
export function createRasterSource(getEntry: () => FileEntry | null) {
  const entry = computed(getEntry);
  const filePath = computed(() => entry()?.path);
  const revision = computed(() => {
    const current = entry();
    return current ? imageRevision(current) : "";
  });
  const stamp = linkedSignal<string | undefined>(() => {
    void revision();
    return undefined;
  });

  effect(() => {
    const current = entry();
    if (!current) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async (attempt: number) => {
      try {
        const next = await checkRaster(current);
        if (disposed) return;
        if (next === null && attempt < 5) {
          timer = setTimeout(() => void check(attempt + 1), 120 * 2 ** attempt);
        } else {
          stamp.set(next ?? "");
        }
      } catch {
        if (!disposed) stamp.set("");
      }
    };
    void check(0);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  });

  // Only remount an image whose native stamp changed. NSH revalidates the file
  // on mount, so unrelated directory changes leave the displayed bitmap alone.
  const fallback = linkedSignal(() => {
    void stamp();
    void revision();
    return false;
  });
  const url = linkedSignal<string | undefined>(() => {
    void revision();
    void fallback();
    return stamp() === "" ? "" : undefined;
  });
  effect(() => {
    const version = stamp();
    const path = filePath();
    if (!path || !version) return;
    const snapshot = fallback() ? acquireSnapshot(path, version) : undefined;
    let disposed = false;
    const ready = snapshot?.ready ?? Promise.resolve(pathToFileUrl(path));
    void ready.then((src) => {
      if (!disposed) url.set(src);
    });
    return () => {
      disposed = true;
      snapshot?.release();
    };
  });

  function onError() {
    if (fallback()) url.set("");
    else fallback.set(true);
  }
  return { url, onError };
}
