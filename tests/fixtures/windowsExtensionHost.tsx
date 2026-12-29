import { mount, Text } from "nsh";
import { Application, Window } from "nsh/desktop";
import { Extensions } from "nsh/extensions";
import { readFile, writeFile } from "fs/promises";

// This small packaged host exercises the real NSH loader, separate from the
// headless UI fixtures. The PowerShell test injects its temporary directory.
const root = "__TEST_ROOT__/";
mount(() => <Window id="probe"><Text>Extension check</Text></Window>);

async function check() {
  const active = new Map<string, number>();
  let generation = 0;
  // Simulate an old session which left a now-disabled package in the NSH cache.
  const cached = Extensions.list();
  for (const entry of cached) await Extensions.uninstall(entry.id);
  await Extensions.activate({
    version: "1.0",
    register(id: string, setup: (api: object) => void) {
      const current = ++generation;
      function mark() { active.set(id, current); }
      function contribute(features: {
        start?(): void;
        preview?: { options(): { maxTris?: number } };
        folder?: { title(): string };
      }) {
        if (id === "official.file-preview-pack") {
          features.start?.();
          if (features.preview?.options().maxTris !== 150000) {
            throw new Error("Packaged preview did not read SDK settings");
          }
        }
        if (id === "official.smart-collections" && !features.folder?.title()) {
          throw new Error("Packaged folder title missing");
        }
        mark();
      }
      setup({
        id, contribute, theme: {}, i18n: {}, services: { provide() {} },
        ui: { controls: {}, registerSettings: mark, registerToolbar: mark, registerContextMenu: mark, registerView: mark },
        settings: { read: () => ({ detail: "fast" }) },
      });
      return () => { if (active.get(id) === current) active.delete(id); };
    },
  });
  if (generation || Extensions.list().length) throw new Error("Disabled UI was activated");
  if (cached.length) {
    const result = await Extensions.install(await readFile(root + "batch-number.nshpkg"));
    if (!result.ok || !active.has("official.batch-number")) throw new Error("Re-enable after restart failed");
    await Extensions.uninstall(result.id);
    return "PASS";
  }
  const names: string[] = ["__PLUGINS__"];
  for (const name of names) {
    const id = "official." + name;
    const result = await Extensions.install(await readFile(root + name + ".nshpkg"));
    if (!result.ok || !active.has(id)) throw new Error(name + " did not activate: " + result.error);
    if (name === "image-tools") {
      const first = active.get(id);
      const upgrade = await Extensions.install(await readFile(root + "upgrade.nshpkg"));
      if (!upgrade.ok || !active.has(id) || first === active.get(id)) throw new Error("Upgrade: " + upgrade.error);
      const bad = await Extensions.install(await readFile(root + "broken.nshpkg"));
      if (bad.ok || !Extensions.list().some((e) => e.id === result.id && e.build === 2)) {
        throw new Error("Failed upgrade did not restore build 2");
      }
    }
    await Extensions.uninstall(result.id);
    if (active.size || Extensions.list().some((e) => e.id === result.id)) throw new Error("Cleanup failed: " + name);
    // Re-enabling keeps the original signed package and its rollback floor.
    const file = name === "image-tools" ? "upgrade" : name;
    const again = await Extensions.install(await readFile(root + file + ".nshpkg"));
    if (!again.ok || !active.has(id)) throw new Error("Re-enable " + name + ": " + again.error);
    await Extensions.uninstall(again.id);
    if (active.size) throw new Error("Second cleanup failed: " + name);
  }
  const seed = await Extensions.install(await readFile(root + "batch-number.nshpkg"));
  if (!seed.ok) throw new Error("Could not seed runtime cache");
  return "SEEDED";
}

void check().catch((e) => "FAIL " + String(e))
  .then((s) => writeFile(root + "result.log", s)).finally(() => Application.quit());
