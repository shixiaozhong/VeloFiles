import { primeDomainFixtures } from "../../tests/fixtures/plugins";
primeDomainFixtures();
// Unit tests for Auto-Tidy template expansion, Dry-Run planning, execution, and atomic Ctrl+Z batch undo/redo.
import { confirmedTidyPaths, moveTidyFile } from "../../plugins/smart-organize/ui/tidyIdentity";
import { reservePaths } from "./pathConflicts";
import { pushUndo } from "./actionsHistory";
import { calculateFolderSizes, cleanupFolderSizeJobs, clearFolderSizeCache, folderSizeFor } from "./folderSizes";
import { OsShell } from "os-shell";
import { stopDirWatchers, syncDirWatchers } from "./directoryWatch";
import { setTidyAutoWatchDebounceSec } from "../../plugins/smart-organize/ui/tidySettings";
import { draftItem, finalizeTidyItems, resolveTidyDestinations } from "../../plugins/smart-organize/ui/tidyPlan";
import { createDefaultCondition, sizePatch, type SmartCondition } from "../../shared/rules/conditions";
import { organizerQuery, scanOrganizer, tidyTagsMatch } from "../../plugins/smart-organize/ui/tidyQuery";
import { addTagToPaths, tagsVersion } from "./tags";
import { actionToStepDraft, stepDraftToAction } from "../../plugins/smart-organize/ui/tidyActionEditor";
import { applyTidyTags, replayTidyFiles } from "../../plugins/smart-organize/ui/tidyReplay";
import { closeTidyDryRunDialog, commitTidyDryRunDialog, createTidyDryRunSelection, openTidyDryRunForFolder, tidyDryRunDialog, type TidyRule, type TidyRunLogEntry } from "../../plugins/smart-organize/ui/tidyRules";
import { withQuerySlot } from "../../shared/rules/smartQueryService";
import { inSmartScope } from "../../shared/rules/smartScope";
import { expect, test } from "nsh/test";
import { deletePluginFixture } from "../../tests/testHelpers";
import { FileSystem, type FileEntry } from "explorer-fs";
import { autoWatchTargets, clearTidyAuditLog, createTidyRule, detectTidyRuleCycle, executeTidyPlan, exportSmartRulesJson, importSmartRulesJson, planFolderTidy, previewImportAutoWatchConflicts, previewSmartRulesJson, reorderTidyRule, rollbackTidyAuditEntry, setTidyRulesForTest, tidyAuditLog, tidyRules, toggleTidyRuleAutoWatch, toggleTidyRuleEnabled, validateTidyRuleDraft } from "../../plugins/smart-organize/ui/tidyRules";
import { canRedo, clearTagsOnPaths, dismissNotice, hasTag, redoLastAction, toasts, undoLastAction } from "./index";
import { createSmartCollection, setSmartCollectionsForTest, smartCollections } from "../../plugins/smart-collections/ui/smartCollections";
import { flushAutoWatchFolderNow, stopTidyAutoWatch } from "../../plugins/smart-organize/ui/tidyWatch";
import { isTempDownloadEntry, resolveTidyDestDir, resolveTidyRenameTarget } from "../../plugins/smart-organize/ui/tidyTemplates";
import { setTidyAutoWatchEnabled, setTidyAutoWatchNotify } from "../../plugins/smart-organize/ui/tidySettings";
import { tidyEnabled } from "../../plugins/smart-organize/ui/provider";

import { PluginHost } from "plugin-host";
import {
  getMatchingPluginActions,
  installPluginFromArchive,
  invokePluginAction,
  pluginsHydrated,
  refreshInstalledPlugins,
  setPluginEnabled,
  setPluginSettingValue,
} from "./plugins";

async function withProvider(run: () => Promise<void>) {
  const dir = makeTempFixture("plugins");
  await pluginsHydrated;
  PluginHost.setPluginsDirOverride(dir);
  try {
    await refreshInstalledPlugins();
    const asset = PluginHost.findLocalPluginAsset(
      `official.smart-organize-${PluginHost.platformArchKey()}.vfplugin`,
    );
    expect(asset).not.toBeNull();
    const plugin = await installPluginFromArchive(asset!, null, undefined, "official.smart-organize");
    expect(plugin.manifest.official).toBe(true);
    await setPluginEnabled(plugin.id, true);
    expect(tidyEnabled()).toBe(true);
    await run();
  } finally {
    stopTidyAutoWatch();
    PluginHost.stopService("official.smart-organize");
    PluginHost.setPluginsDirOverride(null);
    await refreshInstalledPlugins();
    await deletePluginFixture(dir);
  }
}

function makeTempFixture(tag: string): string {
  const base = FileSystem.currentDir();
  return FileSystem.createDir(
    base,
    `.tidy_unit_${tag}_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
  );
}

test("template resolvers expand date/category/ext/name tokens and skip temp downloads", () => {
  const sample: FileEntry = {
    name: "invoice.pdf",
    path: "C:\\Downloads\\invoice.pdf",
    isDir: false,
    isHidden: false,
    size: 1024,
    modifiedMs: Date.UTC(2026, 11, 13, 12, 0, 0),
    extension: "pdf",
    kind: "document",
  };
  expect(resolveTidyDestDir("{category}\\{year}-{month}", sample, "C:\\Downloads")).toBe(
    "C:\\Downloads\\Documents\\2026-12",
  );
  expect(resolveTidyDestDir("\\\\nas.example\\share\\{category}", sample, "C:\\")).toBe("\\\\nas.example\\share\\Documents");
  expect(resolveTidyDestDir("D:\\", sample, "C:\\")).toBe("D:\\");
  expect(inSmartScope("C:\\a\\b.txt", "C:\\a", 1)).toBe(true);
  expect(inSmartScope("C:\\ab\\b.txt", "C:\\a", 1)).toBe(false);
  expect(inSmartScope("C:\\a\\sub\\b.txt", "C:\\a", 1)).toBe(false);
  expect(inSmartScope("C:\\a\\..\\b.txt", "C:\\a", 3)).toBe(false);
  const now = new Date();
  const nowYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const nowYmd = `${nowYm}-${String(now.getDate()).padStart(2, "0")}`;
  const oldSample: FileEntry = { ...sample, modifiedMs: Date.UTC(2020, 0, 5, 12, 0, 0) };
  expect(resolveTidyDestDir("{nowYear}-{nowMonth}", oldSample, "C:\\Downloads")).toBe(
    `C:\\Downloads\\${nowYm}`,
  );
  expect(resolveTidyDestDir("D:\\Archive\\{nowYear}-{nowMonth}-{nowDay}", oldSample, "C:\\Downloads")).toBe(
    `D:\\Archive\\${nowYmd}`,
  );
  expect(resolveTidyRenameTarget("{year}-{month}_{name}", sample)).toBe("2026-12_invoice.pdf");

  const tempEntry: FileEntry = {
    ...sample,
    name: "bigfile.zip.crdownload",
    extension: "crdownload",
    kind: "file",
  };
  expect(isTempDownloadEntry(tempEntry)).toBe(true);
  expect(isTempDownloadEntry(sample)).toBe(false);
});

test("template expansion treats dollar sequences and token-like file names literally", () => {
  const root = "C:\\Inbox";
  for (const stem of ["A$&B", "100$$", "$'", "$`", "x{filename}"]) {
    const entry = { name: stem + ".pdf", isDir: false, modifiedMs: 1 } as FileEntry;
    expect(resolveTidyRenameTarget("done_{name}", entry)).toBe("done_" + entry.name);
    expect(resolveTidyDestDir("{NaMe}\\{filename}", entry, root)).toBe(root + "\\" + stem + "\\" + entry.name);
  }
  const entry = { name: "test.$&", isDir: false, modifiedMs: 1 } as FileEntry;
  expect(resolveTidyDestDir("{ext}", entry, root)).toBe(root + "\\$&");
});

test("explicit extension tokens do not stack rename prefixes or suffixes", () => {
  const entry = pdfEntry("C:\\Downloads\\invoice.v2.pdf");
  for (const [template, expected] of [
    ["done_{name}.{ext}", "done_invoice.v2.pdf"],
    ["{name}_done.{EXT}", "invoice.v2_done.pdf"],
    ["done_{name}_ok.{ext}", "done_invoice.v2_ok.pdf"],
  ]) {
    const name = resolveTidyRenameTarget(template, entry);
    expect(name).toBe(expected);
    expect(resolveTidyRenameTarget(template, { ...entry, name })).toBe(expected);
  }
});

test("validateTidyRuleDraft enforces folder, name, destination, and regex validity", () => withProvider(async () => {
  const dir = FileSystem.currentDir();
  expect(
    await validateTidyRuleDraft({
      name: "",
      enabled: true,
      targetFolder: dir,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [],
      action: { kind: "move", destTemplate: "Images", conflictPolicy: "keepBoth" },
    }),
  ).not.toBe(null);

  expect(
    await validateTidyRuleDraft({
      name: "Bad Move",
      enabled: true,
      targetFolder: dir,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [],
      action: { kind: "move", destTemplate: "   ", conflictPolicy: "keepBoth" },
    }),
  ).not.toBe(null);

  expect(
    await validateTidyRuleDraft({
      name: "Good Rule",
      enabled: true,
      targetFolder: dir,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "c1", field: "name", op: "regex", value: "^photo_\\d+\\.png$" }],
      action: { kind: "move", destTemplate: "{category}", conflictPolicy: "keepBoth" },
    }),
  ).toBe(null);
}));

test("planFolderTidy + executeTidyPlan moves, renames, tags atomically and Ctrl+Z undoes everything cleanly", () => withProvider(async () => {
  const fixture = makeTempFixture("atomic");
  try {
    const installerPath = `${fixture}\\setup.exe`;
    const photoPath = `${fixture}\\vacation.png`;
    const notePath = `${fixture}\\important.txt`;
    const downloadingPath = `${fixture}\\archive.zip.crdownload`;
    FileSystem.writeTextFile(installerPath, "mz");
    FileSystem.writeTextFile(photoPath, "png");
    FileSystem.writeTextFile(notePath, "notes");
    FileSystem.writeTextFile(downloadingPath, "partial");

    setTidyRulesForTest([]);
    createTidyRule({
      name: "Move Installers",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "c1", field: "extension", op: "in", value: "exe" }],
      action: { kind: "move", destTemplate: "Installers", conflictPolicy: "keepBoth" },
    });
    createTidyRule({
      name: "Rename Photos",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "c2", field: "extension", op: "in", value: "png" }],
      action: { kind: "rename", nameTemplate: "pic_{name}" },
    });
    createTidyRule({
      name: "Tag Notes",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "any",
      conditions: [
        { id: "c3", field: "extension", op: "in", value: "txt" },
        { id: "c4", field: "name", op: "contains", value: "archive" },
      ],
      action: { kind: "tag", color: "green" },
    });

    const plan = await planFolderTidy(fixture);
    expect(plan.items.length).toBe(3);
    expect(plan.skippedTempCount).toBe(1);

    const res = await executeTidyPlan(plan);
    expect(res.appliedCount).toBe(3);
    expect(res.movedCount).toBe(1);
    expect(res.renamedCount).toBe(1);
    expect(res.taggedCount).toBe(1);
    expect(res.undoable).toBe(true);

    // Verify new state on disk & tags
    const movedStats = await FileSystem.statEntries([
      `${fixture}\\Installers\\setup.exe`,
      `${fixture}\\pic_vacation.png`,
      installerPath,
      photoPath,
    ]);
    const movedNames = movedStats.map((s) => s.name).sort();
    expect(movedNames).toEqual(["pic_vacation.png", "setup.exe"]);
    expect(hasTag(notePath, "green")).toBe(true);

    // Atomic Undo should restore setup.exe, vacation.png, remove green tag, AND delete empty Installers folder!
    await undoLastAction();
    const restoredStats = await FileSystem.statEntries([
      installerPath,
      photoPath,
      `${fixture}\\Installers`,
      `${fixture}\\pic_vacation.png`,
    ]);
    const restoredNames = restoredStats.map((s) => s.name).sort();
    expect(restoredNames).toEqual(["setup.exe", "vacation.png"]);
    expect(hasTag(notePath, "green")).toBe(false);

    // Atomic Redo should re-create Installers/, re-move setup.exe, re-rename photo, and re-add green tag!
    await redoLastAction();
    const redoneStats = await FileSystem.statEntries([
      `${fixture}\\Installers\\setup.exe`,
      `${fixture}\\pic_vacation.png`,
    ]);
    expect(redoneStats.length).toBe(2);
    expect(hasTag(notePath, "green")).toBe(true);

    clearTagsOnPaths([notePath]);
  } finally {
    FileSystem.deleteEntries([fixture]);
  }
}));

test("background Auto-Watch respects opt-in gates, writes audit log, and supports one-click rollback", () => withProvider(async () => {
  const fixture = makeTempFixture("autowatch");
  try {
    const samplePath = `${fixture}\\new_model.stl`;
    FileSystem.writeTextFile(samplePath, "solid cube");

    clearTidyAuditLog();
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Auto Sort STL",
      enabled: true,
      autoWatch: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "aw1", field: "extension", op: "in", value: "stl" }],
      action: { kind: "move", destTemplate: "Auto3D", conflictPolicy: "keepBoth" },
    });

    // Master Auto-Tidy OFF (even if Smart Collections & Auto-Watch are ON): flush must do nothing
    setTidyAutoWatchEnabled(true);
    await setPluginEnabled("official.smart-organize", false);
    let rejected = false;
    try { setTidyAutoWatchEnabled(false); } catch { rejected = true; }
    expect(rejected).toBe(true);
    await flushAutoWatchFolderNow(fixture);
    expect((await FileSystem.statEntries([samplePath])).length).toBe(1);
    expect(tidyAuditLog().length).toBe(0);

    // Master Auto-Tidy ON, Auto-Watch OFF: flush must do nothing
    await setPluginEnabled("official.smart-organize", true);
    setTidyAutoWatchEnabled(false);
    await flushAutoWatchFolderNow(fixture);
    expect((await FileSystem.statEntries([samplePath])).length).toBe(1);
    expect(tidyAuditLog().length).toBe(0);

    // Master Auto-Tidy ON + Auto-Watch ON + Notify ON: flush moves file automatically, logs audit, and shows rollback toast
    while (toasts().length > 0) dismissNotice();
    setTidyAutoWatchNotify(true);
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(fixture);
    expect(tidyAuditLog().length).toBe(0);
    const old = samplePath;
    const fresh = fixture + "\\second.stl";
    FileSystem.writeTextFile(fresh, "new");
    await flushAutoWatchFolderNow(fixture);
    expect((await FileSystem.statEntries([`${fixture}\\Auto3D\\second.stl`])).length).toBe(1);
    expect(tidyAuditLog().length).toBe(1);
    expect(tidyAuditLog()[0].trigger).toBe("auto");
    expect(toasts().length).toBe(1);
    expect(toasts()[0].action?.label).toBeTruthy();

    // One-click audit rollback restores file and removes empty Auto3D folder
    const ok = await rollbackTidyAuditEntry(tidyAuditLog()[0].id);
    expect(ok).toBe(true);
    expect(tidyAuditLog()[0].rolledBack).toBe(true);
    const restored = await FileSystem.statEntries([fresh, `${fixture}\\Auto3D`]);
    expect(restored.map((r) => r.name)).toEqual(["second.stl"]);

    expect((await FileSystem.statEntries([old])).length).toBe(1);
    // With Notify OFF: auto-watch still organizes silently without adding a toast
    while (toasts().length > 0) dismissNotice();
    setTidyAutoWatchNotify(false);
    FileSystem.writeTextFile(fixture + "\\third.stl", "new");
    await flushAutoWatchFolderNow(fixture);
    expect((await FileSystem.statEntries([`${fixture}\\Auto3D\\third.stl`])).length).toBe(1);
    expect(toasts().length).toBe(0);
  } finally {
    while (toasts().length > 0) dismissNotice();
    await setPluginEnabled("official.smart-organize", true);
    setTidyAutoWatchNotify(true);
    setTidyAutoWatchEnabled(false);
    clearTidyAuditLog();
    await setPluginEnabled("official.smart-organize", false);
    FileSystem.deleteEntries([fixture]);
  }
}));

test("exportSmartRulesJson / previewSmartRulesJson / importSmartRulesJson round-trips cleanly", () => withProvider(async () => {
  const asset = PluginHost.findLocalPluginAsset("official.smart-collections-" + PluginHost.platformArchKey() + ".vfplugin");
  expect(asset).not.toBeNull();
  const collections = await installPluginFromArchive(asset!, null, undefined, "official.smart-collections");
  await setPluginEnabled(collections.id, true);
  const cur = FileSystem.currentDir();
  setSmartCollectionsForTest([]);
  setTidyRulesForTest([]);

  createSmartCollection({
    name: "Exported Smart",
    icon: "sparkles",
    roots: [cur],
    recursive: true,
    maxDepth: 2,
    matchMode: "all",
    conditions: [{ id: "ec1", field: "extension", op: "in", value: "md" }],
  });
  createTidyRule({
    name: "Exported Rule",
    enabled: true,
    autoWatch: true,
    targetFolder: cur,
    recursive: false,
    maxDepth: 1,
    matchMode: "all",
    conditions: [{ id: "er1", field: "extension", op: "in", value: "tmp2" }],
    action: { kind: "move", destTemplate: "Out", conflictPolicy: "keepBoth" },
  });

  const json = exportSmartRulesJson();
  const prev = await previewSmartRulesJson(json);
  expect(prev.valid).toBe(true);
  expect(prev.collectionsCount).toBe(1);
  expect(prev.tidyRulesCount).toBe(1);

  expect((await previewSmartRulesJson("{bad json")).valid).toBe(false);
  expect((await previewSmartRulesJson(JSON.stringify({ version: 1, collections: [], tidyRules: [] }))).valid).toBe(false);

  // Merge duplicates with fresh IDs
  const merged = await importSmartRulesJson(json, "merge");
  expect(merged.collectionsImported).toBe(1);
  expect(merged.rulesImported).toBe(1);
  expect(smartCollections().length).toBe(2);
  expect(tidyRules().length).toBe(2);

  // Replace resets back to exact bundle count
  const replaced = await importSmartRulesJson(json, "replace");
  expect(replaced.collectionsImported).toBe(1);
  expect(replaced.rulesImported).toBe(1);
  expect(smartCollections().length).toBe(1);
  expect(tidyRules().length).toBe(1);
  expect(tidyRules()[0].autoWatch).toBe(false);

  // Selective export includes only requested IDs, and scoped replace preserves the other type
  const onlyColJson = exportSmartRulesJson({
    collectionIds: [smartCollections()[0].id],
    tidyRuleIds: [],
  });
  const onlyColPrev = await previewSmartRulesJson(onlyColJson);
  expect(onlyColPrev.valid).toBe(true);
  expect(onlyColPrev.collectionsCount).toBe(1);
  expect(onlyColPrev.tidyRulesCount).toBe(0);

  await importSmartRulesJson(onlyColJson, "replace", "smart");
  expect(smartCollections().length).toBe(1);
  expect(tidyRules().length).toBe(1);
}));

test("multi-step action pipeline runs rename -> move -> tag sequentially and undoes atomically", () => withProvider(async () => {
  const fixture = makeTempFixture("pipeline");
  try {
    const srcPath = `${fixture}\\report.pdf`;
    FileSystem.writeTextFile(srcPath, "quarterly-report");

    // Validation rejects actions placed after Trash
    expect(
      await validateTidyRuleDraft({
        name: "Bad Order",
        enabled: true,
        targetFolder: fixture,
        recursive: false,
        maxDepth: 1,
        matchMode: "all",
        conditions: [{ id: "bo1", field: "extension", op: "in", value: "pdf" }],
        action: { kind: "trash" },
        actions: [{ kind: "trash" }, { kind: "tag", color: "blue" }],
      }),
    ).not.toBe(null);

    setTidyRulesForTest([]);
    createTidyRule({
      name: "Rename + Archive + Tag",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "pl1", field: "extension", op: "in", value: "pdf" }],
      action: { kind: "rename", nameTemplate: "done_{name}" },
      actions: [
        { kind: "rename", nameTemplate: "done_{name}" },
        { kind: "move", destTemplate: "Archived", conflictPolicy: "keepBoth" },
        { kind: "tag", color: "blue" },
      ],
    });

    const plan = await planFolderTidy(fixture);
    expect(plan.items.length).toBe(1);
    expect(plan.items[0].actions.length).toBe(3);
    expect(plan.items[0].destPath).toBe(`${fixture}\\Archived\\done_report.pdf`);
    expect(plan.items[0].tagColors).toEqual(["blue"]);

    const res = await executeTidyPlan(plan);
    expect(res.errors).toEqual([]);
    expect(res.renamedCount).toBe(1);
    expect(res.movedCount).toBe(1);
    expect(res.taggedCount).toBe(1);

    const finalPath = `${fixture}\\Archived\\done_report.pdf`;
    expect((await FileSystem.statEntries([finalPath])).length).toBe(1);
    expect(hasTag(finalPath, "blue")).toBe(true);

    // Ctrl+Z atomically removes tag, moves+renames back to report.pdf, and cleans up empty Archived/
    await undoLastAction();
    const afterUndo = await FileSystem.statEntries([srcPath, finalPath, `${fixture}\\Archived`]);
    expect(afterUndo.map((e) => e.name)).toEqual(["report.pdf"]);
    expect(hasTag(finalPath, "blue")).toBe(false);
    expect(hasTag(srcPath, "blue")).toBe(false);
  } finally {
    clearTagsOnPaths([`${fixture}\\report.pdf`, `${fixture}\\Archived\\done_report.pdf`]);
    clearTidyAuditLog();
    FileSystem.deleteEntries([fixture]);
  }
}));

test("cycle protection applies only to Auto-Watch rules and never blocks manual rules", () => withProvider(async () => {
  const dirA = "C:\\TidyCycleTest\\FolderA";
  const dirB = "C:\\TidyCycleTest\\FolderB";
  const dirC = "C:\\TidyCycleTest\\FolderC";

  // 1. Rename idempotency: already-prefixed filename is NOT prefixed a second time
  const alreadyPrefixed: FileEntry = {
    name: "2026-12_invoice.pdf",
    path: `${dirA}\\2026-12_invoice.pdf`,
    isDir: false,
    isHidden: false,
    size: 512,
    modifiedMs: Date.UTC(2026, 11, 13, 12, 0, 0),
    extension: "pdf",
    kind: "document",
  };
  expect(resolveTidyRenameTarget("{year}-{month}_{name}", alreadyPrefixed)).toBe(
    "2026-12_invoice.pdf",
  );
  const alreadySuffixed: FileEntry = { ...alreadyPrefixed, name: "invoice_done.pdf" };
  expect(resolveTidyRenameTarget("{name}_done", alreadySuffixed)).toBe("invoice_done.pdf");

  setTidyRulesForTest([]);
  try {
    // 2. Manual rules (autoWatch: false) are NEVER blocked, while valid non-bouncing
    //    multi-step moves (A -> B -> C) are allowed even with autoWatch: true
    const validMultiMoveAutoDraft = {
      name: "Auto A -> B -> C",
      enabled: true,
      autoWatch: true,
      targetFolder: dirA,
      recursive: false,
      maxDepth: 1,
      matchMode: "all" as const,
      conditions: [],
      action: { kind: "move" as const, destTemplate: dirB, conflictPolicy: "keepBoth" as const },
      actions: [
        { kind: "move" as const, destTemplate: dirB, conflictPolicy: "keepBoth" as const },
        { kind: "move" as const, destTemplate: dirC, conflictPolicy: "keepBoth" as const },
      ],
    };
    expect(await validateTidyRuleDraft(validMultiMoveAutoDraft)).toBe(null);
    for (const step of [
      { kind: "extract" as const, destTemplate: "{name}", trashArchiveAfter: false },
      { kind: "trash" as const },
    ]) {
      const draft = { ...validMultiMoveAutoDraft, actions: [step] };
      expect(await validateTidyRuleDraft(draft)).not.toBe(null);
      expect(await validateTidyRuleDraft({ ...draft, autoWatch: false })).toBe(null);
    }

    // Bouncing move (A -> B -> A) is allowed manually, but blocked when autoWatch is ON
    const bounceMoveDraft = {
      name: "Bounce A -> B -> A",
      enabled: true,
      autoWatch: false,
      targetFolder: dirA,
      recursive: false,
      maxDepth: 1,
      matchMode: "all" as const,
      conditions: [],
      action: { kind: "move" as const, destTemplate: dirB, conflictPolicy: "keepBoth" as const },
      actions: [
        { kind: "move" as const, destTemplate: dirB, conflictPolicy: "keepBoth" as const },
        { kind: "move" as const, destTemplate: dirA, conflictPolicy: "keepBoth" as const },
      ],
    };
    expect(await validateTidyRuleDraft(bounceMoveDraft)).toBe(null);
    expect(await validateTidyRuleDraft({ ...bounceMoveDraft, autoWatch: true })).not.toBe(null);
    const savedManualBounce = createTidyRule(bounceMoveDraft);
    expect(await toggleTidyRuleAutoWatch(savedManualBounce.id, true)).toBe(false);

    // Consecutive duplicate move (A -> B -> B) is blocked for autoWatch as a no-op move
    expect(
      await validateTidyRuleDraft({
        ...bounceMoveDraft,
        name: "No-op A -> B -> B",
        autoWatch: true,
        actions: [
          { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
          { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
        ],
      }),
    ).not.toBe(null);

    const manualSameDirDraft = {
      name: "Manual Same Dir",
      enabled: true,
      autoWatch: false,
      targetFolder: dirA,
      recursive: false,
      maxDepth: 1,
      matchMode: "all" as const,
      conditions: [],
      action: { kind: "move" as const, destTemplate: dirA, conflictPolicy: "keepBoth" as const },
    };
    expect(await validateTidyRuleDraft(manualSameDirDraft)).toBe(null);
    expect(await validateTidyRuleDraft({ ...manualSameDirDraft, autoWatch: true })).not.toBe(null);

    setTidyRulesForTest([]);

    // 3. Auto A -> B + Manual B -> A is allowed (manual rule cannot trigger an automatic loop)
    const autoAB = createTidyRule({
      name: "Auto A to B",
      enabled: true,
      autoWatch: true,
      targetFolder: dirA,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [],
      action: { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
    });
    const manualBA = {
      name: "Manual B to A",
      enabled: true,
      autoWatch: false,
      targetFolder: dirB,
      recursive: false,
      maxDepth: 1,
      matchMode: "all" as const,
      conditions: [],
      action: { kind: "move" as const, destTemplate: dirA, conflictPolicy: "keepBoth" as const },
    };
    expect(detectTidyRuleCycle(manualBA)).toBe(null);
    expect(await validateTidyRuleDraft(manualBA)).toBe(null);

    // 4. Auto A -> B + Auto B -> A MUST be blocked
    const autoBADraft = { ...manualBA, name: "Auto B to A", autoWatch: true };
    expect(detectTidyRuleCycle(autoBADraft)).not.toBe(null);
    expect(await validateTidyRuleDraft(autoBADraft)).not.toBe(null);

    // Saving B -> A as manual succeeds, then flipping its autoWatch ON via toggleTidyRuleAutoWatch is blocked
    const savedManualBA = createTidyRule(manualBA);
    expect(await toggleTidyRuleAutoWatch(savedManualBA.id, true)).toBe(false);
    expect(tidyRules().find((r) => r.id === savedManualBA.id)?.autoWatch).toBe(false);

    // 5. Cross-rule 3-cycle among Auto-Watch rules: A -> B, B -> C, C -> A
    createTidyRule({
      name: "Auto B to C",
      enabled: true,
      autoWatch: true,
      targetFolder: dirB,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [],
      action: { kind: "move", destTemplate: dirC, conflictPolicy: "keepBoth" },
    });
    const autoCADraft = {
      name: "Auto C to A",
      enabled: true,
      autoWatch: true,
      targetFolder: dirC,
      recursive: false,
      maxDepth: 1,
      matchMode: "all" as const,
      conditions: [],
      action: { kind: "move" as const, destTemplate: dirA, conflictPolicy: "keepBoth" as const },
    };
    const threeCycle = detectTidyRuleCycle(autoCADraft);
    expect(threeCycle).not.toBe(null);
    expect(threeCycle?.length).toBe(4);
    expect(await validateTidyRuleDraft(autoCADraft)).not.toBe(null);

    // Editing autoAB itself without closing a loop remains valid
    expect(
      await validateTidyRuleDraft(
        {
          name: "Auto A to B renamed",
          enabled: true,
          autoWatch: true,
          targetFolder: dirA,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
        },
        autoAB.id,
      ),
    ).toBe(null);

    // 6. Disabled Auto C -> A cannot be re-enabled while A -> B is auto-watching,
    //    but succeeds once A -> B turns off autoWatch (switches to manual)
    const disabledAutoCA = createTidyRule({ ...autoCADraft, enabled: false });
    expect(await toggleTidyRuleEnabled(disabledAutoCA.id, true)).toBe(false);
    expect(tidyRules().find((r) => r.id === disabledAutoCA.id)?.enabled).toBe(false);

    expect(await toggleTidyRuleAutoWatch(autoAB.id, false)).toBe(true);
    expect(await toggleTidyRuleEnabled(disabledAutoCA.id, true)).toBe(true);
    expect(tidyRules().find((r) => r.id === disabledAutoCA.id)?.enabled).toBe(true);
  } finally {
    setTidyRulesForTest([]);
  }
}));

test("autoWatchTargets propagates recursive flag only for enabled Auto-Watch rules", () => {
  const dirA = "C:\\TidyWatchRecursive\\FolderA";
  const dirB = "C:\\TidyWatchRecursive\\FolderB";
  setTidyRulesForTest([]);
  try {
    createTidyRule({
      name: "Top-level Auto",
      enabled: true,
      autoWatch: true,
      targetFolder: dirA,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [],
      action: { kind: "tag", color: "blue" },
    });
    // Manual recursive rule on same folder must NOT promote OS watcher to recursive
    createTidyRule({
      name: "Manual Recursive",
      enabled: true,
      autoWatch: false,
      targetFolder: dirA,
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [],
      action: { kind: "tag", color: "green" },
    });
    expect(autoWatchTargets()).toEqual([{ path: dirA, recursive: false }]);

    // Adding an enabled Auto-Watch recursive rule on dirA upgrades it to recursive: true
    createTidyRule({
      name: "Auto Recursive",
      enabled: true,
      autoWatch: true,
      targetFolder: dirA,
      recursive: true,
      maxDepth: 3,
      matchMode: "all",
      conditions: [],
      action: { kind: "tag", color: "orange" },
    });
    // Disabled Auto-Watch recursive rule on dirB is ignored
    createTidyRule({
      name: "Disabled Auto Recursive",
      enabled: false,
      autoWatch: true,
      targetFolder: dirB,
      recursive: true,
      maxDepth: 2,
      matchMode: "all",
      conditions: [],
      action: { kind: "tag", color: "red" },
    });

    expect(autoWatchTargets()).toEqual([{ path: dirA, recursive: true }]);
  } finally {
    setTidyRulesForTest([]);
  }
});

test("reorderTidyRule updates rule priority order and changes first-match winner in planFolderTidy", () => withProvider(async () => {
  const fixture = makeTempFixture("priority");
  try {
    FileSystem.writeTextFile(`${fixture}\\spec.pdf`, "pdf");
    setTidyRulesForTest([]);
    const r1 = createTidyRule({
      name: "Rule First",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "p1", field: "extension", op: "in", value: "pdf" }],
      action: { kind: "move", destTemplate: "BucketA", conflictPolicy: "keepBoth" },
    });
    const r2 = createTidyRule({
      name: "Rule Second",
      enabled: true,
      targetFolder: fixture,
      recursive: false,
      maxDepth: 1,
      matchMode: "all",
      conditions: [{ id: "p2", field: "extension", op: "in", value: "pdf" }],
      action: { kind: "move", destTemplate: "BucketB", conflictPolicy: "keepBoth" },
    });

    const beforePlan = await planFolderTidy(fixture);
    expect(beforePlan.items[0].ruleId).toBe(r1.id);
    expect(beforePlan.items[0].destPath).toBe(`${fixture}\\BucketA\\spec.pdf`);

    reorderTidyRule(r2.id, 0);
    expect(tidyRules().map((r) => r.id)).toEqual([r2.id, r1.id]);

    const afterPlan = await planFolderTidy(fixture);
    expect(afterPlan.items[0].ruleId).toBe(r2.id);
    expect(afterPlan.items[0].destPath).toBe(`${fixture}\\BucketB\\spec.pdf`);
  } finally {
    setTidyRulesForTest([]);
    FileSystem.deleteEntries([fixture]);
  }
}));

test("importSmartRulesJson auto-pauses Auto-Watch on imported rules that would close a loop", async () => {
  const dirA = "C:\\TidyImportCycle\\FolderA";
  const dirB = "C:\\TidyImportCycle\\FolderB";
  setSmartCollectionsForTest([]);
  setTidyRulesForTest([]);
  try {
    // Bundle containing an Auto-Watch cycle: A -> B and B -> A
    const cycleBundle = JSON.stringify({
      version: 1,
      collections: [],
      tidyRules: [
        {
          id: "imp-a-to-b",
          name: "Imp A to B",
          enabled: true,
          autoWatch: true,
          targetFolder: dirA,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
        },
        {
          id: "imp-b-to-a",
          name: "Imp B to A",
          enabled: true,
          autoWatch: true,
          targetFolder: dirB,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirA, conflictPolicy: "keepBoth" },
        },
      ],
    });

    const prev = await previewSmartRulesJson(cycleBundle);
    expect(prev.valid).toBe(true);
    expect(previewImportAutoWatchConflicts(prev.tidyRules, "replace", "tidy")).toEqual([
      "Imp A to B", "Imp B to A",
    ]);

    const repRes = await importSmartRulesJson(cycleBundle, "replace", "tidy");
    expect(repRes.rulesImported).toBe(2);
    expect(repRes.autoWatchDisabledCount).toBe(2);
    expect(repRes.autoWatchDisabledNames).toEqual(["Imp A to B", "Imp B to A"]);
    expect(tidyRules().find((r) => r.name === "Imp A to B")?.autoWatch).toBe(false);
    expect(tidyRules().find((r) => r.name === "Imp B to A")?.autoWatch).toBe(false);

    // Merging another Auto B -> A while Auto A -> B already exists must also downgrade autoWatch
    const singleBA = JSON.stringify({
      version: 1,
      collections: [],
      tidyRules: [
        {
          id: "imp-b-to-a-2",
          name: "Imp B to A Merge",
          enabled: true,
          autoWatch: true,
          targetFolder: dirB,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirA, conflictPolicy: "keepBoth" },
        },
      ],
    });
    const mergeRes = await importSmartRulesJson(singleBA, "merge", "tidy");
    expect(mergeRes.autoWatchDisabledCount).toBe(1);
    expect(tidyRules().find((r) => r.name === "Imp B to A Merge")?.autoWatch).toBe(false);

    // Importing manual rules (autoWatch: false) forming A -> B & B -> A is never downgraded
    const manualBundle = JSON.stringify({
      version: 1,
      collections: [],
      tidyRules: [
        {
          id: "man-a",
          name: "Manual A",
          enabled: true,
          autoWatch: false,
          targetFolder: dirA,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirB, conflictPolicy: "keepBoth" },
        },
        {
          id: "man-b",
          name: "Manual B",
          enabled: true,
          autoWatch: false,
          targetFolder: dirB,
          recursive: false,
          maxDepth: 1,
          matchMode: "all",
          conditions: [],
          action: { kind: "move", destTemplate: dirA, conflictPolicy: "keepBoth" },
        },
      ],
    });
    const manRes = await importSmartRulesJson(manualBundle, "replace", "tidy");
    expect(manRes.autoWatchDisabledCount).toBe(0);
  } finally {
    setTidyRulesForTest([]);
  }
});

test("legacy action preserves both modes and handles name collisions without overwriting", () => withProvider(async () => {
  const root = makeTempFixture("legacy");
  try {
    const path = root + "\\sample.pdf";
    FileSystem.writeTextFile(path, "new");
    const docs = FileSystem.createDir(root, "Documents");
    FileSystem.writeTextFile(docs + "\\sample.pdf", "existing");
    const files = await FileSystem.statEntries([path]);
    const match = getMatchingPluginActions("file", files).find((m) => m.action.id === "organize-selected")!;
    setPluginSettingValue(match.plugin.id, "mode", "category");
    await invokePluginAction(match, "file", files, root);
    expect((await FileSystem.listDir(docs, true)).entries.length).toBe(2);
    await undoLastAction();
    setPluginSettingValue(match.plugin.id, "mode", "extension");
    await invokePluginAction(match, "file", files, root);
    expect((await FileSystem.statEntries([root + "\\PDF\\sample.pdf"])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("changed files and disabled providers are skipped after preview", () => withProvider(async () => {
  const root = makeTempFixture("stale");
  try {
    const path = root + "\\demo.txt";
    FileSystem.writeTextFile(path, "initial");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Archive", enabled: true, targetFolder: root, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    const plan = await planFolderTidy(root);
    expect(plan.items.length).toBe(1);
    const nested = FileSystem.createDir(root, "nested") + "\\demo.txt";
    FileSystem.writeTextFile(nested, "initial");
    const [outside] = await FileSystem.statEntries([nested]);
    let refused = false;
    try {
      await executeTidyPlan({ ...plan, items: [{ ...plan.items[0], entry: outside }] });
    } catch { refused = true; }
    expect(refused).toBe(true);
    expect((await FileSystem.statEntries([nested])).length).toBe(1);
    FileSystem.writeTextFile(path, "changed content");
    expect((await executeTidyPlan(plan)).appliedCount).toBe(0);
    const updated = await planFolderTidy(root);
    setTidyRulesForTest([]);
    let stale = false;
    try {
      await executeTidyPlan(updated);
    } catch {
      stale = true;
    }
    expect(stale).toBe(true);
    await setPluginEnabled("official.smart-organize", false);
    expect((await executeTidyPlan({ ...updated, rulesVersion: undefined })).appliedCount).toBe(0);
    expect((await FileSystem.statEntries([path])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("a conflicting rename keeps the earlier move undoable and preserves unrelated files", () => withProvider(async () => {
  const root = makeTempFixture("partial");
  try {
    const dest = FileSystem.createDir(root, "Out");
    const source = root + "\\a.txt";
    const conflict = dest + "\\fixed.txt";
    FileSystem.writeTextFile(source, "input");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Partial", enabled: true, targetFolder: root, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Out", conflictPolicy: "keepBoth" },
      actions: [
        { kind: "move", destTemplate: "Out", conflictPolicy: "keepBoth" },
        { kind: "rename", nameTemplate: "fixed" },
      ],
    });
    const plan = await planFolderTidy(root);
    FileSystem.writeTextFile(conflict, "existing");
    const result = await executeTidyPlan(plan);
    expect(result.errors.length).toBe(1);
    expect(result.undoable).toBe(true);
    await undoLastAction();
    expect((await FileSystem.statEntries([source, conflict])).length).toBe(2);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("organizer keeps an archive if its output exists or appears after preview", () => withProvider(async () => {
  const root = makeTempFixture("archive");
  try {
    const input = root + "\\a.txt";
    FileSystem.writeTextFile(input, "archive");
    const zip = await FileSystem.compressToZip([input], root);
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Extract", enabled: true, targetFolder: root, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "extract", destTemplate: "Out", trashArchiveAfter: true },
    });
    const plan = await planFolderTidy(root);
    expect(plan.items.length).toBe(1);
    const dest = FileSystem.createDir(root, "Out");
    const other = dest + "\\a.txt";
    FileSystem.writeTextFile(other, "original");
    expect((await executeTidyPlan(plan)).appliedCount).toBe(0);
    expect((await planFolderTidy(root)).items[0].willSkip).toBe(true);
    expect((await FileSystem.statEntries([other]))[0].size).toBe(8);
    expect((await FileSystem.statEntries([zip])).length).toBe(1);
    FileSystem.deleteEntries([dest]);
    const second = root + "\\b.txt";
    FileSystem.writeTextFile(second, "another");
    const zip2 = await FileSystem.compressToZip([second], root);
    const collision = await planFolderTidy(root);
    expect(collision.items.length).toBe(2);
    expect(collision.items.every((item) => item.willSkip && item.conflict)).toBe(true);
    expect((await executeTidyPlan(collision)).appliedCount).toBe(0);
    expect((await FileSystem.statEntries([dest])).length).toBe(0);
    expect((await FileSystem.statEntries([zip, zip2])).length).toBe(2);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("an archive replaced after extraction is excluded from the recycle request", () => withProvider(async () => {
  const root = makeTempFixture("recycle");
  try {
    const seedDir = FileSystem.createDir(root, "seed");
    const input = seedDir + "\\a.txt";
    FileSystem.writeTextFile(input, "archive");
    const zip = await FileSystem.compressToZip([input], seedDir);
    const path = root + "\\" + zip.slice(zip.lastIndexOf("\\") + 1);
    FileSystem.copyEntries([zip], root);
    const [stamp] = await FileSystem.fileStamps([path]);
    await FileSystem.extractArchiveFresh(path, root + "\\extracted");
    const queue = new Map([[path, stamp]]);
    expect(await confirmedTidyPaths(queue)).toEqual([path]);
    FileSystem.renameEntry(path, "extracted.zip");
    FileSystem.copyEntries([zip], root);
    expect(await confirmedTidyPaths(queue)).toEqual([]);
    expect((await FileSystem.statEntries([path, root + "\\extracted\\a.txt"])).length).toBe(2);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("a failed extraction never schedules its archive for recycling", () => withProvider(async () => {
  const root = makeTempFixture("badzip");
  try {
    const path = root + "\\broken.zip";
    FileSystem.writeTextFile(path, "invalid zip");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Unpack", targetFolder: root, enabled: true, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "extract", destTemplate: "{name}", trashArchiveAfter: true },
    });
    const result = await executeTidyPlan(await planFolderTidy(root));
    expect(result.errors.length).toBe(1);
    expect(result.trashedCount).toBe(0);
    expect((await FileSystem.statEntries([path])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("query slots apply backpressure and release on failure", async () => {
  let peak = 0, running = 0;
  const finished = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    withQuerySlot("test", async () => {
      peak = Math.max(peak, ++running);
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      running--;
      if (i === 2) throw new Error("test failure");
      return i;
    }).catch(() => -1)));
  expect(peak).toBe(4);
  expect(finished[2]).toBe(-1);
  expect(finished[11]).toBe(11);
});

test("retry resumes a partially completed replay without moving the committed prefix twice", () => withProvider(async () => {
  const root = makeTempFixture("retry");
  try {
    const dest = FileSystem.createDir(root, "out");
    const names = ["a.txt", "b.txt"];
    for (const name of names) FileSystem.writeTextFile(root + "\\" + name, name);
    const files = await FileSystem.statEntries(names.map((name) => root + "\\" + name));
    const stamps = await FileSystem.fileStamps(files.map((file) => file.path));
    const steps = files.map((f, i) => ({ from: f.path, to: dest + "\\" + f.name, snapshot: { stamp: stamps[i] } }));
    const record: TidyRunLogEntry = {
      id: "retry", trigger: "manual", folderPath: root, timestampMs: 1, appliedCount: 2,
      pairs: steps.map(({ from, to }) => ({ from: to, to: from })), ruleNames: [],
      tagOps: steps.map(({ from }) => ({ path: from, color: "blue", added: true })),
    };
    addTagToPaths(steps.map((s) => s.from), "blue");
    let calls = 0;
    const run = async () => replayTidyFiles(record, steps, true, async (from, to, stamp) => {
      if (++calls === 2) throw new Error("locked");
      return moveTidyFile(from, to, stamp);
    });
    let error = "";
    try { await run(); } catch (e) { error = String(e); }
    expect(error.includes("locked")).toBe(true);
    expect(record.progress?.completed).toBe(1);
    expect(hasTag(steps[0].to, "blue")).toBe(true);
    expect(hasTag(steps[1].from, "blue")).toBe(true);
    await run();
    expect(calls).toBe(3);
    expect((await FileSystem.statEntries(steps.map((s) => s.to))).length).toBe(2);
    expect(steps.every((s) => !hasTag(s.to, "blue"))).toBe(true);

    record.progress = undefined;
    const redo = steps.map(({ from, to, snapshot }) => ({ from: to, to: from, snapshot }));
    await replayTidyFiles(record, redo, false, moveTidyFile);
    expect(steps.every((s) => hasTag(s.from, "blue"))).toBe(true);
  } finally {
    clearTagsOnPaths([root]);
    FileSystem.deleteEntries([root]);
  }
}));

test("audit can undo only the completed part of a redo after the redo stack is cleared", () => withProvider(async () => {
  const root = makeTempFixture("partial_redo");
  const a = root + "\\a.txt", b = root + "\\b.txt";
  const moved = root + "\\First\\a.txt", blocker = root + "\\Second";
  try {
    FileSystem.writeTextFile(a, "a");
    FileSystem.writeTextFile(b, "bb");
    const files = await FileSystem.statEntries([a, b]);
    const items = await finalizeTidyItems(files.map((file, i) => draftItem(file, root, [
      { kind: "move", destTemplate: i ? "Second" : "First", conflictPolicy: "skip" },
      { kind: "tag", color: "blue" },
    ], "move", "Move")));
    const result = await executeTidyPlan({ folderPath: root, items, matchedRuleNames: ["Move"],
      skippedTempCount: 0, elapsedMs: 0 });
    expect(result.movedCount).toBe(2);
    await undoLastAction();
    // The second leaf is free at preflight, but its parent cannot be created.
    FileSystem.writeTextFile(blocker, "keep");
    await redoLastAction();
    const audit = () => tidyAuditLog().find((entry) => entry.id === result.auditLogId)!;
    expect(audit().progress).toEqual({ undo: false, completed: 1 });
    expect(audit().rolledBack).toBe(false);
    expect(hasTag(moved, "blue")).toBe(false);
    expect(canRedo()).toBe(true);
    pushUndo(null);
    expect(canRedo()).toBe(false);
    // The uncommitted suffix no longer belongs to this rollback.
    FileSystem.writeTextFile(b, "edited");
    const release = reservePaths({ write: [b] });
    if (typeof release === "string") throw new Error(release);
    try {
      expect(await rollbackTidyAuditEntry(result.auditLogId!)).toBe(true);
    } finally {
      release();
    }
    expect(audit().rolledBack).toBe(true);
    expect(audit().progress).toBeUndefined();
    expect((await FileSystem.statEntries([a, b, blocker, moved])).map((e) => e.size)).toEqual([1, 6, 4]);
    expect((await FileSystem.statEntries([root + "\\First"])).length).toBe(0);
  } finally {
    clearTagsOnPaths([a, b, moved, blocker + "\\b.txt"]);
    FileSystem.deleteEntries([root]);
  }
}));

test("extraction and partial recycling invalidate ancestor sizes without evicting siblings", () => withProvider(async () => {
  const root = makeTempFixture("size_cache");
  const input = FileSystem.createDir(root, "Input");
  const output = FileSystem.createDir(root, "Output");
  const sibling = FileSystem.createDir(root, "Sibling");
  const first = input + "\\a.txt", second = input + "\\b.txt";
  const trash = OsShell.trashEntriesAsync;
  const warm = async () => {
    const paths = [root, input, output, sibling];
    calculateFolderSizes(await FileSystem.statEntries(paths), { force: true, channel: "tidy-test" });
    const deadline = Date.now() + 5000;
    while (paths.some((p) => !folderSizeFor(p)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(paths.every((p) => !!folderSizeFor(p))).toBe(true);
  };
  try {
    FileSystem.writeTextFile(first, "a");
    FileSystem.writeTextFile(second, "bb");
    const zip = await FileSystem.compressToZip([first], input);
    const plan = { folderPath: input, matchedRuleNames: ["Test"], skippedTempCount: 0, elapsedMs: 0 };
    const [archive] = await FileSystem.statEntries([zip]);
    const extract = draftItem(archive, input, [
      { kind: "extract", destTemplate: output + "\\Extracted", trashArchiveAfter: false },
    ], "test", "Test");
    await warm();
    expect((await executeTidyPlan({ ...plan, items: await finalizeTidyItems([extract]) })).extractedCount).toBe(1);
    expect(folderSizeFor(root)).toBeNull();
    expect(folderSizeFor(output)).toBeNull();
    expect(folderSizeFor(input)).not.toBeNull();
    expect(folderSizeFor(sibling)).not.toBeNull();

    await warm();
    const files = await FileSystem.statEntries([first, second]);
    const items = await finalizeTidyItems(files.map((file) =>
      draftItem(file, input, [{ kind: "trash" }], "test", "Test")));
    OsShell.trashEntriesAsync = async () => {
      FileSystem.renameEntry(first, "recycled.tmp");
      throw new Error("Second item is locked");
    };
    expect((await executeTidyPlan({ ...plan, items })).trashedCount).toBe(1);
    expect(folderSizeFor(root)).toBeNull();
    expect(folderSizeFor(input)).toBeNull();
    expect(folderSizeFor(output)).not.toBeNull();
    expect(folderSizeFor(sibling)).not.toBeNull();
  } finally {
    OsShell.trashEntriesAsync = trash;
    cleanupFolderSizeJobs();
    clearFolderSizeCache();
    FileSystem.deleteEntries([root]);
  }
}));

test("rollback refuses a replacement file at a tag-only path", () => withProvider(async () => {
  const root = makeTempFixture("replaced_tag");
  const path = root + "\\one.txt";
  try {
    FileSystem.writeTextFile(path, "one");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Tag", enabled: true, targetFolder: root, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [], action: { kind: "tag", color: "red" },
    });
    const result = await executeTidyPlan(await planFolderTidy(root));
    FileSystem.renameEntry(path, "old.txt");
    FileSystem.writeTextFile(path, "two");
    expect(await rollbackTidyAuditEntry(result.auditLogId!)).toBe(false);
    expect(hasTag(path, "red")).toBe(true);
  } finally {
    clearTagsOnPaths([path]);
    FileSystem.deleteEntries([root]);
  }
}));

test("watch re-baselines after an unreadable root and processes only later arrivals", () => withProvider(async () => {
  const root = makeTempFixture("recovery");
  const dir = FileSystem.createDir(root, "incoming");
  try {
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Sort", enabled: true, autoWatch: true, targetFolder: dir, recursive: true,
      maxDepth: 2, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "skip" },
    });
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(dir);
    const offline = FileSystem.renameEntry(dir, "offline");
    await flushAutoWatchFolderNow(dir);
    FileSystem.writeTextFile(offline + "\\old.txt", "old");
    FileSystem.renameEntry(offline, "incoming");
    await flushAutoWatchFolderNow(dir);
    FileSystem.writeTextFile(dir + "\\new.txt", "new");
    await flushAutoWatchFolderNow(dir);
    expect((await FileSystem.statEntries([dir + "\\old.txt", dir + "\\Sorted\\new.txt"])).length).toBe(2);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("Windows destination roots survive rule editing and unsafe paths are rejected", () => {
  for (const path of ["D:\\", "D:\\{ext}", "\\\\server\\share\\out", "\\\\host.example\\share\\{ext}"]) {
    const action = stepDraftToAction(actionToStepDraft({kind: "move", destTemplate: path, conflictPolicy: "skip"}));
    expect(action.kind === "move" && action.destTemplate).toBe(path);
  }
  for (const path of ["D:archive", "\\server\\share", "..\\out", "\\\\host"]) {
    let rejected = false;
    try { resolveTidyDestDir(path, {name: "a.pdf", modifiedMs: 1} as FileEntry, "C:\\"); }
    catch { rejected = true; }
    expect(rejected).toBe(true);
  }
});

function pdfEntry(path: string): FileEntry {
  return {
    path, name: path.slice(path.lastIndexOf("\\") + 1), extension: "pdf", kind: "document",
    isDir: false, isHidden: false, size: 10, modifiedMs: 1,
  };
}

test("dry-run retry preserves exclusions until a different plan opens", async () => {
  const root = "C:\\Inbox";
  const items = await resolveTidyDestinations(["a", "b", "c"].map((name) =>
    draftItem(pdfEntry(root + "\\" + name + ".pdf"), root, [{ kind: "trash" }], "test", "Test")));
  items[2].willSkip = true;
  // A stale version fails before any filesystem operation and keeps the preview open.
  const plan = { folderPath: root, rulesVersion: -1, items, matchedRuleNames: [], skippedTempCount: 0, elapsedMs: 0 };
  const selection = createTidyDryRunSelection();
  try {
    await openTidyDryRunForFolder(root, plan);
    expect([...selection()]).toEqual([items[0].id, items[1].id]);
    selection.set(new Set([items[0].id]));
    await commitTidyDryRunDialog(selection());
    expect(Boolean(tidyDryRunDialog()?.error)).toBe(true);
    expect([...selection()]).toEqual([items[0].id]);
    await openTidyDryRunForFolder(root, { ...plan });
    expect([...selection()]).toEqual([items[0].id, items[1].id]);
  } finally {
    closeTidyDryRunDialog();
  }
});

test("mixed-depth rules only recheck tags within the tag filter's scope", () => withProvider(async () => {
  const root = "C:\\mixed_" + Date.now();
  const direct = pdfEntry(root + "\\first.pdf"), nested = pdfEntry(root + "\\sub\\second.pdf");
  const shallow: TidyRule = {
    id: "tag", name: "Tag", targetFolder: root, enabled: true, recursive: false, maxDepth: 1,
    matchMode: "all", conditions: [{ id: "tag", field: "tag", op: "hasAny", value: "" }],
    action: { kind: "tag", color: "green" },
  };
  const deep: TidyRule = {
    ...shallow, id: "pdf", recursive: true, maxDepth: 2,
    conditions: [{ id: "ext", field: "extension", op: "in", value: "pdf" }],
  };
  try {
    addTagToPaths([nested.path], "red");
    for (const snapshot of [false, true]) {
      const [first, second] = await scanOrganizer(root, [shallow, deep], snapshot, () => true, async () => ({
        entries: [direct, nested], missingRoots: [], truncated: false, elapsedMs: 0, scannedCount: 2,
      }));
      expect(tidyTagsMatch(nested.path, second.queryTags)).toBe(true);
      expect(first.queryTags).toBe("");
      addTagToPaths([direct.path], "blue");
      expect(tidyTagsMatch(direct.path, first.queryTags)).toBe(false);
      clearTagsOnPaths([direct.path]);
    }
  } finally {
    clearTagsOnPaths([direct.path, nested.path]);
  }
}));

test("tag requests respect directory boundaries and batch updates bump the version once", () => withProvider(async () => {
  const root = "D:\\test_" + Date.now();
  const paths = Array.from({ length: 2000 }, (_, i) => root + "\\" + i + ".txt");
  const others = [root + "2\\other.txt", root + "\\sub\\old.txt"];
  const ops = paths.map((path) => ({ path, color: "green" as const }));
  try {
    const before = tagsVersion();
    applyTidyTags(ops, false);
    expect(tagsVersion()).toBe(before + 1);
    addTagToPaths(others, "blue");
    setTidyRulesForTest([]);
    const rule = createTidyRule({
      name: "Tag", targetFolder: root, enabled: true, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [{ id:"t", field:"tag", op:"hasAny", value:"" }],
      action: { kind: "tag", color: "red" },
    });
    expect(organizerQuery(root, [rule], false).taggedEntries.length).toBe(2000);
    expect(organizerQuery(root, [{ ...rule, conditions: [] }], false).taggedEntries.length).toBe(0);
    const middle = tagsVersion();
    applyTidyTags(ops, true);
    expect(tagsVersion()).toBe(middle + 1);
    expect(hasTag(paths[1999], "green")).toBe(false);
  } finally {
    clearTagsOnPaths([root, ...others]);
  }
}));

test("2000 historical matches do not block a single new arrival", () => withProvider(async () => {
  const root = makeTempFixture("many");
  try {
    setTidyRulesForTest([]);
    // Keep slow Windows file creation outside a single JS execution slice.
    for (let i = 0; i < 2000; i++) {
      FileSystem.writeTextFile(root + "\\" + i + ".txt", "");
      if (i % 100 === 99) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    createTidyRule({
      name: "All", targetFolder: root, enabled: true, autoWatch: true, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(root);
    FileSystem.writeTextFile(root + "\\new.txt", "new");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([root + "\\0.txt", root + "\\Out\\new.txt"])).length).toBe(2);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("import, editing, activation and query reject a disabled selection without losing existing rules", () => withProvider(async () => {
  const root = makeTempFixture("selection");
  try {
    setTidyRulesForTest([]);
    const existing = createTidyRule({
      name: "Original", enabled: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    const disabled = { id: "pdf", field: "extension" as const, op: "in" as const, value: "pdf", enabled: false };
    const invalid = { ...existing, id: "empty-filter", selectConditions: true, conditions: [disabled] };
    expect(await validateTidyRuleDraft(invalid)).not.toBe(null);
    for (const input of [invalid, { tidyRules: [existing, invalid] }]) {
      const text = JSON.stringify(input);
      expect((await previewSmartRulesJson(text)).valid).toBe(false);
      let rejected = false;
      try { await importSmartRulesJson(text, "replace", "tidy"); } catch { rejected = true; }
      expect(rejected).toBe(true);
      expect(tidyRules().map((r) => r.id)).toEqual([existing.id]);
    }
    setTidyRulesForTest([{ ...invalid, enabled: false }]);
    expect(await toggleTidyRuleEnabled(invalid.id, true)).toBe(false);
    expect(await toggleTidyRuleAutoWatch(invalid.id, true)).toBe(false);
    let blocked = false;
    try { organizerQuery(root, [invalid], true); } catch { blocked = true; }
    expect(blocked).toBe(true);

    FileSystem.writeTextFile(root + "\\a.txt", "a");
    FileSystem.writeTextFile(root + "\\b.pdf", "b");
    const selected = { ...disabled, id: "txt", value: "txt", enabled: true };
    for (const bundled of [false, true]) {
      const load = async (rule: typeof invalid) => {
        const text = JSON.stringify(bundled ? { tidyRules: [rule] } : rule);
        expect((await previewSmartRulesJson(text)).valid).toBe(true);
        await importSmartRulesJson(text, "replace", "tidy");
      };
      await load({ ...invalid, conditions: [disabled, selected] });
      expect((await planFolderTidy(root)).items.map((i) => i.entry.name)).toEqual(["a.txt"]);
      await load({ ...invalid, conditions: [] });
      expect((await planFolderTidy(root)).items.length).toBe(2);
    }
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("preview, recycle confirmation, undo and redo reject a different file of equal size and mtime", () => withProvider(async () => {
  const root = makeTempFixture("same_metadata");
  try {
    const seed = FileSystem.createDir(root, "seed") + "\\a.txt";
    const source = root + "\\a.txt";
    const dest = root + "\\out\\a.txt";
    FileSystem.writeTextFile(seed, "abc");
    FileSystem.copyEntries([seed], root);
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Move", enabled: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: { kind: "move", destTemplate: "out", conflictPolicy: "skip" },
    });
    const plan = await planFolderTidy(root);
    const original = FileSystem.renameEntry(source, "original.txt");
    FileSystem.copyEntries([seed], root);
    const [replacement] = await FileSystem.statEntries([source]);
    expect(replacement.size).toBe(plan.items[0].entry.size);
    expect(replacement.modifiedMs).toBe(plan.items[0].entry.modifiedMs);
    expect((await confirmedTidyPaths(new Map([[source, plan.items[0].stamp]]))).length).toBe(0);
    expect((await executeTidyPlan(plan)).appliedCount).toBe(0);
    FileSystem.deleteEntries([source]);
    FileSystem.renameEntry(original, "a.txt");
    expect((await executeTidyPlan(plan)).movedCount).toBe(1);
    const parked = FileSystem.renameEntry(dest, "parked.txt");
    FileSystem.copyEntries([seed], root + "\\out");
    await undoLastAction();
    expect((await FileSystem.statEntries([source])).length).toBe(0);
    FileSystem.deleteEntries([dest]);
    FileSystem.renameEntry(parked, "a.txt");
    await undoLastAction();
    expect((await FileSystem.statEntries([source])).length).toBe(1);
    const beforeRedo = FileSystem.renameEntry(source, "before-redo.txt");
    FileSystem.copyEntries([seed], root);
    await redoLastAction();
    expect((await FileSystem.statEntries([source])).length).toBe(1);
    FileSystem.deleteEntries([source]);
    FileSystem.renameEntry(beforeRedo, "a.txt");
    await redoLastAction();
    expect((await FileSystem.statEntries([dest])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("keep-both resolves every intermediate path before preview and never silently changes it", () => withProvider(async () => {
  const root = makeTempFixture("route");
  try {
    const inbox = FileSystem.createDir(root, "inbox");
    const stage = FileSystem.createDir(root, "stage");
    const out = FileSystem.createDir(root, "out");
    const source = inbox + "\\a.txt";
    FileSystem.writeTextFile(source, "new");
    FileSystem.writeTextFile(stage + "\\a.txt", "previous");
    FileSystem.writeTextFile(stage + "\\a - Copy.txt", "previous copy");
    setTidyRulesForTest([]);
    const move = { kind: "move" as const, destTemplate: stage, conflictPolicy: "keepBoth" as const };
    createTidyRule({
      name: "Stage", enabled: true, targetFolder: inbox, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: move,
      actions: [move, { ...move, destTemplate: out + "\\{name}" }],
    });
    const plan = await planFolderTidy(inbox);
    const item = plan.items[0];
    const middle = stage + "\\a - Copy (2).txt";
    const final = out + "\\a - Copy (2)\\a - Copy (2).txt";
    expect(item.conflict).toBe(true);
    expect(item.steps.map((s) => s.target)).toEqual([middle, final]);
    expect(item.destPath).toBe(final);

    const release = reservePaths({ write: [middle] });
    if (typeof release === "string") throw new Error(release);
    let blocked = false;
    try { await executeTidyPlan(plan); } catch { blocked = true; } finally { release(); }
    expect(blocked).toBe(true);
    FileSystem.writeTextFile(middle, "late");
    const collision = await executeTidyPlan(plan);
    expect(collision.errors.length).toBe(1);
    expect(collision.movedCount).toBe(0);
    expect((await FileSystem.statEntries([source, middle])).length).toBe(2);
    FileSystem.deleteEntries([middle]);
    expect((await executeTidyPlan(plan)).movedCount).toBe(2);
    expect((await FileSystem.statEntries([final])).length).toBe(1);
    await undoLastAction();
    expect((await FileSystem.statEntries([source])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("executing a preview on a different day uses the original date", () => withProvider(async () => {
  const root = makeTempFixture("midnight");
  try {
    const source = root + "\\a.txt";
    FileSystem.writeTextFile(source, "today");
    const [entry] = await FileSystem.statEntries([source]);
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const day = String(yesterday.getDate()).padStart(2, "0");
    const draft = draftItem(entry, root, [
      { kind: "move", destTemplate: "day-{nowDay}", conflictPolicy: "keepBoth" },
    ], "date", "Yesterday", yesterday);
    const items = await finalizeTidyItems([draft]);
    const result = await executeTidyPlan({
      folderPath: root, items, matchedRuleNames: ["Yesterday"], skippedTempCount: 0, elapsedMs: 0,
    });
    expect(result.movedCount).toBe(1);
    expect((await FileSystem.statEntries([root + "\\day-" + day + "\\a.txt"])).length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("a path vacated in the same batch supports undo and redo but not external occupants", () => withProvider(async () => {
  const root = makeTempFixture("chain");
  try {
    const a = root + "\\a.txt";
    const b = FileSystem.createDir(root, "B") + "\\a.txt";
    const c = root + "\\C\\a.txt";
    FileSystem.writeTextFile(a, "first");
    FileSystem.writeTextFile(b, "second");
    setTidyRulesForTest([]);
    for (const [dir, op] of [["C", "gt"], ["B", "lte"]] as const) {
      createTidyRule({
        name: dir, enabled: true, targetFolder: root, recursive: true, maxDepth: 2, matchMode: "all",
        conditions: [{ id: dir, field: "size", op, value: "5", numberValue: 5 }],
        action: { kind: "move", destTemplate: dir, conflictPolicy: "keepBoth" },
      });
    }
    const plan = await planFolderTidy(root);
    expect(plan.items.map((item) => item.destPath)).toEqual([c, b]);
    const result = await executeTidyPlan(plan);
    expect(result.movedCount).toBe(2);
    FileSystem.writeTextFile(a, "external");
    await undoLastAction();
    expect((await FileSystem.statEntries([a, b, c])).length).toBe(3);
    FileSystem.deleteEntries([a]);
    await undoLastAction();
    expect((await FileSystem.statEntries([a, b])).map((e) => e.size)).toEqual([5, 6]);
    await redoLastAction();
    expect((await FileSystem.statEntries([b, c])).map((e) => e.size)).toEqual([5, 6]);
    expect(await rollbackTidyAuditEntry(result.auditLogId!)).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("a vacated file path cannot become a directory that blocks batch undo", () => withProvider(async () => {
  const root = makeTempFixture("file_as_dir");
  const source = root + "\\report";
  const pdf = source + ".pdf";
  try {
    FileSystem.writeTextFile(source, "first");
    FileSystem.writeTextFile(pdf, "second");
    const [file, document] = await FileSystem.statEntries([source, pdf]);
    const move = { kind: "move", destTemplate: "Other", conflictPolicy: "keepBoth" } as const;
    const first = draftItem(file, root, [move], "first", "First");
    const second = draftItem(document, root, [{ ...move, destTemplate: "{name}" }], "second", "Second");
    const items = await finalizeTidyItems([first, second]);
    expect(items.map((item) => item.willSkip)).toEqual([false, true]);
    expect(items[1].conflict).toBe(true);
    const result = await executeTidyPlan({
      folderPath: root, items, matchedRuleNames: [], skippedTempCount: 0, elapsedMs: 0,
    });
    expect(result.movedCount).toBe(1);
    expect(result.errors.length).toBe(0);
    expect(await rollbackTidyAuditEntry(result.auditLogId!)).toBe(true);
    expect((await FileSystem.statEntries([source, pdf])).map((e) => e.size)).toEqual([5, 6]);

    // Check every ancestor and intermediate step, regardless of row order or case.
    const nested = draftItem(document, root, [
      { ...move, destTemplate: "REPORT\\Staging" }, move,
    ], "nested", "Nested");
    const archive = { ...document, name: "report.zip", path: source + ".zip" };
    const extraction = draftItem(archive, root, [
      { kind: "extract", destTemplate: "{name}", trashArchiveAfter: true },
    ], "extract", "Extract");
    const more = await resolveTidyDestinations([nested, first, extraction]);
    expect(more.map((item) => item.willSkip)).toEqual([true, false, true]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("retry after a chain interruption refuses an external file in the vacated slot", () => withProvider(async () => {
  const root = makeTempFixture("chain_retry");
  try {
    const a = root + "\\a.txt", b = root + "\\b.txt", c = root + "\\c.txt";
    FileSystem.writeTextFile(b, "aa");
    FileSystem.writeTextFile(c, "bbb");
    const stamps = await FileSystem.fileStamps([b, c]);
    const steps = [
      { from: b, to: a, snapshot: { stamp: stamps[0] } },
      { from: c, to: b, snapshot: { stamp: stamps[1] } },
    ];
    const record: TidyRunLogEntry = {
      id: "chain", trigger: "manual", folderPath: root, timestampMs: 1, appliedCount: 2,
      pairs: [{ from: b, to: c }, { from: a, to: b }], ruleNames: [],
    };
    let calls = 0;
    const run = () => replayTidyFiles(record, steps, true, async (from, to, stamp) => {
      if (++calls === 2) throw new Error("locked");
      return moveTidyFile(from, to, stamp);
    });
    expect(await run().then(() => false, () => true)).toBe(true);
    expect(record.progress?.completed).toBe(1);
    FileSystem.writeTextFile(b, "external");
    expect(await run().then(() => false, () => true)).toBe(true);
    expect(calls).toBe(2);
    expect((await FileSystem.statEntries([b]))[0].size).toBe(8);
    FileSystem.deleteEntries([b]);
    await run();
    expect(calls).toBe(3);
    expect((await FileSystem.statEntries([a, b])).map((e) => e.size)).toEqual([2, 3]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("a root replaced during enumeration cannot donate its listing to the new baseline", () => withProvider(async () => {
  const root = makeTempFixture("mid_scan");
  const inbox = FileSystem.createDir(root, "inbox");
  try {
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Watch", enabled: true, autoWatch: true, targetFolder: inbox, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "skip" },
    });
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(inbox);
    const historical = inbox + "\\historical.txt";
    await flushAutoWatchFolderNow(inbox, async (...args) => {
      const oldListing = await scanOrganizer(...args);
      FileSystem.renameEntry(inbox, "old");
      FileSystem.createDir(root, "inbox");
      FileSystem.writeTextFile(historical, "old");
      return oldListing;
    });
    // No rebound notification. The next complete scan must only rebuild the baseline.
    await flushAutoWatchFolderNow(inbox);
    FileSystem.writeTextFile(inbox + "\\fresh.txt", "new");
    await flushAutoWatchFolderNow(inbox);
    expect((await FileSystem.statEntries([historical, inbox + "\\Sorted\\fresh.txt"])).length).toBe(2);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("a new file can grow into a size rule while historical and settled edits stay put", () => withProvider(async () => {
  const root = makeTempFixture("growing");
  try {
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Large", enabled: true, autoWatch: true, targetFolder: root, recursive: false,
      maxDepth: 1, matchMode: "all",
      conditions: [{ id: "size", field: "size", op: "gt", value: "10", numberValue: 10 }],
      action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "skip" },
    });
    const old = root + "\\old.txt", growing = root + "\\growing.txt", settled = root + "\\settled.txt";
    FileSystem.writeTextFile(old, "a");
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(root);
    FileSystem.writeTextFile(growing, "a");
    FileSystem.writeTextFile(settled, "b");
    await flushAutoWatchFolderNow(root);
    for (const chunk of ["abc", "abcdef", "abcdefghijkl"]) {
      FileSystem.writeTextFile(growing, chunk);
      await flushAutoWatchFolderNow(root);
    }
    FileSystem.writeTextFile(old, "new contents");
    FileSystem.writeTextFile(settled, "new contents");
    await flushAutoWatchFolderNow(root);
    const files = await FileSystem.statEntries([old, settled, root + "\\Sorted\\growing.txt"]);
    expect(files.map((e) => e.size)).toEqual([12, 12, 12]);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("a rebound root discards its old baseline before sorting later arrivals", () => withProvider(async () => {
  const root = makeTempFixture("rebound");
  try {
    const inbox = FileSystem.createDir(root, "inbox");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Watch", enabled: true, autoWatch: true, targetFolder: inbox, recursive: false,
      maxDepth: 1, matchMode: "all", conditions: [],
      action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "skip" },
    });
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    setTidyAutoWatchDebounceSec(1);
    setTidyAutoWatchEnabled(true);
    syncDirWatchers(true);
    // Drive the real Windows notification and app polling path. No manual scans.
    const sorted = inbox + "\\Sorted";
    const waitForMove = async (name: string) => {
      for (let i = 0; i < 100; i++) {
        if ((await FileSystem.statEntries([sorted + "\\" + name])).length) return;
        await sleep(100);
      }
      throw new Error("No automatic move for " + name);
    };
    await sleep(1000);
    FileSystem.writeTextFile(inbox + "\\first.txt", "first");
    await waitForMove("first.txt");
    // Queue a real notification against the old root just before replacing it.
    FileSystem.writeTextFile(inbox + "\\pending.txt", "pending");
    await sleep(350);
    FileSystem.renameEntry(inbox, "old");
    FileSystem.createDir(root, "inbox");
    FileSystem.writeTextFile(inbox + "\\historical.txt", "old");
    // Allow the 2 s handle check, reconnect backoff and baseline scan to finish.
    await sleep(3500);
    FileSystem.writeTextFile(inbox + "\\new.txt", "new");
    await waitForMove("new.txt");
    await sleep(1500);
    expect((await FileSystem.statEntries([inbox + "\\historical.txt", sorted + "\\new.txt"])).length).toBe(2);
    expect((await FileSystem.statEntries([root + "\\old\\pending.txt"])).length).toBe(1);
    expect(tidyAuditLog().filter((run) => run.folderPath === inbox && run.trigger === "auto").length).toBe(2);
  } finally {
    stopDirWatchers();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("an enabled blank OR clause cannot broaden a PDF rule on edit, import, or activation", () => withProvider(async () => {
  const root = makeTempFixture("invalid_predicate");
  try {
    FileSystem.writeTextFile(root + "\\photo.jpg", "jpg");
    FileSystem.writeTextFile(root + "\\invoice.pdf", "");
    setTidyRulesForTest([]);
    const pdf: SmartCondition = { id: "pdf", field: "extension", op: "in", value: "pdf" };
    const base = createTidyRule({
      name: "PDF", enabled: true, targetFolder: root, recursive: false, maxDepth: 1, matchMode: "any",
      conditions: [pdf], action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    const invalid: SmartCondition[] = [
      createDefaultCondition("name"),
      { id: "blank", field: "name", op: "glob", value: "  " },
      { id: "ext", field: "extension", op: "notIn", value: " ,; ... " },
      { id: "size", field: "size", op: "gte", value: "bad" },
      { id: "op", field: "size", op: "contains", value: "1" },
      { id: "negative", field: "size", op: "gte", value: "0", numberValue: -1 },
      { id: "days", field: "modified", op: "olderThanDays", value: "" },
    ];
    for (const condition of invalid) {
      const rule = { ...base, conditions: [pdf, condition] };
      expect(await validateTidyRuleDraft(rule)).not.toBe(null);
      expect((await previewSmartRulesJson(JSON.stringify(rule))).valid).toBe(false);
      let rejected = false;
      try { await importSmartRulesJson(JSON.stringify({ tidyRules: [base, rule] }), "replace", "tidy"); }
      catch { rejected = true; }
      expect(rejected).toBe(true);
      expect(tidyRules().length).toBe(1);
      setTidyRulesForTest([{ ...rule, enabled: false }]);
      expect(await toggleTidyRuleEnabled(rule.id, true)).toBe(false);
      expect(await toggleTidyRuleAutoWatch(rule.id, true)).toBe(false);
      let blocked = false;
      try { organizerQuery(root, [rule], true); } catch { blocked = true; }
      expect(blocked).toBe(true);
    }
    const selected = { ...base, selectConditions: true, conditions: [pdf, { ...invalid[0], enabled: false }] };
    await importSmartRulesJson(JSON.stringify(selected), "replace", "tidy");
    expect((await planFolderTidy(root)).items.map((i) => i.entry.name)).toEqual(["invoice.pdf"]);
    const zero = { ...base, conditions: [{ id: "zero", field: "size", op: "lte", value: "", numberValue: 0 }] };
    await importSmartRulesJson(JSON.stringify(zero), "replace", "tidy");
    expect((await planFolderTidy(root)).items.map((i) => i.entry.name)).toEqual(["invoice.pdf"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("undo preserves a replaced staging directory and redo does not claim a user directory", () => withProvider(async () => {
  const root = makeTempFixture("owned");
  try {
    const source = root + "\\a.txt";
    const stage = root + "\\Stage";
    const out = root + "\\Out";
    FileSystem.writeTextFile(source, "move");
    setTidyRulesForTest([]);
    const first = { kind: "move" as const, destTemplate: "Stage", conflictPolicy: "skip" as const };
    createTidyRule({
      name: "Stage", enabled: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: first,
      actions: [first, { ...first, destTemplate: "Out\\Nested" }],
    });
    expect((await executeTidyPlan(await planFolderTidy(root))).movedCount).toBe(2);
    FileSystem.renameEntry(stage, "old-stage");
    FileSystem.createDir(root, "Stage");
    const userStage = await FileSystem.directoryIdentity(stage);
    const release = reservePaths({ read: [stage] });
    if (typeof release === "string") throw new Error(release);
    try {
      await undoLastAction();
      expect((await FileSystem.statEntries([source])).length).toBe(0);
    } finally { release(); }
    await undoLastAction();
    expect((await FileSystem.statEntries([source])).length).toBe(1);
    expect(await FileSystem.directoryIdentity(stage)).toBe(userStage);
    expect(await FileSystem.directoryIdentity(out)).toBe(null);

    FileSystem.createDir(root, "Out");
    const userOut = await FileSystem.directoryIdentity(out);
    await redoLastAction();
    expect((await FileSystem.statEntries([out + "\\Nested\\a.txt"])).length).toBe(1);
    await undoLastAction();
    expect(await FileSystem.directoryIdentity(out)).toBe(userOut);
    expect(await FileSystem.directoryIdentity(out + "\\Nested")).toBe(null);
    expect((await FileSystem.statEntries([source, stage, out])).length).toBe(3);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));

test("auto-watch distinguishes same-path arrivals from edits and its own outputs", () => withProvider(async () => {
  const root = makeTempFixture("arrivals");
  try {
    const history = root + "\\history.txt";
    const source = root + "\\a.txt";
    FileSystem.writeTextFile(history, "before");
    setTidyRulesForTest([]);
    clearTidyAuditLog();
    createTidyRule({
      name: "New files", enabled: true, autoWatch: true, targetFolder: root, recursive: true, maxDepth: 2,
      matchMode: "all", conditions: [], action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "keepBoth" },
    });
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(root);
    FileSystem.writeTextFile(history, "edited in place");
    FileSystem.writeTextFile(source, "first");
    await flushAutoWatchFolderNow(root);
    // No empty snapshot in between these two arrivals.
    FileSystem.writeTextFile(source, "second");
    await flushAutoWatchFolderNow(root);
    const first = root + "\\Sorted\\a.txt", second = root + "\\Sorted\\a - Copy.txt";
    expect((await FileSystem.statEntries([history, first, second])).map((e) => e.size)).toEqual([15, 5, 6]);
    await undoLastAction();
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([source])).length).toBe(1);
    // A different file replaces a known path before the next scan.
    FileSystem.renameEntry(history, "parked.tmp");
    FileSystem.writeTextFile(history, "different file");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([source, root + "\\Sorted\\history.txt"])).length).toBe(2);
    expect(tidyAuditLog().length).toBe(3);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("a scan finishing after undo preserves the restored file and still processes new arrivals", () => withProvider(async () => {
  const root = makeTempFixture("watch_undo");
  const restored = root + "\\undo.txt";
  const fresh = root + "\\fresh.txt";
  try {
    setTidyRulesForTest([]);
    clearTidyAuditLog();
    createTidyRule({
      name: "Incoming", enabled: true, autoWatch: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: { kind: "move", destTemplate: "Sorted", conflictPolicy: "skip" },
    });
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(root);
    FileSystem.writeTextFile(restored, "undo");
    await flushAutoWatchFolderNow(root);
    const run = tidyAuditLog()[0];
    expect(run.pairs[0].from).toBe(restored);

    // Return the real pre-undo listing after the rollback, without a timing race.
    let rolledBack = false;
    await flushAutoWatchFolderNow(root, async (...args) => {
      const beforeUndo = await scanOrganizer(...args);
      rolledBack = await rollbackTidyAuditEntry(run.id);
      FileSystem.writeTextFile(fresh, "new");
      return beforeUndo;
    });
    expect(rolledBack).toBe(true);
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([restored, root + "\\Sorted\\fresh.txt"])).map((e) => e.size)).toEqual([4, 3]);
    expect(tidyAuditLog()[0].pairs.map((pair) => pair.from)).toEqual([fresh]);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("auto-watch retries a busy path without another notification and preserves later arrivals", () => withProvider(async () => {
  const root = makeTempFixture("watch_busy");
  const busy = root + "\\first.txt";
  const unrelated = root + "\\other.tmp";
  let release: (() => void) | undefined;
  try {
    setTidyRulesForTest([]);
    clearTidyAuditLog();
    createTidyRule({
      name: "Incoming", enabled: true, autoWatch: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [], action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    setTidyAutoWatchEnabled(true);
    // No OS watcher: only the bounded retry timer can pick up the deferred item.
    await flushAutoWatchFolderNow(root);
    const held = reservePaths({ read: [busy, unrelated] });
    if (typeof held === "string") throw new Error(held);
    release = held;
    FileSystem.writeTextFile(busy, "first");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([busy])).length).toBe(1);
    FileSystem.writeTextFile(root + "\\second.txt", "second");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([busy, root + "\\Out\\second.txt"])).length).toBe(2);
    release();
    release = undefined;
    for (let i = 0; i < 60 && tidyAuditLog().length < 2; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    expect((await FileSystem.statEntries([root + "\\Out\\first.txt"])).length).toBe(1);
    expect(tidyAuditLog().length).toBe(2);
    await flushAutoWatchFolderNow(root);
    expect(tidyAuditLog().length).toBe(2);
  } finally {
    release?.();
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("keep-both batches 2000 conflicts, then checks only the remaining occupied names", async () => {
  const root = "C:\\Inbox";
  const move = { kind: "move" as const, destTemplate: "Out", conflictPolicy: "keepBoth" as const };
  const drafts = Array.from({ length: 2000 }, (_, n) => {
    const name = "file" + n + ".txt";
    const entry = { name, path: root + "\\" + name, extension: "txt", isDir: false, kind: "document" } as FileEntry;
    return draftItem(entry, root, [move], "test", "Test");
  });
  const sizes: number[] = [];
  const items = await resolveTidyDestinations(drafts, async (paths) => {
    sizes.push(paths.length);
    return sizes.length === 1 ? paths.map((path) => ({ path })) : [];
  });
  expect(sizes).toEqual([2000, 2000]);
  expect(items.every((item, i) => item.conflict && !item.willSkip &&
    item.destPath === root + "\\Out\\file" + i + " - Copy.txt")).toBe(true);

  const seen = new Set<string>();
  const more = await resolveTidyDestinations(drafts.slice(0, 3), async (paths) => {
    for (const path of paths) {
      expect(seen.has(path)).toBe(false);
      seen.add(path);
    }
    return paths.filter((path) => /file[01]\.txt$|file0 - Copy\.txt$/.test(path)).map((path) => ({ path }));
  });
  expect(more.map((i) => i.destPath)).toEqual([
    root + "\\Out\\file0 - Copy (2).txt", root + "\\Out\\file1 - Copy.txt", root + "\\Out\\file2.txt",
  ]);
  expect(seen.has(root + "\\Out\\file2 - Copy.txt")).toBe(false);
  expect(seen.has(root + "\\Out\\file1 - Copy (2).txt")).toBe(false);
});

test("a tag change invalidates the matching row and a pending recycle request only", () => withProvider(async () => {
  const root = makeTempFixture("tag_changes");
  const first = root + "\\first.txt", other = root + "\\other.txt";
  try {
    FileSystem.writeTextFile(first, "keep");
    FileSystem.writeTextFile(other, "move");
    setTidyRulesForTest([]);
    createTidyRule({
      name: "Untagged", enabled: true, targetFolder: root, recursive: false, maxDepth: 1,
      matchMode: "all", conditions: [{ id: "tag", field: "tag", op: "untagged", value: "" }],
      action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    const plan = await planFolderTidy(root);
    expect(plan.items.length).toBe(2);
    const stamps = new Map(plan.items.map((i) => [i.entry.path, i.stamp]));
    const tags = new Map(plan.items.map((i) => [i.entry.path, i.queryTags!]));
    addTagToPaths([first], "red");
    expect(await confirmedTidyPaths(stamps, tags)).toEqual([other]);
    const result = await executeTidyPlan(plan);
    expect(result.errors.length).toBe(1);
    expect(result.movedCount).toBe(1);
    expect((await FileSystem.statEntries([first, root + "\\Out\\other.txt"])).length).toBe(2);
    expect(hasTag(first, "red")).toBe(true);
    await undoLastAction();
  } finally {
    clearTagsOnPaths([first, other]);
    FileSystem.deleteEntries([root]);
  }
}));

test("deselecting or blocking a prerequisite cannot leave a dependent file renamed", () => withProvider(async () => {
  const root = makeTempFixture("dependency");
  const old = FileSystem.createDir(root, "B") + "\\final.txt";
  const incoming = root + "\\incoming.txt";
  try {
    FileSystem.writeTextFile(old, "old");
    FileSystem.writeTextFile(incoming, "new");
    setTidyRulesForTest([]);
    for (const [name, dest] of [["final", "C"], ["incoming", "B"]]) {
      const move = { kind: "move", destTemplate: dest, conflictPolicy: "skip" } as const;
      createTidyRule({
        name, enabled: true, autoWatch: true, targetFolder: root, recursive: true, maxDepth: 2,
        matchMode: "all", conditions: [{ id: name, field: "name", op: "startsWith", value: name }],
        action: move, actions: dest === "B" ? [{ kind: "rename", nameTemplate: "final" }, move] : [move],
      });
    }
    const plan = await planFolderTidy(root);
    expect(plan.items[1].requiresVacated).toEqual([old]);
    const result = await executeTidyPlan(plan, new Set([plan.items[1].id]));
    expect(result.appliedCount).toBe(0);
    expect(result.errors.length).toBe(1);
    setTidyAutoWatchEnabled(true);
    // The second row does not touch C. It must inherit the first row's deferral.
    const release = reservePaths({ read: [root + "\\C\\final.txt"] });
    if (typeof release === "string") throw new Error(release);
    try {
      const blocked = await executeTidyPlan(plan, undefined, { trigger: "auto" });
      expect(blocked.busyPaths).toEqual([old, incoming]);
    } finally {
      release();
    }
    expect((await FileSystem.statEntries([old, incoming])).length).toBe(2);
    const parked = FileSystem.renameEntry(old, "parked.txt");
    const stale = await executeTidyPlan(plan);
    expect(stale.appliedCount).toBe(0);
    expect((await FileSystem.statEntries([incoming])).length).toBe(1);
    FileSystem.renameEntry(parked, "final.txt");
    expect((await executeTidyPlan(plan)).movedCount).toBe(2);
    await undoLastAction();
    expect((await FileSystem.statEntries([old, incoming])).length).toBe(2);
  } finally {
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("a bad template expansion cannot swallow other arrivals or fall through to a later rule", () => withProvider(async () => {
  const root = makeTempFixture("template");
  try {
    setTidyRulesForTest([]);
    for (const destTemplate of ["{name}", "Fallback"]) {
      createTidyRule({
        name: destTemplate, enabled: true, autoWatch: true, targetFolder: root, recursive: false,
        maxDepth: 1, matchMode: "all", conditions: [],
        action: { kind: "move", destTemplate, conflictPolicy: "skip" },
      });
    }
    setTidyAutoWatchEnabled(true);
    await flushAutoWatchFolderNow(root);
    const bad = root + "\\..txt";
    FileSystem.writeTextFile(bad, "bad stem");
    FileSystem.writeTextFile(root + "\\good.txt", "good");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([bad, root + "\\good\\good.txt"])).length).toBe(2);
    FileSystem.writeTextFile(root + "\\next.txt", "next");
    await flushAutoWatchFolderNow(root);
    expect((await FileSystem.statEntries([bad, root + "\\next\\next.txt"])).length).toBe(2);
  } finally {
    stopTidyAutoWatch();
    setTidyAutoWatchEnabled(false);
    FileSystem.deleteEntries([root]);
  }
}));

test("Rust regex validation rejects the entire import and activation before changing rules", () => withProvider(async () => {
  const root = makeTempFixture("regex_import");
  try {
    setTidyRulesForTest([]);
    const good = createTidyRule({
      name: "Good", enabled: true, targetFolder: root, recursive: false, maxDepth: 1, matchMode: "all",
      conditions: [{ id: "rx", field: "name", op: "regex", value: "^report" },
        { ...createDefaultCondition("size"), ...sizePatch("20", "MB") }],
      action: { kind: "move", destTemplate: "Out", conflictPolicy: "skip" },
    });
    // This compiles in JS but not in the Rust engine used to scan the folder.
    const broken = { ...good, id: "bad-regex", name: "Bad pattern",
      conditions: [{ ...good.conditions[0], value: "(?=pdf)" }] };
    const text = JSON.stringify({ tidyRules: [good, broken] });
    const preview = await previewSmartRulesJson(text);
    expect(preview.valid).toBe(false);
    expect(preview.error?.includes(broken.name)).toBe(true);
    for (const mode of ["merge", "replace"] as const) {
      let rejected = false;
      try { await importSmartRulesJson(text, mode, "tidy"); } catch { rejected = true; }
      expect(rejected).toBe(true);
      expect(tidyRules()).toEqual([good]);
    }
    setTidyRulesForTest([{ ...broken, enabled: false }]);
    expect(await toggleTidyRuleEnabled(broken.id, true)).toBe(false);
    expect(await toggleTidyRuleAutoWatch(broken.id, true)).toBe(false);
    const selected = { ...good, selectConditions: true,
      conditions: [...good.conditions, { ...broken.conditions[0], id: "off", enabled: false }] };
    await importSmartRulesJson(JSON.stringify(selected), "replace", "tidy");
    FileSystem.writeTextFile(root + "\\report.txt", "x".repeat(25 * 1024));
    expect((await planFolderTidy(root)).items.length).toBe(0);
  } finally {
    FileSystem.deleteEntries([root]);
  }
}));
