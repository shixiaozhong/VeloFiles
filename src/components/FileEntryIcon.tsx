import type { Signal } from "nsh";
import { batch, Image, signal, View } from "nsh";
import type { FileEntry } from "explorer-fs";
import { OsShell, type SystemIconRequest, type SystemIconResult } from "os-shell";
import { isArchiveView } from "../archivePath";
import { fileIconForEntry } from "../format";
import { iconStyle } from "../store";
import { Icon } from "../ui";
import { GitStatusBadgeOverlay } from "./GitStatusBadge";

// Client-side cache so repeated rows of the same extension never cross FFI twice.
const jsIconCache = new Map<string, string | null>();
const MAX_PER_FILE_JS_ICON_CACHE = 256;
let perFileCachedCount = 0;
// Per-key reactive signals only for icons currently being fetched asynchronously;
// removed once resolved so warm rows pay zero signal/subscription overhead.
const pendingSignals = new Map<string, Signal<number>>();
const queuedRequests = new Map<string, SystemIconRequest>();
const inFlightKeys = new Set<string>();

function setJsIconCache(key: string, uri: string | null) {
  if (key.startsWith("file:")) {
    if (!jsIconCache.has(key)) {
      if (perFileCachedCount >= MAX_PER_FILE_JS_ICON_CACHE) {
        trimSystemIconCache();
      }
      perFileCachedCount += 1;
    }
  }
  jsIconCache.set(key, uri);
}

/** Drops cached per-file icons (`.exe`/`.lnk`/`.ico`) while keeping folder & extension icons warm. */
export function trimSystemIconCache() {
  for (const key of jsIconCache.keys()) {
    if (key.startsWith("file:")) {
      jsIconCache.delete(key);
    }
  }
  perFileCachedCount = 0;
}

let flushScheduled = false;
let workerRunning = false;
const BATCH_CHUNK_SIZE = 24;

const PER_FILE_EXTS = new Set(["exe", "ico", "lnk", "url", "cur", "scr", "appref-ms"]);

function iconCacheKeyForParts(
  path: string,
  isDir: boolean,
  extension: string,
): { key: string; isPerFile: boolean } | null {
  const ext = extension.toLowerCase();
  const isPerFile = !isDir && PER_FILE_EXTS.has(ext);
  if (isPerFile && isArchiveView(path)) {
    return null;
  }
  const key = isDir
    ? "__dir__"
    : isPerFile
      ? `file:${path.toLowerCase()}`
      : ext
        ? `ext:${ext}`
        : "__file__";
  return { key, isPerFile };
}

function iconCacheKey(entry: FileEntry): { key: string; isPerFile: boolean } | null {
  return iconCacheKeyForParts(entry.path, entry.isDir, entry.extension);
}

function scheduleBatchFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  setTimeout(() => {
    flushScheduled = false;
    void pumpIconQueue();
  }, 0);
}

async function pumpIconQueue() {
  if (workerRunning || queuedRequests.size === 0) return;
  workerRunning = true;
  try {
    while (queuedRequests.size > 0) {
      const chunk: SystemIconRequest[] = [];
      for (const [k, req] of queuedRequests) {
        queuedRequests.delete(k);
        if (jsIconCache.has(k)) continue;
        inFlightKeys.add(k);
        chunk.push(req);
        if (chunk.length >= BATCH_CHUNK_SIZE) break;
      }
      if (chunk.length === 0) continue;

      let results: SystemIconResult[] = [];
      try {
        results = await OsShell.systemIconsBatch(chunk);
      } catch {
        results = chunk.map((r) => ({ key: r.key, uri: null }));
      }

      batch(() => {
        for (const r of results) {
          setJsIconCache(r.key, r.uri ?? null);
          inFlightKeys.delete(r.key);
          const sig = pendingSignals.get(r.key);
          if (sig) {
            sig.update((n) => n + 1);
            pendingSignals.delete(r.key);
          }
        }
        // Clean up any request that wasn't echoed back so it never stays stuck in-flight.
        for (const req of chunk) {
          if (inFlightKeys.delete(req.key)) {
            if (!jsIconCache.has(req.key)) setJsIconCache(req.key, null);
            const sig = pendingSignals.get(req.key);
            if (sig) {
              sig.update((n) => n + 1);
              pendingSignals.delete(req.key);
            }
          }
        }
      });
    }
  } finally {
    workerRunning = false;
    if (queuedRequests.size > 0) {
      scheduleBatchFlush();
    }
  }
}

function enqueueIconRequest(key: string, path: string, isDir: boolean, extension: string) {
  if (jsIconCache.has(key) || inFlightKeys.has(key) || queuedRequests.has(key)) return;
  queuedRequests.set(key, { key, path, isDir, extension });
  scheduleBatchFlush();
}

/** Background-warms folder & common extension icons on startup so initial folders render instantly. */
export function prewarmCommonSystemIcons() {
  const commonExts = [
    "txt",
    "pdf",
    "zip",
    "7z",
    "rar",
    "png",
    "jpg",
    "mp4",
    "mp3",
    "docx",
    "xlsx",
    "pptx",
    "msi",
    "3mf",
    "json",
    "md",
  ];
  enqueueIconRequest("__dir__", "", true, "");
  enqueueIconRequest("__file__", "", false, "");
  for (const ext of commonExts) {
    enqueueIconRequest(`ext:${ext}`, "", false, ext);
  }
}

/** Background-warms a list of file/app paths (e.g. top Quick Launcher apps) without blocking UI. */
export function prewarmSystemIconPaths(
  items: { path: string; isDir?: boolean; extension: string }[],
) {
  for (const it of items) {
    if (!it.path) continue;
    const isDir = Boolean(it.isDir);
    const info = iconCacheKeyForParts(it.path, isDir, it.extension);
    if (!info) continue;
    enqueueIconRequest(info.key, it.path, isDir, it.extension);
  }
}

/**
 * Resolves a Windows shell icon asynchronously using the shared batched worker queue.
 * Never blocks the UI thread: returns `null` on cache miss and reactively updates only the caller
 * once background extraction completes.
 */
export function resolveSystemIconByPathAsync(
  path: string,
  isDir: boolean,
  extension: string,
): string | null {
  const info = iconCacheKeyForParts(path, isDir, extension);
  if (!info) return null;
  const { key } = info;
  if (jsIconCache.has(key)) {
    return jsIconCache.get(key) ?? null;
  }
  let sig = pendingSignals.get(key);
  if (!sig) {
    sig = signal(0);
    pendingSignals.set(key, sig);
  }
  // Track this key's pending signal so only rows waiting on this exact icon update on arrival.
  sig();
  enqueueIconRequest(key, path, isDir, extension);
  return null;
}

function resolveSystemIconAsync(entry: FileEntry): string | null {
  return resolveSystemIconByPathAsync(entry.path, entry.isDir, entry.extension);
}

/**
 * Renders a file/folder icon using either the OS native shell icon (default) or Lucide vectors.
 * Never blocks the UI thread during virtualized scrolling: cache misses show a crisp Lucide
 * placeholder immediately and swap to the Windows native shell icon once background extraction finishes.
 */
export function FileEntryIcon(props: {
  entry: FileEntry;
  size?: number;
  showGitBadge?: boolean;
}) {
  const size = () => props.size ?? 16;
  const lucide = () => fileIconForEntry(props.entry);
  const sysUri = () => {
    const entry = props.entry;
    const isPerFile = !entry.isDir && PER_FILE_EXTS.has(entry.extension.toLowerCase());
    if (iconStyle() === "system" || isPerFile) {
      return resolveSystemIconAsync(entry);
    }
    return null;
  };

  return (
    <View
      class="relative shrink-0 items-center justify-center"
      style={{ width: size(), height: size() }}
    >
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
      <If when={props.showGitBadge !== false}>
        <GitStatusBadgeOverlay path={props.entry.path} iconSize={size()} />
      </If>
    </View>
  );
}
