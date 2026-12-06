// Listary-style Quick Launcher & ultra-fast NTFS MFT file search store.
import { batch, Clipboard, computed, signal, Storage } from "nsh";
import { GlobalShortcut, isAvailable as desktopAvailable, Window } from "nsh/desktop";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { QuickSearch, type IndexStatus, type MruEntry } from "quick-search";
import { folderTitleFromPath } from "../format";
import { localizedQuickAccessLabel, localizedTagLabel, t } from "../i18n";
import type { IconName } from "../ui";
import { allTaggedRecords, isTagColor, tagDef, tagsVersion, tagViewPath } from "./tags";
import { calculateCurrentFolderSizes } from "./actions";
import {
  customFavorites,
  diskTreeEnabled,
  fileTagsEnabled,
  floatingLauncher,
  globalHotkeyCombo,
  globalHotkeyEnabled,
  quickGridItems,
  quickSearchEnabled,
  setThemePreference,
  toggleDetailsPane,
  toggleShowHidden,
  toggleSidebar,
} from "./prefs";
import {
  canReopenClosedTab,
  currentPath,
  HOME_VIEW_PATH,
  isVirtualView,
  setViewMode,
  navigate,
  navigateAndSelect,
  openDiskTree,
  openNewTab,
  openSettings,
  openTrash,
  refresh,
  reopenClosedTab,
  toggleDualPane,
} from "./tabs";

export type LauncherScope = "all" | "apps" | "files" | "folder";
export type LauncherItemKind = "calc" | "app" | "folder" | "file" | "command" | "favorite";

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
const SCOPE_ORDER: LauncherScope[] = ["all", "apps", "files", "folder"];

const _launcherOpen = signal(false);
const _launcherQuery = signal("");
const _debouncedQuery = signal("");
const _launcherScope = signal<LauncherScope>("all");
const _launcherSelectedIndex = signal(0);
const _launcherNotice = signal<string | null>(null);
const _globalHotkeyError = signal<string | null>(null);
const _indexStatus = signal<IndexStatus>(QuickSearch.status());
const _indexVersion = signal(0);

let mruCounts: Record<string, number> = {};
let statusPollTimer: ReturnType<typeof setInterval> | null = null;
let activeGlobalShortcut: string | null = null;
let hotkeySyncEpoch = 0;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let queryDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function clearQueryDebounce() {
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

function stopStatusPoller() {
  if (statusPollTimer !== null) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
}

function pollIndexUntilReady() {
  stopStatusPoller();
  const snap = QuickSearch.status();
  _indexStatus.set(snap);
  _indexVersion.update((v) => v + 1);
  if (snap.state !== "indexing") return;

  statusPollTimer = setInterval(() => {
    const next = QuickSearch.status();
    _indexStatus.set(next);
    if (next.state !== "indexing") {
      _indexVersion.update((v) => v + 1);
      stopStatusPoller();
    }
  }, 300);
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
  Window.get("main")?.focus();
}

function handleGlobalShortcutPress() {
  if (desktopAvailable && floatingLauncher()) {
    if (_launcherOpen()) {
      closeLauncher();
    } else {
      openLauncher();
    }
    return;
  }
  const mainWin = Window.get("main");
  if (mainWin?.state()?.focused && _launcherOpen()) {
    closeLauncher();
    return;
  }
  mainWin?.focus();
  openLauncher();
}

function persistMru() {
  const entries: MruEntry[] = Object.entries(mruCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 120)
    .map(([path, count]) => ({ path, count }));
  void Storage.setItem(MRU_STORAGE_KEY, JSON.stringify(entries)).catch(() => {});
}

function trackUsage(key: string) {
  const norm = key.trim().toLowerCase();
  if (!norm) return;
  mruCounts[norm] = (mruCounts[norm] ?? 0) + 1;
  QuickSearch.recordUsage(key);
  persistMru();
}

// Hydrate MRU frequencies on startup.
void Storage.getItem(MRU_STORAGE_KEY)
  .then((raw) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as MruEntry[];
    if (!Array.isArray(parsed)) return;
    const clean = parsed.filter(
      (e): e is MruEntry =>
        typeof e?.path === "string" && e.path.length > 0 && typeof e?.count === "number" && e.count > 0,
    );
    for (const e of clean) {
      mruCounts[e.path.toLowerCase()] = e.count;
    }
    QuickSearch.hydrateMru(clean);
  })
  .catch(() => {});

/** Synchronizes background index & optional global hotkey with current user preferences. */
export function syncQuickSearchLifecycle() {
  const enabled = quickSearchEnabled();
  const hkEnabled = globalHotkeyEnabled();
  const hkCombo = globalHotkeyCombo();

  if (!enabled) {
    stopStatusPoller();
    hotkeySyncEpoch += 1;
    unregisterActiveGlobalShortcut();
    _launcherOpen.set(false);
    _globalHotkeyError.set(null);
    QuickSearch.stopIndex();
    _indexStatus.set(QuickSearch.status());
    return;
  }

  // Start background indexing if currently idle.
  const current = QuickSearch.status();
  if (current.state === "idle") {
    QuickSearch.startIndex([]);
    pollIndexUntilReady();
  } else {
    _indexStatus.set(current);
  }

  // Sync optional desktop global shortcut via native `nsh/desktop` GlobalShortcut.
  if (hkEnabled) {
    if (activeGlobalShortcut === hkCombo) return;
    const epoch = ++hotkeySyncEpoch;
    unregisterActiveGlobalShortcut();
    _globalHotkeyError.set(null);
    if (!desktopAvailable) return;

    void GlobalShortcut.register(hkCombo, handleGlobalShortcutPress)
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
          _globalHotkeyError.set(
            `Could not register "${hkCombo}" — it may already be in use by another app.`,
          );
        }
      })
      .catch((err) => {
        if (epoch === hotkeySyncEpoch) {
          _globalHotkeyError.set(err instanceof Error ? err.message : String(err));
        }
      });
  } else {
    hotkeySyncEpoch += 1;
    unregisterActiveGlobalShortcut();
    _globalHotkeyError.set(null);
  }
}

/** Stops background pollers & releases global shortcuts when the root component unmounts. */
export function cleanupQuickSearchTimers() {
  stopStatusPoller();
  hotkeySyncEpoch += 1;
  unregisterActiveGlobalShortcut();
  clearQueryDebounce();
}

interface CommandDef {
  id: string;
  title: () => string;
  subtitle: () => string;
  keywords: string;
  icon: IconName;
  when?: () => boolean;
  action: () => void;
}

const EXPLORER_COMMANDS: CommandDef[] = [
  {
    id: "cmd:new-tab",
    title: () => t("launcher.cmd.newTabTitle"),
    subtitle: () => t("launcher.cmd.newTabSub"),
    keywords: "tab home new 新建 标签页",
    icon: "plus",
    action: () => openNewTab(HOME_VIEW_PATH),
  },
  {
    id: "cmd:reopen-tab",
    title: () => t("launcher.cmd.reopenTabTitle"),
    subtitle: () => t("launcher.cmd.reopenTabSub"),
    keywords: "reopen closed tab undo restore 重新打开 标签页",
    icon: "rotate-ccw",
    when: () => canReopenClosedTab(),
    action: () => reopenClosedTab(),
  },
  {
    id: "cmd:open-trash",
    title: () => t("launcher.cmd.trashTitle"),
    subtitle: () => t("launcher.cmd.trashSub"),
    keywords: "recycle bin trash deleted restore 回收站 还原",
    icon: "trash-2",
    action: () => openTrash(),
  },
  {
    id: "cmd:calc-folder-sizes",
    title: () => t("launcher.cmd.folderSizesTitle"),
    subtitle: () => t("launcher.cmd.folderSizesSub"),
    keywords: "folder size calculate storage space details 计算 文件夹 大小",
    icon: "calculator",
    when: () => !isVirtualView(currentPath()),
    action: () => calculateCurrentFolderSizes(undefined, true),
  },
  {
    id: "cmd:dual-pane",
    title: () => t("launcher.cmd.dualPaneTitle"),
    subtitle: () => t("launcher.cmd.dualPaneSub"),
    keywords: "split dual pane 双栏 分屏",
    icon: "columns-2",
    action: () => toggleDualPane(),
  },
  {
    id: "cmd:details-pane",
    title: () => t("launcher.cmd.detailsPaneTitle"),
    subtitle: () => t("launcher.cmd.detailsPaneSub"),
    keywords: "preview details inspector right 详情 预览 窗格",
    icon: "panel-right",
    action: () => toggleDetailsPane(),
  },
  {
    id: "cmd:sidebar",
    title: () => t("launcher.cmd.sidebarTitle"),
    subtitle: () => t("launcher.cmd.sidebarSub"),
    keywords: "sidebar left nav 侧边栏",
    icon: "panel-left",
    action: () => toggleSidebar(),
  },
  {
    id: "cmd:hidden",
    title: () => t("launcher.cmd.hiddenTitle"),
    subtitle: () => t("launcher.cmd.hiddenSub"),
    keywords: "hidden dotfiles visibility 隐藏 文件",
    icon: "eye",
    action: () => toggleShowHidden(),
  },
  {
    id: "cmd:view-details",
    title: () => t("launcher.cmd.viewDetailsTitle"),
    subtitle: () => t("launcher.cmd.viewDetailsSub"),
    keywords: "view list table details 视图 详细信息",
    icon: "list",
    action: () => setViewMode("details"),
  },
  {
    id: "cmd:view-grid",
    title: () => t("launcher.cmd.viewGridTitle"),
    subtitle: () => t("launcher.cmd.viewGridSub"),
    keywords: "view grid thumbnails icons 视图 网格 缩略图",
    icon: "layout-grid",
    action: () => setViewMode("grid"),
  },
  {
    id: "cmd:view-columns",
    title: () => t("launcher.cmd.viewColumnsTitle"),
    subtitle: () => t("launcher.cmd.viewColumnsSub"),
    keywords: "view columns miller 视图 分栏",
    icon: "columns-3",
    action: () => setViewMode("columns"),
  },
  {
    id: "cmd:theme-light",
    title: () => t("launcher.cmd.themeLightTitle"),
    subtitle: () => t("launcher.cmd.themeLightSub"),
    keywords: "theme light appearance 主题 浅色",
    icon: "sun",
    action: () => setThemePreference("light"),
  },
  {
    id: "cmd:theme-dark",
    title: () => t("launcher.cmd.themeDarkTitle"),
    subtitle: () => t("launcher.cmd.themeDarkSub"),
    keywords: "theme dark appearance 主题 深色",
    icon: "moon",
    action: () => setThemePreference("dark"),
  },
  {
    id: "cmd:theme-darkgray",
    title: () => t("launcher.cmd.themeDarkGrayTitle"),
    subtitle: () => t("launcher.cmd.themeDarkGraySub"),
    keywords: "theme dark gray neutral appearance 主题 深灰",
    icon: "contrast",
    action: () => setThemePreference("dark-gray"),
  },
  {
    id: "cmd:settings",
    title: () => t("launcher.cmd.settingsTitle"),
    subtitle: () => t("launcher.cmd.settingsSub"),
    keywords: "settings preferences config 设置 偏好 语言",
    icon: "settings",
    action: () => openSettings(),
  },
  {
    id: "cmd:reindex",
    title: () => t("launcher.cmd.reindexTitle"),
    subtitle: () => t("launcher.cmd.reindexSub"),
    keywords: "rebuild refresh index mft ntfs scan 重建 索引",
    icon: "refresh-cw",
    action: () => rebuildSearchIndex(),
  },
  {
    id: "cmd:refresh",
    title: () => t("launcher.cmd.refreshTitle"),
    subtitle: () => t("launcher.cmd.refreshSub"),
    keywords: "refresh reload f5 刷新",
    icon: "refresh-cw",
    action: () => refresh(),
  },
  {
    id: "cmd:analyze-disk-space",
    title: () => t("launcher.cmd.diskTreeTitle"),
    subtitle: () => t("launcher.cmd.diskTreeSub"),
    keywords: "disk space analyzer wiztree disktree treemap storage size 磁盘 空间 分析",
    icon: "chart-pie",
    when: () => diskTreeEnabled(),
    action: () => openDiskTree(),
  },
  {
    id: "cmd:install-service",
    title: () => t("launcher.cmd.installServiceTitle"),
    subtitle: () => t("launcher.cmd.installServiceSub"),
    keywords: "install service ntfs mft full disk background daemon 安装 索引 服务",
    icon: "shield",
    when: () => !_indexStatus().serviceConnected && !_indexStatus().isElevated,
    action: () => installIndexService(),
  },
  {
    id: "cmd:uninstall-service",
    title: () => t("launcher.cmd.uninstallServiceTitle"),
    subtitle: () => t("launcher.cmd.uninstallServiceSub"),
    keywords: "uninstall remove stop service ntfs 卸载 服务",
    icon: "trash-2",
    when: () => _indexStatus().serviceInstalled,
    action: () => uninstallIndexService(),
  },
];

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

/** Pure computed search result bundle (items + timing metadata) with zero signal mutations. */
const _launcherSearchBundle = computed<LauncherSearchBundle>(() => {
  // Depend on indexVersion so results refresh automatically when initial scan finishes.
  _indexVersion();
  if (!_launcherOpen()) {
    return { items: [], elapsedMs: 0, totalIndexed: _indexStatus().indexedFiles };
  }

  const raw = _debouncedQuery();
  const trimmed = raw.trim();
  const scope = _launcherScope();
  const items: LauncherItem[] = [];

  // 1. Explicit Command Palette mode when query starts with `>`.
  if (trimmed.startsWith(">")) {
    const cmdQuery = trimmed.slice(1).trim();
    for (const cmd of EXPLORER_COMMANDS) {
      if (cmd.when && !cmd.when()) continue;
      const title = cmd.title();
      const sc = scoreSimpleText(`${title} ${cmd.keywords}`, cmdQuery);
      if (sc < 0) continue;
      items.push({
        id: cmd.id,
        kind: "command",
        title,
        subtitle: cmd.subtitle(),
        badge: t("launcher.badgeCommand"),
        icon: cmd.icon,
        score: sc + 200,
        run: () => {
          closeLauncher();
          focusMainWindow();
          cmd.action();
        },
      });
    }
    items.sort((a, b) => b.score - a.score);
    return { items, elapsedMs: 0, totalIndexed: _indexStatus().indexedFiles };
  }

  // 1b. Tag query mode: `tag:` or `tag:red` (with optional extra filter text, e.g. `tag:red report`).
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
            void FileSystem.inspectProperties(rec.path)
              .then((info) => {
                if (info.isDir) {
                  navigate(info.path);
                } else {
                  OsShell.openExternal(info.path);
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

  // 2. For a single ASCII character in `all` scope (e.g. typing the first letter "p"),
  // query only Apps + Favorites instantaneously instead of scanning 2.8M disk entries.
  // Single CJK characters (e.g. "展") still search files immediately.
  const effectiveScope =
    scope === "all" && isSingleAsciiChar(trimmed) ? "apps" : scope;

  // Query native Rust QuickSearch engine (apps + NTFS MFT / fallback files + inline calculator).
  const res = QuickSearch.search(raw, effectiveScope, currentPath(), 48);

  if (res.calcResult) {
    const calcValue = res.calcResult;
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

  for (const hit of res.items) {
    const isApp = hit.kind === "app";
    const isFolder = hit.kind === "folder";
    items.push({
      id: hit.id,
      kind: isApp ? "app" : isFolder ? "folder" : "file",
      title: hit.name,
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
        trackUsage(hit.path);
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

  // 3. Include Favorites / Quick Folders in All scope when matching.
  if (scope === "all" && !trimmed.includes("ext:") && !trimmed.startsWith("a:") && !trimmed.startsWith("f:")) {
    const favs = [...quickGridItems(), ...customFavorites()];
    const seen = new Set(items.map((i) => i.path?.toLowerCase()));
    for (const fav of favs) {
      if (seen.has(fav.path.toLowerCase())) continue;
      const favLabel = localizedQuickAccessLabel(fav.id, fav.label);
      if (trimmed.length === 0) {
        items.push({
          id: `fav:${fav.path}`,
          kind: "favorite",
          title: favLabel,
          subtitle: fav.path,
          path: fav.path,
          badge: t("launcher.badgeFavorite"),
          icon: "star",
          score: 180,
          run: () => {
            trackUsage(fav.path);
            closeLauncher();
            focusMainWindow();
            navigate(fav.path);
          },
        });
      } else {
        const sc = scoreSimpleText(`${favLabel} ${fav.label} ${fav.path}`, trimmed);
        if (sc >= 0) {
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

    // Also surface matching Explorer Commands when user types >= 2 chars in All scope.
    if (trimmed.length >= 2) {
      for (const cmd of EXPLORER_COMMANDS) {
        if (cmd.when && !cmd.when()) continue;
        const title = cmd.title();
        const sc = scoreSimpleText(`${title} ${cmd.keywords}`, trimmed);
        if (sc >= 560) {
          items.push({
            id: cmd.id,
            kind: "command",
            title,
            subtitle: cmd.subtitle(),
            badge: t("launcher.badgeCommand"),
            icon: cmd.icon,
            score: sc - 40,
            run: () => {
              closeLauncher();
              focusMainWindow();
              cmd.action();
            },
          });
        }
      }
    }
  }

  items.sort((a, b) => b.score - a.score);
  return {
    items: items.slice(0, 50),
    elapsedMs: res.elapsedMs,
    totalIndexed: res.totalIndexed,
  };
});

export const launcherResults = () => _launcherSearchBundle().items;
export const launcherSearchMeta = () => ({
  elapsedMs: _launcherSearchBundle().elapsedMs,
  totalIndexed: _launcherSearchBundle().totalIndexed,
});

export const launcherOpen = () => _launcherOpen();
export const launcherQuery = () => _launcherQuery();
export const launcherScope = () => _launcherScope();
export const launcherSelectedIndex = () => _launcherSelectedIndex();
export const launcherNotice = () => _launcherNotice();
export const globalHotkeyError = () => _globalHotkeyError();
export const indexStatus = () => _indexStatus();

export function openLauncher(initialScope?: LauncherScope) {
  if (!quickSearchEnabled()) return;
  const st = QuickSearch.status();
  if (st.state === "idle") {
    QuickSearch.startIndex([]);
    pollIndexUntilReady();
  } else {
    _indexStatus.set(st);
    if (st.state === "indexing") pollIndexUntilReady();
  }
  clearQueryDebounce();
  batch(() => {
    if (initialScope) _launcherScope.set(initialScope);
    _launcherQuery.set("");
    _debouncedQuery.set("");
    _launcherSelectedIndex.set(0);
    _launcherOpen.set(true);
  });
}

export function closeLauncher() {
  clearQueryDebounce();
  _launcherOpen.set(false);
}

export function toggleLauncher() {
  if (_launcherOpen()) {
    closeLauncher();
  } else {
    openLauncher("all");
  }
}

export function setLauncherQuery(q: string) {
  clearQueryDebounce();
  const trimmed = q.trim();
  // Instant path for clearing, commands, calculator, apps scope, or single ASCII letter.
  const immediate =
    trimmed.length === 0 ||
    trimmed.startsWith(">") ||
    trimmed.startsWith("=") ||
    trimmed.toLowerCase().startsWith("tag:") ||
    _launcherScope() === "apps" ||
    (_launcherScope() === "all" && isSingleAsciiChar(trimmed));

  if (immediate) {
    batch(() => {
      _launcherQuery.set(q);
      _debouncedQuery.set(q);
      _launcherSelectedIndex.set(0);
    });
    return;
  }

  batch(() => {
    _launcherQuery.set(q);
    _launcherSelectedIndex.set(0);
  });
  queryDebounceTimer = setTimeout(() => {
    queryDebounceTimer = null;
    batch(() => {
      _debouncedQuery.set(q);
      _launcherSelectedIndex.set(0);
    });
  }, 45);
}

export function setLauncherScope(scope: LauncherScope) {
  clearQueryDebounce();
  batch(() => {
    _launcherScope.set(scope);
    _debouncedQuery.set(_launcherQuery());
    _launcherSelectedIndex.set(0);
  });
}

export function cycleLauncherScope() {
  const cur = _launcherScope();
  const next = SCOPE_ORDER[(SCOPE_ORDER.indexOf(cur) + 1) % SCOPE_ORDER.length];
  setLauncherScope(next);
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
  if (!quickSearchEnabled()) return;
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

export function installIndexService() {
  try {
    QuickSearch.installService();
    showNotice(t("launcher.installingService"));
    stopStatusPoller();
    let ticks = 0;
    statusPollTimer = setInterval(() => {
      ticks += 1;
      const next = QuickSearch.status();
      _indexStatus.set(next);
      if (next.serviceConnected && next.state === "ready") {
        _indexVersion.update((v) => v + 1);
        showNotice(
          t("launcher.connectedService", { count: next.indexedFiles.toLocaleString() }),
        );
        stopStatusPoller();
      } else if (next.serviceConnected) {
        _indexVersion.update((v) => v + 1);
      } else if (ticks >= 40) {
        stopStatusPoller();
      }
    }, 400);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err));
  }
}

export function uninstallIndexService() {
  try {
    QuickSearch.uninstallService();
    showNotice(t("launcher.uninstallingService"));
    stopStatusPoller();
    let ticks = 0;
    statusPollTimer = setInterval(() => {
      ticks += 1;
      const next = QuickSearch.status();
      _indexStatus.set(next);
      if (!next.serviceConnected && !next.serviceInstalled) {
        QuickSearch.startIndex([]);
        pollIndexUntilReady();
        showNotice(t("launcher.removedService"));
        return;
      }
      if (ticks >= 25) {
        stopStatusPoller();
      }
    }, 400);
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err));
  }
}
