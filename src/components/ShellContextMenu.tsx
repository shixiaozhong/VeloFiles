// Windows Shell context menu integration (`More options ▸`, Arke-style pinned verbs,
// and `Shift + Right-Click` native classic Win32 context menu fallback).
import type { ContextMenuEvent, JSX, StyleProp, ViewStyle } from "nsh";
import { batch, cleanup, signal } from "nsh";
import type { FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import { t } from "../i18n";
import {
  isShellVerbPinned,
  openRenameDialog,
  pinnedShellVerbs,
  refresh,
  showNotice,
  syncPinnedShellVerbMetadata,
  togglePinnedShellVerb,
  type PaneId,
  type ShellMenuContextKind,
} from "../store";
import {
  ContextMenu,
  MenuItem,
  MenuPinnableRow,
  MenuSeparator,
  MenuSub,
} from "../ui";

export interface ShellMenuItem {
  key: string;
  id: number;
  label: string;
  shortcut?: string | null;
  verb: string;
  iconUri?: string | null;
  enabled: boolean;
  separator: boolean;
  source: "classic" | "packaged";
  hasSubmenu?: boolean;
  children: ShellMenuItem[];
}

export interface ShellSubmenuState {
  loading: boolean;
  items: ShellMenuItem[];
}

export interface ShellMenuTarget {
  paths: string[];
  background: boolean;
  context: ShellMenuContextKind;
}

export interface ShellMenuController {
  packagedLoading: () => boolean;
  packagedItems: () => ShellMenuItem[];
  classicLoading: () => boolean;
  classicItems: () => ShellMenuItem[];
  classicError: () => string | null;
  context: () => ShellMenuContextKind;
  ensureClassicLoaded: () => void;
  loadPackagedSubmenu: (item: ShellMenuItem) => void;
  getPackagedSubmenuState: (key: string) => ShellSubmenuState | undefined;
  invoke: (item: ShellMenuItem) => void;
  showNative: () => void;
}

const WALLPAPER_EXTS = new Set([
  "jpg",
  "jpeg",
  "png",
  "bmp",
  "gif",
  "tif",
  "tiff",
  "webp",
  "jfif",
]);

const ADMIN_RUNNABLE_EXTS = new Set(["exe", "bat", "cmd", "ps1", "com"]);

export function isWallpaperImageExt(ext: string): boolean {
  return WALLPAPER_EXTS.has(ext.toLowerCase());
}

export function isAdminRunnableExt(ext: string): boolean {
  return ADMIN_RUNNABLE_EXTS.has(ext.toLowerCase());
}

export function isShortcutExt(ext: string): boolean {
  return ext.toLowerCase() === "lnk";
}

/** Shows the native Win32 classic context menu (`TrackPopupMenuEx`) at the current cursor. */
export async function showNativeShellMenu(
  paths: string[],
  background: boolean,
  pane: PaneId,
  renameEntry?: FileEntry | null,
) {
  if (paths.length === 0) return;
  try {
    const outcome = await OsShell.showNativeContextMenu(paths, background, true);
    if (outcome === "rename" && renameEntry) {
      openRenameDialog(renameEntry, pane);
      return;
    }
    if (outcome.startsWith("invoked:")) {
      // Third-party extensions (extract, git, new file, etc.) may mutate the folder asynchronously.
      setTimeout(() => refresh(), 250);
    }
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), true);
  }
}

function parseShellItems(json: string): ShellMenuItem[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as ShellMenuItem[]) : [];
  } catch {
    return [];
  }
}

let nextShellMenuHostId = 1;
// Only one context menu can be open at a time across the app, so sharing reactive query state
// avoids allocating signals per virtualized file row during rapid scrolling.
const activeShellMenuHostId = signal<number>(0);
const sharedPackagedLoading = signal(true);
const sharedPackagedItems = signal<ShellMenuItem[]>([]);
const sharedPackagedSubmenus = signal<Record<string, ShellSubmenuState>>({});
const sharedClassicLoading = signal(true);
const sharedClassicItems = signal<ShellMenuItem[]>([]);
const sharedClassicError = signal<string | null>(null);

// Optimistic per-context caches for Win11 packaged verbs AND classic `More options ▸` items
// so repeated opens render at final height on Frame 0 with zero layout jump or flash.
const MAX_SHELL_CONTEXT_CACHE = 32;
const packagedContextCache = new Map<string, ShellMenuItem[]>();
const classicContextCache = new Map<string, ShellMenuItem[]>();

function shellContextCacheKey(target: ShellMenuTarget): string {
  if (target.background) return "bg";
  if (target.context === "dir") {
    return target.paths.length > 1 ? "dir:multi" : "dir:single";
  }
  if (target.paths.length > 1) return "file:multi";
  const p = target.paths[0] ?? "";
  const slash = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  const name = slash >= 0 ? p.slice(slash + 1) : p;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : "";
  return `file:${ext}`;
}

function toOptimisticPackagedPlaceholders(items: ShellMenuItem[]): ShellMenuItem[] {
  return items
    .filter((it) => !it.separator && it.source === "packaged")
    .map((it) => ({
      ...it,
      id: 0,
      hasSubmenu: Boolean(it.hasSubmenu || it.children.length > 0),
      children: [],
    }));
}

function toOptimisticClassicPlaceholders(items: ShellMenuItem[]): ShellMenuItem[] {
  return items.map((it) => ({
    ...it,
    id: 0,
    hasSubmenu: Boolean(it.hasSubmenu || it.children.length > 0),
    children:
      it.children.length > 0 ? toOptimisticClassicPlaceholders(it.children) : [],
  }));
}

function putBoundedCache(
  cache: Map<string, ShellMenuItem[]>,
  key: string,
  items: ShellMenuItem[],
) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_SHELL_CONTEXT_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, items);
}

function storePackagedCache(key: string, items: ShellMenuItem[]) {
  putBoundedCache(packagedContextCache, key, toOptimisticPackagedPlaceholders(items));
}

function storeClassicCache(key: string, items: ShellMenuItem[]) {
  putBoundedCache(classicContextCache, key, toOptimisticClassicPlaceholders(items));
}

function findShellItemByKey(items: ShellMenuItem[], wantedKey: string): ShellMenuItem | null {
  for (const it of items) {
    if (!it.separator && it.key === wantedKey && it.id > 0) {
      return it;
    }
    if (it.children.length > 0) {
      const nested = findShellItemByKey(it.children, wantedKey);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * ContextMenu host that adds:
 * 1. Instant 0ms NSH menu opening with fast top-level Win11 packaged query (`queryPackagedShellMenu`)
 *    and optimistic per-context caching.
 * 2. On-demand lazy expansion for packaged submenus (`queryPackagedSubmenu`) and classic
 *    Win32 `IContextMenu` extensions (`queryClassicShellMenu` only when `More options ▸` opens
 *    or when classic verbs are pinned).
 * 3. Automatic `Shift + Right-Click` interception to launch the native Windows classic menu.
 * 4. Safe COM session lifecycle cleanup when the menu closes or unmounts.
 */
export function ShellContextMenuHost(props: {
  pane: PaneId;
  disabled?: boolean;
  class?: string;
  style?: StyleProp<ViewStyle>;
  getTarget: () => ShellMenuTarget | null;
  onBeforeOpen?: () => void;
  renameEntry?: () => FileEntry | null;
  trigger: (onContextMenu: (e: ContextMenuEvent) => void) => JSX.Element;
  children: (shell: ShellMenuController) => JSX.Element;
}) {
  const hostId = nextShellMenuHostId++;
  const isOpen = () => activeShellMenuHostId() === hostId;

  let packagedSessionId = 0;
  let classicSessionId = 0;
  let packagedSeq = 0;
  let classicSeq = 0;
  let packagedStarted = false;
  let classicStarted = false;
  let suppressUntil = 0;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let selectionTimer: ReturnType<typeof setTimeout> | null = null;
  let classicPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingInvokeKey: string | null = null;
  let pendingInvokeSource: "packaged" | "classic" | null = null;
  let pendingSubmenuKey: string | null = null;
  let activeContext: ShellMenuContextKind = "file";

  const cancelPendingRelease = () => {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  };

  const cancelSelectionTimer = () => {
    if (selectionTimer !== null) {
      clearTimeout(selectionTimer);
      selectionTimer = null;
    }
  };

  const cancelClassicPrefetch = () => {
    if (classicPrefetchTimer !== null) {
      clearTimeout(classicPrefetchTimer);
      classicPrefetchTimer = null;
    }
  };

  const releaseNow = () => {
    cancelPendingRelease();
    cancelSelectionTimer();
    cancelClassicPrefetch();
    if (packagedSessionId > 0) {
      const sid = packagedSessionId;
      packagedSessionId = 0;
      OsShell.releaseShellMenu(sid);
    }
    if (classicSessionId > 0) {
      const sid = classicSessionId;
      classicSessionId = 0;
      OsShell.releaseShellMenu(sid);
    }
  };

  const scheduleRelease = () => {
    cancelPendingRelease();
    cancelSelectionTimer();
    cancelClassicPrefetch();
    if (packagedSessionId <= 0 && classicSessionId <= 0) return;
    const pSid = packagedSessionId;
    const cSid = classicSessionId;
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (pSid > 0 && packagedSessionId === pSid) {
        packagedSessionId = 0;
        OsShell.releaseShellMenu(pSid);
      }
      if (cSid > 0 && classicSessionId === cSid) {
        classicSessionId = 0;
        OsShell.releaseShellMenu(cSid);
      }
    }, 250);
  };

  const runInvoke = (sid: number, itemId: number) => {
    const rename = props.renameEntry?.() ?? null;
    void OsShell.invokeShellMenuItem(sid, itemId, 0, 0)
      .then((outcome) => {
        if (outcome === "rename" && rename) {
          openRenameDialog(rename, props.pane);
          return;
        }
        if (outcome.startsWith("invoked:")) {
          setTimeout(() => refresh(), 250);
        }
      })
      .catch((err) => {
        showNotice(err instanceof Error ? err.message : String(err), true);
      });
  };

  const scheduleClassicPrefetch = (delayMs: number) => {
    cancelClassicPrefetch();
    if (classicStarted || !isOpen()) return;
    classicPrefetchTimer = setTimeout(() => {
      classicPrefetchTimer = null;
      if (!isOpen() || classicStarted) return;
      startClassicQuery();
    }, delayMs);
  };

  const loadPackagedSubmenu = (item: ShellMenuItem) => {
    if (item.source !== "packaged" || !item.key) return;
    const existing = sharedPackagedSubmenus()[item.key];
    if (existing) return;

    // Keep packaged submenu expansion ahead of any speculative classic prefetch on the STA thread.
    if (classicPrefetchTimer !== null) {
      scheduleClassicPrefetch(260);
    }

    if (item.id <= 0 || packagedSessionId <= 0) {
      // Hovered an optimistic Frame-0 cached submenu before top-level packaged query resolved.
      pendingSubmenuKey = item.key;
      sharedPackagedSubmenus.set({
        ...sharedPackagedSubmenus(),
        [item.key]: { loading: true, items: [] },
      });
      return;
    }

    const sid = packagedSessionId;
    const seq = packagedSeq;
    const key = item.key;
    sharedPackagedSubmenus.set({
      ...sharedPackagedSubmenus(),
      [key]: { loading: true, items: [] },
    });

    void OsShell.queryPackagedSubmenu(sid, item.id)
      .then((json) => {
        if (seq !== packagedSeq || !isOpen()) return;
        const parsed = parseShellItems(json);
        sharedPackagedSubmenus.set({
          ...sharedPackagedSubmenus(),
          [key]: { loading: false, items: parsed },
        });
      })
      .catch(() => {
        if (seq !== packagedSeq || !isOpen()) return;
        sharedPackagedSubmenus.set({
          ...sharedPackagedSubmenus(),
          [key]: { loading: false, items: [] },
        });
      });
  };

  const startClassicQuery = () => {
    cancelClassicPrefetch();
    if (classicStarted) return;
    classicStarted = true;
    const target = props.getTarget();
    if (!target || target.paths.length === 0) {
      if (isOpen()) {
        batch(() => {
          sharedClassicLoading.set(false);
          sharedClassicItems.set([]);
          sharedClassicError.set(null);
        });
      }
      return;
    }
    activeContext = target.context;
    const cacheKey = shellContextCacheKey(target);
    if (classicSessionId > 0) {
      const old = classicSessionId;
      classicSessionId = 0;
      OsShell.releaseShellMenu(old);
    }
    const seq = ++classicSeq;
    if (isOpen()) {
      batch(() => {
        sharedClassicLoading.set(true);
        sharedClassicError.set(null);
      });
    }

    void OsShell.queryClassicShellMenu(target.paths, target.background, false)
      .then((res) => {
        const parsed = parseShellItems(res.itemsJson);
        storeClassicCache(cacheKey, parsed);
        if (pendingInvokeKey !== null && pendingInvokeSource === "classic") {
          const wantedKey = pendingInvokeKey;
          pendingInvokeKey = null;
          pendingInvokeSource = null;
          const hit = findShellItemByKey(parsed, wantedKey);
          if (hit && res.sessionId > 0) {
            runInvoke(res.sessionId, hit.id);
            return;
          }
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        if (seq !== classicSeq || !isOpen()) {
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        classicSessionId = res.sessionId;
        batch(() => {
          sharedClassicItems.set(parsed);
          sharedClassicLoading.set(false);
        });
        syncPinnedShellVerbMetadata(
          parsed
            .filter((it) => !it.separator && Boolean(it.key))
            .map((it) => ({
              key: it.key,
              label: it.label,
              iconUri: it.iconUri,
              shortcut: it.shortcut,
              hasSubmenu: Boolean(it.hasSubmenu || it.children.length > 0),
            })),
          target.context,
        );
      })
      .catch((err) => {
        if (pendingInvokeSource === "classic") {
          pendingInvokeKey = null;
          pendingInvokeSource = null;
        }
        if (seq !== classicSeq || !isOpen()) return;
        batch(() => {
          sharedClassicLoading.set(false);
          sharedClassicError.set(err instanceof Error ? err.message : String(err));
        });
      });
  };

  const startPackagedQuery = (target: ShellMenuTarget | null) => {
    if (packagedStarted) return;
    packagedStarted = true;
    if (!target || target.paths.length === 0) {
      if (isOpen()) {
        batch(() => {
          sharedPackagedLoading.set(false);
          sharedPackagedItems.set([]);
        });
      }
      return;
    }
    activeContext = target.context;
    const cacheKey = shellContextCacheKey(target);
    const seq = ++packagedSeq;

    void OsShell.queryPackagedShellMenu(target.paths, target.background)
      .then((res) => {
        const parsed = parseShellItems(res.itemsJson);
        storePackagedCache(cacheKey, parsed);

        if (pendingInvokeKey !== null && pendingInvokeSource === "packaged") {
          const wantedKey = pendingInvokeKey;
          pendingInvokeKey = null;
          pendingInvokeSource = null;
          const hit = findShellItemByKey(parsed, wantedKey);
          if (hit && res.sessionId > 0) {
            runInvoke(res.sessionId, hit.id);
            return;
          }
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        if (seq !== packagedSeq || !isOpen()) {
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        packagedSessionId = res.sessionId;
        batch(() => {
          sharedPackagedItems.set(parsed);
          sharedPackagedLoading.set(false);
        });
        syncPinnedShellVerbMetadata(
          parsed
            .filter((it) => !it.separator && Boolean(it.key))
            .map((it) => ({
              key: it.key,
              label: it.label,
              iconUri: it.iconUri,
              shortcut: it.shortcut,
              hasSubmenu: Boolean(it.hasSubmenu || it.children.length > 0),
            })),
          target.context,
        );

        // If user already hovered a cached optimistic submenu before query finished, load it now.
        if (pendingSubmenuKey !== null) {
          const wantedSub = pendingSubmenuKey;
          pendingSubmenuKey = null;
          const liveSub = parsed.find((it) => !it.separator && it.key === wantedSub && it.id > 0);
          if (liveSub) {
            const nextMap = { ...sharedPackagedSubmenus() };
            delete nextMap[wantedSub];
            sharedPackagedSubmenus.set(nextMap);
            loadPackagedSubmenu(liveSub);
          } else {
            sharedPackagedSubmenus.set({
              ...sharedPackagedSubmenus(),
              [wantedSub]: { loading: false, items: [] },
            });
          }
        }

        // Hydrate classic IContextMenu immediately when classic verbs are pinned; otherwise
        // warm it quietly in the background after a brief 120ms settle window so clicking
        // "More options ▸" opens straight to live items without flashing a loading state.
        if (pinnedShellVerbs().some((p) => !p.key.startsWith("pkg:"))) {
          startClassicQuery();
        } else {
          scheduleClassicPrefetch(120);
        }
      })
      .catch(() => {
        if (pendingInvokeSource === "packaged") {
          pendingInvokeKey = null;
          pendingInvokeSource = null;
        }
        pendingSubmenuKey = null;
        if (seq !== packagedSeq || !isOpen()) return;
        batch(() => {
          sharedPackagedLoading.set(false);
          sharedPackagedItems.set([]);
        });
      });
  };

  const invokeItem = (item: ShellMenuItem) => {
    const isPackaged = item.source === "packaged";
    // Frame-0 optimistic placeholder clicked before query resolved: queue invoke on completion.
    if (item.id <= 0 && item.key) {
      if (isPackaged && sharedPackagedLoading()) {
        pendingInvokeKey = item.key;
        pendingInvokeSource = "packaged";
        return;
      }
      if (!isPackaged) {
        pendingInvokeKey = item.key;
        pendingInvokeSource = "classic";
        startClassicQuery();
        return;
      }
      return;
    }
    if (item.id <= 0) return;

    if (isPackaged) {
      if (packagedSessionId <= 0) return;
      cancelPendingRelease();
      const sid = packagedSessionId;
      packagedSessionId = 0;
      if (classicSessionId > 0) {
        const cSid = classicSessionId;
        classicSessionId = 0;
        OsShell.releaseShellMenu(cSid);
      }
      runInvoke(sid, item.id);
    } else {
      if (classicSessionId <= 0) return;
      cancelPendingRelease();
      const sid = classicSessionId;
      classicSessionId = 0;
      if (packagedSessionId > 0) {
        const pSid = packagedSessionId;
        packagedSessionId = 0;
        OsShell.releaseShellMenu(pSid);
      }
      runInvoke(sid, item.id);
    }
  };

  const showNative = () => {
    const target = props.getTarget();
    if (!target || target.paths.length === 0) return;
    releaseNow();
    if (isOpen()) activeShellMenuHostId.set(0);
    void showNativeShellMenu(
      target.paths,
      target.background,
      props.pane,
      props.renameEntry?.() ?? null,
    );
  };

  const handleContextMenu = (e: ContextMenuEvent) => {
    if (props.disabled) return;
    if (e.modifiers.shift) {
      props.onBeforeOpen?.();
      const target = props.getTarget();
      if (target && target.paths.length > 0) {
        suppressUntil = Date.now() + 300;
        if (isOpen()) activeShellMenuHostId.set(0);
        void showNativeShellMenu(
          target.paths,
          target.background,
          props.pane,
          props.renameEntry?.() ?? null,
        );
      }
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (open) {
      releaseNow();
      if (Date.now() < suppressUntil) {
        if (isOpen()) activeShellMenuHostId.set(0);
        return;
      }
      const target = props.getTarget();
      if (target) activeContext = target.context;
      pendingInvokeKey = null;
      pendingInvokeSource = null;
      pendingSubmenuKey = null;
      packagedStarted = false;
      classicStarted = false;

      const cacheKey =
        target && target.paths.length > 0 ? shellContextCacheKey(target) : null;
      const optimisticPackaged = cacheKey ? (packagedContextCache.get(cacheKey) ?? []) : [];
      const optimisticClassic = cacheKey ? (classicContextCache.get(cacheKey) ?? []) : [];

      // Paint Frame 0 immediately with cached packaged & classic items at final height.
      batch(() => {
        sharedPackagedLoading.set(true);
        sharedPackagedItems.set(optimisticPackaged);
        sharedPackagedSubmenus.set({});
        sharedClassicLoading.set(true);
        sharedClassicItems.set(optimisticClassic);
        sharedClassicError.set(null);
        activeShellMenuHostId.set(hostId);
      });

      // Kick off the fast top-level packaged query immediately (off-thread on Rust STA) without
      // waiting for a setTimeout tick, while deferring row selection paint to the next tick.
      startPackagedQuery(target);
      selectionTimer = setTimeout(() => {
        selectionTimer = null;
        if (!isOpen()) return;
        props.onBeforeOpen?.();
      }, 0);
    } else {
      if (isOpen()) activeShellMenuHostId.set(0);
      packagedStarted = false;
      classicStarted = false;
      pendingSubmenuKey = null;
      if (pendingInvokeKey === null) {
        packagedSeq++;
        classicSeq++;
      }
      scheduleRelease();
    }
  };

  cleanup(() => {
    if (
      packagedSessionId > 0 ||
      classicSessionId > 0 ||
      selectionTimer !== null ||
      classicPrefetchTimer !== null ||
      releaseTimer !== null ||
      isOpen()
    ) {
      pendingInvokeKey = null;
      pendingInvokeSource = null;
      pendingSubmenuKey = null;
      packagedSeq++;
      classicSeq++;
      if (isOpen()) {
        queueMicrotask(() => {
          if (activeShellMenuHostId() === hostId) activeShellMenuHostId.set(0);
        });
      }
      releaseNow();
    }
  });

  const controller: ShellMenuController = {
    packagedLoading: () => (isOpen() ? sharedPackagedLoading() : true),
    packagedItems: () => (isOpen() ? sharedPackagedItems() : []),
    classicLoading: () => (isOpen() ? sharedClassicLoading() : true),
    classicItems: () => (isOpen() ? sharedClassicItems() : []),
    classicError: () => (isOpen() ? sharedClassicError() : null),
    context: () => props.getTarget()?.context ?? activeContext,
    ensureClassicLoaded: startClassicQuery,
    loadPackagedSubmenu,
    getPackagedSubmenuState: (key: string) =>
      isOpen() ? sharedPackagedSubmenus()[key] : undefined,
    invoke: invokeItem,
    showNative,
  };

  return (
    <ContextMenu
      open={isOpen()}
      disabled={props.disabled}
      class={props.class}
      style={props.style}
      onOpenChange={handleOpenChange}
      trigger={props.trigger(handleContextMenu)}
    >
      {props.children(controller)}
    </ContextMenu>
  );
}

function ShellNodeList(props: {
  items: () => ShellMenuItem[];
  onInvoke: (item: ShellMenuItem) => void;
  onLoadSubmenu?: (item: ShellMenuItem) => void;
  getSubmenuState?: (key: string) => ShellSubmenuState | undefined;
  context?: () => ShellMenuContextKind;
  pinnable?: boolean;
}) {
  return (
    <Each
      of={props.items()}
      key={(it, idx) => (it.separator ? `sep-${idx}` : it.key || `id-${it.id}-${idx}`)}
    >
      {(item) => (
        <If
          when={!item().separator}
          else={<MenuSeparator />}
        >
          <If
            when={props.pinnable && Boolean(item().key)}
            else={
              <ShellSingleNode
                item={item}
                onInvoke={props.onInvoke}
                onLoadSubmenu={props.onLoadSubmenu}
                getSubmenuState={props.getSubmenuState}
              />
            }
          >
            <MenuPinnableRow
              pinned={isShellVerbPinned(item().key)}
              label={item().label}
              onTogglePin={() =>
                togglePinnedShellVerb(item().key, item().label, {
                  iconUri: item().iconUri,
                  shortcut: item().shortcut,
                  hasSubmenu: Boolean(item().hasSubmenu || item().children.length > 0),
                  context: props.context?.(),
                })
              }
            >
              <ShellSingleNode
                item={item}
                onInvoke={props.onInvoke}
                onLoadSubmenu={props.onLoadSubmenu}
                getSubmenuState={props.getSubmenuState}
              />
            </MenuPinnableRow>
          </If>
        </If>
      )}
    </Each>
  );
}

function ShellSingleNode(props: {
  item: () => ShellMenuItem;
  onInvoke: (item: ShellMenuItem) => void;
  onLoadSubmenu?: (item: ShellMenuItem) => void;
  getSubmenuState?: (key: string) => ShellSubmenuState | undefined;
}) {
  const isSubmenu = () => props.item().children.length > 0 || Boolean(props.item().hasSubmenu);
  const lazySubmenuState = () => props.getSubmenuState?.(props.item().key);

  return (
    <If
      when={isSubmenu()}
      else={
        <MenuItem
          label={props.item().label}
          iconUri={props.item().iconUri ?? undefined}
          shortcut={props.item().shortcut ?? undefined}
          disabled={!props.item().enabled}
          onSelect={() => props.onInvoke(props.item())}
        />
      }
    >
      <MenuSub
        label={props.item().label}
        iconUri={props.item().iconUri ?? undefined}
        disabled={!props.item().enabled}
        onOpenChange={(open) => {
          if (open && props.item().source === "packaged" && props.item().children.length === 0) {
            props.onLoadSubmenu?.(props.item());
          }
        }}
      >
        <If
          when={props.item().children.length > 0}
          else={
            <If
              when={lazySubmenuState() && !lazySubmenuState()!.loading}
              else={<MenuItem label={t("common.loading")} disabled />}
            >
              <If
                when={(lazySubmenuState()?.items.length ?? 0) > 0}
                else={<MenuItem label={t("shellMenu.noExtensions")} disabled />}
              >
                <ShellNodeList
                  items={() => lazySubmenuState()?.items ?? []}
                  onInvoke={props.onInvoke}
                  onLoadSubmenu={props.onLoadSubmenu}
                  getSubmenuState={props.getSubmenuState}
                />
              </If>
            </If>
          }
        >
          <ShellNodeList
            items={() => props.item().children}
            onInvoke={props.onInvoke}
            onLoadSubmenu={props.onLoadSubmenu}
            getSubmenuState={props.getSubmenuState}
          />
        </If>
      </MenuSub>
    </If>
  );
}

function normalizeClientSeparators(items: ShellMenuItem[]): ShellMenuItem[] {
  const cleaned: ShellMenuItem[] = [];
  for (const item of items) {
    if (item.separator) {
      if (cleaned.length === 0 || cleaned[cleaned.length - 1].separator) {
        continue;
      }
      cleaned.push(item);
    } else {
      cleaned.push(item);
    }
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].separator) {
    cleaned.pop();
  }
  return cleaned;
}

/**
 * Promotes user-pinned shell items AND Windows 11 modern packaged `IExplorerCommand`
 * extensions (TortoiseGit, Open with Code, Open with Zed, Open in Terminal, etc.)
 * directly onto the primary context menu, matching Windows 11 File Explorer.
 */
export function PinnedShellMenuItems(props: { shell: ShellMenuController }) {
  const pinnedMatches = (): ShellMenuItem[] => {
    const pinned = pinnedShellVerbs();
    if (pinned.length === 0) return [];
    const ctx = props.shell.context();
    const byKey = new Map<string, ShellMenuItem>();
    for (const it of props.shell.packagedItems()) {
      if (!it.separator && it.key) {
        byKey.set(it.key, it);
      }
    }
    for (const it of props.shell.classicItems()) {
      if (!it.separator && it.key && !byKey.has(it.key)) {
        byKey.set(it.key, it);
      }
    }
    const pkgLoading = props.shell.packagedLoading();
    const classicLoading = props.shell.classicLoading();
    const out: ShellMenuItem[] = [];
    for (const p of pinned) {
      const live = byKey.get(p.key);
      const isPkg = p.key.startsWith("pkg:");
      if (live) {
        out.push(live);
      } else if ((isPkg ? pkgLoading : classicLoading) && !(p.absentContexts?.includes(ctx))) {
        out.push({
          key: p.key,
          id: 0,
          label: p.label,
          shortcut: p.shortcut ?? null,
          verb: "",
          iconUri: p.iconUri ?? null,
          enabled: true,
          separator: false,
          source: isPkg ? "packaged" : "classic",
          hasSubmenu: Boolean(p.hasSubmenu),
          children:
            !isPkg && p.hasSubmenu
              ? [
                  {
                    key: `${p.key}:__loading__`,
                    id: 0,
                    label: t("common.loading"),
                    shortcut: null,
                    verb: "",
                    iconUri: null,
                    enabled: false,
                    separator: false,
                    source: "classic",
                    children: [],
                  },
                ]
              : [],
        });
      }
    }
    return out;
  };

  const packagedMatches = (): ShellMenuItem[] => {
    const liveItems = props.shell.packagedItems();
    if (liveItems.length === 0) return [];
    const pinnedKeys = new Set(pinnedShellVerbs().map((p) => p.key));
    return liveItems.filter(
      (it) => !it.separator && it.source === "packaged" && !pinnedKeys.has(it.key),
    );
  };

  const hasAny = () => pinnedMatches().length > 0 || packagedMatches().length > 0;

  return (
    <If when={hasAny()}>
      <If when={pinnedMatches().length > 0}>
        <ShellNodeList
          items={pinnedMatches}
          onInvoke={props.shell.invoke}
          onLoadSubmenu={props.shell.loadPackagedSubmenu}
          getSubmenuState={props.shell.getPackagedSubmenuState}
          context={props.shell.context}
          pinnable
        />
      </If>
      <If when={packagedMatches().length > 0}>
        <ShellNodeList
          items={packagedMatches}
          onInvoke={props.shell.invoke}
          onLoadSubmenu={props.shell.loadPackagedSubmenu}
          getSubmenuState={props.shell.getPackagedSubmenuState}
          context={props.shell.context}
        />
      </If>
      <MenuSeparator />
    </If>
  );
}

/** Async `More options ▸` submenu showing classic Windows Shell extensions (and native fallback). */
export function MoreOptionsSubmenu(props: { shell: ShellMenuController }) {
  const classicItems = (): ShellMenuItem[] => {
    const packagedLabels = new Set(
      props.shell
        .packagedItems()
        .filter((it) => !it.separator && Boolean(it.label))
        .map((it) => it.label.toLowerCase()),
    );
    return normalizeClientSeparators(
      props.shell
        .classicItems()
        .filter(
          (it) =>
            it.separator ||
            (it.source !== "packaged" && !packagedLabels.has(it.label.toLowerCase())),
        ),
    );
  };

  return (
    <MenuSub
      label={t("shellMenu.moreOptions")}
      icon="more-horizontal"
      clickOnly
      onHoverTrigger={props.shell.ensureClassicLoaded}
      onOpenChange={(open) => {
        if (open) props.shell.ensureClassicLoaded();
      }}
    >
      <If
        when={!props.shell.classicLoading() || classicItems().length > 0}
        else={<MenuItem label={t("shellMenu.loadingExtensions")} disabled />}
      >
        <If
          when={classicItems().length > 0}
          else={
            <MenuItem
              label={
                props.shell.classicError()
                  ? t("shellMenu.loadError")
                  : t("shellMenu.noExtensions")
              }
              disabled
            />
          }
        >
          <ShellNodeList
            items={classicItems}
            onInvoke={props.shell.invoke}
            context={props.shell.context}
            pinnable
          />
        </If>
      </If>
      <MenuSeparator />
      <MenuItem
        label={t("shellMenu.showNativeMenu")}
        icon="external-link"
        shortcut="Shift+Right-Click"
        onSelect={props.shell.showNative}
      />
    </MenuSub>
  );
}
