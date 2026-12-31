import { expect, test } from "nsh/test";
import { selectPreviewer } from "./selectPreviewer";
import type { InstalledPlugin } from "./types";

function provider(id: string, priority: number): InstalledPlugin {
  return {
    id, installDir: "", enabled: true,
    manifest: { id, name: id, version: "1.0.0", runtime: "sidecar", entry: "worker.exe",
      contributes: { previewers: [{ id: "preview", extensions: ["demo"], priority }] } },
  };
}
test("preview ownership is deterministic across plugins and activation order", () => {
  const a = provider("official.a", 2);
  const b = provider("official.b", 2);
  const c = provider("official.c", 4);
  expect(selectPreviewer("demo", [a,b,c])?.plugin.id).toBe(c.id);
  c.enabled = false;
  expect(selectPreviewer("demo", [b,c,a])?.plugin.id).toBe(a.id);
  expect(selectPreviewer("demo", [a,b,c])?.plugin.id).toBe(a.id);
});

test("legacy and wildcard plugins cannot claim built-in table formats", () => {
  const plugin = provider("official.legacy", 1000);
  plugin.manifest.contributes!.previewers![0].extensions = ["csv", "tsv", "xlsx", "*"];
  expect(selectPreviewer(" .CSV ", [plugin])).toBeNull();
  expect(selectPreviewer("TSV", [plugin])).toBeNull();
  expect(selectPreviewer("xlsx", [plugin])?.plugin.id).toBe(plugin.id);
});
