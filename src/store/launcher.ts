// Listary-style Quick Launcher & ultra-fast NTFS MFT file search store.
import { captureActionOrigin, showNotice as showToast } from "./actionsCore";
import { clearFolderSizeCache } from "./folderSizes";
import { registerTask, type BackgroundTask } from "./backgroundTasks";
import { batch, Clipboard, computed, platform, signal, Storage } from "nsh";
import { GlobalShortcut, isAvailable as desktopAvailable, Window } from "nsh/desktop";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { QuickSearch, type IndexStatus, type MruEntry, type SearchHit } from "quick-search";
import { prewarmSystemIconPaths } from "../components/FileEntryIcon";
import { folderTitleFromPath } from "../format";
import { localizedQuickAccessLabel, localizedTagLabel, t } from "../i18n";
import { logWarn } from "../logger";
import { searchRevision } from "./searchRevision";
import { searchWithSignal } from "./searchRequest";
import type { IconName } from "../ui";
import { allTaggedRecords, isTagColor, tagDef, tagsVersion, tagViewPath } from "./tags";
import {
  autoCalculateFolderSizes,
  customFavorites,
  fileTagsEnabled,
  globalHotkeyCombo,
  launcherEnabled,
  quickGridItems,
  quickSearchEnabled,
} from "./prefs";
import { focusExplorerWindow } from "./windows";
import {
  currentPath,
  navigate,
  navigateAndSelect,
} from "./tabs";

export type LauncherItemKind = "calc" | "app" | "folder" | "file" | "favorite";

export interface LauncherItem {
  id: string;
  kind: LauncherItemKind;
  title: string;
  subtitle: string;
  path?: string;
  parentDir?: string;
  extension?: string;
  badge: string;
  icon: IconName;
  score: number;
  run: (reveal?: boolean) => void;
}

const MRU_STORAGE_KEY = "explorer.quicksearch.mru.v1";

const _launcherOpen = signal(false);
const _launcherQuery = signal("");
const _launcherSelectedIndex = signal(0);
const _launcherNotice = signal<string | null>(null);
const _mruVersion = signal(0);
type GlobalHotkeyErrorState =
  | { kind: "in-use"; combo: string }
  | { kind: "raw"; message: string };

const _globalHotkeyError = signal<GlobalHotkeyErrorState | null>(null);

export function formatHotkeyLabel(combo: string): string {
  return combo
    .split("+")
    .map((part) => (part ? `${part[0].toUpperCase()}${part.slice(1)}` : part))
    .join("+");
}
const idleStatus: IndexStatus = {
  state: "idle", mode: "idle", isElevated: false, serviceInstalled: false,
  serviceConnected: false, serviceUpdateAvailable: false, indexedFiles: 0,
  indexedApps: 0, indexedVolumes: [], scanMs: 0, usnWatching: false,
};
const _indexStatus = signal<IndexStatus>(idleStatus);
const serviceActions = {
  install: {
    label: "launcher.install", progress: "launcher.installing", hint: "launcher.installHint",
    success: "launcher.installedService",
  },
  update: {
    label: "launcher.update", progress: "launcher.updating", hint: "launcher.updateHint",
    success: "launcher.updatedService",
  },
  repair: {
    label: "launcher.repair", progress: "launcher.repairing", hint: "launcher.offline",
    success: "launcher.repairedService",
  },
} as const;
type ServiceAction = (typeof serviceActions)[keyof typeof serviceActions];
const pendingServiceAction = signal<ServiceAction | null>(null);
const _launcherFocusSeq = signal(0);
const _fileSearchPending = signal(false);
const _asyncFileSearch = signal<{
  query: string;
  items: SearchHit[];
  elapsedMs: number;
  totalIndexed: number;
} | null>(null);

let mruCounts: Record<string, number> = {};
let mruOriginalPaths: Record<string, string> = {};
let mruIsDir: Record<string, boolean> = {};
const mruMissing = new Set<string>();
let statusGeneration = 0;
let refreshInFlight = false;
let serviceOperation = 0;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let activeGlobalShortcut: string | null = null;
let hotkeySyncEpoch = 0;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let queryDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let fileSearchSeq = 0;
let fileSearchController: AbortController | null = null;
let mruIconsPrewarmed = false;
let launcherWindowActivated = false;
let launcherOpenedAt = 0;

function stripShortcutExt(name: string, ext: string): string {
  const lowerExt = ext.toLowerCase();
  if (lowerExt === "lnk" || lowerExt === "url" || lowerExt === "appref-ms") {
    const suffix = `.${lowerExt}`;
    if (name.toLowerCase().endsWith(suffix) && name.length > suffix.length) {
      return name.slice(0, -suffix.length);
    }
  }
  return name;
}

interface PersistedMruEntry extends MruEntry {
  isDir?: boolean;
}

function inferMruFolderAndExt(normKey: string, rawName: string): { isFolder: boolean; ext: string } {
  const dotIdx = rawName.lastIndexOf(".");
  const rawExt = dotIdx > 0 ? rawName.slice(dotIdx + 1).toLowerCase() : "";
  const knownDir = mruIsDir[normKey];
  // Versioned folder names like `bookmark-butler-0.2.0` end in digits; don't treat numeric suffixes as extensions.
  const isFolder = knownDir !== undefined ? knownDir : rawExt === "" || /^\d+$/.test(rawExt);
  return { isFolder, ext: isFolder ? "" : rawExt };
}

function prewarmTopMruIcons() {
  if (mruIconsPrewarmed) return;
  try {
    const paths = Object.entries(mruCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .filter(([key]) => !mruMissing.has(key))
      .map(([key]) => ({ key, path: mruOriginalPaths[key] ?? key }))
      .filter(({ path }) => path.includes("\\") || path.includes("/"))
      .map(({ key, path }) => {
        const name = folderTitleFromPath(path);
        const { isFolder, ext } = inferMruFolderAndExt(key, name);
        return { path, isDir: isFolder, extension: ext };
      });
    if (paths.length > 0) {
      mruIconsPrewarmed = true;
      prewarmSystemIconPaths(paths, 24);
    }
  } catch {
    // ignore
  }
}

function cancelFileSearch() {
  fileSearchSeq += 1;
  fileSearchController?.abort();
  fileSearchController = null;
  if (queryDebounceTimer !== null) {
    clearTimeout(queryDebounceTimer);
    queryDebounceTimer = null;
  }
}

function isSingleAsciiChar(s: string): boolean {
  if (s.length !== 1) return false;
  const code = s.charCodeAt(0);
  return code >= 0x20 && code <= 0x7e;
}

function showNotice(msg: string) {
  _launcherNotice.set(msg);
  if (noticeTimer !== null) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if (_launcherNotice() === msg) _launcherNotice.set(null);
    noticeTimer = null;
  }, 3000);
}

let indexMonitor: BackgroundTask | null = null;

function stopStatusPoller() {
  statusGeneration++;
  refreshInFlight = false;
  indexMonitor?.dispose();
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
}

// Keep watching local fallback too, so a newly available service updates the UI. Use one outstanding
// probe at a time, and discard results after a rebuild, setup or teardown.
const needsIndex = () => quickSearchEnabled() || autoCalculateFolderSizes();

let retryDelay = 1_000;
function scheduleServiceRefresh(failed = false) {
  if (!needsIndex()) return;
  const status = _indexStatus();
  const warming = status.serviceConnected && status.mode !== "service";
  const delay = failed ? retryDelay : warming || status.resyncingVolumes?.length ? 1_000 : status.serviceInstalled ? 10_000 : 30_000;
  retryDelay = failed ? Math.min(retryDelay * 2, 30_000) : 1_000;
  refreshTimer = setTimeout(() => void refreshIndexStatus(), delay);
}

function publishIndexStatus(next: IndexStatus) {
  const prev = _indexStatus();
  _indexStatus.set(next);
  if (prev.mode === next.mode && prev.state === next.state &&
      (prev.recoveryRevision ?? 0) === (next.recoveryRevision ?? 0) &&
      prev.indexedVolumes.join() === next.indexedVolumes.join() &&
      (prev.resyncingVolumes ?? []).join() === (next.resyncingVolumes ?? []).join()) return;

  searchRevision.update((v) => v + 1);
  // Recomputing the display bundle alone would reuse the last async result.
  const query = _launcherQuery();
  if (_launcherOpen() && needsAsyncFileSearch(query)) dispatchAsyncFileSearch(query, 0);
}

async function refreshIndexStatus(afterSetup = false) {
  if (refreshInFlight || indexMonitor || (!afterSetup && (serviceUpdating() || !needsIndex()))) return;
  stopStatusPoller();
  const generation = statusGeneration;
  refreshInFlight = true;
  try {
    const next = await QuickSearch.statusAsync();
    if (generation !== statusGeneration) return;
    if (!needsIndex()) {
      _indexStatus.set({ ...idleStatus, serviceInstalled: next.serviceInstalled });
      return;
    }
    if (next.state === "idle") {
      QuickSearch.startIndex([]);
      pollIndexUntilReady();
      return;
    }
    publishIndexStatus(next);
    if (next.state === "indexing") pollIndexUntilReady();
    else scheduleServiceRefresh(next.state === "error");
    return next;
  } catch (err) {
    if (generation !== statusGeneration) return;
    logWarn("launcher", "Could not refresh search index status", err);
    scheduleServiceRefresh(true);
    return;
  } finally {
    if (generation === statusGeneration) refreshInFlight = false;
  }
}

function pollIndexUntilReady() {
  stopStatusPoller();
  // The service may be shared. Replacing a monitor only stops this UI's polling.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const task = registerTask("searchIndex", {
    release() {
      if (timer !== undefined) clearTimeout(timer);
      indexMonitor = null;
    },
  });
  indexMonitor = task;
  async function poll() {
    if (task.disposed) return;
    try {
      const snap = await QuickSearch.statusAsync();
      if (task.disposed) return;
      publishIndexStatus(snap);
      if (snap.state !== "indexing") {
        task.finish(snap.state === "error" ? "failed" : "completed");
        scheduleServiceRefresh(snap.state === "error" || snap.state === "idle");
        return;
      }
    } catch (err) {
      if (task.disposed) return;
      logWarn("launcher", "Failed to read search index status", err);
      task.finish("failed");
      scheduleServiceRefresh(true);
      return;
    }
    if (!task.disposed) timer = setTimeout(poll, 300);
  }
  void poll();
}

function unregisterActiveGlobalShortcut() {
  if (activeGlobalShortcut !== null) {
    const combo = activeGlobalShortcut;
    activeGlobalShortcut = null;
    try {
      GlobalShortcut.unregister(combo);
    } catch {
      // ignore teardown errors
    }
  }
}

function focusMainWindow() {
  focusExplorerWindow();
}

function persistMru() {
  const entries: PersistedMruEntry[] = Object.entries(mruCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 120)
    .map(([key, count]) => {
      const entry: PersistedMruEntry = { path: mruOriginalPaths[key] ?? key, count };
      if (mruIsDir[key] !== undefined) entry.isDir = mruIsDir[key];
      return entry;
    });
  void Storage.setItem(MRU_STORAGE_KEY, JSON.stringify(entries)).catch((err) => {
    logWarn("launcher", "Failed to save recent items", err);
  });
}

function trackUsage(key: string, isDir?: boolean) {
  const trimmed = key.trim();
  const norm = trimmed.toLowerCase();
  if (!norm) return;
  mruCounts[norm] = (mruCounts[norm] ?? 0) + 1;
  mruOriginalPaths[norm] = trimmed;
  if (typeof isDir === "boolean") {
    mruIsDir[norm] = isDir;
  }
  mruMissing.delete(norm);
  QuickSearch.recordUsage(trimmed);
  _mruVersion.update((v) => v + 1);
  persistMru();
}

function probeLegacyMruMetadata() {
  const candidates = Object.entries(mruCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .filter(([key]) => mruIsDir[key] === undefined)
    .map(([key]) => ({ key, path: mruOriginalPaths[key] ?? key }))
    .filter(({ path }) => path.includes("\\") || path.includes("/"));
  if (candidates.length === 0) return;

  void Promise.all(
    candidates.map(async ({ key, path }) => {
      try {
        mruIsDir[key] = await FileSystem.isDirectory(path);
        mruMissing.delete(key);
        return true;
      } catch {
        mruMissing.add(key);
        return true;
      }
    }),
  ).then((results) => {
    if (results.some(Boolean)) {
      _mruVersion.update((v) => v + 1);
      persistMru();
    }
  });
}

// Hydrate MRU frequencies on startup.
void Storage.getItem(MRU_STORAGE_KEY)
  .then((raw) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedMruEntry[];
    if (!Array.isArray(parsed)) return;
    const clean = parsed.filter(
      (e): e is PersistedMruEntry =>
        typeof e?.path === "string" && e.path.length > 0 && typeof e?.count === "number" && e.count > 0,
    );
    for (const e of clean) {
      const norm = e.path.trim().toLowerCase();
      if (!norm) continue;
      mruCounts[norm] = e.count;
      mruOriginalPaths[norm] = e.path.trim();
      if (typeof e.isDir === "boolean") {
        mruIsDir[norm] = e.isDir;
      }
    }
    QuickSearch.hydrateMru(clean.map(({ path, count }) => ({ path, count })));
    prewarmTopMruIcons();
    probeLegacyMruMetadata();
    _mruVersion.update((v) => v + 1);
  })
  .catch(() => {});

let lifecycleSyncGen = 0;
let previousMode = -1;

/** Synchronizes the index independently of the optional launcher. */
export function syncQuickSearchLifecycle() {
  const enabled = quickSearchEnabled();
  const sizes = autoCalculateFolderSizes();
  const mode = (enabled ? 1 : 0) | (sizes ? 2 : 0);
  const changed = previousMode !== mode;
  previousMode = mode;
  if (changed) {
    stopStatusPoller();
    QuickSearch.configureIndex(enabled, sizes);
  }
  const syncGen = ++lifecycleSyncGen;

  if (!enabled) {
    stopStatusPoller();
    queueMicrotask(() => {
      if (syncGen !== lifecycleSyncGen) return;
      _indexStatus.set({ ...idleStatus, serviceInstalled: _indexStatus().serviceInstalled });
      if (sizes) void refreshIndexStatus();
    });
    return;
  }

  queueMicrotask(() => {
    if (syncGen === lifecycleSyncGen) void refreshIndexStatus();
  });
}

export function syncLauncherShortcut() {
  if (launcherEnabled()) {
    const hkCombo = globalHotkeyCombo();
    if (activeGlobalShortcut === hkCombo) return;
    const epoch = ++hotkeySyncEpoch;
    unregisterActiveGlobalShortcut();
    queueMicrotask(() => {
      if (epoch === hotkeySyncEpoch) _globalHotkeyError.set(null);
    });
    if (!desktopAvailable) return;

    void GlobalShortcut.register(hkCombo, toggleLauncher)
      .then((ok) => {
        if (epoch !== hotkeySyncEpoch) {
          if (ok) {
            try {
              GlobalShortcut.unregister(hkCombo);
            } catch {
              // ignore stale cleanup errors
            }
          }
          return;
        }
        if (ok) {
          activeGlobalShortcut = hkCombo;
          _globalHotkeyError.set(null);
        } else {
          logWarn("launcher", `Could not register global hotkey "${hkCombo}"`);
          _globalHotkeyError.set({ kind: "in-use", combo: hkCombo });
        }
      })
      .catch((err) => {
        logWarn("launcher", `Global hotkey registration error for "${hkCombo}"`, err);
        if (epoch === hotkeySyncEpoch) {
          _globalHotkeyError.set({
            kind: "raw",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
  } else {
    const epoch = ++hotkeySyncEpoch;
    unregisterActiveGlobalShortcut();
    queueMicrotask(() => {
      if (epoch !== hotkeySyncEpoch) return;
      _globalHotkeyError.set(null);
      if (_launcherOpen()) closeLauncher();
    });
  }
}

/** Stops background pollers & releases global shortcuts when the root component unmounts. */
export function cleanupQuickSearchTimers() {
  lifecycleSyncGen++;
  previousMode = -1;
  retryDelay = 1_000;
  serviceOperation++;
  pendingServiceAction.set(null);
  stopStatusPoller();
  QuickSearch.stopIndex();
  hotkeySyncEpoch += 1;
  unregisterActiveGlobalShortcut();
  cancelFileSearch();
}

/** Notifies the background index service whether the UI is idle in the system tray (light sleep). */
export function setQuickSearchIdle(idle: boolean) {
  try {
    QuickSearch.setIdle(idle);
  } catch {
    // ignore on platforms without background index service
  }
}

function scoreSimpleText(haystack: string, query: string): number {
  const h = haystack.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return 100;
  if (h === q) return 950;
  if (h.startsWith(q)) return 820;
  const idx = h.indexOf(q);
  if (idx >= 0) return 640 - Math.min(idx * 3, 120);
  // Multi-word AND check
  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => h.includes(p))) return 580;
  return -1;
}

function fileIconForExtension(ext: string, isDir: boolean): IconName {
  if (isDir) return "folder";
  const e = ext.toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"].includes(e)) return "file-image";
  if (["zip", "7z", "rar", "tar", "gz", "xz", "bz2", "zst", "3mf"].includes(e)) return "file-archive";
  if (["mp3", "wav", "flac", "ogg", "m4a", "aac"].includes(e)) return "file-audio";
  if (["mp4", "mkv", "mov", "avi", "webm"].includes(e)) return "file-video";
  if (["ts", "tsx", "js", "jsx", "rs", "py", "go", "c", "cpp", "h", "java", "cs", "html", "css"].includes(e)) {
    return "file-code";
  }
  if (["json", "toml", "yaml", "yml", "xml"].includes(e)) return "file-braces";
  if (["csv", "tsv", "xlsx", "xls"].includes(e)) return "file-spreadsheet";
  if (["md", "txt", "pdf", "doc", "docx"].includes(e)) return "file-text";
  if (["exe", "msi", "bat", "cmd", "ps1", "lnk"].includes(e)) return "file-terminal";
  return "file";
}

interface LauncherSearchBundle {
  items: LauncherItem[];
  elapsedMs: number;
  totalIndexed: number;
}

function needsAsyncFileSearch(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("=")) return false;
  if (fileTagsEnabled() && trimmed.toLowerCase().startsWith("tag:")) return false;
  return true;
}

function dispatchAsyncFileSearch(raw: string, debounceMs: number) {
  cancelFileSearch();
  const reqSeq = fileSearchSeq;
  if (!_launcherOpen() || !needsAsyncFileSearch(raw)) {
    batch(() => {
      _fileSearchPending.set(false);
      if (_asyncFileSearch() !== null) {
        _asyncFileSearch.set(null);
      }
    });
    return;
  }

  _fileSearchPending.set(true);

  const run = () => {
    const dir = currentPath();
    const controller = new AbortController();
    fileSearchController = controller;
    void searchWithSignal(controller.signal, raw, "all", dir, 48)
      .then((res) => {
        if (reqSeq !== fileSearchSeq || !_launcherOpen()) return;
        batch(() => {
          _fileSearchPending.set(false);
          _asyncFileSearch.set({
            query: raw,
            items: res.items,
            elapsedMs: res.elapsedMs,
            totalIndexed: res.totalIndexed,
          });
        });
      })
      .catch(() => {
        if (reqSeq === fileSearchSeq) {
          _fileSearchPending.set(false);
        }
      })
      .finally(() => {
        if (fileSearchController === controller) fileSearchController = null;
      });
  };

  if (debounceMs <= 0) {
    run();
  } else {
    queryDebounceTimer = setTimeout(() => {
      queryDebounceTimer = null;
      run();
    }, debounceMs);
  }
}

function narrowCachedFileHits(hits: SearchHit[], rawQuery: string): SearchHit[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !tok.startsWith("ext:") && !tok.startsWith("*."));
  if (tokens.length === 0) return hits;
  return hits.filter((h) => {
    if (h.kind === "app") return false;
    const hay = `${h.name} ${h.path}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

/** Pure computed unified Listary-style search bundle (instant calc/MRU/system commands + off-thread full-disk index). */
const _launcherSearchBundle = computed<LauncherSearchBundle>(() => {
  searchRevision();
  _mruVersion();
  if (!_launcherOpen()) {
    return { items: [], elapsedMs: 0, totalIndexed: _indexStatus().indexedFiles };
  }

  const raw = _launcherQuery();
  const trimmed = raw.trim();
  const items: LauncherItem[] = [];

  // 1. Tag query mode: `tag:` or `tag:red` (with optional extra filter text, e.g. `tag:red report`).
  if (fileTagsEnabled() && trimmed.toLowerCase().startsWith("tag:")) {
    void tagsVersion();
    const afterPrefix = trimmed.slice(4).trim();
    const parts = afterPrefix.split(/\s+/).filter(Boolean);
    const firstTok = (parts[0] ?? "").toLowerCase();
    const exactColor = isTagColor(firstTok) ? firstTok : null;
    const filterText = exactColor ? parts.slice(1).join(" ") : afterPrefix;

    const records = allTaggedRecords();
    const tagHits: LauncherItem[] = [];

    if (exactColor) {
      const def = tagDef(exactColor);
      const label = localizedTagLabel(def.id);
      tagHits.push({
        id: `tag-view:${exactColor}`,
        kind: "folder",
        title: t("launcher.openTagView", { label }),
        subtitle: t("launcher.openTagViewSub", { label }),
        badge: t("tags.tagTitle", { label }),
        icon: "tag",
        score: 2000,
        run: () => {
          closeLauncher();
          focusMainWindow();
          navigate(tagViewPath(exactColor));
        },
      });
    }

    for (const rec of records) {
      if (exactColor && !rec.tags.includes(exactColor)) continue;
      const name = folderTitleFromPath(rec.path);
      const parentDir = FileSystem.parentDir(rec.path) ?? rec.path;
      const matched = filterText
        ? scoreSimpleText(`${name} ${rec.path} ${rec.tags.join(" ")}`, filterText)
        : 600;
      if (matched < 0) continue;

      const dotIdx = name.lastIndexOf(".");
      const ext = dotIdx > 0 ? name.slice(dotIdx + 1).toLowerCase() : "";
      const tagBadge = rec.tags.map((c) => localizedTagLabel(tagDef(c).id)).join(" · ");

      tagHits.push({
        id: `tagged:${rec.path}`,
        kind: ext ? "file" : "folder",
        title: name,
        subtitle: parentDir,
        path: rec.path,
        parentDir,
        extension: ext,
        badge: tagBadge,
        icon: ext ? fileIconForExtension(ext, false) : "folder",
        score: matched + 500,
        run: (reveal = false) => {
          trackUsage(rec.path);
          closeLauncher();
          focusMainWindow();
          if (reveal) {
            navigateAndSelect(parentDir, rec.path);
          } else {
            void FileSystem.isDirectory(rec.path)
              .then((isDir) => {
                if (isDir) {
                  navigate(rec.path);
                } else {
                  OsShell.openExternal(rec.path);
                }
              })
              .catch(() => {
                navigateAndSelect(parentDir, rec.path);
              });
          }
        },
      });
    }

    tagHits.sort((a, b) => b.score - a.score);
    return { items: tagHits.slice(0, 50), elapsedMs: 0, totalIndexed: records.length };
  }

  // 2. Instant in-process tier (<0.5ms, ZERO Named Pipe IPC): calculator + virtual Windows system commands.
  let elapsedMs = 0;
  let totalIndexed = _indexStatus().indexedFiles;
  const combinedHits: SearchHit[] = [];
  const appRes = QuickSearch.search(raw, "apps", "", 24);
  elapsedMs = appRes.elapsedMs;
  totalIndexed = appRes.totalIndexed || totalIndexed;
  if (appRes.calcResult) {
    const calcValue = appRes.calcResult;
    items.push({
      id: `calc:${calcValue}`,
      kind: "calc",
      title: `= ${calcValue}`,
      subtitle: t("launcher.calcSubtitle"),
      badge: t("launcher.badgeCalculator"),
      icon: "calculator",
      score: 100_000,
      run: () => {
        void Clipboard.writeText(calcValue);
        showNotice(t("launcher.copiedCalc", { value: calcValue }));
        closeLauncher();
      },
    });
  }
  combinedHits.push(...appRes.items);

  // Merge off-thread full-disk file/shortcut/executable/folder results. While a newer query is
  // in-flight, progressively narrow previous hits instead of flashing the empty state.
  const asyncFiles = _asyncFileSearch();
  const pendingFiles = _fileSearchPending();
  if (asyncFiles) {
    if (asyncFiles.query === raw) {
      elapsedMs = asyncFiles.elapsedMs;
      totalIndexed = asyncFiles.totalIndexed || totalIndexed;
      for (const h of asyncFiles.items) {
        if (h.kind !== "app") {
          combinedHits.push(h);
        }
      }
    } else if (pendingFiles && needsAsyncFileSearch(raw)) {
      elapsedMs = asyncFiles.elapsedMs;
      totalIndexed = asyncFiles.totalIndexed || totalIndexed;
      const narrowed = narrowCachedFileHits(asyncFiles.items, raw);
      const fallbackHits =
        narrowed.length > 0 ? narrowed : asyncFiles.items.filter((h) => h.kind !== "app");
      combinedHits.push(...fallbackHits);
    }
  }

  const seenPaths = new Set<string>();
  for (const hit of combinedHits) {
    const pathKey = hit.path.toLowerCase();
    if (seenPaths.has(pathKey)) continue;
    seenPaths.add(pathKey);

    const isApp = hit.kind === "app";
    const isFolder = hit.kind === "folder";
    const displayTitle = isApp || isFolder ? hit.name : stripShortcutExt(hit.name, hit.extension);
    items.push({
      id: hit.id,
      kind: isApp ? "app" : isFolder ? "folder" : "file",
      title: displayTitle,
      subtitle: hit.parentDir,
      path: hit.path,
      parentDir: hit.parentDir,
      extension: hit.extension,
      badge: isApp
        ? t("launcher.badgeApp")
        : isFolder
          ? t("launcher.badgeFolder")
          : hit.extension
            ? hit.extension.toUpperCase()
            : t("launcher.badgeFile"),
      icon: isApp ? "app-window" : fileIconForExtension(hit.extension, isFolder),
      score: hit.score,
      run: (reveal = false) => {
        trackUsage(hit.path, isApp ? undefined : isFolder);
        closeLauncher();
        if (isApp) {
          if (reveal && (hit.path.includes("\\") || hit.path.includes("/"))) {
            const slash = Math.max(hit.path.lastIndexOf("\\"), hit.path.lastIndexOf("/"));
            if (slash > 0) {
              focusMainWindow();
              navigateAndSelect(hit.path.slice(0, slash), hit.path);
              return;
            }
          }
          try {
            QuickSearch.launchApp(hit.path);
          } catch (err) {
            showNotice(err instanceof Error ? err.message : String(err));
          }
        } else if (isFolder) {
          focusMainWindow();
          navigate(hit.path);
        } else if (reveal) {
          focusMainWindow();
          navigateAndSelect(hit.parentDir, hit.path);
        } else {
          try {
            OsShell.openExternal(hit.path);
          } catch (err) {
            showNotice(err instanceof Error ? err.message : String(err));
          }
        }
      },
    });
  }

  // 3. Instant MRU local files/shortcuts (populates empty query & matches immediately on first keystroke).
  if (!trimmed.startsWith("=") && !trimmed.includes("ext:") && !trimmed.includes("*.")) {
    const mruEntries = Object.entries(mruCounts).sort((a, b) => b[1] - a[1]);
    let addedMru = 0;
    for (const [normKey, count] of mruEntries) {
      if (addedMru >= 12) break;
      if (seenPaths.has(normKey) || mruMissing.has(normKey)) continue;
      const origPath = mruOriginalPaths[normKey] ?? normKey;
      if (!origPath.includes("\\") && !origPath.includes("/")) continue;
      const rawName = folderTitleFromPath(origPath);
      const parentDir = FileSystem.parentDir(origPath) ?? origPath;
      const { isFolder, ext } = inferMruFolderAndExt(normKey, rawName);
      const displayTitle = isFolder ? rawName : stripShortcutExt(rawName, ext);
      const usageBoost = Math.min(count, 20) * 35 + 80;

      let score: number;
      if (trimmed.length === 0) {
        score = 320 + usageBoost;
      } else {
        const sc = scoreSimpleText(`${displayTitle} ${rawName}`, trimmed);
        if (sc < 0) continue;
        score = sc + usageBoost + (ext === "lnk" || ext === "exe" ? 180 : 0);
      }

      seenPaths.add(normKey);
      addedMru += 1;
      items.push({
        id: `mru:${origPath}`,
        kind: isFolder ? "folder" : "file",
        title: displayTitle,
        subtitle: parentDir,
        path: origPath,
        parentDir,
        extension: ext,
        badge: isFolder
          ? t("launcher.badgeFolder")
          : ext
            ? ext.toUpperCase()
            : t("launcher.badgeFile"),
        icon: fileIconForExtension(ext, isFolder),
        score,
        run: (reveal = false) => {
          trackUsage(origPath, isFolder);
          closeLauncher();
          if (isFolder) {
            focusMainWindow();
            navigate(origPath);
          } else if (reveal) {
            focusMainWindow();
            navigateAndSelect(parentDir, origPath);
          } else {
            try {
              OsShell.openExternal(origPath);
            } catch (err) {
              showNotice(err instanceof Error ? err.message : String(err));
            }
          }
        },
      });
    }
  }

  // 4. Include Favorites / Quick Folders when matching.
  if (!trimmed.startsWith("=") && !trimmed.includes("ext:") && !trimmed.includes("*.")) {
    const favs = [...quickGridItems(), ...customFavorites()];
    for (const fav of favs) {
      const favKey = fav.path.toLowerCase();
      if (seenPaths.has(favKey)) continue;
      const favLabel = localizedQuickAccessLabel(fav.id, fav.label);
      if (trimmed.length === 0) {
        seenPaths.add(favKey);
        items.push({
          id: `fav:${fav.path}`,
          kind: "favorite",
          title: favLabel,
          subtitle: fav.path,
          path: fav.path,
          badge: t("launcher.badgeFavorite"),
          icon: "star",
          score: 260,
          run: () => {
            trackUsage(fav.path, true);
            closeLauncher();
            focusMainWindow();
            navigate(fav.path);
          },
        });
      } else {
        const sc = scoreSimpleText(`${favLabel} ${fav.label} ${fav.path}`, trimmed);
        if (sc >= 0) {
          seenPaths.add(favKey);
          items.push({
            id: `fav:${fav.path}`,
            kind: "favorite",
            title: favLabel,
            subtitle: fav.path,
            path: fav.path,
            badge: t("launcher.badgeFavorite"),
            icon: "star",
            score: sc + 160,
            run: () => {
              trackUsage(fav.path);
              closeLauncher();
              focusMainWindow();
              navigate(fav.path);
            },
          });
        }
      }
    }
  }

  items.sort((a, b) => b.score - a.score);
  return {
    items: items.slice(0, 50),
    elapsedMs,
    totalIndexed,
  };
});

export const launcherResults = () => _launcherSearchBundle().items;
export const launcherSearchMeta = () => ({
  elapsedMs: _launcherSearchBundle().elapsedMs,
  totalIndexed: _launcherSearchBundle().totalIndexed,
});

export const launcherOpen = () => _launcherOpen();
export const launcherQuery = () => _launcherQuery();
export const launcherSelectedIndex = () => _launcherSelectedIndex();
export const launcherNotice = () => _launcherNotice();
export const globalHotkeyError = (): string | null => {
  const err = _globalHotkeyError();
  if (!err) return null;
  if (err.kind === "in-use") {
    return t("settings.launcher.hotkeyInUse", { combo: formatHotkeyLabel(err.combo) });
  }
  return err.message;
};
export const indexStatus = () => _indexStatus();

/** Refresh when the index status card opens between periodic probes. */
export function refreshIndexMaintenance() {
  if (needsIndex()) void refreshIndexStatus();
}
export const serviceUpdating = () => pendingServiceAction() !== null;

export const indexServiceAction = computed<ServiceAction | null>(() => {
  const pending = pendingServiceAction();
  if (pending) return pending;
  const status = indexStatus();
  // An idle snapshot has not probed the service. Do not flash an install
  // button on startup or offer repair during a transient reconnect.
  if (platform.os !== "windows" || !needsIndex() || status.state === "idle") return null;
  if (status.serviceUpdateAvailable) return serviceActions.update;
  if (status.state === "indexing") return null;
  if (status.serviceConnected && status.state !== "error") return null;
  return status.serviceInstalled ? serviceActions.repair : serviceActions.install;
});

export const launcherFocusSeq = () => _launcherFocusSeq();
export const launcherAwaitingFirstFileResult = () =>
  _fileSearchPending() && _asyncFileSearch() === null;

/** True once the floating Quick Launcher OS window has gained foreground focus for this opening. */
export function hasLauncherWindowActivated(): boolean {
  return launcherWindowActivated;
}

/**
 * Ensures the floating Quick Launcher window actually becomes the OS foreground window on Windows
 * when summoned via a global shortcut while another application is focused. Only runs until the
 * window has gained focus once for the current opening so it never steals focus back on blur.
 */
export function ensureLauncherWindowForeground(windowTitle: string): boolean {
  if (!_launcherOpen() || !desktopAvailable) return false;
  if (launcherWindowActivated) return true;
  try {
    const win = Window.get("launcher");
    if (win?.state()?.focused) {
      launcherWindowActivated = true;
      return true;
    }
    win?.focus();
    if (win?.state()?.focused) {
      launcherWindowActivated = true;
      return true;
    }
  } catch {
    // ignore if window handle is still mounting
  }
  try {
    if (OsShell.activateWindowByTitle(windowTitle)) {
      launcherWindowActivated = true;
      return true;
    }
  } catch {
    // ignore on platforms or headless environments without native HWNDs
  }
  return false;
}

/** Called when the standalone Quick Launcher native window activates so the search input takes focus immediately. */
export function notifyLauncherWindowFocused() {
  if (_launcherOpen()) {
    launcherWindowActivated = true;
    _launcherFocusSeq.update((n) => n + 1);
  }
}

/** Called when the standalone Quick Launcher native window loses OS focus; auto-closes the popup. */
export function notifyLauncherWindowBlurred() {
  if (!_launcherOpen()) return;
  if (!launcherWindowActivated) return;
  if (Date.now() - launcherOpenedAt < 100) return;
  closeLauncher();
}

export function openLauncher() {
  if (!launcherEnabled()) return;
  cancelFileSearch();
  launcherWindowActivated = false;
  launcherOpenedAt = Date.now();

  // Wake VeloFilesIndexService immediately in background (pre-drains USN journal before first query).
  setQuickSearchIdle(false);

  // Open the launcher window FIRST with zero synchronous IPC blocking.
  batch(() => {
    _launcherQuery.set("");
    _fileSearchPending.set(false);
    _asyncFileSearch.set(null);
    _launcherSelectedIndex.set(0);
    _launcherOpen.set(true);
    _launcherFocusSeq.update((n) => n + 1);
  });

  if (desktopAvailable) {
    try {
      Window.get("launcher")?.focus();
    } catch {
      // Window.activate and the panel's fallback cover a handle that is still mounting.
    }
  }

  void refreshIndexStatus();
}

export function closeLauncher() {
  cancelFileSearch();
  launcherWindowActivated = false;
  batch(() => {
    _launcherOpen.set(false);
    _fileSearchPending.set(false);
    _asyncFileSearch.set(null);
  });
}

export function toggleLauncher() {
  if (!launcherEnabled()) return;
  if (desktopAvailable) {
    const win = Window.get("launcher");
    const isShowing = _launcherOpen() && Boolean(win?.state()?.visible);
    if (isShowing) {
      closeLauncher();
    } else if (_launcherOpen()) {
      // Native closeOnBlur closed/hidden the popup without resetting _launcherOpen:
      // flip controlled `open` to false first, then reopen on the next tick.
      closeLauncher();
      setTimeout(() => openLauncher(), 0);
    } else {
      openLauncher();
    }
    return;
  }
  if (_launcherOpen()) {
    closeLauncher();
  } else {
    openLauncher();
  }
}

export function setLauncherQuery(q: string) {
  batch(() => {
    _launcherQuery.set(q);
    _launcherSelectedIndex.set(0);
  });
  const debounceMs = isSingleAsciiChar(q.trim()) ? 45 : 15;
  dispatchAsyncFileSearch(q, debounceMs);
}

export function setLauncherSelectedIndex(idx: number) {
  const len = launcherResults().length;
  if (len === 0) {
    _launcherSelectedIndex.set(0);
    return;
  }
  _launcherSelectedIndex.set(((idx % len) + len) % len);
}

export function moveLauncherSelection(delta: number) {
  setLauncherSelectedIndex(_launcherSelectedIndex() + delta);
}

export function activateLauncherItem(reveal = false) {
  const list = launcherResults();
  if (list.length === 0) return;
  const idx = Math.max(0, Math.min(_launcherSelectedIndex(), list.length - 1));
  list[idx]?.run(reveal);
}

export function rebuildSearchIndex() {
  if (!needsIndex() || serviceUpdating()) return;
  if (autoCalculateFolderSizes()) clearFolderSizeCache();
  _indexStatus.set({ ..._indexStatus(), state: "indexing", usnWatching: false });
  QuickSearch.startIndex([]);
  pollIndexUntilReady();
}

export function relaunchAsAdminForNtfs() {
  try {
    QuickSearch.relaunchAsAdmin();
    showNotice(t("launcher.relaunchAdmin"));
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err));
  }
}

function serviceError(message: string): string {
  if (message.includes("Index service operation cancelled.")) return t("launcher.setupCancelled");
  if (message.includes("VeloFilesIndexService.exe is missing")) return t("launcher.setupMissing");
  if (message.includes("Setup is still running.")) return t("launcher.setupPending");
  if (message.includes("Index service is incompatible after setup.")) return t("launcher.setupIncompatible");
  if (message.includes("Index service did not respond after setup.")) return t("launcher.setupUnconfirmed");
  // Exit codes are part of the elevated helper's contract (SetupFailure in service_ipc.rs).
  switch (/\(exit (\d+)\)/.exec(message)?.[1]) {
    case "10": return t("launcher.setupStage");
    case "11": return t("launcher.setupStop");
    case "12": return t("launcher.setupReplace");
    case "13": return t("launcher.setupRegister");
    case "14": return t("launcher.setupStart");
    case "15": return t("launcher.setupRollback");
    case "16": return t("launcher.setupRemove");
    case "17": return t("launcher.setupBusy");
    case "18": return t("launcher.setupRestored");
    default: return message;
  }
}

export async function runIndexServiceAction() {
  const action = indexServiceAction();
  if (!action || serviceUpdating()) return;
  const operation = ++serviceOperation;
  const origin = captureActionOrigin();
  const notify = (message: string, error = false) => {
    if (_launcherOpen()) showNotice(message);
    else showToast(message, error, origin.ui, { tone: error ? "error" : "info" });
  };
  pendingServiceAction.set(action);
  stopStatusPoller();
  let failure: string | undefined;
  try {
    await QuickSearch.installService();
  } catch (err) {
    if (operation !== serviceOperation) return;
    logWarn("launcher", "Index service setup did not complete", err);
    failure = serviceError(err instanceof Error ? err.message : String(err));
  }
  if (operation !== serviceOperation) return;
  // Resync even after cancellation or rollback. Only a fresh session can confirm success.
  const next = await refreshIndexStatus(true);
  if (operation !== serviceOperation) return;
  pendingServiceAction.set(null);
  if (failure !== undefined) notify(failure, true);
  else if (next?.serviceUpdateAvailable) notify(t("launcher.setupIncompatible"), true);
  else if (!next?.serviceConnected || next.state === "error") notify(t("launcher.setupUnconfirmed"), true);
  else notify(t(action.success));
}
