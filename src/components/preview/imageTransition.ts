import { computed, effect, linkedSignal, reduceMotion, signal, type ViewRef } from "nsh";
import type { PaneId } from "../../store";
import { MOTION } from "../../ui/motion";

export const imageTransition = { type: "easeInEaseOut", duration: MOTION.base } as const;

interface Thumbnail {
  image: ViewRef;
  viewport: ViewRef;
}

const thumbnails = new Map<string, Thumbnail>();

export function thumbnailKey(windowId: string, pane: PaneId, revision: string) {
  return windowId + ":" + pane + ":" + revision;
}

export function registerThumbnail(key: string, image: ViewRef, viewport: ViewRef) {
  const item = { image, viewport };
  thumbnails.set(key, item);
  return () => {
    if (thumbnails.get(key) === item) thumbnails.delete(key);
  };
}

/** Recycled grid cells must stop advertising the old file as soon as their source changes. */
export function trackThumbnail(
  key: () => string,
  viewport: () => ViewRef | undefined,
  source: () => string | undefined,
) {
  const image = signal<ViewRef | undefined>(undefined);
  const id = computed(key);
  const url = computed(source);
  const loaded = linkedSignal(() => {
    void id();
    void url();
    return false;
  });
  effect(() => {
    const ref = image();
    const bounds = viewport();
    if (ref && bounds && loaded() && url()) return registerThumbnail(id(), ref, bounds);
  });
  return {
    ref: (ref: ViewRef | undefined) => image.set(ref),
    onLoad: () => loaded.set(true),
  };
}

interface Origin {
  key: string;
  src: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

// A dialog and a List have separate layout roots. Pair the full image with
// a copy at the visible cell's measured location inside the dialog root.
export function createImageTransition(
  open: () => boolean,
  key: () => string,
  url: () => string | undefined,
) {
  let panel: ViewRef | undefined;
  const dismissed = linkedSignal(() => {
    void open();
    return false;
  });
  // Retain the last candidate through dismissal so its matching thumbnail
  // can mount in the commit that removes the full-size image.
  const candidate = computed((prev: { id: string; src: string; item: Thumbnail } | null | undefined) => {
    if (reduceMotion() || dismissed()) return null;
    if (!open()) return prev && thumbnails.get(prev.id) === prev.item ? prev : null;
    const id = key();
    const src = url();
    const item = thumbnails.get(id);
    if (!item || !src) return null;
    return prev?.id === id && prev.src === src && prev.item === item ? prev : { id, src, item };
  });
  const origin = linkedSignal<Origin | null>(() => {
    void candidate();
    return null;
  });
  const expanded = linkedSignal(() => {
    void candidate();
    return false;
  });
  const pending = linkedSignal(() => !!candidate());
  let first = true;

  effect(() => {
    if (!open()) {
      first = true;
      if (!candidate()) return;
      const timer = setTimeout(() => dismissed.set(true), MOTION.base);
      return () => clearTimeout(timer);
    }

    const target = candidate();
    if (!target) return;
    const { id, src, item } = target;
    const enter = first;
    first = false;
    let disposed = false;
    Promise.all([item.image.measure(), item.viewport.measure(), panel?.measure()])
      .then(([image, viewport, popup]) => {
        if (disposed || thumbnails.get(id) !== item || !image || !viewport || !popup) return;
        const { x, y } = image.pagePosition;
        const { width, height } = image.bounds.size;
        const v = viewport.pagePosition;
        if (!width || !height || x < v.x || y < v.y ||
            x + width > v.x + viewport.bounds.size.width ||
            y + height > v.y + viewport.bounds.size.height) return;
        expanded.set(!enter);
        origin.set({
          key: id, src, width, height,
          left: x - popup.pagePosition.x,
          top: y - popup.pagePosition.y,
        });
      })
      .catch(() => {}) // A recycled cell can disappear during measurement.
      .finally(() => { if (!disposed) pending.set(false); });
    return () => { disposed = true; };
  });

  return {
    setPanel: (ref: ViewRef | undefined) => { panel = ref; },
    origin,
    proxy: () => origin() && (!open() || !expanded()) ? origin() : null,
    showImage: () => !pending() && (!origin() || expanded()),
    expand: () => { if (open()) expanded.set(true); },
  };
}
