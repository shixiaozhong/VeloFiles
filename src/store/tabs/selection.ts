import { batch, computed } from "nsh";
import type { FileEntry } from "explorer-fs";
import { normalizePathKey, pathsEqual, type PaneId, type PaneState } from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createPaneListings } from "./listing";

export function createSelection(
  stateStore: ReturnType<typeof createTabState>,
  listingStore: ReturnType<typeof createPaneListings>,
) {
  const {
    _tabs,
    _selectionScrollSeq,
    _keyboardZone,
    activeTab,
    activePane,
    paneState,
    selectedPaths,
    updateActiveTab,
    updatePane,
  } = stateStore;
  const { paneVisibleEntries, visibleEntries } = listingStore;

  const selectedEntries = computed<FileEntry[]>(() => {
    const paths = selectedPaths();
    if (paths.length === 0) return [];
    const set = new Set(paths.map((p) => normalizePathKey(p)));
    return visibleEntries().filter((e) => set.has(normalizePathKey(e.path)));
  });

  const primarySelectedEntry = computed<FileEntry | null>(() => {
    const sel = selectedEntries();
    if (sel.length === 0) return null;
    const focus = paneState(activePane()).selectionFocus;
    if (focus) {
      const focused = sel.find((e) => pathsEqual(e.path, focus));
      if (focused) return focused;
    }
    return sel[0];
  });

  function selectOnly(path: string, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => ({
        ...tab,
        activePane: tab.dualPane ? pane : "left",
        [pane]: {
          ...tab[pane],
          selectedPaths: [path],
          selectionAnchor: path,
          selectionFocus: path,
        },
      }));
    });
  }

  function setSelection(
    paths: readonly string[],
    targetPane?: PaneId,
    options?: { anchor?: string | null; focus?: string | null },
  ) {
    const pane = targetPane ?? activePane();
    const nextPaths: string[] = [];
    const seen = new Set<string>();
    for (const p of paths) {
      if (!seen.has(p)) {
        seen.add(p);
        nextPaths.push(p);
      }
    }
    const nextAnchor = options?.anchor !== undefined ? options.anchor : (nextPaths[0] ?? null);
    const nextFocus =
      options?.focus !== undefined ? options.focus : (nextPaths[nextPaths.length - 1] ?? null);

    const curTab = activeTab();
    const curPane = curTab[pane];
    const targetActivePane: PaneId = curTab.dualPane ? pane : "left";
    const samePaths =
      curPane.selectedPaths.length === nextPaths.length &&
      curPane.selectedPaths.every((item, idx) => item === nextPaths[idx]);

    if (
      samePaths &&
      curPane.selectionAnchor === nextAnchor &&
      curPane.selectionFocus === nextFocus &&
      curTab.activePane === targetActivePane &&
      _keyboardZone() === "files"
    ) {
      return;
    }

    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => ({
        ...tab,
        activePane: tab.dualPane ? pane : "left",
        [pane]: {
          ...tab[pane],
          selectedPaths: nextPaths,
          selectionAnchor: nextAnchor,
          selectionFocus: nextFocus,
        },
      }));
    });
  }

  function toggleSelect(path: string, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => {
        const p = tab[pane];
        const exists = p.selectedPaths.includes(path);
        const nextPaths = exists
          ? p.selectedPaths.filter((item) => item !== path)
          : [...p.selectedPaths, path];
        const nextFocus = exists ? (nextPaths[nextPaths.length - 1] ?? null) : path;
        return {
          ...tab,
          activePane: tab.dualPane ? pane : "left",
          [pane]: {
            ...p,
            selectedPaths: nextPaths,
            selectionAnchor: exists
              ? p.selectionAnchor === path
                ? nextFocus
                : p.selectionAnchor
              : path,
            selectionFocus: nextFocus,
          },
        };
      });
    });
  }

  function selectRange(targetPath: string, targetPane?: PaneId, additive = false) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    const p = paneState(pane);
    const targetIdx = list.findIndex((e) => e.path === targetPath);
    if (targetIdx === -1) {
      selectOnly(targetPath, pane);
      return;
    }

    const anchorPath = p.selectionAnchor ?? p.selectedPaths[0] ?? null;
    const anchorIdx = anchorPath ? list.findIndex((e) => e.path === anchorPath) : -1;
    if (anchorIdx === -1) {
      selectOnly(targetPath, pane);
      return;
    }

    const lo = Math.min(anchorIdx, targetIdx);
    const hi = Math.max(anchorIdx, targetIdx);
    const rangePaths = list.slice(lo, hi + 1).map((e) => e.path);

    let nextPaths = rangePaths;
    if (additive && p.selectedPaths.length > 0) {
      const merged = new Set(p.selectedPaths);
      for (const item of rangePaths) merged.add(item);
      nextPaths = Array.from(merged);
    }

    batch(() => {
      _keyboardZone.set("files");
      updateActiveTab((tab) => ({
        ...tab,
        activePane: tab.dualPane ? pane : "left",
        [pane]: {
          ...tab[pane],
          selectedPaths: nextPaths,
          selectionAnchor: anchorPath,
          selectionFocus: targetPath,
        },
      }));
    });
  }

  function moveSelection(delta: number, extend = false, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    if (list.length === 0) return;

    const p = paneState(pane);
    const focusPath = p.selectionFocus ?? p.selectedPaths[p.selectedPaths.length - 1] ?? null;
    const curIdx = focusPath ? list.findIndex((e) => e.path === focusPath) : -1;

    let nextIdx: number;
    if (curIdx === -1) {
      nextIdx = delta >= 0 ? 0 : list.length - 1;
    } else {
      nextIdx = Math.max(0, Math.min(list.length - 1, curIdx + delta));
    }

    const target = list[nextIdx];
    if (!target) return;

    batch(() => {
      if (extend) selectRange(target.path, pane, false);
      else selectOnly(target.path, pane);
      _selectionScrollSeq.update((n) => n + 1);
    });
  }

  function selectEdge(edge: "first" | "last", extend = false, targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    const list = paneVisibleEntries(pane);
    if (list.length === 0) return;
    const target = edge === "first" ? list[0] : list[list.length - 1];
    batch(() => {
      if (extend) selectRange(target.path, pane, false);
      else selectOnly(target.path, pane);
      _selectionScrollSeq.update((n) => n + 1);
    });
  }

  function removePathsFromSelection(paths: string[]) {
    const moved = new Set(paths.map((path) => path.toLowerCase()));
    const retained = (path: string) => !moved.has(path.toLowerCase());
    function prune(pane: PaneState): PaneState {
      const selectedPaths = pane.selectedPaths.filter(retained);
      if (selectedPaths.length === pane.selectedPaths.length) return pane;
      const fallback = selectedPaths[0] ?? null;
      return {
        ...pane,
        selectedPaths,
        selectionFocus:
          pane.selectionFocus && retained(pane.selectionFocus) ? pane.selectionFocus : fallback,
        selectionAnchor:
          pane.selectionAnchor && retained(pane.selectionAnchor) ? pane.selectionAnchor : fallback,
      };
    }
    _tabs.update((list) =>
      list.map((tab) => {
        const left = prune(tab.left);
        const right = prune(tab.right);
        return left === tab.left && right === tab.right ? tab : { ...tab, left, right };
      }),
    );
  }

  function clearSelection(targetPane?: PaneId) {
    const pane = targetPane ?? activePane();
    updatePane(pane, (p) =>
      p.selectedPaths.length === 0 && !p.selectionAnchor && !p.selectionFocus
        ? p
        : { ...p, selectedPaths: [], selectionAnchor: null, selectionFocus: null },
    );
  }

  function selectAll() {
    const pane = activePane();
    const all = paneVisibleEntries(pane).map((e) => e.path);
    updatePane(pane, (p) => ({
      ...p,
      selectedPaths: all,
      selectionAnchor: all[0] ?? null,
      selectionFocus: all[all.length - 1] ?? null,
    }));
  }

  return {
    selectedEntries,
    primarySelectedEntry,
    selectOnly,
    setSelection,
    toggleSelect,
    selectRange,
    moveSelection,
    selectEdge,
    removePathsFromSelection,
    clearSelection,
    selectAll,
  };
}
