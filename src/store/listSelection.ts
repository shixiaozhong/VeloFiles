// Directory paths and Recycle Bin record IDs have the same selection rules.
// Only read the rows needed for an operation, including in large directories.
export function toggleListItem(selected: readonly string[], anchor: string | null, id: string) {
  if (!selected.includes(id)) return { ids: [...selected, id], anchor: id, focus: id };
  const ids = selected.filter((item) => item !== id);
  const focus = ids[ids.length - 1] ?? null;
  return { ids, anchor: anchor === id ? focus : anchor, focus };
}

export function listRange<T>(
  rows: readonly T[],
  key: (row: T) => string,
  selected: readonly string[],
  anchor: string | null,
  target: string,
  additive: boolean,
) {
  const start = anchor ?? selected[0];
  const from = start ? rows.findIndex((row) => key(row) === start) : -1;
  const to = rows.findIndex((row) => key(row) === target);
  if (from < 0 || to < 0) return { ids: [target], anchor: target, focus: target };
  const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(key);
  const ids = additive && selected.length ? [...new Set([...selected, ...range])] : range;
  return { ids, anchor: start, focus: target };
}

export function nextListIndex(current: number, length: number, delta: number) {
  if (current < 0) return delta >= 0 ? 0 : length - 1;
  return Math.max(0, Math.min(length - 1, current + delta));
}
