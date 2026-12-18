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
  children: ShellMenuItem[];
}

export interface ShellMenuTarget {
  paths: string[];
  background: boolean;
  context: ShellMenuContextKind;
}

export interface ShellMenuController {
  loading: () => boolean;
  items: () => ShellMenuItem[];
  error: () => string | null;
  context: () => ShellMenuContextKind;
  ensureLoaded: () => void;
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
// avoids allocating 4 signals per virtualized file row during rapid scrolling.
const activeShellMenuHostId = signal<number>(0);
const sharedShellLoading = signal(true);
const sharedShellItems = signal<ShellMenuItem[]>([]);
const sharedShellError = signal<string | null>(null);

/**
 * ContextMenu host that adds:
 * 1. Instant 0ms NSH menu opening with async background `OsShell.queryShellMenu` population.
 * 2. Automatic `Shift + Right-Click` interception to launch the native Windows classic menu.
 * 3. Safe COM session lifecycle cleanup when the menu closes or unmounts.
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

  let sessionId = 0;
  let querySeq = 0;
  let queryStarted = false;
  let suppressUntil = 0;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingInvokeKey: string | null = null;
  let activeContext: ShellMenuContextKind = "file";

  const cancelPendingRelease = () => {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
  };

  const cancelPrewarm = () => {
    if (prewarmTimer !== null) {
      clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
  };

  const releaseNow = () => {
    cancelPendingRelease();
    cancelPrewarm();
    if (sessionId > 0) {
      const sid = sessionId;
      sessionId = 0;
      OsShell.releaseShellMenu(sid);
    }
  };

  const scheduleRelease = () => {
    cancelPendingRelease();
    cancelPrewarm();
    if (sessionId <= 0) return;
    const sid = sessionId;
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (sessionId === sid) {
        sessionId = 0;
        OsShell.releaseShellMenu(sid);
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

  const startQuery = () => {
    cancelPrewarm();
    if (queryStarted) return;
    queryStarted = true;
    const target = props.getTarget();
    if (!target || target.paths.length === 0) {
      if (isOpen()) {
        batch(() => {
          sharedShellLoading.set(false);
          sharedShellItems.set([]);
          sharedShellError.set(null);
        });
      }
      return;
    }
    activeContext = target.context;
    releaseNow();
    const seq = ++querySeq;
    if (isOpen()) {
      batch(() => {
        sharedShellLoading.set(true);
        sharedShellError.set(null);
        sharedShellItems.set([]);
      });
    }

    void OsShell.queryShellMenu(target.paths, target.background, false)
      .then((res) => {
        const parsed = parseShellItems(res.itemsJson);
        // If user clicked a Frame-0 optimistic pinned item before query finished, invoke it right away!
        if (pendingInvokeKey !== null) {
          const wantedKey = pendingInvokeKey;
          pendingInvokeKey = null;
          const hit = parsed.find((it) => !it.separator && it.key === wantedKey && it.id > 0);
          if (hit && res.sessionId > 0) {
            runInvoke(res.sessionId, hit.id);
            return;
          }
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        if (seq !== querySeq || !isOpen()) {
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        sessionId = res.sessionId;
        batch(() => {
          sharedShellItems.set(parsed);
          sharedShellLoading.set(false);
        });
        syncPinnedShellVerbMetadata(
          parsed
            .filter((it) => !it.separator && Boolean(it.key))
            .map((it) => ({
              key: it.key,
              label: it.label,
              iconUri: it.iconUri,
              shortcut: it.shortcut,
              hasSubmenu: it.children.length > 0,
            })),
          target.context,
        );
      })
      .catch((err) => {
        pendingInvokeKey = null;
        if (seq !== querySeq || !isOpen()) return;
        batch(() => {
          sharedShellLoading.set(false);
          sharedShellError.set(err instanceof Error ? err.message : String(err));
        });
      });
  };

  const invokeItem = (item: ShellMenuItem) => {
    // Frame-0 optimistic pinned item clicked before query resolved: queue invoke on completion!
    if (item.id <= 0 && item.key && sharedShellLoading()) {
      pendingInvokeKey = item.key;
      startQuery();
      return;
    }
    if (item.id <= 0 || sessionId <= 0) return;
    cancelPendingRelease();
    const sid = sessionId;
    sessionId = 0;
    runInvoke(sid, item.id);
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
      cancelPrewarm();
      cancelPendingRelease();
      if (Date.now() < suppressUntil) {
        if (isOpen()) activeShellMenuHostId.set(0);
        return;
      }
      const target = props.getTarget();
      if (target) activeContext = target.context;
      pendingInvokeKey = null;
      queryStarted = false;
      // Set loading=true BEFORE/WITH opening in one atomic batch so Frame 0 immediately
      // includes optimistic pinned items at their final height with zero layout jump.
      batch(() => {
        sharedShellLoading.set(true);
        sharedShellError.set(null);
        sharedShellItems.set([]);
        activeShellMenuHostId.set(hostId);
      });
      // Let Frame 0 paint the popup immediately before updating selection or starting COM query.
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null;
        if (!isOpen()) return;
        props.onBeforeOpen?.();
        startQuery();
      }, 0);
    } else {
      if (isOpen()) activeShellMenuHostId.set(0);
      queryStarted = false;
      if (pendingInvokeKey === null) {
        querySeq++;
      }
      scheduleRelease();
    }
  };

  cleanup(() => {
    if (sessionId > 0 || prewarmTimer !== null || releaseTimer !== null || isOpen()) {
      pendingInvokeKey = null;
      querySeq++;
      if (isOpen()) {
        queueMicrotask(() => {
          if (activeShellMenuHostId() === hostId) activeShellMenuHostId.set(0);
        });
      }
      releaseNow();
    }
  });

  const controller: ShellMenuController = {
    loading: () => (isOpen() ? sharedShellLoading() : true),
    items: () => (isOpen() ? sharedShellItems() : []),
    error: () => (isOpen() ? sharedShellError() : null),
    context: () => props.getTarget()?.context ?? activeContext,
    ensureLoaded: startQuery,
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
            else={<ShellSingleNode item={item} onInvoke={props.onInvoke} />}
          >
            <MenuPinnableRow
              pinned={isShellVerbPinned(item().key)}
              label={item().label}
              onTogglePin={() =>
                togglePinnedShellVerb(item().key, item().label, {
                  iconUri: item().iconUri,
                  shortcut: item().shortcut,
                  hasSubmenu: item().children.length > 0,
                  context: props.context?.(),
                })
              }
            >
              <ShellSingleNode item={item} onInvoke={props.onInvoke} />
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
}) {
  return (
    <If
      when={props.item().children.length > 0}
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
      >
        <ShellNodeList items={() => props.item().children} onInvoke={props.onInvoke} />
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
    const liveItems = props.shell.items();
    const byKey = new Map<string, ShellMenuItem>();
    for (const it of liveItems) {
      if (!it.separator && it.key) {
        byKey.set(it.key, it);
      }
    }
    const stillLoading = props.shell.loading();
    const out: ShellMenuItem[] = [];
    for (const p of pinned) {
      const live = byKey.get(p.key);
      if (live) {
        out.push(live);
      } else if (stillLoading && !(p.absentContexts?.includes(ctx))) {
        out.push({
          key: p.key,
          id: 0,
          label: p.label,
          shortcut: p.shortcut ?? null,
          verb: "",
          iconUri: p.iconUri ?? null,
          enabled: true,
          separator: false,
          source: "classic",
          children: p.hasSubmenu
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
    const liveItems = props.shell.items();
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
          context={props.shell.context}
          pinnable
        />
      </If>
      <If when={packagedMatches().length > 0}>
        <ShellNodeList
          items={packagedMatches}
          onInvoke={props.shell.invoke}
          context={props.shell.context}
        />
      </If>
      <MenuSeparator />
    </If>
  );
}

/** Async `More options ▸` submenu showing classic Windows Shell extensions (and native fallback). */
export function MoreOptionsSubmenu(props: { shell: ShellMenuController }) {
  const classicItems = (): ShellMenuItem[] =>
    normalizeClientSeparators(
      props.shell.items().filter((it) => it.separator || it.source !== "packaged"),
    );

  return (
    <MenuSub
      label={t("shellMenu.moreOptions")}
      icon="more-horizontal"
      clickOnly
      onOpenChange={(open) => {
        if (open) props.shell.ensureLoaded();
      }}
    >
      <If
        when={!props.shell.loading()}
        else={<MenuItem label={t("shellMenu.loadingExtensions")} disabled />}
      >
        <If
          when={classicItems().length > 0}
          else={
            <MenuItem
              label={
                props.shell.error()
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
