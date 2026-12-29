import { expect, test } from "nsh/test";
import { trustedRecord } from "./official";

test("requires a verified official signature and a single official plugin name", () => {
  const record = { id: "official.file-preview-pack", verifiedOfficial: true, publisher: "VeloFiles" };
  expect(trustedRecord(record)).toBe(true);
  expect(trustedRecord({ ...record, verifiedOfficial: false })).toBe(false);
  for (const id of ["team.demo", "official.", "official.demo.other", "official.a--b", "Official.demo"]) {
    expect(trustedRecord({ ...record, id })).toBe(false);
  }
});
