import { QuickSearch } from "quick-search";

/** One ticket per native call, so late aborts cannot affect another pane or a retry. */
export async function searchWithSignal(
  signal: AbortSignal,
  query: string,
  scope: "all" | "files",
  currentDir: string,
  limit: number,
) {
  signal.throwIfAborted();
  const id = QuickSearch.beginSearch();
  const cancel = () => QuickSearch.cancelSearch(id);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await QuickSearch.searchAsync(query, scope, currentDir, limit, id);
    signal.throwIfAborted();
    return result;
  } catch (err) {
    // Also release the ticket if dispatch to the native module itself failed.
    if (!signal.aborted) cancel();
    throw err;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
