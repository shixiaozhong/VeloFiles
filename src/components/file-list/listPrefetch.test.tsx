import { expect, test } from "nsh/test";
import type { FileEntry } from "explorer-fs";
import { collectEntriesInRange } from "./listPrefetch";

function makeEntry(name: string): FileEntry {
  return {
    name,
    path: `C:\\demo\\${name}`,
    isDir: false,
    size: 100,
    modifiedMs: 1000,
    extension: "txt",
    kind: "document",
    isHidden: false,
    hasCustomIcon: false,
  };
}

test("collectEntriesInRange clamps bounds, skips headers, flattens multi-item rows, and respects maxEntries", () => {
  const rows = [
    { kind: "group" as const, items: [] as FileEntry[] },
    { kind: "items" as const, items: [makeEntry("a.png"), makeEntry("b.png")] },
    { kind: "items" as const, items: [makeEntry("c.mp4"), makeEntry("d.svg")] },
    { kind: "items" as const, items: [makeEntry("e.txt")] },
  ];
  const source = {
    length: rows.length,
    at: (i: number) => rows[i],
  };

  // Clamps out-of-bounds first/last and skips group headers cleanly
  const all = collectEntriesInRange(source, -5, 99, (r) => (r.kind === "items" ? r.items : null));
  expect(all.map((e) => e.name)).toEqual(["a.png", "b.png", "c.mp4", "d.svg", "e.txt"]);

  // Respects sub-range and maxEntries cap
  const capped = collectEntriesInRange(
    source,
    1,
    3,
    (r) => (r.kind === "items" ? r.items : null),
    3,
  );
  expect(capped.map((e) => e.name)).toEqual(["a.png", "b.png", "c.mp4"]);

  // Empty source returns empty array without throwing
  expect(collectEntriesInRange({ length: 0, at: () => rows[0] }, 0, 5, () => null)).toEqual([]);
});
