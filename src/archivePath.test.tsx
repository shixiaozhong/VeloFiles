import { expect, test } from "nsh/test";
import {
  archiveViewPath,
  buildArchiveBreadcrumbs,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  parentArchiveViewPath,
  parseArchiveViewPath,
} from "./archivePath";

test("parses virtual archive paths, parent navigation, and breadcrumbs", () => {
  expect(isBrowsableArchivePath("F:\\models\\part.3MF")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.7z")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.tar.gz")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.tgz")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.tar.bz2")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.tar.xz")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.tar.zst")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\data.rar")).toBe(true);
  expect(isBrowsableArchivePath("F:\\packs\\single.gz")).toBe(false);
  expect(is3mfPath("F:\\models\\part.3MF")).toBe(true);

  const rootUri = archiveViewPath("F:\\packs\\demo.zip");
  expect(rootUri).toBe("archive://F:\\packs\\demo.zip");
  expect(isArchiveView(rootUri)).toBe(true);
  expect(parseArchiveViewPath(rootUri)).toEqual({
    archivePath: "F:\\packs\\demo.zip",
    innerPath: "",
  });

  const subUri = archiveViewPath("F:\\packs\\demo.zip", "/src\\nested/");
  expect(subUri).toBe("archive://F:\\packs\\demo.zip|src/nested");
  expect(parseArchiveViewPath(subUri)).toEqual({
    archivePath: "F:\\packs\\demo.zip",
    innerPath: "src/nested",
  });

  expect(parentArchiveViewPath(subUri, "F:\\packs")).toBe(
    "archive://F:\\packs\\demo.zip|src",
  );
  expect(parentArchiveViewPath("archive://F:\\packs\\demo.zip|src", "F:\\packs")).toBe(
    "archive://F:\\packs\\demo.zip",
  );
  expect(parentArchiveViewPath(rootUri, "F:\\packs")).toBe("F:\\packs");

  const crumbs = buildArchiveBreadcrumbs("F:\\packs\\demo.3mf", "Metadata/plates", [
    { label: "F:", path: "F:\\" },
    { label: "packs", path: "F:\\packs" },
  ]);
  expect(crumbs.map((c) => c.label)).toEqual(["F:", "packs", "demo.3mf", "Metadata", "plates"]);
  expect(crumbs[2].path).toBe("archive://F:\\packs\\demo.3mf");
  expect(crumbs[4].path).toBe("archive://F:\\packs\\demo.3mf|Metadata/plates");
});
