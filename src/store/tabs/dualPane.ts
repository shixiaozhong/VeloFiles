import { batch, LayoutAnimation, reduceMotion } from "nsh";
import { FileSystem } from "explorer-fs";
import {
  canTabAcceptSplit,
  canTabMergeIntoDualPane,
  makePane,
  nextTabId,
  type ExplorerTab,
  type PaneId,
  type PaneState,
} from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createTabSession } from "./session";
import type { createNavigation } from "./navigation";

export function createDualPaneActions(
  stateStore: ReturnType<typeof createTabState>,
  sessionStore: ReturnType<typeof createTabSession>,
  navigationStore: ReturnType<typeof createNavigation>,
) {
  const {
    _tabs,
    _activeTabId,
    _focusPaneSeq,
    _keyboardZone,
    _editingPath,
    activeTab,
    paneState,
    updateActiveTab,
    pruneDiskTreeSessions,
  } = stateStore;
  const { schedulePersistTabSession } = sessionStore;
  const { navigate } = navigationStore;

  function setActivePane(pane: PaneId) {
    _keyboardZone.set("files");
    if (!activeTab().dualPane || activeTab().activePane === pane) return;
    batch(() => {
      _editingPath.set(false);
      updateActiveTab((tab) => ({ ...tab, activePane: pane }));
    });
    schedulePersistTabSession();
  }

  function switchActivePane() {
    if (!activeTab().dualPane) return;
    const next: PaneId = activeTab().activePane === "left" ? "right" : "left";
    batch(() => {
      setActivePane(next);
      _focusPaneSeq.update((n) => n + 1);
    });
  }

  function swapDualPanes() {
    if (!activeTab().dualPane) return;
    batch(() => {
      _editingPath.set(false);
      updateActiveTab((tab) => ({
        ...tab,
        left: tab.right,
        right: tab.left,
      }));
    });
    schedulePersistTabSession();
  }

  function syncPaneToOther(sourcePane: PaneId) {
    if (!activeTab().dualPane) return;
    const targetPane: PaneId = sourcePane === "left" ? "right" : "left";
    const srcPath = paneState(sourcePane).path;
    if (!srcPath) return;
    navigate(srcPath, targetPane);
  }

  function mergeTabIntoDualPane(
    sourceTabId: string,
    targetTabId: string,
    side: PaneId = "right",
  ): boolean {
    if (sourceTabId === targetTabId) return false;
    const list = _tabs();
    const sourceTab = list.find((t) => t.id === sourceTabId);
    const targetTab = list.find((t) => t.id === targetTabId);
    if (!sourceTab || !targetTab) return false;
    if (!canTabMergeIntoDualPane(sourceTab) || !canTabAcceptSplit(targetTab)) return false;

    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }

    const incomingPane: PaneState = {
      ...sourceTab.left,
      history: [...sourceTab.left.history],
      selectedPaths: [],
      selectionAnchor: null,
      selectionFocus: null,
    };

    batch(() => {
      _editingPath.set(false);
      _tabs.update((curList) =>
        curList
          .filter((t) => t.id !== sourceTabId)
          .map((t) => {
            if (t.id !== targetTabId) return t;
            if (t.dualPane) {
              return { ...t, activePane: side, [side]: incomingPane };
            }
            return side === "left"
              ? { ...t, dualPane: true, activePane: "left", left: incomingPane, right: t.left }
              : { ...t, dualPane: true, activePane: "right", left: t.left, right: incomingPane };
          }),
      );
      _activeTabId.set(targetTabId);
      pruneDiskTreeSessions(_tabs());
      _keyboardZone.set("files");
      _focusPaneSeq.update((n) => n + 1);
    });
    schedulePersistTabSession();
    return true;
  }

  function splitPaneToNewTab(pane: PaneId = "right", targetTabId?: string): boolean {
    const id = targetTabId ?? activeTab().id;
    const list = _tabs();
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    const tab = list[idx];
    if (!tab.dualPane) return false;

    const detachedPane: PaneState = {
      ...tab[pane],
      history: [...tab[pane].history],
      selectedPaths: [],
      selectionAnchor: null,
      selectionFocus: null,
    };
    const remainingPane: PaneState = tab[pane === "right" ? "left" : "right"];
    const newTab: ExplorerTab = {
      id: nextTabId(),
      pinned: false,
      dualPane: false,
      activePane: "left",
      left: detachedPane,
      right: makePane(FileSystem.homeDir()),
    };

    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }

    batch(() => {
      _editingPath.set(false);
      _tabs.update((curList) => {
        const nextList: ExplorerTab[] = [];
        for (const t of curList) {
          if (t.id === id) {
            nextList.push({ ...t, dualPane: false, activePane: "left", left: remainingPane });
            nextList.push(newTab);
          } else {
            nextList.push(t);
          }
        }
        return nextList;
      });
      _activeTabId.set(newTab.id);
      pruneDiskTreeSessions(_tabs());
      _keyboardZone.set("files");
      _focusPaneSeq.update((n) => n + 1);
    });
    schedulePersistTabSession();
    return true;
  }

  function toggleDualPane() {
    if (!reduceMotion()) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    updateActiveTab((tab) => {
      const nextDual = !tab.dualPane;
      return {
        ...tab,
        dualPane: nextDual,
        activePane: nextDual ? tab.activePane : "left",
        right: nextDual ? makePane(tab.left.path) : tab.right,
      };
    });
    schedulePersistTabSession();
  }

  return {
    setActivePane,
    switchActivePane,
    swapDualPanes,
    syncPaneToOther,
    mergeTabIntoDualPane,
    splitPaneToNewTab,
    toggleDualPane,
  };
}
