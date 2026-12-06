// Windows Shell context menu integration (`More options ▸`, Arke-style pinned verbs,
// and `Shift + Right-Click` native classic Win32 context menu fallback).
import type { ContextMenuEvent, JSX, StyleProp, ViewStyle } from "nsh";
import { cleanup, signal } from "nsh";
import type { FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import {
  isShellVerbPinned,
  openRenameDialog,
  pinnedShellVerbs,
  refresh,
  showNotice,
  togglePinnedShellVerb,
  type PaneId,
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
}

export interface ShellMenuController {
  loading: () => boolean;
  items: () => ShellMenuItem[];
  error: () => string | null;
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
  const menuOpen = signal(false);
  const loading = signal(false);
  const items = signal<ShellMenuItem[]>([]);
  const error = signal<string | null>(null);

  let sessionId = 0;
  let querySeq = 0;
  let queryStarted = false;
  let suppressUntil = 0;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let prewarmTimer: ReturnType<typeof setTimeout> | null = null;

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

  const startQuery = () => {
    cancelPrewarm();
    if (queryStarted) return;
    queryStarted = true;
    const target = props.getTarget();
    if (!target || target.paths.length === 0) {
      loading.set(false);
      items.set([]);
      error.set(null);
      return;
    }
    releaseNow();
    const seq = ++querySeq;
    loading.set(true);
    error.set(null);
    items.set([]);

    void OsShell.queryShellMenu(target.paths, target.background, false)
      .then((res) => {
        if (seq !== querySeq || !menuOpen()) {
          if (res.sessionId > 0) OsShell.releaseShellMenu(res.sessionId);
          return;
        }
        sessionId = res.sessionId;
        items.set(parseShellItems(res.itemsJson));
        loading.set(false);
      })
      .catch((err) => {
        if (seq !== querySeq) return;
        loading.set(false);
        error.set(err instanceof Error ? err.message : String(err));
      });
  };

  const invokeItem = (item: ShellMenuItem) => {
    if (item.id <= 0 || sessionId <= 0) return;
    cancelPendingRelease();
    const sid = sessionId;
    sessionId = 0;
    const rename = props.renameEntry?.() ?? null;
    void OsShell.invokeShellMenuItem(sid, item.id, 0, 0)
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

  const showNative = () => {
    const target = props.getTarget();
    if (!target || target.paths.length === 0) return;
    releaseNow();
    menuOpen.set(false);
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
        menuOpen.set(false);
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
      if (Date.now() < suppressUntil) {
        menuOpen.set(false);
        return;
      }
      menuOpen.set(true);
      queryStarted = false;
      loading.set(true);
      error.set(null);
      items.set([]);
      // Let Frame 0 paint the popup immediately before updating selection or starting COM pre-warm.
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null;
        if (!menuOpen()) return;
        props.onBeforeOpen?.();
        startQuery();
      }, pinnedShellVerbs().length > 0 ? 16 : 60);
    } else {
      menuOpen.set(false);
      queryStarted = false;
      querySeq++;
      scheduleRelease();
    }
  };

  cleanup(() => {
    querySeq++;
    releaseNow();
  });

  const controller: ShellMenuController = {
    loading,
    items,
    error,
    ensureLoaded: startQuery,
    invoke: invokeItem,
    showNative,
  };

  return (
    <ContextMenu
      open={menuOpen()}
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
  pinnable?: boolean;
}) {
  return (
    <Each
      of={props.items()}
      key={(it, idx) => (it.separator ? `sep-${idx}` : `${it.key}-${it.id}-${idx}`)}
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
              onTogglePin={() => togglePinnedShellVerb(item().key, item().label)}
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

/** Promotes user-pinned third-party shell items directly onto the primary context menu. */
export function PinnedShellMenuItems(props: { shell: ShellMenuController }) {
  const pinnedMatches = () => {
    const pinnedKeys = new Set(pinnedShellVerbs().map((v) => v.key));
    if (pinnedKeys.size === 0) return [];
    return props.shell
      .items()
      .filter((it) => !it.separator && Boolean(it.key) && pinnedKeys.has(it.key));
  };

  return (
    <If when={pinnedMatches().length > 0}>
      <MenuSeparator />
      <ShellNodeList items={pinnedMatches} onInvoke={props.shell.invoke} pinnable />
    </If>
  );
}

/** Async `More options ▸` submenu showing all third-party Windows Shell & Win11 packaged extensions. */
export function MoreOptionsSubmenu(props: { shell: ShellMenuController }) {
  return (
    <MenuSub
      label="More options"
      icon="more-horizontal"
      onOpenChange={(open) => {
        if (open) props.shell.ensureLoaded();
      }}
    >
      <If
        when={!props.shell.loading()}
        else={<MenuItem label="Loading Windows extensions…" disabled />}
      >
        <If
          when={props.shell.items().length > 0}
          else={
            <MenuItem
              label={
                props.shell.error()
                  ? "Could not load shell extensions"
                  : "No additional shell extensions"
              }
              disabled
            />
          }
        >
          <ShellNodeList
            items={props.shell.items}
            onInvoke={props.shell.invoke}
            pinnable
          />
        </If>
      </If>
      <MenuSeparator />
      <MenuItem
        label="Show native Windows menu"
        icon="external-link"
        shortcut="Shift+Right-Click"
        onSelect={props.shell.showNative}
      />
    </MenuSub>
  );
}
