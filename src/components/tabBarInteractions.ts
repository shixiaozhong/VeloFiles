// Pure interaction helpers for TopTabTitleBar: double-click close, middle-click close,
// and wheel-to-switch tab navigation (handling both discrete mouse wheel notches and smooth trackpads).
import type { MouseButton, WheelEvent } from "nsh";

export const TAB_DOUBLE_CLICK_MS = 380;
export const TAB_WHEEL_POINTS_THRESHOLD = 28;
export const TAB_WHEEL_RESET_IDLE_MS = 250;
export const TAB_WHEEL_LINE_DEBOUNCE_MS = 25;

export interface TabDoubleClickDetector {
  recordPress: (params: {
    tabId: string;
    clickCount: number;
    hasModifier: boolean;
    pinned: boolean;
    canClose: boolean;
    now?: number;
  }) => "select" | "close";
  reset: () => void;
}

/**
 * Tracks consecutive primary pointer clicks on the same tab so a double-click closes unpinned
 * tabs (when more than one tab exists) while keyboard activation (`clickCount === 0`),
 * modifier-clicks, pinned tabs, and single-tab windows always stay safe.
 */
export function createTabDoubleClickDetector(
  windowMs: number = TAB_DOUBLE_CLICK_MS,
): TabDoubleClickDetector {
  let lastTabId = "";
  let lastAt = -Infinity;

  return {
    recordPress({ tabId, clickCount, hasModifier, pinned, canClose, now = Date.now() }) {
      if (clickCount === 0 || hasModifier) {
        lastTabId = "";
        lastAt = -Infinity;
        return "select";
      }
      const isDouble =
        clickCount >= 2 || (lastTabId === tabId && now - lastAt >= 0 && now - lastAt <= windowMs);
      if (isDouble) {
        lastTabId = "";
        lastAt = -Infinity;
        return !pinned && canClose ? "close" : "select";
      }
      lastTabId = tabId;
      lastAt = now;
      return "select";
    },
    reset() {
      lastTabId = "";
      lastAt = -Infinity;
    },
  };
}

/** Returns true when a middle-button release on a tab should close it. */
export function shouldMiddleClickCloseTab(
  button: MouseButton | null,
  pinned: boolean,
  canClose: boolean,
): boolean {
  return button === "middle" && !pinned && canClose;
}

export interface TabWheelStepper {
  step: (
    event: Pick<WheelEvent, "delta" | "deltaMode">,
    now?: number,
  ) => -1 | 0 | 1;
  reset: () => void;
}

/**
 * Converts discrete mouse-wheel notches (`lines`) and continuous touchpad deltas (`points`)
 * into single tab-switch steps (`-1` previous, `+1` next, `0` below threshold).
 */
export function createTabWheelStepper(options?: {
  pointsThreshold?: number;
  resetIdleMs?: number;
  lineDebounceMs?: number;
}): TabWheelStepper {
  const threshold = options?.pointsThreshold ?? TAB_WHEEL_POINTS_THRESHOLD;
  const resetIdleMs = options?.resetIdleMs ?? TAB_WHEEL_RESET_IDLE_MS;
  const lineDebounceMs = options?.lineDebounceMs ?? TAB_WHEEL_LINE_DEBOUNCE_MS;

  let accum = 0;
  let lastEventAt = -Infinity;
  let lastLineStepAt = -Infinity;

  return {
    step(event, now = Date.now()) {
      const dx = event.delta.x;
      const dy = event.delta.y;
      const primary = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
      if (primary === 0) return 0;

      if (now - lastEventAt > resetIdleMs) {
        accum = 0;
      }
      lastEventAt = now;

      if (event.deltaMode === "lines") {
        accum = 0;
        if (now - lastLineStepAt < lineDebounceMs) return 0;
        lastLineStepAt = now;
        return primary > 0 ? 1 : -1;
      }

      // Reset accumulator when scroll direction reverses so switching back feels immediate.
      if ((accum > 0 && primary < 0) || (accum < 0 && primary > 0)) {
        accum = 0;
      }
      accum += primary;
      if (Math.abs(accum) < threshold) return 0;
      const dir: -1 | 1 = accum > 0 ? 1 : -1;
      accum -= dir * threshold;
      return dir;
    },
    reset() {
      accum = 0;
      lastEventAt = -Infinity;
      lastLineStepAt = -Infinity;
    },
  };
}

/** Returns the next or previous tab ID (wrapping around), or `null` when fewer than 2 tabs exist. */
export function adjacentTabId(
  tabIds: readonly string[],
  activeId: string,
  delta: -1 | 1,
): string | null {
  const len = tabIds.length;
  if (len <= 1) return null;
  const idx = tabIds.indexOf(activeId);
  if (idx === -1) return tabIds[0] ?? null;
  const nextIdx = (idx + delta + len) % len;
  return tabIds[nextIdx] ?? null;
}
