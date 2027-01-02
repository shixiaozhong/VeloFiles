import { computed, resource, signal } from "nsh";
import { searchRevision } from "../searchRevision";
import { quickSearchEnabled } from "../prefs";
import type { GlobalSearchMeta, PaneId, PaneSearchScope } from "../tabsHelpers";
import { executeGlobalSearchQuery, type GlobalSearchResultPayload } from "./globalSearch";
import type { createTabState } from "./state";

export function createPaneSearch(stateStore: ReturnType<typeof createTabState>) {
  const {
    _leftRefreshTick,
    _rightRefreshTick,
    activeTab,
    activePane,
    paneState,
    paneSearchScope,
    updatePane,
  } = stateStore;

  const _leftGlobalSearchTick = signal(0);
  const _rightGlobalSearchTick = signal(0);
  function bumpGlobalSearchTick(pane: PaneId) {
    const tick = pane === "left" ? _leftGlobalSearchTick : _rightGlobalSearchTick;
    tick.update((n) => n + 1);
  }

  const searchLifetime = new AbortController();
  let leftGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let rightGlobalRetryTimer: ReturnType<typeof setTimeout> | null = null;

  async function runPaneGlobalSearch(
    pane: PaneId,
    rawQuery: string,
    dirHint: string,
    loadSignal: AbortSignal,
  ): Promise<GlobalSearchResultPayload> {
    const signal = AbortSignal.any([loadSignal, searchLifetime.signal]);
    return executeGlobalSearchQuery({
      rawQuery,
      dirHint,
      signal,
      onScheduleRetry: () => {
        if (pane === "left") {
          if (leftGlobalRetryTimer) clearTimeout(leftGlobalRetryTimer);
          leftGlobalRetryTimer = setTimeout(() => {
            leftGlobalRetryTimer = null;
            if (!signal.aborted) bumpGlobalSearchTick("left");
          }, 450);
        } else {
          if (rightGlobalRetryTimer) clearTimeout(rightGlobalRetryTimer);
          rightGlobalRetryTimer = setTimeout(() => {
            rightGlobalRetryTimer = null;
            if (!signal.aborted) bumpGlobalSearchTick("right");
          }, 450);
        }
      },
    });
  }

  const _leftGlobalSearchKey = computed<string | undefined>(() => {
    const left = activeTab().left;
    const q = left.searchQuery.trim();
    if (!quickSearchEnabled() || left.searchScope !== "global" || !q) return undefined;
    return `${q}\0${left.path}\0${_leftRefreshTick()}\0${_leftGlobalSearchTick()}\0${searchRevision()}`;
  });

  const _leftGlobalSearch = resource(
    () => _leftGlobalSearchKey(),
    async (key, { signal }) => {
      const [query, dir] = key.split("\0");
      return runPaneGlobalSearch("left", query, dir, signal);
    },
  );

  const _rightGlobalSearchKey = computed<string | undefined>(() => {
    const tab = activeTab();
    const right = tab.right;
    const q = right.searchQuery.trim();
    if (!tab.dualPane || !quickSearchEnabled() || right.searchScope !== "global" || !q) {
      return undefined;
    }
    return `${q}\0${right.path}\0${_rightRefreshTick()}\0${_rightGlobalSearchTick()}\0${searchRevision()}`;
  });

  const _rightGlobalSearch = resource(
    () => _rightGlobalSearchKey(),
    async (key, { signal }) => {
      const [query, dir] = key.split("\0");
      return runPaneGlobalSearch("right", query, dir, signal);
    },
  );

  function paneGlobalSearchMeta(pane: PaneId): GlobalSearchMeta {
    const res = pane === "left" ? _leftGlobalSearch : _rightGlobalSearch;
    const val = res();
    return {
      loading: res.state() === "pending",
      query: paneState(pane).searchQuery.trim(),
      elapsedMs: val?.elapsedMs ?? 0,
      totalIndexed: val?.totalIndexed ?? 0,
      hitCount: val?.entries.length ?? 0,
    };
  }

  function setSearchQuery(query: string) {
    updatePane(activePane(), (p) => ({ ...p, searchQuery: query }));
  }

  function setSearchScope(scope: PaneSearchScope, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const resolved: PaneSearchScope =
      scope === "global" && quickSearchEnabled() ? "global" : "folder";
    updatePane(pane, (p) => (p.searchScope === resolved ? p : { ...p, searchScope: resolved }));
  }

  function toggleSearchScope(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    setSearchScope(paneSearchScope(pane) === "global" ? "folder" : "global", pane);
  }

  function clearSearch(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    updatePane(pane, (p) => ({ ...p, searchQuery: "", searchScope: "folder" }));
  }

  function dispose() {
    searchLifetime.abort();

    if (leftGlobalRetryTimer !== null) {
      clearTimeout(leftGlobalRetryTimer);
      leftGlobalRetryTimer = null;
    }
    if (rightGlobalRetryTimer !== null) {
      clearTimeout(rightGlobalRetryTimer);
      rightGlobalRetryTimer = null;
    }
  }

  return {
    paneGlobalSearchMeta,
    bumpGlobalSearchTick,
    setSearchQuery,
    setSearchScope,
    toggleSearchScope,
    clearSearch,
    _leftGlobalSearch,
    _rightGlobalSearch,
    dispose,
  };
}
