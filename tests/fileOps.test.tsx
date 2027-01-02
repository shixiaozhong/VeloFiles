// E2E tests for file transfer, conflicts, undo/redo, tags, batch rename, drag & drop, and folder sizes.
import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { OsShell, type SystemIconRequest, type TrashItem } from "os-shell";
import { renameSelectionEnd } from "../src/components/InlineRenameInput";
import { formatBytes, pathToFileUrl } from "../src/format";
import { CLICK_TO_RENAME_DELAY_MS, createExternalDrop } from "../src/components/file-list/fileListInteractions";
import { createFolderOnlyHover } from "../src/components/externalDrop";
import { findMatchingTrashItem } from "../src/store/actionsHistory";
import { APP_ENTRY, DESKTOP, enterFolder } from "./testHelpers";

// Keep file-operation tests off the developer's real Windows clipboard.
const clipboardDesktop = {
  ...DESKTOP,
  modules: {
    "os-shell": {
      "OsShell.writeFileClipboard": 1,
      "OsShell.clipboardSequence": 1,
    },
  },
};

test("publishes the selected paths and preferred effect for copy and cut", async () => {
  const writes: unknown[] = [];
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.writeFileClipboard": (...args: unknown[]) => writes.push(args),
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:App.tsx");
  await app.keyboard.press("mod+c");
  await app.keyboard.press("mod+x");
  const file = FileSystem.currentDir() + "\\App.tsx";
  expect(writes).toEqual([[[file], false, 0], [[file], true, 0]]);
});

test("does not move a file after another app replaces the cut", async () => {
  let reads = 0;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.writeFileClipboard": 1,
        "OsShell.clipboardSequence": 2,
      },
      nsh: { "Clipboard.readFiles": () => { reads++; return []; } },
    },
  });
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "clipboard-" + Date.now());
  try {
    const dest = FileSystem.createDir(root, "destination");
    FileSystem.createFile(root, "sample.txt");
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sample.txt");
    await app.press("label:sample.txt");
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    const before = reads;
    await app.keyboard.press("mod+v");
    await app.waitUntil(() => reads > before);
    expect((await FileSystem.listDir(dest, true)).entries.length).toBe(0);
    expect((await FileSystem.listDir(root, true)).entries.some((e) => e.name === "sample.txt")).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("a failed Windows cut cannot turn an external copy of the same path into a move", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "failed-cut-" + Date.now());
  try {
    const dest = FileSystem.createDir(root, "destination");
    const file = FileSystem.createFile(root, "sample.txt");
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": { "OsShell.writeFileClipboard": 0 },
        nsh: { "Clipboard.readFiles": () => [pathToFileUrl(file)] },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sample.txt");
    await app.press("label:sample.txt");
    await app.keyboard.press("mod+x");
    await app.waitFor("Could not cut items. Try again.");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+v");
    await app.waitFor("label:sample.txt");
    expect((await FileSystem.listDir(root, true)).entries.some((e) => e.path === file)).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("supports Ctrl+Z / Ctrl+Y undo and redo for rename and copy", async () => {
  const app = await open(APP_ENTRY, clipboardDesktop);
  await app.waitFor("App.tsx");

  const tempBase = `${FileSystem.currentDir()}\\.nsh`;
  const undoDir = FileSystem.createDir(tempBase, `undo-test-${Date.now()}`);
  FileSystem.createFile(undoDir, "alpha.txt");

  try {
    await enterFolder(app, undoDir);
    await app.waitFor("alpha.txt");

    // Select alpha.txt and rename it inline via F2 (no modal dialog, stem pre-selected, Escape cancels)
    await app.press("label:alpha.txt");
    await app.waitFor("1 selected");
    await app.keyboard.press("f2");
    await app.waitFor("id:inline-rename-input");
    expect(app.shows("id:dialog-name-input")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:inline-rename-input", { state: "gone" });
    await app.waitFor("label:alpha.txt");

    // Re-enter inline rename; verify stem selection calculation and commit rename via Enter
    expect(renameSelectionEnd("46abdc885a643700841f7f5f5340b192 - Copy.gif", false)).toBe(39);
    expect(renameSelectionEnd("Screenshots", true)).toBe(11);
    expect(renameSelectionEnd(".gitignore", false)).toBe(10);

    await app.keyboard.press("f2");
    await app.waitFor("id:inline-rename-input");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:inline-rename-input", "beta.txt");
    await app.submit("id:inline-rename-input");
    await app.waitFor("id:inline-rename-input", { state: "gone" });
    await app.waitFor("beta.txt");

    // Ctrl+Z undoes rename back to alpha.txt; Ctrl+Y redoes back to beta.txt
    await app.keyboard.press("mod+z");
    await app.waitFor("alpha.txt");
    await app.keyboard.press("mod+y");
    await app.waitFor("beta.txt");

    // Copy & Paste creates "beta - Copy.txt"; Ctrl+Z deletes the copy; Ctrl+Y recreates it
    await app.press("label:beta.txt");
    await app.keyboard.press("mod+c");
    await app.keyboard.press("mod+v");
    await app.waitFor("beta - Copy.txt");

    await app.keyboard.press("mod+z");
    await app.waitFor("beta - Copy.txt", { state: "gone" });
    // The directory watcher can report removal before the history operation completes.
    await app.waitFor("Undid copy “beta - Copy.txt”");

    await app.keyboard.press("mod+y");
    await app.waitFor("beta - Copy.txt");
    await app.waitFor("Redid copy “beta - Copy.txt”");

    // Replace the redo output with a different file at the same path.
    const copy = undoDir + "\\beta - Copy.txt";
    FileSystem.renameEntry(copy, "saved.txt");
    FileSystem.createFile(undoDir, "beta - Copy.txt");
    await app.keyboard.press("mod+z");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Undo stopped")));
    expect((await FileSystem.statEntries([copy])).length).toBe(1);
  } finally {
    try {
      FileSystem.deleteEntries([undoDir]);
    } catch {
      // Ignore cleanup errors
    }
  }
});

test("redo without a copy snapshot leaves the preceding undo available", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "redo-snapshot-" + Date.now());
  try {
    const original = FileSystem.createFile(root, "item.txt");
    let recycled = 0;
    const app = await open(APP_ENTRY, {
      ...clipboardDesktop,
      modules: {
        ...clipboardDesktop.modules,
        "os-shell": {
          ...clipboardDesktop.modules["os-shell"],
          "OsShell.trashEntriesAsync": (...args: unknown[]) => {
            const [path] = args[0] as string[];
            FileSystem.renameEntry(path, "recycled-" + ++recycled + ".txt");
            return 1;
          },
        },
        "explorer-fs": {
          "FileSystem.transferEntriesAsync": () => {
            const [copy] = FileSystem.copyEntriesDetailed([original], root);
            return { completed: [{ from: original, to: copy.to }] };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:item.txt");
    await app.press("label:item.txt");
    await app.keyboard.press("mod+c");
    await app.keyboard.press("mod+v");
    await app.waitFor("label:item - Copy.txt");
    await app.keyboard.press("mod+v");
    await app.waitFor("label:item - Copy (2).txt");
    await app.keyboard.press("mod+z");
    await app.waitFor("label:recycled-1.txt");
    await app.keyboard.press("mod+y");
    await app.waitUntil(() => app.texts().some((text) => text.includes("without a verification snapshot")));
    await app.waitFor("label:item - Copy (2).txt");
    await app.keyboard.press("mod+z");
    await app.waitFor("label:item - Copy.txt", { state: "gone" });
    expect(app.shows("label:item - Copy (2).txt")).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("assigns colored file tags, filters via Sidebar Tags view, and searches tag:red in Launcher", async () => {
  const app = await open(APP_ENTRY, {
    ...DESKTOP, storage: { "explorer.prefs.v1": JSON.stringify({ launcherEnabled: true }) },
  });
  await app.waitFor("App.tsx");

  // Select App.tsx and assign the Red tag via the CommandBar tag menu
  await app.press("label:App.tsx");
  expect(app.texts().some((t) => t.startsWith("1 selected"))).toBe(true);
  await app.press("label:Assign tags");
  await app.waitFor("Clear tags");
  await app.press("label:Red");

  // Switch to the Tags tab inside Favorites and open the Red Tag view -> App.tsx must appear
  await app.press("label:Tags tab");
  await app.waitFor("label:Tag Red");
  await app.press("label:Tag Red");
  await app.waitFor("Red Tag");
  await app.waitFor("App.tsx");

  // External Quick Launcher tag:red query should also surface App.tsx via Alt+Space
  await app.keyboard.press("alt+space");
  await app.waitFor("id:launcher-search-input");
  await app.type("id:launcher-search-input", "tag:red");
  await app.waitFor("Open Red Tag view");
  await app.keyboard.press("escape");
  await app.waitFor("id:launcher-search-input", { state: "gone" });

  // Clear the Red tag -> Red Tag view becomes empty
  await app.press("label:App.tsx");
  await app.press("label:Assign tags");
  await app.waitFor("Clear tags");
  await app.press("label:Clear tags");
  await app.waitFor("No Red-tagged items");

  // Toggling Colored file tags off in Settings hides the Tags tab cleanly
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-files");
  await app.waitFor("Colored file tags");
  await app.press("label:Enable colored file tags");
  await app.waitFor("label:Tags tab", { state: "gone" });
  await app.press("label:Enable colored file tags");
  await app.waitFor("label:Tags tab");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
});

test("moves tags to the other pane and restores their paths on undo and redo", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "tag-transfer-" + Date.now());
  try {
    const source = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "destination");
    const file = FileSystem.createFile(source, "tagged.txt");
    const moved = dest + "\\tagged.txt";
    const tagPaths = () => Object.keys(JSON.parse(app.storage()["explorer.tags.v1"] ?? "{}"));
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.press("label:Dual pane >> nth=0");
    await app.waitFor("id:pane-right");
    await enterFolder(app, source);
    await app.waitFor("label:tagged.txt");
    await app.press("label:tagged.txt");
    await app.press("label:Assign tags");
    await app.press("label:Red");
    await app.waitUntil(() => tagPaths().includes(file.toLowerCase()));

    await app.rightClick("label:tagged.txt");
    await app.press("label:Move to other pane");
    await app.waitUntil(() => tagPaths().includes(moved.toLowerCase()));
    expect(tagPaths().includes(file.toLowerCase())).toBe(false);
    expect((await FileSystem.listDir(dest, true)).entries.length).toBe(1);
    await app.keyboard.press("mod+z");
    await app.waitUntil(() => tagPaths().includes(file.toLowerCase()));
    expect((await FileSystem.listDir(dest, true)).entries.length).toBe(0);
    await app.keyboard.press("mod+y");
    await app.waitUntil(() => tagPaths().includes(moved.toLowerCase()));
    expect((await FileSystem.listDir(source, true)).entries.length).toBe(0);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partially completed cut can be undone, redone and retried for remaining files", async () => {
  const app = await open(APP_ENTRY, clipboardDesktop);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "partial-transfer-" + Date.now());
  try {
    const source = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "destination");
    FileSystem.createFile(source, "a.txt");
    const missing = FileSystem.createFile(source, "b.txt");
    await enterFolder(app, source);
    await app.waitFor("label:b.txt");
    await app.press("label:a.txt");
    await app.keyboard.press("mod+a");
    await app.waitFor("2 selected");
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    FileSystem.deleteEntries([missing]);
    await app.keyboard.press("mod+v");
    await app.waitFor("label:a.txt");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Moved 1 of 2")));
    await app.waitFor("id:transfer-results >> text:Failed");
    await app.press("id:tasks-clear-finished");
    await app.waitFor("id:transfer-results", { state: "gone" });
    await app.keyboard.press("mod+z");
    await app.waitFor("This folder is empty");
    expect((await FileSystem.listDir(source, true)).entries[0].name).toBe("a.txt");
    await app.keyboard.press("mod+y");
    await app.waitFor("label:a.txt");

    FileSystem.createFile(source, "b.txt");
    await app.keyboard.press("mod+v");
    await app.waitFor("label:b.txt");
    expect((await FileSystem.listDir(dest, true)).entries.length).toBe(2);
    await app.keyboard.press("mod+z");
    await app.waitFor("label:b.txt", { state: "gone" });
    expect((await FileSystem.listDir(dest, true)).entries[0].name).toBe("a.txt");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("a failed link prompts once and continues the same copy after Skip", async () => {
  const root = FileSystem.createDir(
    FileSystem.currentDir() + "\\.nsh",
    "link-prompt-" + Date.now(),
  );
  try {
    const source = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "destination");
    const link = source + "\\logs";
    const calls: string[] = [];
    let skipped = false;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        ...clipboardDesktop.modules,
        "explorer-fs": {
          "FileSystem.startTransferJob": () => {
            calls.push("start");
            return 92;
          },
          "FileSystem.pollTransferJob": () => ({
            jobId: 92,
            state: skipped ? "done" : "running",
            totalItems: 1,
            processedItems: skipped ? 1 : 0,
            currentName: "source",
            totalBytes: 0,
            transferredBytes: 0,
            linkIssue: skipped ? null : { path: link, error: "Access denied", skipItem: null },
            skippedLinks: skipped ? 1 : 0,
            completed: skipped
              ? [{ from: source, to: dest + "\\source", copySnapshot: "snapshot" }]
              : [],
            overwrittenDestinations: [],
            skippedCount: 0,
            skippedSources: [],
            error: null,
          }),
          "FileSystem.skipTransferLink": () => {
            calls.push("skip");
            skipped = true;
          },
          "FileSystem.cancelTransferJob": () => {
            calls.push("cancel");
          },
          "FileSystem.releaseTransferJob": () => {
            calls.push("release");
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:source");
    await app.press("label:source");
    await app.keyboard.press("mod+c");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    app.onDialog((dialog) => {
      expect(dialog.message).toContain(link);
      expect(dialog.message).toContain("Access denied");
      return "Skip";
    });
    await app.keyboard.press("mod+v");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Skipped links: 1")));
    expect(calls).toEqual(["start", "skip", "release"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("blocks deleting the destination during a copy and requires a manual retry", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "copy-busy-" + Date.now());
  try {
    const dest = FileSystem.createDir(root, "destination");
    FileSystem.createFile(root, "source.txt");
    let cancelled = false;
    let trashStarts = 0;
    let trashFinished = false;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          ...clipboardDesktop.modules["os-shell"],
          "OsShell.startTrashJob": () => {
            trashStarts++;
            return 81;
          },
          "OsShell.pollTrashJob": () => ({
            jobId: 81,
            state: "done",
            totalItems: 1,
            processedItems: 1,
            totalBytes: 0,
            processedBytes: 0,
            currentName: "destination",
            error: null,
          }),
          "OsShell.releaseTrashJob": () => {
            trashFinished = true;
          },
        },
        "explorer-fs": {
          "FileSystem.startTransferJob": () => 80,
          "FileSystem.pollTransferJob": () => ({
            jobId: 80,
            state: cancelled ? "cancelled" : "running",
            totalItems: 1,
            processedItems: 0,
            totalBytes: 2,
            transferredBytes: 1,
            currentName: "source.txt",
            completed: [],
            overwrittenDestinations: [],
            skippedCount: 0,
            skippedSources: [],
            error: null,
          }),
          "FileSystem.cancelTransferJob": () => {
            cancelled = true;
          },
          "FileSystem.releaseTransferJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:source.txt");
    await app.press("label:source.txt");
    await app.keyboard.press("mod+c");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+v");
    await app.waitFor("id:transfer-progress-banner");
    await enterFolder(app, root);
    await app.waitFor("label:destination");
    await app.press("label:destination");
    await app.keyboard.press("mod+d");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Operation blocked")));
    expect(trashStarts).toBe(0);
    await app.press("id:transfer-cancel-btn");
    await app.waitFor("id:transfer-progress-banner", { state: "gone" });
    expect(trashStarts).toBe(0);
    await app.press("label:source.txt");
    await app.press("label:destination");
    await app.keyboard.press("mod+d");
    await app.waitUntil(() => trashFinished);
    expect(trashStarts).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("a committed copy with cleanup errors leaves only unprocessed paths on the cut clipboard", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "cut-cleanup-" + Date.now());
  try {
    const src = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "dest");
    const pending = FileSystem.createFile(src, "a.txt");
    const committed = FileSystem.createFile(src, "b.txt");
    const backup = dest + "\\previous";
    const writes: unknown[] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.writeFileClipboard": (...args: unknown[]) => { writes.push(args[0]); return 1; },
          "OsShell.clipboardSequence": 1,
        },
        "explorer-fs": {
          "FileSystem.startTransferJob": () => 91,
          "FileSystem.pollTransferJob": () => ({
            jobId: 91, state: "error", totalBytes: 2, transferredBytes: 1,
            totalItems: 2, processedItems: 1, currentName: "a.txt",
            completed: [{
              from: committed, to: dest + "\\b.txt",
              cleanup: { stage: "source", backupPath: backup, detail: "in use" },
            }],
            overwrittenDestinations: [dest + "\\b.txt"],
            skippedCount: 0, skippedSources: [], error: "Could not read file: denied",
          }),
          "FileSystem.releaseTransferJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, src);
    await app.waitFor("label:b.txt");
    await app.press("label:a.txt");
    await app.keyboard.press("mod+a");
    await app.waitFor("2 selected");
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+v");
    await app.waitUntil(() => writes.length === 2);
    expect(writes[1]).toEqual([pending]);
    await app.waitUntil(() => app.texts().some((text) =>
      text.includes("Copy kept") && text.includes(backup) && text.includes("denied"),
    ));
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("move undo consumes a committed restore with a cleanup warning and keeps both tags", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "undo-cleanup-" + Date.now());
  try {
    const source = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "destination");
    const original = FileSystem.createFile(source, "item.txt");
    const moved = dest + "\\item.txt";
    let attempts = 0;
    const app = await open(APP_ENTRY, {
      ...clipboardDesktop,
      modules: {
        ...clipboardDesktop.modules,
        "explorer-fs": {
          "FileSystem.moveExactAsync": () => {
            attempts++;
            FileSystem.copyEntries([moved], source);
            return { stage: "source", detail: "file locked" };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, source);
    await app.waitFor("label:item.txt");
    await app.press("label:item.txt");
    await app.press("label:Assign tags");
    await app.press("label:Red");
    const tags = () => Object.keys(JSON.parse(app.storage()["explorer.tags.v1"] ?? "{}"));
    await app.waitUntil(() => tags().includes(original.toLowerCase()));
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+v");
    await app.waitUntil(() => tags().includes(moved.toLowerCase()));
    await enterFolder(app, source);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+z");
    await app.waitFor("label:item.txt");
    await app.waitUntil(() => app.texts().some((text) =>
      text.includes("Copy kept at “" + original + "”") && text.includes(moved) && text.includes("file locked"),
    ));
    expect(tags()).toContain(original.toLowerCase());
    expect(tags()).toContain(moved.toLowerCase());
    await app.keyboard.press("mod+y");
    await app.keyboard.press("mod+z");
    expect(attempts).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("retries a partially blocked move undo without replaying files already restored", async () => {
  const app = await open(APP_ENTRY, clipboardDesktop);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "partial-undo-" + Date.now());
  try {
    const source = FileSystem.createDir(root, "source");
    const dest = FileSystem.createDir(root, "destination");
    FileSystem.createFile(source, "a.txt");
    FileSystem.createFile(source, "b.txt");
    await enterFolder(app, source);
    await app.waitFor("label:b.txt");
    await app.press("label:a.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+v");
    await app.waitFor("label:b.txt");

    // b is restored first. A new a at the source prevents the second restore.
    const conflict = FileSystem.createFile(source, "a.txt");
    await app.keyboard.press("mod+z");
    await app.waitFor("label:b.txt", { state: "gone" });
    expect((await FileSystem.listDir(dest, true)).entries[0].name).toBe("a.txt");
    expect((await FileSystem.listDir(source, true)).entries.length).toBe(2);
    FileSystem.deleteEntries([conflict]);
    await app.keyboard.press("mod+z");
    await app.waitFor("This folder is empty");
    await app.keyboard.press("mod+y");
    await app.waitFor("label:a.txt");
    await app.keyboard.press("mod+y");
    await app.waitFor("label:b.txt");
    expect((await FileSystem.listDir(source, true)).entries.length).toBe(0);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("cutting a folder preserves nested tags at the collision-resolved destination", async () => {
  const app = await open(APP_ENTRY, clipboardDesktop);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "folder-tags-" + Date.now());
  try {
    const source = FileSystem.createDir(root, "source");
    const folder = FileSystem.createDir(source, "docs");
    const file = FileSystem.createFile(folder, "notes.txt");
    const dest = FileSystem.createDir(root, "destination");
    FileSystem.createDir(dest, "docs");
    const tagPaths = () => Object.keys(JSON.parse(app.storage()["explorer.tags.v1"] ?? "{}"));
    await enterFolder(app, folder);
    await app.waitFor("label:notes.txt");
    await app.press("label:notes.txt");
    await app.press("label:Assign tags");
    await app.press("label:Red");
    await app.waitUntil(() => tagPaths().includes(file.toLowerCase()));
    await enterFolder(app, source);
    await app.waitFor("label:docs");
    await app.press("label:docs");
    await app.keyboard.press("mod+x");
    await enterFolder(app, dest);
    await app.keyboard.press("mod+v");
    await app.waitFor("id:transfer-conflict-dialog");
    await app.press("id:conflict-keep-both");
    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });
    await app.waitFor("label:docs - Copy");
    const moved = (dest + "\\docs - Copy\\notes.txt").toLowerCase();
    await app.waitUntil(() => tagPaths().includes(moved));
    expect(tagPaths().includes(file.toLowerCase())).toBe(false);
    await app.keyboard.press("mod+z");
    await app.waitUntil(() => tagPaths().includes(file.toLowerCase()));
    expect(tagPaths().includes(moved)).toBe(false);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("resolves copy and move name conflicts with Overwrite, Skip, Keep both, and Apply to all", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open(APP_ENTRY, clipboardDesktop);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(curDir + "\\.nsh", "conflict-e2e-" + Date.now());
  try {
    const src = FileSystem.createDir(root, "source");
    const dst = FileSystem.createDir(root, "dest");

    const makeNonEmpty = (dir: string, name: string) => {
      const copied = FileSystem.transferEntries([curDir + "\\nsh.json"], dir, "copy");
      return FileSystem.renameEntry(copied.completed[0].to, name);
    };

    makeNonEmpty(src, "a.txt");
    makeNonEmpty(src, "b.txt");
    makeNonEmpty(src, "c.txt");
    makeNonEmpty(src, "d.txt");
    FileSystem.createFile(dst, "a.txt");
    FileSystem.createFile(dst, "b.txt");
    FileSystem.createFile(dst, "c.txt");

    const nonEmptySize = (await FileSystem.inspectProperties(curDir + "\\nsh.json")).totalBytes;

    await enterFolder(app, src);
    await app.waitFor("label:d.txt");
    await app.press("label:a.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+c");

    await enterFolder(app, dst);
    await app.waitFor("label:c.txt");
    await app.keyboard.press("mod+v");

    await app.waitFor("id:transfer-conflict-dialog");
    await app.waitFor("Destination already has “a.txt”");
    await app.press("id:conflict-overwrite");

    await app.waitFor("Destination already has “b.txt”");
    await app.press("id:conflict-skip");

    await app.waitFor("Destination already has “c.txt”");
    await app.press("id:conflict-keep-both");

    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });
    await app.waitFor("label:d.txt");
    await app.waitFor("label:c - Copy.txt");

    const dstEntries = new Map(
      (await FileSystem.listDir(dst, true)).entries.map((e) => [e.name, e.size]),
    );
    expect(dstEntries.get("a.txt")).toBe(nonEmptySize);
    expect(dstEntries.get("b.txt")).toBe(0);
    expect(dstEntries.get("c.txt")).toBe(0);
    expect(dstEntries.get("c - Copy.txt")).toBe(nonEmptySize);
    expect(dstEntries.get("d.txt")).toBe(nonEmptySize);

    const batchSrc = FileSystem.createDir(root, "batch-src");
    makeNonEmpty(batchSrc, "x.txt");
    makeNonEmpty(batchSrc, "y.txt");
    FileSystem.createFile(dst, "x.txt");
    FileSystem.createFile(dst, "y.txt");

    await enterFolder(app, batchSrc);
    await app.waitFor("label:y.txt");
    await app.press("label:x.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("mod+x");

    await enterFolder(app, dst);
    await app.waitFor("label:y.txt");
    await app.keyboard.press("mod+v");

    await app.waitFor("id:transfer-conflict-dialog");
    await app.waitFor("Conflict 1 of 2");
    await app.press("label:Apply to all remaining conflicts");
    await app.press("id:conflict-overwrite");
    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });

    await app.waitUntil(() =>
      app.texts().some((t) => t.includes("Moved 2 items")),
    );
    expect((await FileSystem.listDir(batchSrc, true)).entries.length).toBe(0);
    const afterBatch = new Map(
      (await FileSystem.listDir(dst, true)).entries.map((e) => [e.name, e.size]),
    );
    expect(afterBatch.get("x.txt")).toBe(nonEmptySize);
    expect(afterBatch.get("y.txt")).toBe(nonEmptySize);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("New menu creates the chosen format and protects existing files", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "new-types-" + Date.now());
  try {
    FileSystem.createFile(root, "New Markdown document.md");
    FileSystem.writeTextFile(root + "\\keep.json", "original");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:keep.json");
    const choose = async (label: string) => {
      // The previous dialog can still cover the toolbar during its exit animation.
      await app.waitFor("id:dialog-submit", { state: "gone" });
      await app.press("id:new-menu-trigger");
      await app.waitFor("label:" + label);
      expect(app.shows("label:ZIP archive")).toBe(false);
      await app.press("label:" + label);
      await app.waitFor("id:dialog-name-input");
    };
    await choose("Markdown document");
    expect(app.value("id:dialog-name-input")).toBe("New Markdown document (2).md");
    await app.keyboard.press("m");
    expect(app.value("id:dialog-name-input")).toBe("m.md");
    await app.keyboard.press("enter");
    await app.waitFor("label:m.md");

    await choose("JSON file");
    await app.keyboard.press("mod+a");
    await app.type("id:dialog-name-input", "keep");
    await app.press("id:dialog-submit");
    await app.waitUntil(() => app.texts().some((text) => text.includes("already exists")));
    expect((await FileSystem.statEntries([root + "\\keep.json"]))[0].size).toBe(8);
    await app.keyboard.press("escape");
    await app.waitFor("id:dialog-name-input", { state: "gone" });

    for (const [label, ext] of [
      ["Word document", "docx"], ["Excel worksheet", "xlsx"], ["PowerPoint presentation", "pptx"],
      ["BMP image", "bmp"], ["CSV file", "csv"], ["JSON file", "json"],
    ]) {
      await choose(label);
      const name = app.value("id:dialog-name-input")!;
      expect(name.endsWith("." + ext)).toBe(true);
      await app.press("id:dialog-submit");
      await app.waitFor("label:" + name);
      expect((await FileSystem.statEntries([root + "\\" + name]))[0].size > 0).toBe(true);
    }
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("New shortcut from the blank area menu checks the target and accepts a folder", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "new-folder-link-" + Date.now());
  try {
    const folder = FileSystem.createDir(root, "Example");
    FileSystem.createFile(root, "Example - Shortcut.lnk");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:Example");
    await app.rightClick("id:pane-left-row-gutter >> nth=0");
    await app.waitFor("More options");
    await app.hover("text:New >> nth=1");
    await app.waitFor("label:Shortcut");
    expect(app.shows("label:ZIP archive")).toBe(false);
    await app.press("label:Shortcut");
    await app.waitFor("id:shortcut-target-input");
    await app.press("id:dialog-submit");
    await app.waitFor("Enter or choose an existing file or folder path.");
    await app.press("label:Choose folder");
    await app.waitFor("id:folder-picker-entry-Example");
    expect(app.value("id:folder-picker-path")).toBe(root);
    await app.press("id:folder-picker-entry-Example");
    await app.waitFor("No folders in this view");
    await app.press("id:folder-picker-confirm");
    await app.waitUntil(() => app.value("id:shortcut-target-input") === folder);
    const name = "Example - Shortcut (2).lnk";
    expect(app.value("id:dialog-name-input")).toBe(name);
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-name-input", { state: "gone" });
    expect(OsShell.resolveShortcutTarget(root + "\\" + name)?.toLowerCase()).toBe(folder.toLowerCase());
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("file picker for a new shortcut accepts extensionless targets and preserves a custom name", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "picker-shortcut-" + Date.now());
  try {
    const target = FileSystem.createFile(root, "LICENSE");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:LICENSE");
    await app.rightClick("id:pane-left-row-gutter >> nth=0");
    await app.waitFor("More options");
    await app.hover("text:New >> nth=1");
    await app.waitFor("label:Shortcut");
    await app.press("label:Shortcut");
    await app.waitFor("id:dialog-name-input");
    await app.type("id:dialog-name-input", "My link");
    const name = app.value("id:dialog-name-input");
    await app.press("label:Choose file");
    await app.waitFor("id:file-picker-entry-LICENSE");
    expect(app.shows("id:file-picker-type")).toBe(false);
    expect(app.accessibility("id:file-picker-confirm")?.disabled).toBe(true);
    await app.press("id:file-picker-entry-LICENSE");
    expect(app.value("id:file-picker-name")).toBe("LICENSE");
    await app.press("id:file-picker-confirm");
    await app.waitUntil(() => app.value("id:shortcut-target-input") === target);
    expect(app.value("id:dialog-name-input")).toBe(name);
    await app.press("label:Choose file");
    await app.waitFor("id:file-picker-name");
    await app.keyboard.press("escape");
    await app.waitFor("id:shortcut-target-input");
    expect(app.value("id:shortcut-target-input")).toBe(target);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("New shortcut uses the selection and resolves to the original item", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "new-shortcut-" + Date.now());
  try {
    const source = FileSystem.createFile(root, "original.txt");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:original.txt");
    await app.press("label:original.txt");
    await app.press("id:new-menu-trigger");
    await app.press("label:Shortcut");
    await app.waitFor("id:shortcut-target-input");
    expect(app.value("id:shortcut-target-input")).toBe(source);
    const name = app.value("id:dialog-name-input")!;
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-name-input", { state: "gone" });
    expect(OsShell.resolveShortcutTarget(root + "\\" + name)?.toLowerCase()).toBe(source.toLowerCase());
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("typing replaces the default new folder name", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  await app.keyboard.press("mod+shift+n");
  await app.waitFor("id:dialog-name-input");
  expect(app.value("id:dialog-name-input")).toBe("New folder");
  await app.keyboard.press("x");
  await app.keyboard.press("y");
  expect(app.value("id:dialog-name-input")).toBe("xy");
});

test("batch renames multiple selected files with F2, live preview, and Ctrl+Z / Ctrl+Y undo", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(curDir + "\\.nsh", "batch-rename-e2e-" + Date.now());
  try {
    FileSystem.createFile(root, "IMG_01.txt");
    FileSystem.createFile(root, "IMG_02.txt");
    FileSystem.createFile(root, "IMG_03.txt");

    await enterFolder(app, root);
    await app.waitFor("label:IMG_03.txt");

    await app.press("label:IMG_01.txt");
    await app.keyboard.press("mod+a");
    await app.waitFor("3 selected");
    await app.keyboard.press("f2");

    await app.waitFor("id:batch-rename-dialog");
    await app.waitFor("Batch rename 3 items");

    await app.type("id:batch-find-input", "IMG_");
    await app.type("id:batch-replace-input", "Photo_");
    await app.waitFor("Photo_01.txt");
    await app.waitFor("Photo_02.txt");
    await app.waitFor("Photo_03.txt");

    await app.press("id:batch-rename-submit");
    await app.waitFor("id:batch-rename-dialog", { state: "gone" });
    await app.waitFor("label:Photo_01.txt");
    await app.waitFor("label:Photo_03.txt");

    // Ctrl+Z undoes all 3 renames together; Ctrl+Y redoes all 3 together
    await app.keyboard.press("mod+z");
    await app.waitFor("label:IMG_01.txt");
    await app.waitFor("label:IMG_03.txt");

    await app.keyboard.press("mod+y");
    await app.waitFor("label:Photo_01.txt");
    await app.waitFor("label:Photo_03.txt");

    // Reopen via F2 (all 3 remain selected after undo/redo), switch to Numbering mode
    await app.keyboard.press("f2");
    await app.waitFor("id:batch-rename-dialog");
    await app.press("id:batch-mode-number");
    await app.type("id:batch-base-input", "Trip");
    await app.waitFor("Trip_01.txt");
    await app.waitFor("Trip_03.txt");
    await app.press("id:batch-rename-submit");
    await app.waitFor("id:batch-rename-dialog", { state: "gone" });
    await app.waitFor("label:Trip_01.txt");
    await app.waitFor("label:Trip_03.txt");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("keeps one drag preview over blank space and clears it on Escape and release", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "drag-blank-" + Date.now());
  try {
    FileSystem.createFile(root, "sample.3mf");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    const file = "label:sample.3mf";
    await app.waitFor(file);
    const source = app.layout(file)!;
    const ghost = "id:file-drag-ghost";
    for (const x of [380, DESKTOP.width - 8]) {
      await app.dragAndHold(file, {
        x: x - source.x - source.width / 2,
        y: 500 - source.y - source.height / 2,
      });
      await app.waitFor(ghost);
      expect(app.texts(ghost)).toEqual(["sample.3mf"]);
      if (x === 380) {
        await app.keyboard.press("escape");
        await app.waitFor(ghost, { state: "gone" });
      }
      await app.drop();
      await app.waitFor(ghost, { state: "gone" });
      expect(await directoryNames(root)).toEqual(["sample.3mf"]);
    }
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("drags files into a subfolder (move & Ctrl-copy) and across tabs with Undo", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(curDir + "\\.nsh", "dragdrop-e2e-" + Date.now());
  try {
    const destSub = FileSystem.createDir(root, "dest-sub");
    const otherTabDir = FileSystem.createDir(curDir + "\\.nsh", "dragdrop-tab-" + Date.now());
    try {
      FileSystem.createFile(root, "dragme.txt");

      await enterFolder(app, root);
      await app.waitFor("label:dest-sub");
      await app.waitFor("label:dragme.txt");

      // 1. Drag dragme.txt up onto dest-sub -> shows ghost + moves file
      const srcBox1 = app.layout("label:dragme.txt")!;
      const subBox1 = app.layout("label:dest-sub")!;
      await app.dragAndHold("label:dragme.txt", {
        x: subBox1.x + subBox1.width / 2 - (srcBox1.x + srcBox1.width / 2),
        y: subBox1.y + subBox1.height / 2 - (srcBox1.y + srcBox1.height / 2),
      });
      await app.waitFor("id:file-drag-ghost");
      await app.waitFor("Move to dest-sub");
      await app.drop();

      await app.waitFor("label:dragme.txt", { state: "gone" });
      expect((await FileSystem.listDir(destSub, true)).entries.map((e) => e.name)).toContain(
        "dragme.txt",
      );

      // Ctrl+Z undoes the drag-move back into root
      await app.keyboard.press("mod+z");
      await app.waitFor("label:dragme.txt");
      expect((await FileSystem.listDir(destSub, true)).entries.length).toBe(0);

      // 2. Ctrl-drag copies dragme.txt into dest-sub while keeping source
      const srcBox2 = app.layout("label:dragme.txt")!;
      const subBox2 = app.layout("label:dest-sub")!;
      await app.keyboard.down("ctrl");
      await app.dragAndHold("label:dragme.txt", {
        x: subBox2.x + subBox2.width / 2 - (srcBox2.x + srcBox2.width / 2),
        y: subBox2.y + subBox2.height / 2 - (srcBox2.y + srcBox2.height / 2),
      });
      await app.waitFor("Copy to dest-sub");
      await app.drop();
      await app.keyboard.up("ctrl");

      await app.waitUntil(
        () => app.texts().some((t) => t.includes("Copied 1 item to dest-sub")),
      );
      expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toContain(
        "dragme.txt",
      );
      expect((await FileSystem.listDir(destSub, true)).entries.map((e) => e.name)).toContain(
        "dragme.txt",
      );

      // 2b. Ctrl-dragging back onto the same source pane must NOT duplicate the file in place
      await app.keyboard.down("ctrl");
      await app.dragAndHold("label:dragme.txt", { x: 0, y: 120 });
      await app.waitFor("id:file-drag-ghost");
      await app.drop();
      await app.keyboard.up("ctrl");
      expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name).sort()).toEqual([
        "dest-sub",
        "dragme.txt",
      ]);

      // 3. Open second tab at otherTabDir, switch back to root tab, and drag dragme.txt onto second tab
      await app.press("label:New tab");
      await app.waitFor("Recent locations");
      await enterFolder(app, otherTabDir);
      await app.waitFor("This folder is empty");

      const rootName = root.split("\\").pop() ?? root;
      const otherName = otherTabDir.split("\\").pop() ?? otherTabDir;
      await app.press(`label:${rootName}`);
      await app.waitFor("label:dragme.txt");

      const srcBox3 = app.layout("label:dragme.txt")!;
      const tabBox = app.layout(`role:tab[${otherName}]`)!;
      expect(tabBox).not.toBeNull();
      await app.dragAndHold("label:dragme.txt", {
        x: tabBox.x + tabBox.width / 2 - (srcBox3.x + srcBox3.width / 2),
        y: tabBox.y + tabBox.height / 2 - (srcBox3.y + srcBox3.height / 2),
      });
      await app.waitFor("id:file-drag-ghost");
      await app.waitFor(`Move to ${otherName}`);
      await app.drop();

      await app.waitFor("label:dragme.txt", { state: "gone" });
      expect((await FileSystem.listDir(otherTabDir, true)).entries.map((e) => e.name)).toContain(
        "dragme.txt",
      );
    } finally {
      FileSystem.deleteEntries([otherTabDir]);
    }
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

async function directoryNames(dir: string) {
  return (await FileSystem.listDir(dir, true)).entries.map((entry) => entry.name).sort();
}

for (const mode of ["Details", "List", "Small icons"]) {
  test(`drags a selection into a folder in ${mode} and honors Ctrl release`, async () => {
    const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "list-drag-" + Date.now());
    try {
      const dest = FileSystem.createDir(root, "destination");
      FileSystem.createFile(root, "first.txt");
      FileSystem.createFile(root, "second.txt");
      const app = await open(APP_ENTRY, DESKTOP);
      await app.waitFor("App.tsx");
      await enterFolder(app, root);
      await app.waitFor("label:first.txt");
      if (mode !== "Details") {
        await app.press("id:view-menu-trigger");
        await app.waitFor(`label:${mode}`);
        await app.press(`label:${mode}`);
        await app.waitFor(mode === "List" ? "id:pane-left-compact-list" : "id:pane-left-grid");
      }
      await app.press("label:first.txt");
      await app.keyboard.down("ctrl");
      await app.press("label:second.txt");
      await app.waitFor("2 selected");
      await app.dragAndHold("label:first.txt", "label:destination");
      await app.waitFor("Copy to destination");
      await app.keyboard.up("ctrl");
      await app.drop();
      await app.waitFor("label:first.txt", { state: "gone" });
      expect(await directoryNames(root)).toEqual(["destination"]);
      expect(await directoryNames(dest)).toEqual(["first.txt", "second.txt"]);
    } finally {
      FileSystem.deleteEntries([root]);
    }
  });
}

test("updates the drop folder when scrolling a virtual list during a drag", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "scroll-drag-" + Date.now());
  try {
    const folders = new Map<string, string>();
    for (let i = 0; i < 100; i++) {
      const name = "folder-" + String(i).padStart(2, "0");
      folders.set(name, FileSystem.createDir(root, name));
    }
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:folder-00");
    await app.dragAndHold("label:folder-00", "label:folder-06");
    await app.waitFor("Move to folder-06");
    await app.scroll("id:pane-left-list", 2800);
    await app.waitUntil(() => app.texts().some((t) => /^Move to folder-[6-9]/.test(t)));
    const dest = app.texts().find((t) => t.startsWith("Move to folder-"))!.slice("Move to ".length);
    await app.drop();
    await app.waitFor(`Moved 1 item to ${dest}`);
    expect(await directoryNames(folders.get(dest)!)).toEqual(["folder-00"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("drops on a file in the opposite pane using the pane directory", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "pane-drag-" + Date.now());
  try {
    const left = FileSystem.createDir(root, "left-side");
    const right = FileSystem.createDir(root, "right-side");
    FileSystem.createFile(left, "source.txt");
    FileSystem.createFile(right, "existing.txt");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, left);
    await app.waitFor("label:source.txt");
    await app.press("label:Dual pane >> nth=0");
    await app.waitFor("id:pane-right-header");
    await app.press("label:Edit right pane path");
    await app.waitFor("id:pane-right-path-input");
    await app.keyboard.press("backspace");
    await app.type("id:pane-right-path-input", right);
    await app.keyboard.press("enter");
    await app.waitFor("label:existing.txt");
    await app.dragAndHold("label:source.txt", "label:existing.txt");
    await app.waitFor("Move to right-side");
    await app.drop();
    await app.waitFor("Moved 1 item to right-side");
    expect(await directoryNames(left)).toEqual([]);
    expect(await directoryNames(right)).toEqual(["existing.txt", "source.txt"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("accepts Shelf drags on folder rows and breadcrumbs", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "shelf-drag-" + Date.now());
  try {
    const parent = FileSystem.createDir(root, "Parent");
    const child = FileSystem.createDir(parent, "Child");
    const dest = FileSystem.createDir(child, "destination");
    FileSystem.createFile(child, "staged.txt");
    const app = await open(APP_ENTRY, { ...DESKTOP, width: 1600 });
    await app.waitFor("App.tsx");
    await enterFolder(app, child);
    await app.waitFor("label:staged.txt");
    await app.press("label:staged.txt");
    await app.press("id:commandbar-add-shelf-btn");
    const item = "id:shelf-item-staged.txt";
    await app.waitFor(item);
    await app.keyboard.down("ctrl");
    await app.dragAndHold(item, "label:destination");
    await app.waitFor("Copy to destination");
    await app.drop();
    await app.keyboard.up("ctrl");
    await app.waitFor("Copied 1 item to destination");
    await app.dragAndHold(item, "label:Navigate to Parent");
    await app.waitFor("Move to Parent");
    await app.drop();
    await app.waitFor("Moved 1 item to Parent");
    expect(await directoryNames(dest)).toEqual(["staged.txt"]);
    expect(await directoryNames(parent)).toEqual(["Child", "staged.txt"]);
    expect(await directoryNames(child)).toEqual(["destination"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("drops files on address bar breadcrumbs to move, undo, or Ctrl-copy", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, width: 1600 });
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "crumb-" + Date.now());
  try {
    const parent = FileSystem.createDir(root, "Parent");
    const child = FileSystem.createDir(parent, "Child");
    FileSystem.createFile(child, "report.txt");
    await enterFolder(app, child);
    const file = "label:report.txt";
    await app.waitFor(file);

    // Check the drive target without writing to the root of the developer's drive.
    const drive = FileSystem.pathSegments(child)[0].label;
    await app.dragAndHold(file, `label:Navigate to ${drive}`);
    await app.waitFor(`Move to ${drive}`);
    await app.keyboard.press("escape");
    await app.waitFor("id:file-drag-ghost", { state: "gone" });
    await app.drop();
    expect(await directoryNames(child)).toEqual(["report.txt"]);

    await app.dragAndHold(file, "label:Navigate to Parent");
    await app.waitFor("Move to Parent");
    await app.drop();
    await app.waitFor(file, { state: "gone" });
    expect(await directoryNames(parent)).toEqual(["Child", "report.txt"]);
    expect(await directoryNames(child)).toEqual([]);

    await app.keyboard.press("mod+z");
    await app.waitFor(file);
    expect(await directoryNames(parent)).toEqual(["Child"]);

    await app.keyboard.down("ctrl");
    await app.dragAndHold(file, "label:Navigate to Child");
    await app.waitFor("id:file-drag-ghost");
    expect(app.shows("Copy to Child")).toBe(false);
    await app.drop();
    expect(await directoryNames(child)).toEqual(["report.txt"]);

    const ancestor = root.split("\\").pop()!;
    await app.dragAndHold(file, `label:Navigate to ${ancestor}`);
    await app.waitFor(`Copy to ${ancestor}`);
    await app.drop();
    await app.keyboard.up("ctrl");
    await app.waitFor(`Copied 1 item to ${ancestor}`);
    expect(app.shows("id:transfer-results")).toBe(false);
    expect(await directoryNames(root)).toEqual(["Parent", "report.txt"]);
    expect(await directoryNames(child)).toEqual(["report.txt"]);

    // Ctrl can also be pressed after the pointer stops over the target.
    await app.dragAndHold(file, "label:Navigate to Parent");
    await app.waitFor("Move to Parent");
    await app.keyboard.down("ctrl");
    await app.drop();
    await app.keyboard.up("ctrl");
    await app.waitFor("Copied 1 item to Parent");
    expect(await directoryNames(parent)).toEqual(["Child", "report.txt"]);
    expect(await directoryNames(child)).toEqual(["report.txt"]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("folder sizes can be recalculated and sorted while shown, then hidden and refreshed", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "folder-size-e2e-" + stamp);
  const autoRoot = FileSystem.createDir(curDir + "\\.nsh", "folder-size-auto-" + stamp);
  try {
    const smallDir = FileSystem.createDir(root, "small-dir");
    FileSystem.createFile(smallDir, "empty.txt");

    const largeDir = FileSystem.createDir(root, "large-dir");
    FileSystem.copyEntries([curDir + "\\App.tsx", curDir + "\\README.md"], largeDir);
    const largeProps = await FileSystem.inspectProperties(largeDir);
    const largeFormatted = formatBytes(largeProps.totalBytes);

    const autoNested = FileSystem.createDir(autoRoot, "auto-sub");
    const file = FileSystem.createDir(autoNested, "deep") + "\\example.txt";
    FileSystem.writeTextFile(file, "1234567");
    FileSystem.writeTextFile(autoRoot + "\\visible.txt", "abc");

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      storage: { "explorer.prefs.v1": JSON.stringify({ autoCalculateFolderSizes: true }) },
      modules: {
        "quick-search": {
          "QuickSearch.statusAsync": () => ({
            mode: "fallback", state: "ready", usnWatching: false, indexedVolumes: [],
            serviceInstalled: false, serviceConnected: false, serviceUpdateAvailable: false,
            indexedFiles: 0, indexedApps: 0, scanMs: 1, isElevated: false,
          }),
          "QuickSearch.configureIndex": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:small-dir");
    await app.waitFor("label:large-dir");

    // Calculate all folder sizes via CommandBar Sort menu and verify same-folder selection
    // updates never cancel the in-flight scan before results arrive.
    await app.press("label:Sort");
    await app.waitFor("label:Calculate folder sizes");
    await app.press("label:Calculate folder sizes");
    await app.press("label:small-dir");
    await app.waitFor(largeFormatted);
    await app.waitFor("0 B");

    await app.press("label:Sort by Size");
    await app.press("label:large-dir");
    await app.waitFor(`1 selected (${largeFormatted})`);

    const toggle = async () => {
      await app.keyboard.press("mod+,");
      await app.waitFor("id:settings-view");
      await app.press("id:settings-nav-files");
      await app.press("label:Show folder sizes");
      await app.press("label:Close Settings tab");
      await app.waitFor("label:auto-sub");
    };
    await enterFolder(app, autoRoot);
    await app.waitFor("label:auto-sub");
    await app.waitFor("7 B");
    await toggle();
    await app.waitFor("—");
    expect(app.shows("7 B")).toBe(false);
    await app.waitFor("3 B");
    await app.press("label:auto-sub");
    await app.waitFor("1 selected (—)");
    await app.press("label:Sort");
    await app.waitFor("label:Size");
    expect(app.shows("label:Calculate folder sizes")).toBe(false);
    await app.keyboard.press("escape");

    // The listed folder keeps its mtime. No index or refresh command is available.
    FileSystem.writeTextFile(file, "1234567890123");
    expect((await FileSystem.inspectProperties(autoNested)).totalBytes).toBe(13);
    await toggle();
    await app.waitFor("13 B");
    expect(app.shows("7 B")).toBe(false);
  } finally {
    FileSystem.deleteEntries([root, autoRoot]);
  }
});

for (const menu of [false, true]) {
  test(`Shift-click delete in the ${menu ? "context menu" : "toolbar"} requires confirmation`, async () => {
    const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "shift-click-" + Date.now());
    try {
      const first = FileSystem.createFile(root, "first.txt");
      FileSystem.createFile(root, "second.txt");
      const trashed: string[][] = [];
      const app = await open(APP_ENTRY, {
        ...DESKTOP,
        modules: {
          "os-shell": {
            "OsShell.startTrashJob": (paths: string[]) => {
              trashed.push(paths);
              return 42;
            },
            "OsShell.pollTrashJob": () => ({
              jobId: 42, state: "cancelled", totalItems: 1, processedItems: 0,
              totalBytes: 0, processedBytes: 0, currentName: "", error: null,
            }),
            "OsShell.releaseTrashJob": () => {},
          },
        },
      });
      await app.waitFor("App.tsx");
      await enterFolder(app, root);
      await app.waitFor("label:first.txt");
      await app.press("label:first.txt");
      const normal = menu ? "label:Move to Recycle Bin…" : "label:Move to Recycle Bin";
      const permanent = menu ? "label:Delete permanently…" : "label:Delete permanently";
      let accept = false;
      app.onDialog(() => accept ? "Delete permanently" : "Cancel");

      if (menu) await app.rightClick("label:first.txt");
      await app.waitFor(normal);
      await app.keyboard.down("shift");
      await app.hover(normal);
      await app.waitFor(permanent);
      await app.press(permanent);
      await app.keyboard.up("shift");
      await app.waitUntil(() => app.dialogs().length === 1);
      expect(app.dialogs()[0].title).toContain("Delete “first.txt” permanently?");
      expect(trashed).toEqual([]);
      expect((await FileSystem.listDir(root, true)).entries.length).toBe(2);

      // Releasing Shift before clicking must restore ordinary deletion.
      if (menu) await app.rightClick("label:first.txt");
      await app.waitFor(normal);
      await app.keyboard.down("shift");
      await app.hover(normal);
      await app.keyboard.up("shift");
      await app.hover(permanent);
      await app.press(normal);
      await app.waitFor("Move to Recycle Bin cancelled");
      expect(trashed).toEqual([[first]]);
      expect(app.dialogs().length).toBe(1);

      // No preceding hover event is required. Preserve the whole selection.
      accept = true;
      await app.keyboard.press("mod+a");
      if (menu) await app.rightClick("label:second.txt");
      const multi = normal + (menu ? " (2 items)" : "");
      await app.waitFor(multi);
      await app.keyboard.down("shift");
      await app.press(multi);
      await app.keyboard.up("shift");
      await app.waitUntil(() => app.dialogs().length === 2);
      expect(app.dialogs()[1].title).toContain("Delete 2 items permanently?");
      await app.waitFor("2 items permanently deleted");
      expect((await FileSystem.listDir(root, true)).entries.length).toBe(0);
      expect(trashed.length).toBe(1);
    } finally {
      FileSystem.deleteEntries([root]);
    }
  });
}

test("partial batch delete counts selections and undoes only recycled paths", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "partial-trash-" + Date.now());
  try {
    const locked = FileSystem.createFile(root, "locked.txt");
    const moved = FileSystem.createFile(root, "moved.txt");
    const restored: string[] = [];
    let permanentCalls = 0;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": () => {
            FileSystem.deleteEntries([moved]);
            return 42;
          },
          "OsShell.pollTrashJob": () => ({
            jobId: 42, state: "error", totalItems: 2, processedItems: 1,
            totalBytes: 0, processedBytes: 0, currentName: "",
            removedTopLevel: [moved], error: "“locked.txt”: RECYCLE_UNAVAILABLE: disabled",
          }),
          "OsShell.releaseTrashJob": () => {},
          "OsShell.listTrash": async () => [{
            id: "moved", originalPath: moved, originalDir: root, name: "moved.txt",
            storedPath: moved, size: 0, deletedMs: Date.now(), isDir: false,
          }],
          "OsShell.restoreTrashItem": async (id: string) => {
            restored.push(id);
            return FileSystem.createFile(root, "moved.txt");
          },
        },
        "explorer-fs": {
          "FileSystem.startDeleteJob": () => ++permanentCalls,
          "FileSystem.pollDeleteJob": () => ({
            jobId: 1, state: "error", totalItems: 120, processedItems: 118,
            totalBytes: 0, deletedBytes: 0, currentName: "",
            removedTopLevel: [moved], error: "Could not delete “locked.txt”: locked",
          }),
          "FileSystem.releaseDeleteJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:locked.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("delete");
    await app.waitUntil(() => app.texts().some((v) =>
      v.includes("1 deleted, 1 failed") && v.includes("locked.txt") && !v.includes("RECYCLE_")));
    expect(app.dialogs().length).toBe(0);
    expect(permanentCalls).toBe(0);
    await app.waitFor("label:moved.txt", { state: "gone" });
    expect(app.accessibility("label:locked.txt")?.selected).toBe(true);
    await app.keyboard.press("mod+z");
    await app.waitFor("Undid delete “moved.txt”");
    expect(restored).toEqual(["moved"]);
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.path)).toContain(locked);

    app.onDialog(() => "Delete permanently");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("shift+delete");
    await app.waitUntil(() => app.texts().some((v) =>
      v.includes("1 deleted, 1 failed") && v.includes("locked.txt") && v.endsWith("locked")));
    expect(permanentCalls).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partial batch delete confirms only oversized folders and keeps recycled items undoable", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "overflow-batch-" + Date.now());
  try {
    const moved = FileSystem.createFile(root, "small.txt");
    const large = ["large-one", "large-two"].map((name) => FileSystem.createDir(root, name));
    const calls: string[][] = [];
    const error = "RECYCLE_TOO_LARGE:" + 17 * 1024 ** 3;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": () => {
            FileSystem.deleteEntries([moved]);
            return 1;
          },
          "OsShell.pollTrashJob": () => ({
            jobId: 1, state: "error", totalItems: 3, processedItems: 1,
            totalBytes: 0, processedBytes: 0, currentName: "", removedTopLevel: [moved],
            failures: large.map((path) => ({ path, error })), error: "“" + large[0] + "”: " + error,
          }),
          "OsShell.releaseTrashJob": () => {},
          "OsShell.listTrash": async () => [{
            id: "small", originalPath: moved, originalDir: root, name: "small.txt",
            storedPath: moved, size: 0, deletedMs: Date.now(), isDir: false,
          }],
          "OsShell.restoreTrashItem": async () => FileSystem.createFile(root, "small.txt"),
        },
        "explorer-fs": {
          "FileSystem.startDeleteJob": (paths: string[]) => calls.push(paths),
          "FileSystem.pollDeleteJob": () => ({
            jobId: 1, state: "done", totalItems: 2, processedItems: 2,
            totalBytes: 0, deletedBytes: 0, currentName: "", removedTopLevel: large, failures: [],
          }),
          "FileSystem.releaseDeleteJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:small.txt");
    let accept = false;
    app.onDialog(() => accept ? "Delete permanently" : "Cancel");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("delete");
    await app.waitUntil(() => app.dialogs().length === 1);
    const prompt = app.dialogs()[0];
    expect(prompt.title).toContain("Too large");
    expect(prompt.message).toContain("Moved to the Recycle Bin: 1");
    expect(prompt.message).toContain("17.0 GB");
    expect(prompt.message).toContain("2 selected items");
    for (const path of large) expect(prompt.message).toContain(path);
    expect(prompt.message?.includes(moved)).toBe(false);
    expect(calls.length).toBe(0);
    await app.waitFor("label:small.txt", { state: "gone" });
    await app.press("label:large-one");
    await app.press("id:delete-failure-details");
    await app.waitFor("id:delete-failed-permanently");
    expect(app.texts().some((v) => v.includes("limit (17.0 GB)"))).toBe(true);
    accept = true;
    await app.press("id:delete-failed-permanently");
    await app.waitFor("id:transfer-results", { state: "gone" });
    expect(app.dialogs().length).toBe(2);
    expect(calls).toEqual([large]);
    await app.keyboard.press("mod+z");
    await app.waitFor("Undid delete “small.txt”");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partial batch delete excludes locked items and rechecks folder identity after confirmation", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "overflow-mixed-" + Date.now());
  try {
    const locked = FileSystem.createFile(root, "locked.txt");
    const large = FileSystem.createDir(root, "big-folder");
    const replaced = FileSystem.createDir(root, "replaced");
    const calls: string[][] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": () => 1,
          "OsShell.pollTrashJob": () => ({
            jobId: 1, state: "error", totalItems: 3, processedItems: 0,
            totalBytes: 0, processedBytes: 0, currentName: "", removedTopLevel: [],
            failures: [
              { path: locked, error: "Locked" },
              { path: large, error: "RECYCLE_TOO_LARGE:100" },
              { path: replaced, error: "RECYCLE_TOO_LARGE:200" },
            ],
            error: "Locked",
          }),
          "OsShell.releaseTrashJob": () => {},
        },
        "explorer-fs": {
          "FileSystem.startDeleteJob": (paths: string[]) => calls.push(paths),
          "FileSystem.pollDeleteJob": () => ({
            jobId: 1, state: "done", totalItems: 1, processedItems: 1,
            totalBytes: 0, deletedBytes: 0, currentName: "", removedTopLevel: [large], failures: [],
          }),
          "FileSystem.releaseDeleteJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:locked.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("delete");
    await app.waitFor("id:delete-failure-details");
    expect(app.dialogs().length).toBe(0);
    await app.press("id:delete-failure-details");
    await app.waitFor("id:delete-failed-permanently");
    app.onDialog(() => {
      FileSystem.renameEntry(replaced, "saved");
      FileSystem.createDir(root, "replaced");
      return "Delete permanently";
    });
    await app.press("id:delete-failed-permanently");
    await app.waitUntil(() => calls.length === 1);
    expect(app.dialogs()[0].message?.includes(locked)).toBe(false);
    expect(app.dialogs()[0].message?.includes("100 B")).toBe(false);
    expect(calls).toEqual([[large]]);
    await app.waitUntil(() => app.accessibility("id:delete-failure-details")?.disabled === false);
    await app.press("id:delete-failure-details");
    await app.waitFor("The item has changed. Check it and select it again to delete it.");
    expect(app.texts()).toContain(locked);
    expect(app.shows("id:delete-failed-permanently")).toBe(false);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partial batch delete shows each reason and retries only remaining failures", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "retry-trash-" + Date.now());
  try {
    const locked = FileSystem.createFile(root, "locked.txt");
    const large = FileSystem.createFile(root, "large.txt");
    const moved = FileSystem.createFile(root, "moved.txt");
    const calls: string[][] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": (paths: string[]) => calls.push(paths),
          "OsShell.pollTrashJob": (jobId: number) => {
            const failures = jobId === 1
              ? [{ path: locked, error: "File in use" }, { path: large, error: "RECYCLE_TOO_LARGE:100" }]
              : jobId === 2 ? [{ path: locked, error: "Still locked" }]
              : jobId === 4 ? [{ path: large, error: "RECYCLE_TOO_LARGE:100" }] : [];
            const removedTopLevel = jobId === 1 ? [moved] : jobId === 3 ? [locked] : jobId === 5 ? [large] : [];
            if (removedTopLevel.length) FileSystem.deleteEntries(removedTopLevel);
            return {
              jobId, state: failures.length ? "error" : "done", totalItems: calls[jobId - 1].length,
              processedItems: removedTopLevel.length, totalBytes: 0, processedBytes: 0, currentName: "",
              removedTopLevel, failures, error: failures[0]?.error ?? null,
            };
          },
          "OsShell.releaseTrashJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:locked.txt");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("delete");
    await app.waitFor("id:delete-failure-details");
    await app.waitFor("label:moved.txt", { state: "gone" });
    await app.press("label:large.txt");
    await app.press("id:delete-failure-details");
    await app.waitFor("id:delete-failures-dialog");
    expect(app.texts()).toContain(locked);
    expect(app.texts()).toContain(large);
    expect(app.texts()).toContain("File in use");
    expect(app.texts().some((v) => v.includes("RECYCLE_"))).toBe(false);
    await app.press("id:delete-retry-item-0");
    await app.waitFor("Still locked");
    expect(calls[1]).toEqual([locked]);
    await app.press("id:delete-failure-details");
    await app.waitFor("id:delete-retry-item-0");
    expect(app.texts()).toContain("Still locked");
    await app.press("id:delete-retry-item-0");
    await app.waitFor("label:locked.txt", { state: "gone" });
    expect(calls[2]).toEqual([locked]);
    await app.press("id:delete-retry-failed");
    await app.waitUntil(() => calls.length === 4 && app.accessibility("id:delete-retry-failed")?.disabled === false);
    expect(calls[3]).toEqual([large]);
    expect(app.dialogs().length).toBe(0);
    await app.press("id:delete-retry-failed");
    await app.waitFor("id:transfer-results", { state: "gone" });
    expect(calls[4]).toEqual([large]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partial batch delete pages through failures and skips changed paths on retry", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "retry-page-" + Date.now());
  try {
    const paths = Array.from({ length: 20 }, (_, i) => FileSystem.createFile(root, "item-" + i));
    const folder = FileSystem.createDir(root, "folder");
    const calls: string[][] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": (items: string[]) => calls.push(items),
          "OsShell.pollTrashJob": (jobId: number) => ({
            jobId, state: "error", totalItems: calls[jobId - 1].length, processedItems: 0,
            totalBytes: 0, processedBytes: 0, currentName: "", removedTopLevel: [],
            failures: calls[jobId - 1].map((path) => ({ path, error: "Locked" })),
            error: "Locked",
          }),
          "OsShell.releaseTrashJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:item-0");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("delete");
    await app.waitFor("id:delete-failure-details");
    await app.press("id:delete-failure-details");
    await app.waitFor("Next page");
    await app.press("Next page");
    await app.waitFor(calls[0][20]);
    FileSystem.deleteEntries([paths[0]]);
    FileSystem.createDir(root, "item-0");
    FileSystem.renameEntry(folder, "saved-folder");
    FileSystem.createDir(root, "folder");
    await app.press("id:delete-details-retry-all");
    await app.waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual(calls[0].filter((p) => p !== paths[0] && p !== folder));
    await app.waitUntil(() => app.accessibility("id:delete-failure-details")?.disabled === false);
    await app.press("id:delete-failure-details");
    await app.waitFor("The item has changed. Check it and select it again to delete it.");
    await app.keyboard.press("escape");
    await app.waitFor("id:delete-failures-dialog", { state: "gone" });
    await app.press("id:tasks-clear-finished");
    await app.waitFor("id:transfer-results", { state: "gone" });
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("partial batch delete prompts again before retrying permanent deletion", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "retry-delete-" + Date.now());
  try {
    const locked = FileSystem.createFile(root, "locked.txt");
    const moved = FileSystem.createFile(root, "moved.txt");
    const calls: string[][] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "explorer-fs": {
          "FileSystem.startDeleteJob": (paths: string[]) => calls.push(paths),
          "FileSystem.pollDeleteJob": (jobId: number) => {
            const removedTopLevel = jobId === 1 ? [moved] : [locked];
            FileSystem.deleteEntries(removedTopLevel);
            return {
              jobId, state: jobId === 1 ? "error" : "done", totalItems: 2, processedItems: 1,
              totalBytes: 0, deletedBytes: 0, currentName: "", removedTopLevel,
              failures: jobId === 1 ? [{ path: locked, error: "Locked" }] : [],
              error: jobId === 1 ? "Locked" : null,
            };
          },
          "FileSystem.releaseDeleteJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:locked.txt");
    let prompts = 0;
    app.onDialog(() => ++prompts === 2 ? "Cancel" : "Delete permanently");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("shift+delete");
    await app.waitFor("id:delete-retry-failed");
    await app.press("id:delete-retry-failed");
    await app.waitUntil(() => prompts === 2);
    expect(calls.length).toBe(1);
    await app.press("id:delete-failure-details");
    await app.waitFor("id:delete-details-retry-all");
    await app.press("id:delete-details-retry-all");
    await app.waitFor("id:transfer-results", { state: "gone" });
    expect(prompts).toBe(3);
    expect(calls[1]).toEqual([locked]);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("warns before permanent delete when Recycle Bin reports item is too large", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "recycle-overflow-" + Date.now());
  try {
    FileSystem.createFile(root, "huge-archive.bin");
    const limitBytes = 22524 * 1024 * 1024;
    let confirmFallback = false;

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": () => 42,
          "OsShell.pollTrashJob": () => ({
            jobId: 42,
            state: "error",
            totalItems: 1,
            processedItems: 0,
            totalBytes: 0,
            processedBytes: 0,
            currentName: "huge-archive.bin",
            error: `RECYCLE_TOO_LARGE:${limitBytes}`,
          }),
          "OsShell.releaseTrashJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:huge-archive.bin");

    app.onDialog((dialog) => {
      if (dialog.title?.includes("Too large for the Recycle Bin")) {
        expect(dialog.message).toContain("21.9 GB");
        return confirmFallback ? "Delete permanently" : "Cancel";
      }
      return "Move to Recycle Bin";
    });

    // 1. User chooses Move to Recycle Bin -> secondary warning pops up -> Cancel preserves file
    await app.press("label:huge-archive.bin");
    await app.press("label:Move to Recycle Bin");
    await app.waitUntil(() => app.dialogs().length >= 1);
    expect(app.shows("label:huge-archive.bin")).toBe(true);

    // 2. User confirms permanent delete -> file is deleted and notice accurately says permanently deleted
    confirmFallback = true;
    await app.press("label:Move to Recycle Bin");
    await app.waitFor("label:huge-archive.bin", { state: "gone" });
    await app.waitFor("1 item permanently deleted");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("shows live non-blocking delete progress banner and supports cancelling mid-delete", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "delete-progress-" + Date.now());
  try {
    FileSystem.createDir(root, "big-folder");
    FileSystem.createFile(root, "keep-me.txt");
    let jobCancelled = false;

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "explorer-fs": {
          "FileSystem.startDeleteJob": () => 77,
          "FileSystem.pollDeleteJob": () => ({
            jobId: 77,
            state: jobCancelled ? "cancelled" : "running",
            totalItems: 100,
            processedItems: 35,
            totalBytes: 1024 * 1024 * 100,
            deletedBytes: 1024 * 1024 * 35,
            currentName: "chunk_035.bin",
            removedTopLevel: [],
            error: null,
          }),
          "FileSystem.cancelDeleteJob": () => {
            jobCancelled = true;
          },
          "FileSystem.releaseDeleteJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:big-folder");

    app.onDialog(() => "Delete permanently");
    await app.press("label:big-folder");
    await app.keyboard.press("shift+delete");

    // Progress banner shows live delete heading, current file, and cancel button without blocking selection
    await app.waitFor("id:transfer-progress-banner");
    expect(app.texts().some((t) => t.includes("Deleting big-folder") && t.includes("chunk_035.bin"))).toBe(true);
    await app.press("label:keep-me.txt");
    expect(app.shows("id:transfer-progress-banner")).toBe(true);

    // Clicking Cancel cancels the background delete job and removes the banner
    await app.press("id:transfer-cancel-btn");
    await app.waitFor("id:transfer-progress-banner", { state: "gone" });
    await app.waitFor("Deletion cancelled");
    expect(jobCancelled).toBe(true);

    // Only the toast reports cancellation, with no duplicate task row.
    expect(app.shows("id:transfer-results")).toBe(false);
    expect(app.shows("id:task-center-toggle")).toBe(false);
    expect(app.storage()["explorer.tasks.v1"]).toBe(undefined);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("hands off to native OLE external drag when dragging a file outside the window bounds", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "drag-out-e2e-" + Date.now());
  try {
    FileSystem.createFile(root, "share-me.png");
    let handedOffPaths: string[] = [];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startExternalFileDrag": async (paths: string[]) => {
            handedOffPaths = paths;
            return { effect: "copy", cancelled: false };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:share-me.png");

    const srcBox = app.layout("label:share-me.png")!;
    // Drag past the left edge of the window (starting from the row center) so OLE drag-out takes over cleanly
    await app.dragAndHold("label:share-me.png", {
      x: -(srcBox.x + srcBox.width / 2) - 40,
      y: 0,
    });
    await app.waitUntil(() => handedOffPaths.length === 1);
    expect(handedOffPaths[0].toLowerCase().endsWith("share-me.png")).toBe(true);
    expect(app.shows("id:file-drag-ghost")).toBe(false);
    await app.drop();
    expect(app.shows("label:share-me.png")).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("hands off to native OLE external drag on Alt+Tab while dragging inside the window", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "drag-out-alttab-e2e-" + Date.now());
  try {
    FileSystem.createFile(root, "share-me.png");
    let handedOffPaths: string[] = [];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startExternalFileDrag": async (paths: string[]) => {
            handedOffPaths = paths;
            return { effect: "copy", cancelled: false };
          },
          "OsShell.isCursorOverOtherWindow": false,
          "OsShell.canContinueExternalDrag": false,
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:share-me.png");

    // Drag inside the window bounds so internal drag starts without leaving the window.
    await app.dragAndHold("label:share-me.png", { x: 0, y: 120 });
    expect(handedOffPaths).toEqual([]);
    await app.waitFor("id:file-drag-ghost");

    // Pressing Alt+Tab while dragging hands off to Windows OLE even while pointer is inside the window.
    await app.keyboard.press("alt+tab");
    await app.waitUntil(() => handedOffPaths.length === 1);
    expect(handedOffPaths[0].toLowerCase().endsWith("share-me.png")).toBe(true);
    expect(app.shows("id:file-drag-ghost")).toBe(false);
    await app.drop();

    // Dragging must remain usable after an external handoff finishes.
    await app.dragAndHold("label:share-me.png", { x: 0, y: 120 });
    await app.waitFor("id:file-drag-ghost");
    await app.drop();
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("hands off to native OLE external drag when dragging over an overlapping window inside bounds", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "drag-out-overlap-e2e-" + Date.now());
  try {
    FileSystem.createFile(root, "overlap-share.png");
    let handedOffPaths: string[] = [];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startExternalFileDrag": async (paths: string[]) => {
            handedOffPaths = paths;
            return { effect: "copy", cancelled: false };
          },
          "OsShell.isCursorOverOtherWindow": true,
          "OsShell.canContinueExternalDrag": false,
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:overlap-share.png");

    // Simulate hovering an always-on-top / overlapping window located within VeloFiles' rectangle.
    await app.dragAndHold("label:overlap-share.png", { x: 0, y: 120 });
    await app.waitUntil(() => handedOffPaths.length === 1);
    expect(handedOffPaths[0].toLowerCase().endsWith("overlap-share.png")).toBe(true);
    expect(app.shows("id:file-drag-ghost")).toBe(false);
    await app.drop();
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("external tab and Favorites drop hints require a folder and ignore a late lookup", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "folder-hints-" + Date.now());
  try {
    const file = pathToFileUrl(FileSystem.createFile(root, "no-extension"));
    const folder = pathToFileUrl(FileSystem.createDir(root, "samples.3mf"));
    const hover = createFolderOnlyHover();
    await hover.enter({ uris: [file] });
    expect(hover.hovered()).toBe(false);
    await hover.enter({ uris: [file, folder] });
    expect(hover.hovered()).toBe(true);
    const pending = hover.enter({ uris: [folder] });
    hover.leave();
    await pending;
    expect(hover.hovered()).toBe(false);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

for (const control of [false, true]) {
  test(`native drag preview follows folder targets with Ctrl=${control}`, async () => {
    let finish = () => {};
    let moveTarget = false;
    const app = await open("./fixtures/nativeFileDrag.tsx", {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.canContinueExternalDrag": true,
          "OsShell.externalDragPointer": { x: 0.5, y: 0.5, control },
          "OsShell.setExternalDragMoveTarget": (enabled: boolean) => { moveTarget = enabled; },
          "OsShell.startExternalFileDrag": () => new Promise((resolve) => {
            finish = () => resolve({ effect: "none", cancelled: true });
          }),
        },
      },
    });
    const name = control ? "models" : "model.3mf";
    const ghost = "id:file-drag-ghost";
    try {
      await app.press(control ? "Folder" : "File");
      await app.waitFor(ghost);
      expect(app.texts(ghost)).toEqual([name + (control ? "Copy to samples" : "Move to samples")]);
      expect(moveTarget).toBe(true); // Ctrl is applied independently by the OLE source.
      await app.press("Blank");
      expect(app.texts(ghost)).toEqual([name]);
      expect(moveTarget).toBe(false); // source directory
      await app.press("Tab bar");
      await app.waitFor(ghost, { state: "gone" });
      expect(app.shows("id:folder-only-hint")).toBe(name === "models");
      await app.press("Drive");
      expect(app.shows("id:folder-only-hint")).toBe(false);
      expect(app.texts(ghost)).toEqual([name + "Copy to Backup"]);
      expect(moveTarget).toBe(false); // another volume
      expect(app.shows("id:drive-highlight")).toBe(true);
    } finally {
      finish();
    }
    await app.waitFor(ghost, { state: "gone" });
    // The OS may finish without another leave callback on this target.
    expect(app.shows("id:drive-highlight")).toBe(false);
  });
}

test("native drag preview updates position and Ctrl mode from onFileDragOver without polling", async () => {
  let finish = () => {};
  let polls = 0;
  const targets: boolean[] = [];
  const app = await open("./fixtures/nativeFileDrag.tsx", {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.canContinueExternalDrag": true,
        "OsShell.externalDragPointer": () => {
          polls += 1;
          return null;
        },
        "OsShell.setExternalDragMoveTarget": (enabled: boolean) => { targets.push(enabled); },
        "OsShell.startExternalFileDrag": () => new Promise((resolve) => {
          finish = () => resolve({ effect: "none", cancelled: true });
        }),
      },
    },
  });
  const ghost = "id:file-drag-ghost";
  try {
    await app.press("File");
    expect(app.shows(ghost)).toBe(false);

    await app.press("Over Move");
    await app.waitFor(ghost);
    expect(app.texts(ghost)).toEqual(["model.3mfMove to samples"]);
    const pollsAfterOver = polls;

    await app.press("Over Copy");
    await app.waitUntil(() => app.texts(ghost)[0] === "model.3mfCopy to samples");
    await app.wait(60);
    expect(polls).toBe(pollsAfterOver);
    expect(targets).toEqual([true]);
  } finally {
    finish();
  }
  await app.waitFor(ghost, { state: "gone" });
  expect(targets).toEqual([true, false]); // cancelled without a leave event
});

test("tab path tooltips stay hidden during native file drag and return after release", async () => {
  let finish = () => {};
  let started = false;
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.canContinueExternalDrag": true,
        "OsShell.startExternalFileDrag": () => new Promise((resolve) => {
          started = true;
          finish = () => resolve({ effect: "none", cancelled: true });
        }),
      },
    },
  });
  const path = FileSystem.currentDir();
  const tab = "role:tab[" + path.split(/[\\/]/).pop() + "]";
  await app.waitFor("label:App.tsx");
  await app.waitFor(tab);
  // Enter the tab from the drag source, just as we do after release.
  await app.hover("label:App.tsx");
  await app.hover(tab);
  await app.waitUntil(() => app.texts().includes(path));
  try {
    await app.dragAndHold("label:App.tsx", { x: 0, y: 120 });
    await app.waitUntil(() => started);
    await app.drop();
    await app.hover(tab);
    await app.wait(700);
    expect(app.texts().includes(path)).toBe(false);
  } finally {
    finish();
  }
  await app.hover("label:App.tsx");
  await app.hover(tab);
  await app.waitUntil(() => app.texts().includes(path));
});

test("native folder drag shows both folder hints before leaving the file pane", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "drag-folder-hints-" + Date.now());
  let finish = () => {};
  try {
    const folder = FileSystem.createDir(root, "samples");
    let started = false;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.canContinueExternalDrag": true,
          "OsShell.startExternalFileDrag": (paths: string[]) => new Promise((resolve) => {
            started = paths[0] === folder;
            finish = () => resolve({ effect: "none", cancelled: true });
          }),
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:samples");
    await app.dragAndHold("label:samples", { x: 0, y: 120 });
    await app.waitUntil(() => started);
    const tabHint = "id:tabbar-drop-folder-indicator";
    const favoriteHint = "id:sidebar-favorites-drop-hint";
    expect([app.shows(tabHint), app.shows(favoriteHint)]).toEqual([true, true]);
    finish();
    await app.drop();
    await app.waitFor(tabHint, { state: "gone" });
    await app.waitFor(favoriteHint, { state: "gone" });
  } finally {
    finish();
    FileSystem.deleteEntries([root]);
  }
});

async function checkNativeFolderDrop(
  controlAtDrop: boolean | null,
  liveCtrl: boolean,
  finishFirst: boolean,
  expected: "copy" | "move",
) {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "drag-out-immediate-e2e-" + Date.now());
  let finishExternalDrag = () => {};
  try {
    const dest = FileSystem.createDir(root, "target");
    const file = FileSystem.createFile(root, "instant-drag.txt");
    let handedOffPaths: string[] = [];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startExternalFileDrag": (paths: string[]) => {
            handedOffPaths = paths;
            return new Promise((resolve) => {
              // NSH can return COPY to OLE even for a same-drive move.
              finishExternalDrag = () => resolve({ effect: "copy", cancelled: false, controlAtDrop });
            });
          },
          "OsShell.canContinueExternalDrag": true,
          "OsShell.isControlKeyDown": liveCtrl,
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:instant-drag.txt");

    // Starting a drag inside the window immediately hands off to Windows OLE (just like Explorer).
    await app.dragAndHold("label:instant-drag.txt", { x: 0, y: 120 });
    await app.waitUntil(() => handedOffPaths.length === 1);
    expect(handedOffPaths[0].toLowerCase().endsWith("instant-drag.txt")).toBe(true);
    expect(app.shows("id:tabbar-drop-folder-indicator")).toBe(false);
    expect(app.shows("id:sidebar-favorites-drop-hint")).toBe(false);
    await app.drop();

    // The JS drop callback may run either side of the native promise settling.
    if (finishFirst) {
      finishExternalDrag();
      await app.wait(50);
    }
    await app.dropFiles("label:target", [pathToFileUrl(file)]);
    if (!finishFirst) finishExternalDrag();
    const notice = expected === "copy" ? "Copied 1 item to" : "Moved 1 item to";
    await app.waitUntil(() => app.texts().some((t) => t.includes(notice)));
    expect(await directoryNames(dest)).toEqual(["instant-drag.txt"]);
    expect(await directoryNames(root)).toEqual(expected === "copy" ? ["instant-drag.txt", "target"] : ["target"]);
  } finally {
    finishExternalDrag();
    FileSystem.deleteEntries([root]);
  }
}

test("native OLE drop moves on the same drive even if Ctrl is pressed after release", async () => {
  await checkNativeFolderDrop(false, true, false, "move");
});

test("native OLE drop copies when Ctrl is released before the drop callback", async () => {
  await checkNativeFolderDrop(true, false, false, "copy");
});

test("native OLE drop retains Ctrl for a callback delivered after OLE settles", async () => {
  await checkNativeFolderDrop(true, false, true, "copy");
});

test("native OLE drop preserves the source when release modifiers are unknown", async () => {
  await checkNativeFolderDrop(null, false, false, "copy");
});

for (const mode of ["Details", "List", "Small icons", "Columns view"]) {
  test(`external file drops target the hovered folder in ${mode}`, async () => {
    const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "ext-drop-" + Date.now());
    try {
      const pane = FileSystem.createDir(root, "pane");
      const folder = FileSystem.createDir(pane, "drop-target");
      const source = FileSystem.createFile(root, "external file.txt");
      const app = await open(APP_ENTRY, DESKTOP);
      await app.waitFor("App.tsx");
      await enterFolder(app, pane);
      await app.waitFor("label:drop-target");
      if (mode === "Columns view") {
        await app.press("label:Columns view >> nth=0");
        await app.waitFor("id:columns-view");
      } else if (mode !== "Details") {
        await app.press("id:view-menu-trigger");
        await app.waitFor(`label:${mode}`);
        await app.press(`label:${mode}`);
        await app.waitFor(mode === "List" ? "id:pane-left-compact-list" : "id:pane-left-grid");
      }
      await app.waitFor("label:drop-target");
      await app.dropFiles("label:drop-target", [pathToFileUrl(source)]);
      await app.waitUntil(() => app.texts().some((t) => t.includes("Copied 1 item to")));
      expect(await directoryNames(folder)).toEqual(["external file.txt"]);
      expect(await directoryNames(pane)).toEqual(["drop-target"]);
      expect(await directoryNames(root)).toContain("external file.txt");
    } finally {
      FileSystem.deleteEntries([root]);
    }
  });
}

test("external file drops return to the current folder over files and blank space", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "drop-pane-" + Date.now());
  try {
    const pane = FileSystem.createDir(root, "pane");
    const folder = FileSystem.createDir(pane, "child");
    FileSystem.createFile(pane, "existing.txt");
    const entries = (await FileSystem.listDir(pane, true)).entries;
    const child = entries.find((e) => e.isDir)!;
    const file = entries.find((e) => !e.isDir)!;
    const drag = createExternalDrop(() => pane);
    drag.enter(child);
    expect(drag.hovered(child)).toBe(true);
    expect(drag.target()).toBe(folder);
    drag.leave();
    expect(drag.target()).toBe("");
    drag.enter(file);
    expect(drag.target()).toBe(pane);
    drag.leave();
    drag.enter();
    expect(drag.target()).toBe(pane);
    drag.leave();

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, pane);
    await app.waitFor("label:existing.txt");
    const a = FileSystem.createFile(root, "over-file.txt");
    const b = FileSystem.createFile(root, "over-blank.txt");
    await app.dropFiles("label:existing.txt", [pathToFileUrl(a)]);
    await app.waitFor("label:over-file.txt");
    await app.dropFiles("id:pane-left-row-gutter >> nth=0", [pathToFileUrl(b)]);
    await app.waitFor("label:over-blank.txt");
    expect((await FileSystem.listDir(folder, true)).entries.length).toBe(0);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("supports Ctrl+D as a default shortcut alias for moving selected items to Recycle Bin", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "ctrl-d-trash-" + Date.now());
  try {
    const first = FileSystem.createFile(root, "trash-via-ctrl-d.txt");
    FileSystem.createFile(root, "stay-while-editing.txt");
    const trashedBatches: string[][] = [];

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": (paths: string[]) => {
            trashedBatches.push([...paths]);
            FileSystem.deleteEntries(paths);
            return 91;
          },
          "OsShell.pollTrashJob": () => ({
            jobId: 91,
            state: "done",
            totalItems: 1,
            processedItems: 1,
            totalBytes: 0,
            processedBytes: 0,
            currentName: "trash-via-ctrl-d.txt",
            error: null,
          }),
          "OsShell.releaseTrashJob": () => {},
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:trash-via-ctrl-d.txt");

    // Select a file and press Ctrl+D -> moves to Recycle Bin
    await app.press("label:trash-via-ctrl-d.txt");
    await app.keyboard.press("mod+d");
    await app.waitFor("label:trash-via-ctrl-d.txt", { state: "gone" });
    expect(trashedBatches).toEqual([[first]]);

    // While typing inside an input (when: "notEditing"), Ctrl+D must not delete selected files
    await app.press("label:stay-while-editing.txt");
    await app.keyboard.press("mod+f");
    await app.keyboard.press("mod+d");
    await app.waitFor("label:stay-while-editing.txt");
    expect(trashedBatches.length).toBe(1);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("supports slow-second-click inline rename while preserving double-click, multi-select, and overlay guards", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "click-rename-e2e-" + Date.now());
  try {
    FileSystem.createFile(root, "note.txt");
    FileSystem.createFile(root, "other.txt");
    const subDir = FileSystem.createDir(root, "sub-folder");
    FileSystem.createFile(subDir, "inside.txt");

    const app = await open(APP_ENTRY, { ...DESKTOP, clock: {} });
    const clock = app.clock!;
    const afterRenameDelay = CLICK_TO_RENAME_DELAY_MS + 50;
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:note.txt");
    await app.waitFor("label:other.txt");
    await app.waitFor("label:sub-folder");

    // 1. First click selects note.txt without triggering inline rename
    await app.press("label:note.txt");
    await app.waitFor("1 selected");
    await app.wait(afterRenameDelay);
    expect(app.shows("id:inline-rename-input")).toBe(false);

    // 2. Slow second click on the sole-selected item opens inline rename after the double-click window
    await app.press("label:note.txt");
    await app.waitFor("id:inline-rename-input");
    await app.keyboard.press("escape");
    await app.waitFor("id:inline-rename-input", { state: "gone" });

    // 3. Keep Space inside the pending rename window even if CI stalls between steps.
    await app.wait(afterRenameDelay);
    clock.pause();
    await app.press("label:note.txt");
    await clock.runFor(CLICK_TO_RENAME_DELAY_MS / 2);
    expect(app.shows("id:inline-rename-input")).toBe(false);
    await app.keyboard.press("space");
    clock.resume();
    await app.waitFor("id:quick-look-modal");
    await app.wait(afterRenameDelay);
    expect(app.shows("id:inline-rename-input")).toBe(false);
    expect(app.shows("id:quick-look-modal")).toBe(true);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 4. Multi-select then clicking one item collapses to single selection without renaming immediately
    await app.keyboard.down("ctrl");
    await app.press("label:other.txt");
    await app.keyboard.up("ctrl");
    await app.waitFor("2 selected");
    await app.wait(afterRenameDelay);
    await app.press("label:note.txt");
    await app.waitFor("1 selected");
    await app.wait(afterRenameDelay);
    expect(app.shows("id:inline-rename-input")).toBe(false);

    // 5. Fast double-click on a folder opens it rather than entering inline rename
    await app.press("label:sub-folder");
    await app.press("label:sub-folder");
    await app.waitFor("label:inside.txt");
    expect(app.shows("id:inline-rename-input")).toBe(false);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

async function openTrashList(names: string[], preferences: Record<string, unknown> = {}) {
  const items: TrashItem[] = names.map((name, index) => ({
    id: "trash-" + index,
    name,
    originalDir: "C:\\Docs",
    originalPath: "C:\\Docs\\" + name,
    storedPath: "C:\\Bin\\$R" + index,
    isDir: false,
    size: index,
    deletedMs: names.length - index,
  }));
  const restored: string[][] = [];
  const deleted: string[][] = [];
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify(preferences) },
    modules: {
      "os-shell": {
        "OsShell.listTrash": async () => items,
        "OsShell.restoreTrashItems": (ids: string[]) => { restored.push(ids); return ids.length; },
        "OsShell.deleteTrashItems": (ids: string[]) => { deleted.push(ids); return ids.length; },
      },
    },
  });
  const row = (i: number) => "id:trash-list >> label:" + items[i].name;
  await app.waitFor("App.tsx");
  await app.press("label:Recycle Bin");
  await app.waitFor("id:trash-list");
  return { app, row, restored, deleted };
}

test("Recycle Bin details uses compact rows, resizable columns and a shared scroll offset", async () => {
  const { app, row } = await openTrashList(["a", "b", "c"], { compactView: true });
  const item = () => app.layout(row(1))!;
  const handle = () => app.layout("id:col-resize-location")!;
  const gutter = "id:pane-trash-row-gutter >> nth=1";
  await app.waitFor(row(1));
  expect(item().height).toBe(24);
  expect(app.layout(gutter)!.width).toBeGreaterThanOrEqual(100);
  await app.press(row(1));
  await app.press(gutter);
  expect(app.accessibility(row(1))?.selected).toBe(false);
  const start = handle().x;
  const width = item().width;
  await app.drag("id:col-resize-location", { x: 70, y: 0 });
  expect(handle().x - start).toBeGreaterThanOrEqual(65);
  expect(item().width - width).toBeGreaterThanOrEqual(65);
  await app.setViewport(960, 640);
  await app.waitUntil(() => item().width < width);
  await app.drag("id:col-resize-name", { x: 320, y: 0 });
  const left = item().x;
  const right = handle().x;
  await app.scroll("id:pane-trash-details-scroll", 140);
  await app.waitUntil(() => handle().x < right - 50);
  expect(Math.abs((right - handle().x) - (left - item().x))).toBeLessThanOrEqual(1);
});

test("Recycle Bin details combines Ctrl and Shift selection and limits actions to filtered items", async () => {
  const { app, row, restored } = await openTrashList(["a", "b", "match-1", "match-2", "match-3"]);
  await app.press(row(0));
  await app.keyboard.down("ctrl");
  await app.press(row(2));
  await app.keyboard.down("shift");
  await app.press(row(4));
  await app.keyboard.up("shift");
  await app.keyboard.up("ctrl");
  await app.waitFor("Restore (4)");
  expect(app.accessibility(row(1))?.selected).toBe(false);
  await app.type("id:trash-filter-input", "match-");
  await app.waitFor("Restore (3)");
  await app.press("id:trash-restore-btn");
  await app.waitUntil(() => restored.length === 1);
  expect(restored[0]).toEqual(["trash-2", "trash-3", "trash-4"]);
});

test("Recycle Bin details keyboard selection follows visible rows and confirms deletion", async () => {
  const { app, row, deleted } = await openTrashList(["a", "b", "c", "d"]);
  await app.press(row(1));
  await app.keyboard.press("shift+down");
  await app.waitFor("Restore (2)");
  expect(app.accessibility(row(2))?.selected).toBe(true);
  await app.keyboard.press("shift+end");
  await app.waitFor("Restore (3)");
  await app.keyboard.press("home");
  expect(app.accessibility(row(0))?.selected).toBe(true);
  await app.keyboard.press("mod+a");
  await app.waitFor("Restore (4)");
  await app.keyboard.press("escape");
  expect(app.accessibility("id:trash-restore-btn")?.disabled).toBe(true);
  await app.keyboard.press("mod+a");
  let accept = false;
  app.onDialog(() => accept ? "Delete permanently" : "Cancel");
  await app.keyboard.press("delete");
  await app.waitUntil(() => app.dialogs().length === 1);
  expect(app.dialogs()[0].title).toContain("Permanently delete 4 items from Recycle Bin?");
  expect(deleted).toEqual([]);
  accept = true;
  await app.keyboard.press("shift+delete");
  await app.waitUntil(() => deleted.length === 1);
  expect(app.dialogs().length).toBe(2);
  expect(deleted[0]).toEqual(["trash-0", "trash-1", "trash-2", "trash-3"]);
});

test("Recycle Bin marquee selects from blank space and rows and respects modifiers", async () => {
  const { app, row, restored } = await openTrashList(["a", "b", "c", "d", "e"]);
  await app.waitFor(row(2));
  await app.dragAndHold("id:trash-list", row(2));
  await app.waitFor("id:pane-trash-marquee");
  await app.waitFor("Restore (3)");
  await app.drop();
  await app.waitFor("id:pane-trash-marquee", { state: "gone" });
  expect(app.accessibility(row(1))?.selected).toBe(false);
  expect(app.accessibility(row(2))?.selected).toBe(true);
  await app.press("id:trash-list");
  expect(app.accessibility("id:trash-restore-btn")?.disabled).toBe(true);
  await app.drag(row(1), row(3));
  await app.waitFor("Restore (3)");
  await app.keyboard.down("ctrl");
  await app.drag(row(2), row(4));
  await app.keyboard.up("ctrl");
  await app.waitFor("Restore (2)");
  expect(app.accessibility(row(1))?.selected).toBe(true);
  expect(app.accessibility(row(4))?.selected).toBe(true);
  await app.keyboard.down("shift");
  await app.drag(row(3), row(2));
  await app.keyboard.up("shift");
  await app.waitFor("Restore (4)");
  await app.press("id:trash-restore-btn");
  await app.waitUntil(() => restored.length === 1);
  expect(restored[0].slice().sort()).toEqual(["trash-1", "trash-2", "trash-3", "trash-4"]);
});

test("Recycle Bin marquee uses the sorted record IDs for repeated original paths", async () => {
  const { app, row, restored } = await openTrashList(["same.txt", "b", "c", "d", "same.txt"]);
  await app.press("label:Sort by Size");
  await app.waitUntil(() => app.layout(row(3))!.y < app.layout(row(1))!.y);
  await app.drag("id:trash-list", row(2));
  await app.waitFor("Restore (3)");
  await app.press("id:trash-restore-btn");
  await app.waitUntil(() => restored.length === 1);
  expect(restored[0].slice().sort()).toEqual(["trash-0", "trash-1", "trash-2"]);
});

test("Recycle Bin marquee follows the filtered list through edge scrolling", async () => {
  const names = Array.from({ length: 160 }, (_, i) => "item-" + i + ".txt");
  const { app, row } = await openTrashList(names);
  await app.type("id:trash-filter-input", "item-1");
  await app.waitFor(row(0), { state: "gone" });
  await app.waitFor(row(11));
  const list = app.layout("id:trash-list")!;
  const start = app.layout(row(11))!;
  await app.dragAndHold(row(11), {
    x: 80, y: list.y + list.height - 2 - start.y - start.height / 2,
  });
  // item-11 through item-19, followed by item-100 through item-159.
  await app.waitFor("Restore (69)", { timeout: 8000 });
  await app.drop();
  await app.waitFor("id:pane-trash-marquee", { state: "gone" });
  expect(app.layout(row(11))).toBeNull();
  expect(app.accessibility(row(159))?.selected).toBe(true);
  expect(app.shows("Restore (69)")).toBe(true);
});

test("Recycle Bin requests icons by original extension and reads embedded icons from stored files", async () => {
  const items: TrashItem[] = ["photo.WEBP", "track.flac", "app.exe", "app.exe", "folder.exe"].map(
    (name, i) => ({
      id: `C:\\Bin\\$I${i}`,
      storedPath: `C:\\Bin\\$R${i}`,
      originalPath: `C:\\Docs\\${name}`,
      originalDir: "C:\\Docs",
      name,
      isDir: i === 4,
      size: 0,
      deletedMs: i + 1,
    }),
  );
  const requests: SystemIconRequest[] = [];
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.listTrash": async () => items,
        "OsShell.systemIconsBatch": async (batch: SystemIconRequest[]) => {
          requests.push(...batch);
          return batch.map(({ key }) => ({ key, uri: null }));
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await app.press("label:Recycle Bin");
  await app.waitFor("id:trash-list >> label:photo.WEBP");
  await app.waitUntil(() => requests.some((r) => r.path === items[2].storedPath));
  const keys = requests.map((r) => r.key);
  expect(keys).toContain("sm:ext:webp");
  expect(keys).toContain("sm:ext:flac");
  expect(keys).toContain("sm:file:c:\\bin\\$r2");
  expect(keys).toContain("sm:file:c:\\bin\\$r3");
  expect(requests.some((r) => r.path === items[4].storedPath && !r.isDir)).toBe(false);
  expect(requests.some((r) => items.some((it) => r.path === it.originalPath || r.path === it.id))).toBe(false);
});

test("supports Ctrl+Z undo and Ctrl+Y redo after deleting files to Recycle Bin", async () => {
  // 1. Unit checks for disambiguating multiple historical Recycle Bin items for the same path
  const oldItem = {
    id: "$I_old",
    storedPath: "$R_old",
    name: "report.txt",
    originalPath: "C:\\Work\\report.txt",
    originalDir: "C:\\Work",
    isDir: false,
    size: 12,
    deletedMs: 1_700_000_000_000,
  };
  const newItem = {
    id: "$I_new",
    storedPath: "$R_new",
    name: "report.txt",
    originalPath: "c:\\work\\REPORT.TXT",
    originalDir: "c:\\work",
    isDir: false,
    size: 24,
    deletedMs: 1_700_000_500_000,
  };
  expect(
    findMatchingTrashItem([newItem, oldItem], "C:\\Work\\report.txt", 1_700_000_499_500, new Set())
      ?.id,
  ).toBe("$I_new");
  expect(
    findMatchingTrashItem(
      [newItem, oldItem],
      "C:\\Work\\report.txt",
      1_700_000_499_500,
      new Set(["$I_new"]),
    )?.id,
  ).toBe("$I_old");

  // 2. E2E checks: Delete -> Ctrl+Z restores & selects -> Ctrl+Y re-deletes -> conflict-safe restore -> missing error
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `undo-trash-e2e-${Date.now()}`);
  const binRoot = FileSystem.createDir(`${curDir}\\.nsh`, `undo-trash-bin-${Date.now()}`);
  try {
    const fileA = FileSystem.createFile(root, "draft.txt");
    FileSystem.writeTextFile(fileA, "original-content");

    interface FakeBinEntry {
      id: string;
      name: string;
      originalPath: string;
      originalDir: string;
      isDir: boolean;
      size: number;
      deletedMs: number;
      storedPath: string;
    }
    const fakeBin: FakeBinEntry[] = [];
    let binSeq = 1;
    let jobSeq = 100;

    const trashPathToFakeBin = (p: string) => {
      const name = p.split("\\").pop() ?? p;
      const dir = FileSystem.parentDir(p) ?? root;
      const slot = FileSystem.createDir(binRoot, `slot-${binSeq}`);
      FileSystem.copyEntries([p], slot);
      FileSystem.deleteEntries([p]);
      fakeBin.unshift({
        id: `bin-${binSeq++}`,
        name,
        originalPath: p,
        originalDir: dir,
        isDir: false,
        size: 16,
        deletedMs: Date.now(),
        storedPath: `${slot}\\${name}`,
      });
    };

    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.startTrashJob": (paths: string[]) => {
            for (const p of paths) trashPathToFakeBin(p);
            return ++jobSeq;
          },
          "OsShell.pollTrashJob": (jobId: number) => ({
            jobId,
            state: "done",
            totalItems: 1,
            processedItems: 1,
            totalBytes: 16,
            processedBytes: 16,
            currentName: "draft.txt",
            error: null,
          }),
          "OsShell.releaseTrashJob": () => {},
          "OsShell.trashEntriesAsync": async (paths: string[]) => {
            let count = 0;
            for (const p of paths) {
              try {
                trashPathToFakeBin(p);
                count += 1;
              } catch {
                // Missing file
              }
            }
            return count;
          },
          "OsShell.listTrash": async () => fakeBin.slice(),
          "OsShell.restoreTrashItem": async (id: string) => {
            const idx = fakeBin.findIndex((it) => it.id === id);
            if (idx === -1) return null;
            const [item] = fakeBin.splice(idx, 1);
            const existingNames = (await FileSystem.listDir(item.originalDir, true)).entries.map(
              (e) => e.name.toLowerCase(),
            );
            if (existingNames.includes(item.name.toLowerCase())) {
              const targetName = item.name.replace(/\.txt$/i, " - Restored.txt");
              const renamedInBin = FileSystem.renameEntry(item.storedPath, targetName);
              FileSystem.copyEntries([renamedInBin], item.originalDir);
              FileSystem.deleteEntries([renamedInBin]);
              return `${item.originalDir}\\${targetName}`;
            }
            FileSystem.copyEntries([item.storedPath], item.originalDir);
            FileSystem.deleteEntries([item.storedPath]);
            return item.originalPath;
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:draft.txt");

    // Delete draft.txt to Recycle Bin
    await app.press("label:draft.txt");
    await app.keyboard.press("delete");
    await app.waitFor("label:draft.txt", { state: "gone" });
    expect(fakeBin.length).toBe(1);

    // Ctrl+Z restores draft.txt from Recycle Bin, highlights it, and shows notice
    await app.keyboard.press("mod+z");
    await app.waitFor("label:draft.txt");
    await app.waitFor("Undid delete “draft.txt”");
    expect(app.accessibility("label:draft.txt")?.selected).toBe(true);
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toContain("draft.txt");

    // Ctrl+Y re-deletes draft.txt back to Recycle Bin
    await app.keyboard.press("mod+y");
    await app.waitFor("label:draft.txt", { state: "gone" });
    await app.waitFor("Redid delete “draft.txt”");
    expect(fakeBin.length).toBe(1);

    // If a new file now occupies draft.txt, Ctrl+Z restores safely to "draft - Restored.txt"
    // and subsequent Ctrl+Y only deletes the restored file without touching the new draft.txt
    const replacement = FileSystem.createFile(root, "draft.txt");
    FileSystem.writeTextFile(replacement, "brand-new-file");

    await app.keyboard.press("mod+z");
    await app.waitFor("label:draft - Restored.txt");

    await app.keyboard.press("mod+y");
    await app.waitFor("label:draft - Restored.txt", { state: "gone" });
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toEqual(["draft.txt"]);

    // If Recycle Bin is emptied, Ctrl+Z reports a clear missing-item error
    fakeBin.length = 0;
    await app.keyboard.press("mod+z");
    await app.waitUntil(() =>
      app.texts().some((txt) => txt.includes("is no longer in the Recycle Bin")),
    );
  } finally {
    FileSystem.deleteEntries([root, binRoot]);
  }
});
