import { expect, test } from "nsh/test";
import type { FileEntry } from "explorer-fs";
import {
  buildGroupedFlatEntries,
  flatViewEntryDepth,
  groupFlatEntriesByFolder,
  relativeParentPath,
} from "./flatView";

function entry(
  path: string,
  opts: Partial<Pick<FileEntry, "isDir" | "size" | "modifiedMs">> = {},
): FileEntry {
  const parts = path.replace(/\//g, "\\").split("\\");
  const name = parts[parts.length - 1] ?? path;
  const isDir = Boolean(opts.isDir);
  const dot = isDir ? -1 : name.lastIndexOf(".");
  return {
    name,
    path,
    isDir,
    isHidden: false,
    size: isDir ? 0 : (opts.size ?? 100),
    modifiedMs: opts.modifiedMs ?? 1_700_000_000_000,
    extension: dot >= 0 ? name.slice(dot + 1).toLowerCase() : "",
    kind: isDir ? "folder" : "file",
  };
}

test("relativeParentPath and flatViewEntryDepth compute nested folder locations", () => {
  const root = "D:\\Projects\\Demo";
  expect(relativeParentPath(root, "D:\\Projects\\Demo\\index.ts")).toBe("");
  expect(flatViewEntryDepth(root, "D:\\Projects\\Demo\\index.ts")).toBe(0);

  expect(relativeParentPath(root, "D:\\Projects\\Demo\\PSD\\cover.psd")).toBe("PSD");
  expect(flatViewEntryDepth(root, "D:\\Projects\\Demo\\PSD\\cover.psd")).toBe(1);

  expect(relativeParentPath(root, "d:/projects/demo/output/2026/a.png")).toBe("output\\2026");
  expect(flatViewEntryDepth(root, "d:/projects/demo/output/2026/a.png")).toBe(2);
});

test("buildGroupedFlatEntries nests children under their parent folders in DFS order", () => {
  const root = "D:\\Work";
  const items = [
    entry("D:\\Work\\catch.png"),
    entry("D:\\Work\\PSD", { isDir: true }),
    entry("D:\\Work\\output", { isDir: true }),
    entry("D:\\Work\\output\\sub", { isDir: true }),
    entry("D:\\Work\\output\\sub\\deep.png"),
    entry("D:\\Work\\output\\hero.png"),
    entry("D:\\Work\\PSD\\banner.psd"),
  ];

  const { entries, depths } = buildGroupedFlatEntries(root, items, "name", "asc", "");
  expect(entries.map((e) => e.name)).toEqual([
    "output",
    "sub",
    "deep.png",
    "hero.png",
    "PSD",
    "banner.psd",
    "catch.png",
  ]);
  expect(depths.get("d:\\work\\output")).toBe(0);
  expect(depths.get("d:\\work\\output\\sub")).toBe(1);
  expect(depths.get("d:\\work\\output\\sub\\deep.png")).toBe(2);
  expect(depths.get("d:\\work\\output\\hero.png")).toBe(1);
  expect(depths.get("d:\\work\\psd")).toBe(0);
  expect(depths.get("d:\\work\\psd\\banner.psd")).toBe(1);
  expect(depths.get("d:\\work\\catch.png")).toBe(0);
});

test("buildGroupedFlatEntries preserves ancestor folders when filtering by search query", () => {
  const root = "D:\\Work";
  const items = [
    entry("D:\\Work\\other.txt"),
    entry("D:\\Work\\output", { isDir: true }),
    entry("D:\\Work\\output\\sub", { isDir: true }),
    entry("D:\\Work\\output\\sub\\target.psd"),
    entry("D:\\Work\\output\\ignored.png"),
  ];

  const { entries } = buildGroupedFlatEntries(root, items, "name", "asc", "target");
  expect(entries.map((e) => e.name)).toEqual(["output", "sub", "target.psd"]);
});

test("groupFlatEntriesByFolder groups files by relative directory with root first", () => {
  const root = "D:\\Work";
  const items = [
    entry("D:\\Work\\PSD", { isDir: true }),
    entry("D:\\Work\\PSD\\a.psd"),
    entry("D:\\Work\\output", { isDir: true }),
    entry("D:\\Work\\output\\b.png"),
    entry("D:\\Work\\root.txt"),
  ];

  const groups = groupFlatEntriesByFolder(root, items);
  expect(groups.map((g) => g.label)).toEqual(["Work", "output", "PSD"]);
  expect(groups[0].items.map((e) => e.name)).toEqual(["root.txt"]);
  expect(groups[1].items.map((e) => e.name)).toEqual(["b.png"]);
  expect(groups[2].items.map((e) => e.name)).toEqual(["a.psd"]);
});
