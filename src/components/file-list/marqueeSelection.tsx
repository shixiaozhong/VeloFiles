import { selectionBoxStyle } from "../../ui/chrome";
// Shared drag selection, geometry hit tests and overlay for virtualized lists.
import type {
  GestureResponderEvent,
  ListRef,
  ReadonlyListSource,
  ResponderGestureState,
  ViewRef,
} from "nsh";
import { cleanup, signal, View } from "nsh";
import {
  currentWindowId,
  inlineRename,
  paneState,
  requestPaneFocus,
  setActivePane,
  setSelection,
  type PaneId,
} from "../../store";
import type { DetailsListRow, GridListRow } from "./FileListChrome";
import type { TrashItem } from "os-shell";
import type { CompactListColumn } from "./listSources";

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MarqueeVisualRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type MarqueeMode = "replace" | "toggle" | "add";

const DRAG_ACTIVATION_PX = 5;
const SCROLLBAR_GUARD_PX = 14;
const AUTO_SCROLL_EDGE_PX = 30;
const AUTO_SCROLL_INTERVAL_MS = 16;
const BLANK_PRESS_SUPPRESS_MS = 150;
const DEFAULT_GROUP_HEADER_HEIGHT = 36; // GroupSectionHeader h-9

const lastMarqueeEndByPane = new Map<string, number>();

function paneKey(pane: PaneId): string {
  return `${currentWindowId()}:${pane}`;
}

export function markMarqueeEnded(pane: PaneId) {
  lastMarqueeEndByPane.set(paneKey(pane), Date.now());
}

export function clearMarqueeEnded(pane: PaneId) {
  lastMarqueeEndByPane.delete(paneKey(pane));
}

export function wasMarqueeJustEnded(pane: PaneId): boolean {
  const ts = lastMarqueeEndByPane.get(paneKey(pane));
  if (ts === undefined) return false;
  return Date.now() - ts < BLANK_PRESS_SUPPRESS_MS;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function mergeMarqueeSelection(
  initial: readonly string[],
  hit: readonly string[],
  mode: MarqueeMode,
): string[] {
  if (mode === "replace") return [...hit];
  if (mode === "add") {
    if (initial.length === 0) return [...hit];
    const seen = new Set(initial);
    const out = [...initial];
    for (const p of hit) {
      if (!seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
    return out;
  }
  // "toggle" (Ctrl): symmetric difference against the pre-drag snapshot.
  const hitSet = new Set(hit);
  const initialSet = new Set(initial);
  const out: string[] = [];
  for (const p of initial) {
    if (!hitSet.has(p)) out.push(p);
  }
  for (const p of hit) {
    if (!initialSet.has(p)) out.push(p);
  }
  return out;
}

export function computeMarqueeRects(params: {
  anchorPageX: number;
  anchorPageY: number;
  currentPageX: number;
  currentPageY: number;
  originX: number;
  originY: number;
  viewportW: number;
  viewportH: number;
  startScrollTop: number;
  currentScrollTop: number;
  horizontal?: boolean;
}): { contentRect: Rect; visualRect: MarqueeVisualRect } {
  const {
    anchorPageX,
    anchorPageY,
    currentPageX,
    currentPageY,
    originX,
    originY,
    viewportW,
    viewportH,
    startScrollTop,
    currentScrollTop,
    horizontal,
  } = params;

  if (horizontal) {
    const anchorContentX = Math.max(0, anchorPageX - originX + startScrollTop);
    const anchorContentY = clamp(anchorPageY - originY, 0, viewportH);
    const curViewX = clamp(currentPageX - originX, 0, viewportW);
    const curViewY = clamp(currentPageY - originY, 0, viewportH);
    const curContentX = Math.max(0, curViewX + currentScrollTop);
    const curContentY = curViewY;

    const contentLeft = Math.min(anchorContentX, curContentX);
    const contentRight = Math.max(anchorContentX, curContentX);
    const contentTop = Math.min(anchorContentY, curContentY);
    const contentBottom = Math.max(anchorContentY, curContentY);

    const visLeft = clamp(contentLeft - currentScrollTop, 0, viewportW);
    const visRight = clamp(contentRight - currentScrollTop, 0, viewportW);
    const visTop = clamp(contentTop, 0, viewportH);
    const visBottom = clamp(contentBottom, 0, viewportH);

    return {
      contentRect: {
        left: contentLeft,
        top: contentTop,
        right: contentRight,
        bottom: contentBottom,
      },
      visualRect: {
        left: visLeft,
        top: visTop,
        width: Math.max(0, visRight - visLeft),
        height: Math.max(0, visBottom - visTop),
      },
    };
  }

  const anchorContentX = clamp(anchorPageX - originX, 0, viewportW);
  const anchorContentY = Math.max(0, anchorPageY - originY + startScrollTop);
  const curViewX = clamp(currentPageX - originX, 0, viewportW);
  const curViewY = clamp(currentPageY - originY, 0, viewportH);
  const curContentX = curViewX;
  const curContentY = Math.max(0, curViewY + currentScrollTop);

  const contentLeft = Math.min(anchorContentX, curContentX);
  const contentRight = Math.max(anchorContentX, curContentX);
  const contentTop = Math.min(anchorContentY, curContentY);
  const contentBottom = Math.max(anchorContentY, curContentY);

  const visLeft = clamp(contentLeft, 0, viewportW);
  const visRight = clamp(contentRight, 0, viewportW);
  const visTop = clamp(contentTop - currentScrollTop, 0, viewportH);
  const visBottom = clamp(contentBottom - currentScrollTop, 0, viewportH);

  return {
    contentRect: {
      left: contentLeft,
      top: contentTop,
      right: contentRight,
      bottom: contentBottom,
    },
    visualRect: {
      left: visLeft,
      top: visTop,
      width: Math.max(0, visRight - visLeft),
      height: Math.max(0, visBottom - visTop),
    },
  };
}

type RowCollection<T> = readonly T[] | ReadonlyListSource<T>;

function rowAt<T>(rows: RowCollection<T>, index: number): T {
  return Array.isArray(rows) ? rows[index] : (rows as ReadonlyListSource<T>).at(index);
}

export interface MountedRow {
  index: number;
  top: number;
  bottom: number;
}

// A point in a gap is a boundary, not a hit. Keep both bounds so a drag can
// reverse direction after its starting cell has been recycled.
export interface RowRange {
  start: number;
  end: number; // exclusive
}

export function rowAtPoint(rows: readonly MountedRow[], y: number): RowRange | null {
  if (!rows.length) return null;
  for (const row of rows) {
    if (y <= row.top) return { start: row.index, end: row.index };
    if (y < row.bottom) return { start: row.index, end: row.index + 1 };
  }
  const end = rows[rows.length - 1].index + 1;
  return { start: end, end };
}

export function betweenRows(anchor: RowRange, cursor: RowRange): RowRange {
  return { start: Math.min(anchor.start, cursor.start), end: Math.max(anchor.end, cursor.end) };
}

export function hitTestDetailsRows(
  rows: RowCollection<DetailsListRow | TrashItem>,
  rect: Rect,
  range: RowRange,
  rowWidth: number,
): string[] {
  const hits: string[] = [];
  if (rect.right <= 8 || rect.left >= 8 + rowWidth) return hits;
  for (let i = range.start; i < Math.min(rows.length, range.end); i++) {
    const row = rowAt(rows, i);
    if (!("kind" in row)) hits.push(row.id);
    else if (row.kind === "entry") hits.push(row.entry.path);
  }
  return hits;
}

// Only used to start auto-scroll before the first native content-size report.
export function estimateDetailsContentHeight(rows: { length: number; groupCount: number }, compact: boolean): number {
  return 4 + rows.groupCount * DEFAULT_GROUP_HEADER_HEIGHT + (rows.length - rows.groupCount) * (compact ? 24 : 28);
}

export function hitTestGridRows(
  rows: RowCollection<GridListRow>,
  rect: Rect,
  range: RowRange,
  opts: { compact: boolean; cols: number; viewportWidth: number; colGap?: number },
): string[] {
  const padX = opts.compact ? 8 : 12;
  const colGap = opts.colGap ?? 8;
  const cols = Math.max(1, opts.cols);
  const cellWidth = (opts.viewportWidth - padX * 2 - colGap * (cols - 1)) / cols;
  if (cellWidth <= 0) return [];

  const hits: string[] = [];
  for (let i = range.start; i < Math.min(rows.length, range.end); i++) {
    const row = rowAt(rows, i);
    if (row.kind !== "items") continue;
    for (let c = 0; c < row.items.length; c++) {
      const left = padX + c * (cellWidth + colGap);
      if (rect.left < left + cellWidth && rect.right > left) hits.push(row.items[c].path);
    }
  }
  return hits;
}

export function estimateGridContentHeight(
  rows: { length: number; groupCount: number },
  compact: boolean,
  estimatedRowHeight: number,
): number {
  const gaps = Math.max(0, rows.length - 1) * (compact ? 6 : 8);
  return (compact ? 16 : 24) + gaps + rows.groupCount * DEFAULT_GROUP_HEADER_HEIGHT
    + (rows.length - rows.groupCount) * estimatedRowHeight;
}

export function hitTestCompactListColumns(
  columns: RowCollection<CompactListColumn>,
  rect: Rect,
  opts: {
    compact: boolean;
    colWidth: number;
    colGap: number;
    padX?: number;
    padY?: number;
  },
): string[] {
  const padX = opts.padX ?? 8;
  const padY = opts.padY ?? 4;
  const rowH = opts.compact ? 24 : 28;
  const colStep = opts.colWidth + opts.colGap;
  const hits: string[] = [];

  if (columns.length === 0 || colStep <= 0) return hits;

  const firstCol = Math.max(0, Math.floor((rect.left - padX) / colStep));
  const lastCol = Math.min(columns.length - 1, Math.floor((rect.right - padX) / colStep));

  for (let c = firstCol; c <= lastCol; c++) {
    const colLeft = padX + c * colStep;
    const colRight = colLeft + opts.colWidth;
    if (rect.right <= colLeft || rect.left >= colRight) continue;

    const col = rowAt(columns, c);
    const firstRow = Math.max(0, Math.floor((rect.top - padY) / rowH));
    const lastRow = Math.min(col.items.length - 1, Math.floor((rect.bottom - padY) / rowH));
    for (let r = firstRow; r <= lastRow; r++) {
      const top = padY + r * rowH;
      const bottom = top + rowH;
      if (rect.bottom > top && rect.top < bottom) {
        hits.push(col.items[r].path);
      }
    }
  }

  return hits;
}

export type MarqueeTarget =
  | { pane: () => PaneId; selection?: never }
  | { pane?: never; selection: { read: () => string[]; write: (ids: string[]) => void } };

export type MarqueeControllerOptions = MarqueeTarget & {
  getListRef: () => ListRef | undefined;
  hitTest: (contentRect: Rect, viewportWidth: number, range: RowRange) => string[];
  estimateContentHeight: () => number;
  horizontal?: boolean;
};

export function createMarqueeController(opts: MarqueeControllerOptions) {
  const visualRect = signal<MarqueeVisualRect | null>(null);

  let containerRef: ViewRef | undefined;
  let viewportW = 0;
  let viewportH = 0;
  let scrollTop = 0;
  let measuredContentH = 0;
  let originX = 0;
  let originY = 0;
  let hasOrigin = false;

  let entryPressed = false;
  let touchStartPageX = 0;
  let touchStartPageY = 0;
  let touchStartMode: MarqueeMode = "replace";

  let active = false;
  let lastEnd = 0;
  let sessionGen = 0;
  let anchorPageX = 0;
  let anchorPageY = 0;
  let currentPageX = 0;
  let currentPageY = 0;
  let startScrollTop = 0;
  let activeMode: MarqueeMode = "replace";
  let initialSelection: string[] = [];
  let autoScrollTimer: ReturnType<typeof setInterval> | null = null;
  const cells = new Map<ViewRef, () => number>();
  let mounted: MountedRow[] = [];
  let anchorRow: RowRange | null = null;
  let anchorOffset = 0;
  let measurement = 0;

  // Only measure while dragging. onLayout is relative to the recycled cell
  // (always y=0), whereas measure() includes scroll offsets in page coordinates.
  const measureRows = async () => {
    const frames = await Promise.all(Array.from(cells, async ([ref, index]) => {
      const at = index();
      const m = await ref.measure().catch(() => null);
      if (!m || !cells.has(ref) || index() !== at || m.bounds.size.height <= 0) return null;
      return { index: at, top: m.pagePosition.y, bottom: m.pagePosition.y + m.bounds.size.height };
    }));
    return frames.filter((row): row is MountedRow => row !== null).sort((a, b) => a.index - b.index);
  };

  const stopAutoScroll = () => {
    if (autoScrollTimer !== null) {
      clearInterval(autoScrollTimer);
      autoScrollTimer = null;
    }
  };

  const refreshOrigin = (): Promise<boolean> => {
    const ref = containerRef;
    if (!ref) return Promise.resolve(hasOrigin);
    return ref
      .measure()
      .then((m) => {
        if (!m) return hasOrigin;
        originX = m.pagePosition.x;
        originY = m.pagePosition.y;
        if (m.bounds.size.width > 0) viewportW = m.bounds.size.width;
        if (m.bounds.size.height > 0) viewportH = m.bounds.size.height;
        hasOrigin = true;
        return true;
      })
      .catch(() => hasOrigin);
  };

  const applySelectionForState = (params: {
    anchorX: number;
    anchorY: number;
    curX: number;
    curY: number;
    startScroll: number;
    curScroll: number;
    mode: MarqueeMode;
    initial: readonly string[];
    updateVisual: boolean;
  }) => {
    if (!hasOrigin || viewportW <= 0 || viewportH <= 0) return;
    const { contentRect, visualRect: vis } = computeMarqueeRects({
      anchorPageX: params.anchorX,
      anchorPageY: params.anchorY,
      currentPageX: params.curX,
      currentPageY: params.curY,
      originX,
      originY,
      viewportW,
      viewportH,
      startScrollTop: params.startScroll,
      currentScrollTop: params.curScroll,
      horizontal: opts.horizontal,
    });
    if (params.updateVisual) {
      visualRect.set(vis);
    }
    let range: RowRange = { start: 0, end: 0 };
    if (!opts.horizontal) {
      anchorRow ??= rowAtPoint(mounted, params.anchorY);
      const cursor = rowAtPoint(mounted, clamp(params.curY, originY, originY + viewportH));
      if (!anchorRow || !cursor) return;
      range = betweenRows(anchorRow, cursor);
    }
    const hits = opts.hitTest(contentRect, viewportW, range);
    const merged = mergeMarqueeSelection(params.initial, hits, params.mode);
    if (opts.selection) {
      opts.selection.write(merged);
      return;
    }
    setSelection(merged, opts.pane(), {
      anchor: merged[0] ?? null,
      focus: merged[merged.length - 1] ?? null,
    });
  };

  const recompute = () => {
    if (!active) return;
    applySelectionForState({
      anchorX: anchorPageX,
      anchorY: anchorPageY,
      curX: currentPageX,
      curY: currentPageY,
      startScroll: startScrollTop,
      curScroll: scrollTop,
      mode: activeMode,
      initial: initialSelection,
      updateVisual: true,
    });
  };

  const updateRows = async (refresh = false) => {
    const version = ++measurement;
    const [frames, ready] = await Promise.all([
      opts.horizontal ? [] : measureRows(),
      refresh ? refreshOrigin() : hasOrigin,
    ]);
    if (!ready || version !== measurement || !active) return;
    mounted = frames;
    if (!opts.horizontal) {
      const firstMeasure = !anchorRow;
      anchorRow ??= rowAtPoint(mounted, anchorPageY);
      // Keep the overlay attached to the press as rows above it change size.
      // A gap is already an insertion boundary and has no row of its own.
      if (anchorRow && anchorRow.start !== anchorRow.end) {
        const index = anchorRow.start;
        const frame = mounted.find((row) => row.index === index);
        if (frame) {
          if (firstMeasure) anchorOffset = anchorPageY - frame.top;
          startScrollTop = scrollTop + frame.top + anchorOffset - anchorPageY;
        }
      }
    }
    recompute();
  };

  const stepAutoScroll = () => {
    const axisSize = opts.horizontal ? viewportW : viewportH;
    if (!active || !hasOrigin || axisSize <= 0 || (!opts.horizontal && !anchorRow)) return;
    const rel = opts.horizontal ? currentPageX - originX : currentPageY - originY;
    let delta = 0;
    if (rel < AUTO_SCROLL_EDGE_PX) {
      const ratio = (AUTO_SCROLL_EDGE_PX - rel) / AUTO_SCROLL_EDGE_PX;
      delta = -Math.max(4, Math.min(20, Math.round(ratio * 14 + 4)));
    } else if (rel > axisSize - AUTO_SCROLL_EDGE_PX) {
      const ratio = (rel - (axisSize - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX;
      delta = Math.max(4, Math.min(20, Math.round(ratio * 14 + 4)));
    }
    if (delta === 0) return;

    const totalSize = measuredContentH || opts.estimateContentHeight();
    const maxScroll = Math.max(0, totalSize - axisSize);
    const nextScroll = clamp(scrollTop + delta, 0, maxScroll);
    if (Math.abs(nextScroll - scrollTop) < 0.5) return;

    opts.getListRef()?.scrollToOffset({ offset: nextScroll, animated: false });
  };

  const finish = () => {
    active = false;
    mounted = [];
    stopAutoScroll();
    visualRect.set(null);
  };

  const endGesture = () => {
    lastEnd = Date.now();
    if (opts.pane) markMarqueeEnded(opts.pane());
    finish();
  };

  const cancel = () => {
    sessionGen++;
    if (active) finish();
  };

  cleanup(() => {
    cells.clear();
    sessionGen++;
    active = false;
    mounted = [];
    stopAutoScroll();
  });

  return {
    visualRect,
    wasJustEnded: () => Date.now() - lastEnd < BLANK_PRESS_SUPPRESS_MS,
    trackRow(ref: ViewRef, index: () => number) {
      cells.set(ref, index);
      cleanup(() => cells.delete(ref));
    },
    setContainerRef: (ref: ViewRef | undefined) => {
      containerRef = ref;
      if (ref) {
        void refreshOrigin();
      }
    },
    onContainerLayout: (w: number, h: number) => {
      if (w > 0) viewportW = w;
      if (h > 0) viewportH = h;
      if (active) void updateRows(true);
      else void refreshOrigin();
    },
    onScroll: (offset: number, viewExtent: number, contentExtent: number) => {
      scrollTop = Math.max(0, offset);
      if (viewExtent > 0) {
        if (opts.horizontal) viewportW = viewExtent;
        else viewportH = viewExtent;
      }
      if (contentExtent > 0) measuredContentH = contentExtent;
      if (active) void updateRows();
    },
    resetScroll: () => {
      scrollTop = 0;
      measuredContentH = 0;
      cancel();
    },
    markEntryTouchStart: () => {
      entryPressed = true;
    },
    cancel,
    onTouchStartCapture: (e: GestureResponderEvent) => {
      sessionGen++;
      lastEnd = 0;
      if (opts.pane) clearMarqueeEnded(opts.pane());
      entryPressed = false;
      touchStartPageX = e.pageX;
      touchStartPageY = e.pageY;
      touchStartMode =
        e.modifiers.control || e.modifiers.platform
          ? "toggle"
          : e.modifiers.shift
            ? "add"
            : "replace";
    },
    onMoveShouldSetResponder: (_e: GestureResponderEvent, g: ResponderGestureState) => {
      if (entryPressed || (opts.pane && inlineRename())) return false;
      if (Math.hypot(g.dx, g.dy) <= DRAG_ACTIVATION_PX) return false;
      // Avoid hijacking scrollbar drags on the overflow edge.
      if (hasOrigin && viewportW > 0 && viewportH > 0) {
        const totalSize = measuredContentH || opts.estimateContentHeight();
        if (opts.horizontal) {
          if (totalSize > viewportW + 1 && g.y0 - originY >= viewportH - SCROLLBAR_GUARD_PX) {
            return false;
          }
        } else if (totalSize > viewportH + 1 && g.x0 - originX >= viewportW - SCROLLBAR_GUARD_PX) {
          return false;
        }
      }
      return true;
    },
    onResponderTerminationRequest: () => false,
    onResponderGrant: (e: GestureResponderEvent) => {
      active = true;
      anchorRow = null;
      mounted = [];
      anchorPageX = touchStartPageX;
      anchorPageY = touchStartPageY;
      currentPageX = e.pageX;
      currentPageY = e.pageY;
      startScrollTop = scrollTop;
      activeMode = touchStartMode;
      if (opts.selection) {
        initialSelection = [...opts.selection.read()];
      } else {
        initialSelection = [...paneState(opts.pane()).selectedPaths];
        setActivePane(opts.pane());
      }

      stopAutoScroll();
      autoScrollTimer = setInterval(stepAutoScroll, AUTO_SCROLL_INTERVAL_MS);

      void updateRows(true);
      return true;
    },
    onResponderMove: (e: GestureResponderEvent) => {
      if (!active) return;
      currentPageX = e.pageX;
      currentPageY = e.pageY;
      if (hasOrigin) {
        recompute();
      }
    },
    onResponderRelease: (e: GestureResponderEvent) => {
      if (!active) return;
      currentPageX = e.pageX;
      currentPageY = e.pageY;
      const snapshot = {
        gen: sessionGen,
        anchorX: anchorPageX,
        anchorY: anchorPageY,
        curX: currentPageX,
        curY: currentPageY,
        startScroll: startScrollTop,
        curScroll: scrollTop,
        mode: activeMode,
        initial: initialSelection,
      };
      // Resolve the final frame even for a quick drag released before the
      // first measurement, or immediately after an auto-scroll step.
      void Promise.all([opts.horizontal ? [] : measureRows(), hasOrigin || refreshOrigin()]).then(([frames, ok]) => {
        if (!ok || snapshot.gen !== sessionGen) return;
        mounted = frames;
        applySelectionForState({ ...snapshot, updateVisual: false });
        mounted = [];
      });
      endGesture();
      if (opts.pane) requestPaneFocus();
    },
    onResponderTerminate: () => {
      if (!active) return;
      endGesture();
    },
  };
}

export function MarqueeOverlay(props: {
  pane: PaneId | "trash";
  rect: () => MarqueeVisualRect | null;
}) {
  return (
    <If when={props.rect()}>
      {(rect) => (
        <View
          testID={`pane-${props.pane}-marquee`}
          style={{
            position: "absolute",
            ...selectionBoxStyle(),
            left: rect().left,
            top: rect().top,
            width: rect().width,
            height: rect().height,
            pointerEvents: "none",
            zIndex: 15,
          }}
          class="border"
        />
      )}
    </If>
  );
}
