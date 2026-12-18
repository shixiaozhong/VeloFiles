import { batch, Storage } from "nsh";
import { restoreTabsOnStartup } from "../prefs";
import { TAB_SESSION_KEY } from "../tabsHelpers";
import { buildSavedSessionPayload, loadValidatedSavedTabs } from "../tabsSession";
import type { CreateTabsStoreOptions, createTabState } from "./state";

export function createTabSession(
  options: CreateTabsStoreOptions,
  stateStore: ReturnType<typeof createTabState>,
) {
  const { isPrimary, _tabs, _activeTabId, _editingPath } = stateStore;

  let userMutatedTabs = Boolean(
    options.initialPath || options.initialTab || options.skipSessionRestore,
  );
  let sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function writeTabSessionNow() {
    if (!isPrimary) return;
    if (!restoreTabsOnStartup()) {
      void Storage.removeItem(TAB_SESSION_KEY).catch(() => {});
      return;
    }
    const payload = buildSavedSessionPayload(_tabs(), _activeTabId());
    if (!payload) return;
    void Storage.setItem(TAB_SESSION_KEY, JSON.stringify(payload)).catch(() => {});
  }

  function schedulePersistTabSession() {
    userMutatedTabs = true;
    if (!isPrimary || disposed) return;
    if (sessionPersistTimer !== null) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = null;
    }
    if (!restoreTabsOnStartup()) {
      void Storage.removeItem(TAB_SESSION_KEY).catch(() => {});
      return;
    }
    sessionPersistTimer = setTimeout(() => {
      sessionPersistTimer = null;
      if (!disposed) writeTabSessionNow();
    }, 150);
  }

  function stopTabSessionTimer() {
    if (sessionPersistTimer !== null) {
      clearTimeout(sessionPersistTimer);
      sessionPersistTimer = null;
    }
  }

  function flushTabSession() {
    stopTabSessionTimer();
    if (!isPrimary) return;
    if (userMutatedTabs || !restoreTabsOnStartup()) {
      writeTabSessionNow();
    }
  }

  async function hydrateTabSession(): Promise<void> {
    if (!isPrimary || options.initialPath || options.initialTab || options.skipSessionRestore)
      return;
    const restored = await loadValidatedSavedTabs(() => !disposed && !userMutatedTabs);
    if (!restored) return;
    batch(() => {
      _tabs.set(restored.tabs);
      _activeTabId.set(restored.tabs[restored.activeIndex].id);
      _editingPath.set(false);
    });
  }

  void hydrateTabSession();

  function dispose() {
    disposed = true;
    stopTabSessionTimer();
  }

  return {
    stopTabSessionTimer,
    flushTabSession,
    schedulePersistTabSession,
    dispose,
  };
}
