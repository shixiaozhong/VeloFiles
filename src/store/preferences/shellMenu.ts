import type { ShellMenuContextKind } from "./model";
import { _pinnedShellVerbs } from "./state";
import { persistPrefs } from "./persistence";

export const pinnedShellVerbs = () => _pinnedShellVerbs();

export function isShellVerbPinned(key: string): boolean {
  if (!key) return false;
  return _pinnedShellVerbs().some((v) => v.key === key);
}

export function togglePinnedShellVerb(
  key: string,
  label: string,
  meta?: {
    iconUri?: string | null;
    shortcut?: string | null;
    hasSubmenu?: boolean;
    context?: ShellMenuContextKind;
  },
) {
  if (!key) return;
  _pinnedShellVerbs.update((list) => {
    if (list.some((v) => v.key === key)) {
      return list.filter((v) => v.key !== key);
    }
    return [
      ...list,
      {
        key,
        label,
        iconUri: meta?.iconUri || undefined,
        shortcut: meta?.shortcut || undefined,
        hasSubmenu: meta?.hasSubmenu || undefined,
      },
    ];
  });
  persistPrefs();
}

/** Updates cached icon/submenu/shortcut/presence metadata for pinned verbs so Frame-0 matches live items with zero jump. */
export function syncPinnedShellVerbMetadata(
  liveItems: {
    key: string;
    label: string;
    iconUri?: string | null;
    shortcut?: string | null;
    hasSubmenu: boolean;
  }[],
  context: ShellMenuContextKind,
) {
  const current = _pinnedShellVerbs();
  if (current.length === 0) return;
  const byKey = new Map(liveItems.map((it) => [it.key, it]));
  let changed = false;
  const next = current.map((v) => {
    const hit = byKey.get(v.key);
    const prevAbsent = v.absentContexts ?? [];
    if (!hit) {
      if (liveItems.length > 0 && !prevAbsent.includes(context)) {
        changed = true;
        return { ...v, absentContexts: [...prevAbsent, context] };
      }
      return v;
    }
    const nextIcon = hit.iconUri || v.iconUri;
    const nextShortcut = hit.shortcut || undefined;
    const nextSub = hit.hasSubmenu || undefined;
    const filteredAbsent = prevAbsent.filter((c) => c !== context);
    const nextAbsent = filteredAbsent.length > 0 ? filteredAbsent : undefined;
    if (
      v.label !== hit.label ||
      v.iconUri !== nextIcon ||
      v.shortcut !== nextShortcut ||
      v.hasSubmenu !== nextSub ||
      prevAbsent.length !== filteredAbsent.length
    ) {
      changed = true;
      return {
        key: v.key,
        label: hit.label,
        iconUri: nextIcon,
        shortcut: nextShortcut,
        hasSubmenu: nextSub,
        absentContexts: nextAbsent,
      };
    }
    return v;
  });
  if (changed) {
    _pinnedShellVerbs.set(next);
    persistPrefs();
  }
}

/** Moves a pinned shell item up or down in the custom display order and persists it. */
export function movePinnedShellVerb(key: string, direction: "up" | "down", visibleKeys?: string[]) {
  if (!key) return;
  let moved = false;
  _pinnedShellVerbs.update((list) => {
    const idx = list.findIndex((v) => v.key === key);
    if (idx === -1) return list;

    let targetIdx = -1;
    if (visibleKeys && visibleKeys.length > 1) {
      const visIdx = visibleKeys.indexOf(key);
      if (visIdx === -1) return list;
      const neighborVisIdx = direction === "up" ? visIdx - 1 : visIdx + 1;
      if (neighborVisIdx < 0 || neighborVisIdx >= visibleKeys.length) return list;
      const neighborKey = visibleKeys[neighborVisIdx];
      targetIdx = list.findIndex((v) => v.key === neighborKey);
    } else {
      targetIdx = direction === "up" ? idx - 1 : idx + 1;
    }

    if (targetIdx < 0 || targetIdx >= list.length || targetIdx === idx) return list;
    const next = list.slice();
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    moved = true;
    return next;
  });
  if (moved) {
    persistPrefs();
  }
}

export function clearPinnedShellVerbs() {
  if (_pinnedShellVerbs().length === 0) return;
  _pinnedShellVerbs.set([]);
  persistPrefs();
}

/** Moves a pinned shell item directly to `toIndex` (used by drag-to-reorder in Settings). */
export function reorderPinnedShellVerb(key: string, toIndex: number, persist = true) {
  if (!key) return;
  let changed = false;
  _pinnedShellVerbs.update((list) => {
    const fromIdx = list.findIndex((v) => v.key === key);
    if (fromIdx === -1) return list;
    const clamped = Math.max(0, Math.min(list.length - 1, Math.round(toIndex)));
    if (clamped === fromIdx) return list;
    const next = list.slice();
    const [item] = next.splice(fromIdx, 1);
    next.splice(clamped, 0, item);
    changed = true;
    return next;
  });
  if (persist) {
    persistPrefs();
  }
  return changed;
}
