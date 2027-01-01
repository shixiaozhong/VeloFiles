import { effect, platform, signal } from "nsh";
import { FileSystem } from "explorer-fs";
import { OsShell } from "os-shell";
import { logWarn } from "../logger";
import { externalNavigationEnabled } from "./prefs";
import { getTabsStore, isNonDirectoryPath, type ExplorerTab } from "./tabs";
import { focusExplorerWindow, focusedWindowId, openExplorerWindow, openWindows } from "./windows";

export const externalNavigationUnavailable = signal(false);

// NSH's WindowRef has no native handle. Give secondary Explorer windows a
// distinct caption while listening, and match only process-owned root HWNDs.
export function explorerWindowTitle(id: string) {
  if (id === "main" || !externalNavigationEnabled()) return "VeloFiles";
  return "VeloFiles (" + id.slice("win-".length) + ")";
}

function tabFolder(tab: ExplorerTab) {
  const pane = tab[tab.dualPane ? tab.activePane : "left"];
  if (isNonDirectoryPath(pane.path) || (pane.searchScope === "global" && pane.searchQuery.trim())) {
    return null;
  }
  return pane.path || null;
}

function failure(error: string) {
  return JSON.stringify({ ok: false, error });
}

// Only the native listener calls this with validated absolute paths. Never
// forward external input to the shell, the address parser or a plugin.
export function routeExternalNavigation(method: string, hwnd: string, path: string) {
  const windows = openWindows();
  const select = method === "openFolderAndSelectFile";
  const folder = select ? FileSystem.parentDir(path) : path;
  if (folder === null) return failure("invalidPath");
  const needsWindow =
    !hwnd && !windows.length && (select || method === "openFolder" || method === "openNewTab");
  if (method === "openNewWindow" || needsWindow) {
    openExplorerWindow({ initialPath: folder, selectPath: select ? path : undefined });
    return JSON.stringify({ ok: true });
  }

  const title = hwnd ? OsShell.navigationWindowTitle(hwnd) : null;
  const id = hwnd
    ? windows.find((w) => explorerWindowTitle(w.id) === title)?.id
    : focusedWindowId();
  if (!id || !windows.some((w) => w.id === id)) return failure("invalidWindow");
  const store = getTabsStore(id);
  if (!store) return failure("notReady");

  switch (method) {
    case "getCurrentFolder":
      return JSON.stringify({ ok: true, path: tabFolder(store.activeTab()) });
    case "getTabs":
      return JSON.stringify({
        ok: true,
        tabs: store.tabs().map((tab) => ({
          id: tab.id,
          active: tab.id === store.activeTabId(),
          path: tabFolder(tab),
        })),
      });
    case "openFolder":
      store.navigate(path);
      break;
    case "openNewTab":
      store.openNewTab(path);
      break;
    case "openFolderAndSelectFile":
      store.navigateAndSelect(folder, path);
      break;
    default:
      return failure("invalidRequest");
  }
  focusExplorerWindow(id);
  return JSON.stringify({ ok: true });
}

export function bindExternalNavigation() {
  if (platform.os !== "windows") return () => {};
  let stop: (() => void) | undefined;
  const release = () => {
    stop?.();
    stop = undefined;
  };
  effect(() => {
    queueMicrotask(() => externalNavigationUnavailable.set(false));
    if (!externalNavigationEnabled()) return;
    try {
      let active = true;
      const unsubscribe = OsShell.onExternalNavigation((method, hwnd, path, deadline) => {
        if (!active || !externalNavigationEnabled()) return failure("unavailable");
        if (Date.now() >= deadline) return failure("timeout");
        return routeExternalNavigation(method, hwnd, path);
      });
      stop = () => {
        active = false;
        unsubscribe();
      };
      return release;
    } catch (err) {
      logWarn("app", "Could not start external navigation", err);
      queueMicrotask(() => {
        if (externalNavigationEnabled()) externalNavigationUnavailable.set(true);
      });
    }
  });
  return release;
}
