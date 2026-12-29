import { primeDomainFixtures } from "../../tests/fixtures/plugins";
primeDomainFixtures();
// Unit tests for Smart Collections (`smart://`) store, validation, CRUD, and Rust query execution.
import { expect, test } from "nsh/test";
import { deletePluginFixture } from "../../tests/testHelpers";
import { PluginHost } from "plugin-host";
import { installPluginFromArchive, pluginsHydrated, refreshInstalledPlugins, setPluginEnabled } from "./plugins";
import { smartCollectionsEnabled } from "../../plugins/smart-collections/ui/provider";
import { FileSystem } from "explorer-fs";
import { buildDefaultSmartCollections } from "../../plugins/smart-collections/ui/smartCollections";
import { createDefaultCondition, sanitizeCondition, sizeInput, sizePatch, formatSmartCollectionSummary, nextConditionId, sortConditionsSelectedFirst } from "../../shared/rules/conditions";
import { createSmartCollection, deleteSmartCollection, duplicateSmartCollection, executeSmartCollectionQuery, getSmartCollection, isSmartView, setSmartCollectionsForTest, smartCollections, smartIdFromPath, smartQueryMetaFor, smartViewPath, updateSmartCollection, validateSmartCollectionDraft } from "../../plugins/smart-collections/ui/smartCollections";

async function withProvider(run: () => Promise<void>) {
  const dir = makeTempFixture("plugins");
  await pluginsHydrated;
  PluginHost.setPluginsDirOverride(dir);
  try {
    await refreshInstalledPlugins();
    const asset = PluginHost.findLocalPluginAsset(
      `official.smart-collections-${PluginHost.platformArchKey()}.vfplugin`,
    );
    expect(asset).not.toBeNull();
    const plugin = await installPluginFromArchive(asset!, null, undefined, "official.smart-collections");
    expect(plugin.manifest.official).toBe(true);
    await setPluginEnabled(plugin.id, true);
    await run();
  } finally {
    PluginHost.stopService("official.smart-collections");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(dir);
  }
}

function makeTempFixture(tag: string): string {
  const base = FileSystem.currentDir();
  const name = `.smart_unit_${tag}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  return FileSystem.createDir(base, name);
}

test("smartViewPath / isSmartView / smartIdFromPath round-trip", () => {
  const p = smartViewPath("preset-installers");
  expect(p).toBe("smart://preset-installers");
  expect(isSmartView(p)).toBe(true);
  expect(isSmartView("C:\\Users")).toBe(false);
  expect(smartIdFromPath(p)).toBe("preset-installers");
  expect(smartIdFromPath("smart://")).toBe(null);
  expect(smartIdFromPath("tag://red")).toBe(null);
});

test("buildDefaultSmartCollections produces 5 valid starter presets", () => {
  const defaults = buildDefaultSmartCollections();
  expect(defaults.length).toBe(5);
  for (const col of defaults) {
    expect(col.roots.length).toBeGreaterThan(0);
    expect(col.conditions.length).toBeGreaterThan(0);
    expect(formatSmartCollectionSummary(col).length).toBeGreaterThan(0);
  }
});

test("validateSmartCollectionDraft enforces name, roots, extensions, and regex syntax", () => withProvider(async () => {
  const cur = FileSystem.currentDir();
  expect(
    await validateSmartCollectionDraft({
      name: "  ",
      icon: "sparkles",
      roots: [cur],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [],
    }),
  ).not.toBe(null);

  expect(
    await validateSmartCollectionDraft({
      name: "No Roots",
      icon: "sparkles",
      roots: [],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [],
    }),
  ).not.toBe(null);

  expect(
    await validateSmartCollectionDraft({
      name: "Bad Regex",
      icon: "sparkles",
      roots: [cur],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [{ id: nextConditionId(), field: "name", op: "regex", value: "[unclosed" }],
    }),
  ).not.toBe(null);

  expect(
    await validateSmartCollectionDraft({
      name: "Valid Regex",
      icon: "sparkles",
      roots: [cur],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [{ id: nextConditionId(), field: "name", op: "regex", value: "^report_\\d+\\.pdf$" }],
    }),
  ).toBe(null);
}));

test("collection editor rejects ineffective conditions but accepts zero thresholds", async () => {
  const base = {
    name: "Documents", icon: "sparkles" as const, roots: [FileSystem.currentDir()],
    recursive: false, maxDepth: 1, matchMode: "any" as const,
  };
  const pdf = { id: "pdf", field: "extension" as const, op: "in" as const, value: "pdf" };
  const blank = { id: "blank", field: "name" as const, op: "contains" as const, value: "  " };
  expect(await validateSmartCollectionDraft({ ...base, conditions: [pdf, blank] })).not.toBe(null);
  expect(await validateSmartCollectionDraft({
    ...base, conditions: [{ id: "zero", field: "size", op: "lte", value: "", numberValue: 0 }],
  })).toBe(null);
  expect(await validateSmartCollectionDraft({
    ...base, selectConditions: true, conditions: [pdf, { ...blank, enabled: false }],
  })).toBe(null);
});

test("CRUD operations and executeSmartCollectionQuery match real files across multiple roots", () => withProvider(async () => {
  const fixture = makeTempFixture("crud");
  try {
    const dirA = FileSystem.createDir(fixture, "alpha");
    const dirB = FileSystem.createDir(fixture, "beta");
    FileSystem.writeTextFile(`${dirA}\\invoice_2026.pdf`, "pdf-content-12345");
    FileSystem.writeTextFile(`${dirA}\\notes.txt`, "hello");
    FileSystem.writeTextFile(`${dirB}\\invoice_2025.pdf`, "pdf-older");
    FileSystem.writeTextFile(`${dirB}\\gear.stl`, "solid gear");

    setSmartCollectionsForTest([]);
    const created = createSmartCollection({
      name: "Invoices",
      icon: "file-text",
      roots: [dirA, dirB],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [
        { id: nextConditionId(), field: "name", op: "regex", value: "^invoice_\\d{4}\\.pdf$" },
      ],
    });

    expect(smartCollections().length).toBe(1);
    expect(getSmartCollection(created.id)?.name).toBe("Invoices");

    const listing = await executeSmartCollectionQuery(created.id, false);
    const names = listing.entries.map((e) => e.name).sort();
    expect(names).toEqual(["invoice_2025.pdf", "invoice_2026.pdf"]);
    expect(smartQueryMetaFor(created.id)?.matchCount).toBe(2);

    // Update condition to match STL extension instead
    updateSmartCollection(created.id, {
      name: "3D Parts",
      icon: "box",
      roots: [dirA, dirB],
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [{ id: nextConditionId(), field: "extension", op: "in", value: "stl" }],
    });
    const listing2 = await executeSmartCollectionQuery(created.id, false);
    expect(listing2.entries.map((e) => e.name)).toEqual(["gear.stl"]);

    // Duplicate & delete
    const copy = duplicateSmartCollection(created.id);
    expect(copy).toBeDefined();
    expect(smartCollections().length).toBe(2);
    expect(deleteSmartCollection(created.id)).toBe(true);
    expect(deleteSmartCollection(copy!.id)).toBe(true);
    expect(smartCollections().length).toBe(0);
  } finally {
    FileSystem.deleteEntries([fixture]);
  }
}));

test("selectConditions matches only checked conditions using matchMode and sorts checked first", () => withProvider(async () => {
  const fixture = makeTempFixture("select-conds");
  try {
    FileSystem.writeTextFile(`${fixture}\\alpha.pdf`, "a");
    FileSystem.writeTextFile(`${fixture}\\beta.txt`, "b");
    FileSystem.writeTextFile(`${fixture}\\gamma.stl`, "c");

    const sorted = sortConditionsSelectedFirst([
      { id: "c1", field: "extension", op: "in", value: "stl", enabled: false },
      { id: "c2", field: "extension", op: "in", value: "pdf", enabled: true },
      { id: "c3", field: "name", op: "contains", value: "beta", enabled: false },
      { id: "c4", field: "name", op: "contains", value: "alpha", enabled: true },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(["c2", "c4", "c1", "c3"]);

    // Rejects when selectConditions is on but 0 conditions are checked
    expect(
      await validateSmartCollectionDraft({
        name: "Empty Checked",
        icon: "sparkles",
        roots: [fixture],
        recursive: false,
        maxDepth: 1,
        matchMode: "all",
        selectConditions: true,
        conditions: [{ id: "u1", field: "extension", op: "in", value: "pdf", enabled: false }],
      }),
    ).not.toBe(null);

    setSmartCollectionsForTest([]);
    const col = createSmartCollection({
      name: "Selected Subset",
      icon: "sparkles",
      roots: [fixture],
      recursive: false,
      maxDepth: 1,
      matchMode: "any",
      selectConditions: true,
      conditions: [
        { id: "u1", field: "extension", op: "in", value: "stl", enabled: false },
        { id: "u2", field: "extension", op: "in", value: "pdf", enabled: true },
        { id: "u3", field: "extension", op: "in", value: "txt", enabled: true },
      ],
    });
    // Saved list automatically puts checked conditions first
    expect(col.conditions.map((c) => c.id)).toEqual(["u2", "u3", "u1"]);

    // Only checked pdf + txt match (stl is unchecked -> ignored)
    const res = await executeSmartCollectionQuery(col.id, false);
    expect(res.entries.map((e) => e.name).sort()).toEqual(["alpha.pdf", "beta.txt"]);
  } finally {
    FileSystem.deleteEntries([fixture]);
  }
}));

test("disabling the provider blocks queries and keeps collections available after re-enabling", () => withProvider(async () => {
  const preset = buildDefaultSmartCollections()[0];
  setSmartCollectionsForTest([{ ...preset, roots: [FileSystem.currentDir()], recursive: false }]);
  await setPluginEnabled("official.smart-collections", false);
  expect(smartCollectionsEnabled()).toBe(false);
  let blocked = false;
  try {
    await executeSmartCollectionQuery(preset.id, false);
  } catch {
    blocked = true;
  }
  expect(blocked).toBe(true);
  await setPluginEnabled("official.smart-collections", true);
  expect(smartCollectionsEnabled()).toBe(true);
  const listing = await executeSmartCollectionQuery(preset.id, false);
  expect(listing.path).toBe(smartViewPath(preset.id));
}));

test("leaving a pane cancels its query without exhausting other readers", () => withProvider(async () => {
  const root = makeTempFixture("cancel");
  try {
    FileSystem.writeTextFile(root + "\\only.txt", "data");
    setSmartCollectionsForTest([]);
    const col = createSmartCollection({
      name: "Concurrent", icon: "sparkles", roots: [root], recursive: false,
      maxDepth: 1, matchMode: "all",
      conditions: [{ id: "txt", field: "extension", op: "in", value: "txt" }],
    });
    // The first check admits the request. The pane is gone before the first poll.
    let checks = 0;
    const cancelled = executeSmartCollectionQuery(col.id, false, () => ++checks === 1)
      .then(() => false, () => true);
    const readers = Array.from({ length: 12 }, () => executeSmartCollectionQuery(col.id, false));
    expect(await cancelled).toBe(true);
    expect(checks).toBeGreaterThan(1);
    const results = await Promise.all(readers);
    expect(results.every((r) => r.entries.length === 1 && r.entries[0].name === "only.txt")).toBe(true);
    expect(smartQueryMetaFor(col.id)?.error).toBe(null);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("both size editors retain the chosen unit across clearing, zero, decimals and reload", () => {
  const initial = createDefaultCondition("size");
  expect(sizeInput(initial)).toEqual({ amount: "100", unit: "MB" });
  for (const unit of ["MB", "GB", "KB"] as const) {
    const cleared = { ...initial, ...sizePatch("", unit) };
    expect(sizeInput(cleared)).toEqual({ amount: "", unit });
    for (const amount of ["0", "0.5", "20", "1024", "1."]) {
      const typed = { ...cleared, ...sizePatch(amount, sizeInput(cleared).unit) };
      expect(typed.numberValue).toBe(sizePatch(amount, unit).numberValue);
      const saved = sanitizeCondition(JSON.parse(JSON.stringify(typed)))!;
      expect(sizeInput(saved)).toEqual({ amount, unit });
    }
  }
  expect(sizePatch("20", "MB").numberValue).toBe(20 * 1024 * 1024);
});
