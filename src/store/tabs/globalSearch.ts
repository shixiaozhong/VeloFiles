import { FileSystem, type FileEntry } from "explorer-fs";
import { isNonDirectoryPath } from "../tabsHelpers";
import { QuickSearch } from "quick-search";
import { prefsHydrated, quickSearchEnabled } from "../prefs";
import { searchWithSignal } from "../searchRequest";

export interface GlobalSearchResultPayload {
  query: string;
  entries: FileEntry[];
  elapsedMs: number;
  totalIndexed: number;
}

export async function executeGlobalSearchQuery(options: {
  rawQuery: string;
  dirHint: string;
  signal: AbortSignal;
  onScheduleRetry: () => void;
}): Promise<GlobalSearchResultPayload> {
  const q = options.rawQuery.trim();
  // Restored tabs can issue a query before the root lifecycle has run.
  await prefsHydrated;
  options.signal.throwIfAborted();
  if (!q || !quickSearchEnabled()) {
    return { query: "", entries: [], elapsedMs: 0, totalIndexed: 0 };
  }
  const { signal } = options;
  const st = await QuickSearch.statusAsync();
  signal.throwIfAborted();
  if (st.state === "idle" || st.state === "standby") {
    QuickSearch.startIndex([]);
  }
  const dirArg = isNonDirectoryPath(options.dirHint) ? "" : options.dirHint;
  let res = await searchWithSignal(signal, q, "files", dirArg, 200);
  let fileHits = res.items.filter((h) => h.kind === "file" || h.kind === "folder");

  if (fileHits.length === 0 && !signal.aborted) {
    const latestSt = await QuickSearch.statusAsync();
    signal.throwIfAborted();
    if (res.totalIndexed === 0 && latestSt.state === "ready" && latestSt.indexedFiles > 0) {
      res = await searchWithSignal(signal, q, "files", dirArg, 200);
      fileHits = res.items.filter((h) => h.kind === "file" || h.kind === "folder");
    }
    if (
      fileHits.length === 0 &&
      (latestSt.state === "indexing" ||
        latestSt.state === "standby" ||
        latestSt.state === "idle") &&
      !signal.aborted
    ) {
      if (latestSt.state === "idle" || latestSt.state === "standby") {
        QuickSearch.startIndex([]);
      }
      options.onScheduleRetry();
    }
  }

  if (fileHits.length === 0) {
    return {
      query: q,
      entries: [],
      elapsedMs: res.elapsedMs,
      totalIndexed: res.totalIndexed,
    };
  }

  const stats = await FileSystem.statEntries(fileHits.map((h) => h.path));
  signal.throwIfAborted();
  const statMap = new Map<string, FileEntry>();
  for (const entry of stats) {
    statMap.set(entry.path.toLowerCase(), entry);
  }

  const entries: FileEntry[] = fileHits.map((h) => {
    const found = statMap.get(h.path.toLowerCase());
    if (found) return found;
    return {
      name: h.name,
      path: h.path,
      isDir: h.kind === "folder",
      size: 0,
      modifiedMs: 0,
      extension: h.extension,
      isHidden: false,
      kind: h.kind === "folder" ? "folder" : "file",
    };
  });

  return {
    query: q,
    entries,
    elapsedMs: res.elapsedMs,
    totalIndexed: res.totalIndexed,
  };
}
