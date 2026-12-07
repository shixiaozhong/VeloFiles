import { expect, test } from "nsh/test";
import type { FileEntry } from "explorer-fs";
import { computeBatchRenamePlan, DEFAULT_BATCH_RENAME_OPTIONS } from "./batchRename";

test("computes batch rename previews for replace, affix, numbering, case, and conflict detection", () => {
  const mk = (name: string): FileEntry => ({
    name,
    path: `C:\\tmp\\${name}`,
    isDir: false,
    isHidden: false,
    size: 10,
    modifiedMs: 1,
    extension: name.includes(".") ? name.split(".").pop() ?? "" : "",
    kind: "document",
  });
  const sample = [mk("Report_Alpha.txt"), mk("Report_Beta.txt")];

  const replaced = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "replace",
    find: "Report",
    replace: "Summary",
  });
  expect(replaced.errorCount).toBe(0);
  expect(replaced.changedCount).toBe(2);
  expect(replaced.items.map((i) => i.nextName)).toEqual([
    "Summary_Alpha.txt",
    "Summary_Beta.txt",
  ]);

  const affixed = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "affix",
    prefix: "2026_",
    suffix: "_v2",
  });
  expect(affixed.items.map((i) => i.nextName)).toEqual([
    "2026_Report_Alpha_v2.txt",
    "2026_Report_Beta_v2.txt",
  ]);

  const numbered = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "number",
    baseName: "Doc",
    startNumber: 5,
    padDigits: 3,
    separator: "-",
  });
  expect(numbered.items.map((i) => i.nextName)).toEqual(["Doc-005.txt", "Doc-006.txt"]);

  const cased = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "case",
    caseTransform: "kebab",
    newExtension: "md",
  });
  expect(cased.items.map((i) => i.nextName)).toEqual(["report-alpha.md", "report-beta.md"]);

  const duplicate = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "affix",
    prefix: "",
    suffix: "",
    find: "",
  });
  expect(duplicate.changedCount).toBe(0);

  const dupReplace = computeBatchRenamePlan([mk("a_1.txt"), mk("b_1.txt")], {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "replace",
    find: "a_",
    replace: "b_",
  });
  expect(dupReplace.errorCount).toBe(2);
  expect(dupReplace.items[0].status).toBe("conflict");

  const invalid = computeBatchRenamePlan(sample, {
    ...DEFAULT_BATCH_RENAME_OPTIONS,
    mode: "affix",
    prefix: "bad:",
    suffix: "",
  });
  expect(invalid.errorCount).toBe(2);
  expect(invalid.items[0].status).toBe("invalid");
});
