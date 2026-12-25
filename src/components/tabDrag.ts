import { computed, type GestureResponderEvent, type MouseEvent } from "nsh";
import { displays } from "nsh/desktop";
import {
  cancelTabDrag,
  canDropTabOnWorkspace,
  currentWindowId,
  finishTabDrag,
  hoverTabDrop,
  setTabDragShift,
  TAB_DROP_BELOW_BAR,
  TAB_DROP_ABOVE_WINDOW,
  type TabDragSource,
  type TabDropLocation,
} from "../store";

type DropEvent = { value: unknown; x: number; y: number; width: number; height: number };

function isTab(value: unknown): value is TabDragSource {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "explorer-tab";
}

export function tabDragValue(sourceTabId: string): TabDragSource {
  return { kind: "explorer-tab", windowId: currentWindowId(), sourceTabId };
}

// NSH may keep reporting native over/drop after a modified Escape.
let cancelled = false;
export function abortTabGesture() {
  cancelled = true;
  cancelTabDrag();
}

function tabDropTarget(
  locate: (event: DropEvent) => TabDropLocation,
  accepts?: (source: TabDragSource) => boolean,
) {
  return {
    canDrop: (value: unknown) => isTab(value) && (!accepts || accepts(value)),
    over(event: DropEvent) {
      if (!cancelled && isTab(event.value)) hoverTabDrop(event.value, locate(event));
    },
    // A change of target sends leave followed by over. Escape sends only leave.
    leave: cancelTabDrag,
    drop(event: DropEvent) {
      if (!cancelled && isTab(event.value)) finishTabDrag(event.value, locate(event));
    },
  };
}

export function createTabSlot(tabId: string, gap: number, visible: () => boolean) {
  const margin = gap / 2;
  return {
    ...tabDropTarget(({ x, y, width }) => ({
      kind: "tab", tabId, x: x - margin, y, width: width - gap,
    }), visible),
    // Cover half of each gap and allow upward drift above the title bar.
    style: {
      pointerEvents: "none" as const,
      position: "absolute" as const,
      left: -margin, right: -margin,
      top: -(8 + TAB_DROP_ABOVE_WINDOW), bottom: -TAB_DROP_BELOW_BAR,
    },
  };
}

export const workspaceTabDrop = tabDropTarget(
  ({ x, width }) => ({ kind: "workspace", side: x < width / 2 ? "left" : "right" }),
  canDropTabOnWorkspace,
);

// NSH routes drops only within the source window's view tree. Extend one
// non-interactive fallback past its edges so mouse capture still delivers
// onDrop (or just onDragLeave on Escape) over another window or monitor.
export function createWindowTabDrop() {
  const extent = computed(() => {
    const screens = displays().map((screen) => screen.bounds);
    const x = Math.max(0, ...screens.map((b) => b.origin.x + b.size.width)) -
      Math.min(0, ...screens.map((b) => b.origin.x));
    const y = Math.max(0, ...screens.map((b) => b.origin.y + b.size.height)) -
      Math.min(0, ...screens.map((b) => b.origin.y));
    return { x, y };
  });
  const target = tabDropTarget(({ x, y, width, height }) => {
    const pad = extent();
    return {
      kind: "window", x: x - pad.x, y: y - pad.y,
      width: width - 2 * pad.x, height: height - 2 * pad.y,
    };
  });
  let releaseShift: boolean | undefined;
  return {
    ...target,
    style: () => ({
      pointerEvents: "none" as const,
      position: "absolute" as const,
      left: -extent().x, right: -extent().x, top: -extent().y, bottom: -extent().y,
    }),
    start(e: GestureResponderEvent) {
      cancelled = false;
      releaseShift = undefined;
      setTabDragShift(e.modifiers.shift);
    },
    mouseUp(e: MouseEvent) {
      // Windows touch end carries the last move's modifiers.
      if (e.button === "left") releaseShift = e.modifiers.shift;
    },
    end(e: GestureResponderEvent) {
      setTabDragShift(releaseShift ?? e.modifiers.shift);
    },
  };
}
