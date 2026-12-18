import { signal } from "nsh";
import { compactView, type GridIconSize } from "../prefs";
import type { PaneId } from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createPaneSorting } from "./sorting";

const GRID_CELL_WIDTH_BY_SIZE: Record<GridIconSize, number> = {
  xl: 192,
  lg: 152,
  md: 120,
  sm: 92,
};
const COMPACT_LIST_COL_STEP = 224 + 8;

export function createPaneViewport(
  stateStore: ReturnType<typeof createTabState>,
  sortingStore: ReturnType<typeof createPaneSorting>,
) {
  const { activePane } = stateStore;
  const { paneViewMode, paneGridSize } = sortingStore;

  const _leftGridColumnOverride = signal<number | null>(null);
  const _rightGridColumnOverride = signal<number | null>(null);
  const _leftListRowOverride = signal<number | null>(null);
  const _rightListRowOverride = signal<number | null>(null);
  const _leftGridViewportW = signal(880);
  const _rightGridViewportW = signal(880);
  const _leftListViewport = signal({ w: 880, h: 520 });
  const _rightListViewport = signal({ w: 880, h: 520 });

  const paneGridColumnCount = (pane: PaneId) => {
    const override = pane === "left" ? _leftGridColumnOverride() : _rightGridColumnOverride();
    if (override !== null) return override;
    const mode = paneViewMode(pane);
    if (mode === "list") {
      const w = (pane === "left" ? _leftListViewport() : _rightListViewport()).w;
      return Math.max(2, Math.min(14, Math.floor((w - 24) / COMPACT_LIST_COL_STEP)));
    }
    const w = pane === "left" ? _leftGridViewportW() : _rightGridViewportW();
    const cellW = GRID_CELL_WIDTH_BY_SIZE[paneGridSize(pane)];
    return Math.max(2, Math.min(14, Math.floor((w - 24) / cellW)));
  };
  const gridColumnCount = () => paneGridColumnCount(activePane());
  function setPaneGridColumnCount(pane: PaneId, cols: number) {
    const clamped = Math.max(2, Math.min(14, Math.floor(cols)));
    if (pane === "left") _leftGridColumnOverride.set(clamped);
    else _rightGridColumnOverride.set(clamped);
  }
  function setGridColumnCount(cols: number) {
    setPaneGridColumnCount(activePane(), cols);
  }
  function setPaneGridViewportWidth(pane: PaneId, width: number) {
    if (width <= 0) return;
    if (pane === "left") {
      _leftGridColumnOverride.set(null);
      if (Math.abs(width - _leftGridViewportW()) >= 2) _leftGridViewportW.set(width);
    } else {
      _rightGridColumnOverride.set(null);
      if (Math.abs(width - _rightGridViewportW()) >= 2) _rightGridViewportW.set(width);
    }
  }
  function setPaneListViewportSize(pane: PaneId, width: number, height: number) {
    const sig = pane === "left" ? _leftListViewport : _rightListViewport;
    const prev = sig();
    const nextW = width > 0 && Math.abs(width - prev.w) >= 2 ? width : prev.w;
    const nextH = height > 0 && Math.abs(height - prev.h) >= 2 ? height : prev.h;
    if (pane === "left") {
      _leftGridColumnOverride.set(null);
      _leftListRowOverride.set(null);
    } else {
      _rightGridColumnOverride.set(null);
      _rightListRowOverride.set(null);
    }
    if (nextW !== prev.w || nextH !== prev.h) {
      sig.set({ w: nextW, h: nextH });
    }
  }

  const paneListRowCount = (pane: PaneId) => {
    const override = pane === "left" ? _leftListRowOverride() : _rightListRowOverride();
    if (override !== null) return override;
    const h = (pane === "left" ? _leftListViewport() : _rightListViewport()).h;
    const rowH = compactView() ? 24 : 28;
    // Reserve ~18px for vertical padding & horizontal scrollbar so the bottom item is never clipped.
    return Math.max(1, Math.min(200, Math.floor((h - 18) / rowH)));
  };
  const listRowCount = () => paneListRowCount(activePane());
  function setPaneListRowCount(pane: PaneId, rows: number) {
    const clamped = Math.max(1, Math.min(200, Math.floor(rows)));
    if (pane === "left") _leftListRowOverride.set(clamped);
    else _rightListRowOverride.set(clamped);
  }

  return {
    paneGridColumnCount,
    gridColumnCount,
    setPaneGridColumnCount,
    setGridColumnCount,
    setPaneGridViewportWidth,
    setPaneListViewportSize,
    paneListRowCount,
    listRowCount,
    setPaneListRowCount,
  };
}
