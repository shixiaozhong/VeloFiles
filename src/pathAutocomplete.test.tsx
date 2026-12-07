import { expect, test } from "nsh/test";
import type { FileEntry } from "explorer-fs";
import { computeTabCompletion, filterDirSuggestions, parsePathDraft } from "./pathAutocomplete";

test("parses path drafts and computes autocomplete suggestions and Tab completions", () => {
  expect(parsePathDraft("C:")).toEqual({ kind: "drives", prefix: "c:" });
  expect(parsePathDraft("C:\\")).toEqual({ kind: "dir", dir: "C:\\", prefix: "" });
  expect(parsePathDraft("F:\\repos\\nsh")).toEqual({
    kind: "dir",
    dir: "F:\\repos",
    prefix: "nsh",
  });

  const mk = (name: string, isDir: boolean): FileEntry => ({
    name,
    path: `F:\\root\\${name}`,
    isDir,
    isHidden: false,
    size: 0,
    modifiedMs: 1,
    extension: "",
    kind: isDir ? "folder" : "file",
  });

  const entries = [
    mk("alpha-file.txt", false),
    mk("alpha-two", true),
    mk("alpha-one", true),
    mk("beta-alpha", true),
  ];
  const matched = filterDirSuggestions(entries, "alp");
  expect(matched.map((s) => s.label)).toEqual(["alpha-one", "alpha-two", "beta-alpha"]);

  expect(computeTabCompletion("F:\\root\\alp", matched, -1)).toBe("F:\\root\\alpha-");

  const unique = filterDirSuggestions(entries, "bet");
  expect(computeTabCompletion("F:\\root\\bet", unique, -1)).toBe("F:\\root\\beta-alpha\\");

  expect(computeTabCompletion("F:\\root\\alp", matched, 1)).toBe("F:\\root\\alpha-two\\");
});
