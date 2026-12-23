// Windows Explorer / Finder style incremental type-ahead quick jump for file list panes.
import { batch, signal } from "nsh";
import type { FileEntry } from "explorer-fs";
import { pathsEqual, type PaneId } from "../tabsHelpers";
import type { createTabState } from "./state";
import type { createPaneListings } from "./listing";
import type { createSelection } from "./selection";

export const TYPE_AHEAD_TIMEOUT_MS = 1000;

export interface TypeAheadState {
  pane: PaneId;
  path: string;
  query: string;
  matched: boolean;
}

export interface TypeAheadMatchResult {
  query: string;
  match: FileEntry | null;
}

function findPrefixFrom(
  entries: readonly FileEntry[],
  prefix: string,
  startIdx: number,
): FileEntry | null {
  const n = entries.length;
  if (n === 0 || !prefix) return null;
  const start = ((startIdx % n) + n) % n;
  for (let i = 0; i < n; i++) {
    const entry = entries[(start + i) % n];
    if (entry.name.toLowerCase().startsWith(prefix)) {
      return entry;
    }
  }
  return null;
}

/**
 * Pure matching algorithm for incremental file-list type-ahead:
 * - Fresh single character: picks the first matching entry (or cycles to the next match if the
 *   currently focused entry already starts with that character).
 * - Multi-character continuation: keeps the focused entry if it still matches, otherwise jumps to
 *   the next matching entry wrapping around.
 * - Repeated single character (`"a"` -> `"a"`): matches `"aa*"` when one exists, otherwise cycles
 *   through entries starting with `"a"`.
 */
export function matchTypeAheadEntry(
  entries: readonly FileEntry[],
  currentFocusPath: string | null,
  prevQuery: string,
  inputChar: string,
  isExpired: boolean,
): TypeAheadMatchResult {
  const ch = inputChar.toLowerCase();
  if (!ch || entries.length === 0) {
    return { query: ch, match: null };
  }

  const curIdx = currentFocusPath
    ? entries.findIndex((e) => pathsEqual(e.path, currentFocusPath))
    : -1;

  if (isExpired || prevQuery.length === 0) {
    const curMatches = curIdx >= 0 && entries[curIdx].name.toLowerCase().startsWith(ch);
    const startIdx = curMatches ? (curIdx + 1) % entries.length : 0;
    return { query: ch, match: findPrefixFrom(entries, ch, startIdx) };
  }

  const extended = prevQuery + ch;
  if (curIdx >= 0 && entries[curIdx].name.toLowerCase().startsWith(extended)) {
    return { query: extended, match: entries[curIdx] };
  }
  const extMatch = findPrefixFrom(entries, extended, curIdx >= 0 ? curIdx : 0);
  if (extMatch) {
    return { query: extended, match: extMatch };
  }

  // Repeated same single letter (e.g. pressing "r" twice with no "rr*" file) cycles matches.
  if (prevQuery.length === 1 && prevQuery === ch) {
    const startIdx = curIdx >= 0 ? (curIdx + 1) % entries.length : 0;
    return { query: ch, match: findPrefixFrom(entries, ch, startIdx) };
  }

  return { query: extended, match: null };
}

export function createTypeAhead(
  stateStore: ReturnType<typeof createTabState>,
  listingStore: ReturnType<typeof createPaneListings>,
  selectionStore: ReturnType<typeof createSelection>,
) {
  const { _selectionScrollSeq, activePane, paneState } = stateStore;
  const { paneVisibleEntries } = listingStore;
  const { selectOnly } = selectionStore;

  const _typeAhead = signal<TypeAheadState | null>(null);
  let lastInputAt = 0;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  function stopTimer() {
    if (clearTimer !== undefined) {
      clearTimeout(clearTimer);
      clearTimer = undefined;
    }
  }

  function clearTypeAhead() {
    stopTimer();
    lastInputAt = 0;
    if (_typeAhead() !== null) {
      _typeAhead.set(null);
    }
  }

  function armTimer() {
    stopTimer();
    clearTimer = setTimeout(() => {
      clearTimer = undefined;
      lastInputAt = 0;
      _typeAhead.set(null);
    }, TYPE_AHEAD_TIMEOUT_MS);
  }

  function selectMatched(entry: FileEntry, pane: PaneId) {
    batch(() => {
      selectOnly(entry.path, pane);
      _selectionScrollSeq.update((n) => n + 1);
    });
  }

  function typeAheadChar(inputChar: string, targetPane?: PaneId): boolean {
    if (!inputChar) return false;
    const pane = targetPane ?? activePane();
    const entries = paneVisibleEntries(pane);
    if (entries.length === 0) {
      clearTypeAhead();
      return false;
    }

    const p = paneState(pane);
    const now = Date.now();
    const prev = _typeAhead();
    const sameContext = prev !== null && prev.pane === pane && prev.path === p.path;
    const isExpired = !sameContext || now - lastInputAt > TYPE_AHEAD_TIMEOUT_MS;
    const focusPath = p.selectionFocus ?? p.selectedPaths[p.selectedPaths.length - 1] ?? null;

    const { query, match } = matchTypeAheadEntry(
      entries,
      focusPath,
      sameContext ? prev.query : "",
      inputChar,
      isExpired,
    );

    lastInputAt = now;
    _typeAhead.set({
      pane,
      path: p.path,
      query,
      matched: match !== null,
    });
    armTimer();

    if (match) {
      selectMatched(match, pane);
    }
    return true;
  }

  function typeAheadBackspace(targetPane?: PaneId): boolean {
    const prev = _typeAhead();
    if (!prev) return false;
    const pane = targetPane ?? activePane();
    const p = paneState(pane);
    const now = Date.now();
    if (prev.pane !== pane || prev.path !== p.path || now - lastInputAt > TYPE_AHEAD_TIMEOUT_MS) {
      clearTypeAhead();
      return false;
    }

    const characters = Array.from(prev.query);
    if (characters.length <= 1) {
      clearTypeAhead();
      return true;
    }

    const nextQuery = characters.slice(0, -1).join("");
    const entries = paneVisibleEntries(pane);
    const focusPath = p.selectionFocus ?? p.selectedPaths[p.selectedPaths.length - 1] ?? null;
    const curIdx = focusPath ? entries.findIndex((e) => pathsEqual(e.path, focusPath)) : -1;
    const match =
      curIdx >= 0 && entries[curIdx].name.toLowerCase().startsWith(nextQuery)
        ? entries[curIdx]
        : findPrefixFrom(entries, nextQuery, 0);

    lastInputAt = now;
    _typeAhead.set({
      pane,
      path: p.path,
      query: nextQuery,
      matched: match !== null,
    });
    armTimer();

    if (match) {
      selectMatched(match, pane);
    }
    return true;
  }

  return {
    typeAheadState: () => _typeAhead(),
    typeAheadChar,
    typeAheadBackspace,
    clearTypeAhead,
    dispose: stopTimer,
  };
}
