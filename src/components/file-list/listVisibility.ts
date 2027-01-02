import type { ListProps, ListRef } from "nsh";

export type ViewabilityListener = NonNullable<ListProps<unknown>["onViewableItemsChange"]>;

// A recycled list can still be laying out its new rows when the first offset is applied.
// Only the latest restore may retry, and user input releases the recording guard immediately.
export function createScrollRestore() {
  let generation = 0;
  let ignoreUntil = 0;
  const timers: ReturnType<typeof setTimeout>[] = [];

  function cancel() {
    generation++;
    ignoreUntil = 0;
    for (const timer of timers) clearTimeout(timer);
    timers.length = 0;
  }

  function start(offset: number, apply: (offset: number) => void, isCurrent: () => boolean) {
    cancel();
    const current = generation;
    ignoreUntil = Date.now() + 140;
    apply(offset);
    if (offset <= 0 || generation !== current) return;
    const retry = () => {
      if (generation === current && isCurrent()) apply(offset);
    };
    timers.push(setTimeout(retry, 0), setTimeout(retry, 50));
  }

  return { start, cancel, canRecord: () => Date.now() >= ignoreUntil };
}

// Each mounted List reports fully visible rows along its own axis, including horizontal columns.
// Keep this out of reactive state: scrolling by hand must not reveal the selection again.
export function createListVisibility() {
  let first = Infinity;
  let last = -1;
  function reset() {
    first = Infinity;
    last = -1;
  }
  return {
    reset,
    update({ viewableItems }: Parameters<ViewabilityListener>[0]) {
      reset();
      for (const item of viewableItems) {
        first = Math.min(first, item.index);
        last = Math.max(last, item.index);
      }
    },
    each(length: number, visit: (index: number) => void) {
      for (let i = Math.max(0, first); i <= last && i < length; i++) visit(i);
    },
    reveal(list: ListRef, index: number) {
      if (index < 0 || (index >= first && index <= last)) return;
      // Before the first report, or if no row fits, align to the start.
      list.scrollToIndex({ index, viewPosition: index < first ? 0 : 1, animated: false });
    },
  };
}
