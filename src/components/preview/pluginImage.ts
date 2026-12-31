import { computed, effect, linkedSignal, untracked } from "nsh";
import type { FileEntry } from "explorer-fs";
import { preparePluginImage } from "../../store/plugins/preview";
import { requestImage, storeImage } from "../../store/plugins/imageCache";
import { DETAILS_THUMBNAIL_EDGE, GRID_THUMBNAIL_EDGE } from "../file-list/shellThumbnailCache";

export function prefetchPluginThumbnail(entry: FileEntry) {
  const request = preparePluginImage(entry, "thumbnail", GRID_THUMBNAIL_EDGE);
  if (!request) return false;
  requestImage(request);
  return true;
}

/** Undefined while loading, a data URI on success, or "" to use the usual built-in path. */
export function createPluginImage(entry: () => FileEntry | null, surface: "thumbnail" | "detailsImage") {
  const edge = surface === "thumbnail" ? GRID_THUMBNAIL_EDGE : DETAILS_THUMBNAIL_EDGE;
  const request = computed(() => {
    const file = entry();
    return file && preparePluginImage(file, surface, edge);
  }, { equals: (a, b) => a?.key === b?.key });
  const url = linkedSignal<string | undefined>(() => request() ? undefined : "");
  effect(() => {
    const current = request();
    if (current) return untracked(() => requestImage(current, (value) => url.set(value)));
  });
  function onError() {
    const current = request();
    if (current) storeImage(current, "");
    url.set("");
  }
  return { url, onError };
}
