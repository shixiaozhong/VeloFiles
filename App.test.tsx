import { expect, open, test } from "nsh/test";
import { DiskTree } from "disk-tree";
import { FileSystem, type FileEntry } from "explorer-fs";
import { OsShell } from "os-shell";
import {
  archiveViewPath,
  buildArchiveBreadcrumbs,
  is3mfPath,
  isArchiveView,
  isBrowsableArchivePath,
  parentArchiveViewPath,
  parseArchiveViewPath,
} from "./src/archivePath";
import { computeBatchRenamePlan, DEFAULT_BATCH_RENAME_OPTIONS } from "./src/batchRename";
import { renameSelectionEnd } from "./src/components/InlineRenameInput";
import {
  displayEntryName,
  fileUrlsToPaths,
  fileUrlToPath,
  formatBytes,
  groupEntries,
  sortEntries,
} from "./src/format";
import { computeTabCompletion, filterDirSuggestions, parsePathDraft } from "./src/pathAutocomplete";
import { toSingleLineNoBreak } from "./src/ui";
import {
  clearPinnedShellVerbs,
  createRelaunchCoordinator,
  drives,
  movePinnedShellVerb,
  pinnedShellVerbs,
  reorderPinnedShellVerb,
  togglePinnedShellVerb,
} from "./src/store";

const DESKTOP = { width: 1200, height: 800, platform: "windows" as const };

test("renders Arke-style explorer shell and lists current project files", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  expect(app.texts()).toContain("Home");
  expect(app.texts()).toContain("This PC");
  expect(app.texts()).toContain("nsh.json");
  expect(app.texts()).toContain("Date modified");
  expect(app.texts()).toContain("Type");
  expect(app.texts()).toContain("Size");
});

test("filters files in the current folder and switches view modes", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  await app.type("id:search-input", "nsh.json");
  await app.waitFor("README.md", { state: "gone" });
  expect(app.texts()).toContain("nsh.json");

  await app.press("label:Clear filter");
  await app.waitFor("README.md");

  // Toggle to Grid view, Columns view, and back to Details view
  await app.press("label:Grid view >> nth=0");
  expect(app.texts()).toContain("App.tsx");
  await app.press("label:Columns view >> nth=0");
  await app.waitFor("id:columns-view");
  expect(app.texts()).toContain("App.tsx");
  await app.press("label:Details view >> nth=0");
  expect(app.texts()).toContain("Date modified");
});

test("selects a file and inspects it in the details pane", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("nsh.json");

  await app.press("nsh.json");
  await app.press("label:Show details pane");
  await app.waitFor("Preview");
  expect(app.texts()).toContain("JSON File");

  await app.press("label:Hide details pane");
  await app.waitFor("Preview", { state: "gone" });

  // Also verify toggling details pane & left sidebar while in Columns view
  await app.press("label:Columns view >> nth=0");
  await app.waitFor("id:columns-view");
  await app.press("label:Show details pane");
  await app.waitFor("Preview");
  await app.press("label:Hide details pane");
  await app.waitFor("Preview", { state: "gone" });

  await app.press("label:Hide sidebar");
  await app.waitFor("This PC", { state: "gone" });
  await app.press("label:Show sidebar");
  await app.waitFor("This PC");
});

test("opens a new Home tab and closes it", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:New tab");
  await app.waitFor("Recent locations");
  await app.waitFor("label:Close nsh-file-explorer tab");
  await app.press("label:Close nsh-file-explorer tab");
  await app.waitFor("label:Close nsh-file-explorer tab", { state: "gone" });
});

test("delete prompts to move to Recycle Bin by default", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("nsh.json");

  await app.press("nsh.json");
  app.onDialog((dialog) => {
    expect(dialog.title).toContain("Recycle Bin");
    return "Cancel";
  });
  await app.press("label:Move to Recycle Bin");
  expect(app.dialogs().length).toBe(1);
});

test("toggles Dual Pane mode on and off", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:Dual pane >> nth=0");
  await app.waitFor("label:Close second pane");
  await app.waitFor("id:pane-right");

  await app.press("label:Close second pane");
  await app.waitFor("label:Close second pane", { state: "gone" });

  // Regression: toggling Dual Pane on -> off while in Grid view must not loop gridColumnCount effects
  await app.press("label:Grid view >> nth=0");
  await app.waitFor("id:pane-left-grid");
  await app.press("label:Dual pane >> nth=0");
  await app.waitFor("id:pane-right");
  await app.press("label:Dual pane >> nth=0");
  await app.waitFor("id:pane-right", { state: "gone" });
  await app.waitFor("id:pane-left-grid");
});

test("opens Settings tab, searches settings, and switches file icon style, theme, and accent color", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  // General opens by default with startup/tray controls
  await app.waitFor("id:startup-settings-group");
  await app.waitFor("Restore tabs on startup");
  await app.waitFor("Keep running in background after closing window");
  await app.waitFor("Show icon in notification area");
  await app.waitFor("id:default-open-location-trigger");

  // Switch to Appearance for language, theme, accent, window material, and file icons
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:language-selector");
  await app.waitFor("File icons");
  await app.press("label:Lucide");
  await app.press("label:Windows System (Default)");

  // Switch appearance preset, accent color, & window material
  await app.press("label:Dark Gray theme");
  await app.press("label:Purple accent");
  await app.press("label:Solid window material");
  await app.press("label:Mica Alt window material");
  await app.press("label:Mica window material");
  await app.press("label:Light theme");
  await app.press("label:Blue accent");

  // Open dedicated About section and verify software metadata & copy action
  await app.press("id:settings-nav-about");
  await app.waitFor("id:about-hero-card");
  await app.waitFor("io.github.shixiaozhong.velofiles");
  await app.waitFor("explorer-fs");
  await app.press("id:about-copy-info-btn");
  await app.waitFor("Copied");

  // Search across categories via "Find a setting"
  await app.type("id:settings-search-input", "hidden");
  await app.waitFor("Show hidden items");
  await app.press("label:Clear setting search");

  // Close the Settings tab cleanly
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
});

test("opens Quick Look preview via Spacebar on Markdown and Code files with Wrap toggle", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("README.md");

  await app.press("README.md");
  await app.keyboard.press("space");
  await app.waitFor("id:quick-look-modal");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-look-modal", { state: "gone" });

  // Open a TSX code file in Quick Look and verify the new Editor softWrap toggle
  await app.press("App.tsx");
  await app.keyboard.press("space");
  await app.waitFor("id:quick-look-modal");
  await app.waitFor("role:button[Wrap]");
  await app.press("role:button[Wrap]");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-look-modal", { state: "gone" });
});

test("pins and unpins the current folder in Favorites", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  await app.press("label:Pin folder to Favorites");
  await app.waitFor("id:sidebar-favorites");
  await app.waitFor("label:Favorite nsh-file-explorer");

  await app.press("label:Unpin folder from Favorites");
  await app.waitFor("id:sidebar-favorites", { state: "gone" });
});

test("opens Properties via Alt+Enter and computes SHA-256 hash", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("nsh.json");

  await app.press("nsh.json");
  await app.keyboard.press("alt+enter");
  await app.waitFor("id:properties-dialog");
  await app.waitFor("Calculate SHA-256");
  await app.waitFor("label:Open system Properties dialog");

  await app.press("role:button[Calculate SHA-256]");
  await app.waitFor("id:properties-sha256");

  await app.keyboard.press("escape");
  await app.waitFor("id:properties-dialog", { state: "gone" });
});

test("opens Quick Launcher in a floating popup window, searches apps, evaluates math, and closes", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  // External Quick Launcher is summoned via its hotkey (Alt+Space), not an AddressBar button
  expect(app.shows("label:Quick Launcher")).toBe(false);
  await app.keyboard.press("alt+space");
  await app.waitFor("id:quick-launcher-modal");
  expect(app.windowIds()).toContain("launcher");

  // Switch to Apps scope and search built-in Windows app
  await app.press("label:Search scope Apps");
  await app.type("id:launcher-search-input", "calc");
  await app.waitFor("Calculator");

  // Inline calculator expression
  await app.press("label:Clear launcher query");
  await app.type("id:launcher-search-input", "= 12 * 8");
  await app.waitFor("= 96");

  await app.keyboard.press("escape");
  await app.waitFor("id:quick-launcher-modal", { state: "gone" });
  expect(app.windowIds()).not.toContain("launcher");
});

test("toggles Quick Launcher add-on, floating window, and tray settings in Settings tab", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  await app.waitFor("id:search-scope-toggle");

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  // Background & tray settings live under General (default section)
  await app.waitFor("Keep running in background after closing window");
  await app.press("label:Keep running in background after closing window");
  await app.press("label:Keep running in background after closing window");
  await app.press("label:Show icon in notification area");
  await app.press("label:Show icon in notification area");

  await app.press("id:settings-nav-launcher");
  await app.waitFor("Quick Launcher & Search");
  await app.waitFor("Floating launcher window");

  // Toggle floating window switch cleanly
  await app.press("label:Use floating launcher window");
  await app.press("label:Use floating launcher window");

  await app.press("label:Enable Quick Launcher and Search");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  expect(app.shows("id:search-scope-toggle")).toBe(false);

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-launcher");
  await app.press("label:Enable Quick Launcher and Search");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.waitFor("id:search-scope-toggle");
});

test("decodes file: URLs for Windows paths, Chinese filenames, and UNC shares", () => {
  expect(fileUrlToPath("file:///C:/Users/Test%20User/%E6%96%87%E6%A1%A3.txt")).toBe(
    "C:\\Users\\Test User\\文档.txt",
  );
  expect(fileUrlToPath("file://fileserver/share/models/benchy%20v2.stl")).toBe(
    "\\\\fileserver\\share\\models\\benchy v2.stl",
  );
  expect(
    fileUrlsToPaths([
      "file:///F:/repos/nsh-file-explorer/App.tsx",
      "file:///f:/repos/nsh-file-explorer/App.tsx",
      "",
    ]),
  ).toEqual(["F:\\repos\\nsh-file-explorer\\App.tsx"]);
});

test("supports keyboard arrow navigation and Shift range multi-selection", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  // Down arrow selects the first item
  await app.keyboard.press("down");
  await app.waitFor("1 selected");

  // Shift+Down extends selection cleanly to 3 items
  await app.keyboard.press("shift+down");
  await app.waitFor("2 selected");
  await app.keyboard.press("shift+down");
  await app.waitFor("3 selected");

  // End jumps to the last item (tsconfig.json, 78 B) and Home jumps back to the first folder
  await app.keyboard.press("end");
  await app.waitFor("3 selected", { state: "gone" });
  expect(app.texts().some((t) => t.startsWith("1 selected"))).toBe(true);
  await app.keyboard.press("home");
  await app.waitFor("1 selected");

  // Escape clears selection
  await app.keyboard.press("escape");
  await app.waitFor("1 selected", { state: "gone" });

  // Clicking a folder row focuses it; Enter must open it instead of re-selecting
  await app.press("label:src");
  await app.waitFor("1 selected");
  await app.keyboard.press("enter");
  await app.waitFor("components");

  // Selecting an item and clicking blank space below the list clears selection
  await app.press("label:components");
  await app.waitFor("1 selected");
  await app.press("id:pane-left-list");
  await app.waitFor("1 selected", { state: "gone" });

  // Backspace returns to parent folder
  await app.keyboard.press("backspace");
  await app.waitFor("App.tsx");
});

test("auto-refreshes open folder when files are created or deleted externally", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  const tempBase = `${FileSystem.currentDir()}\\.nsh`;
  const watchDirName = `live-watch-test-${Date.now()}`;
  const watchDir = FileSystem.createDir(tempBase, watchDirName);

  try {
    // Navigate into the fresh temp folder via the address bar
    await app.keyboard.press("mod+l");
    await app.waitFor("id:path-input");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:path-input", watchDir);
    await app.keyboard.press("enter");
    await app.waitFor("This folder is empty");

    // Externally create a file: ReadDirectoryChangesW should auto-refresh the list without F5
    const createdPath = FileSystem.createFile(watchDir, "external-live.txt");
    await app.waitFor("external-live.txt", { timeout: 3000 });

    // Externally delete the file: list should auto-refresh back to empty
    FileSystem.deleteEntries([createdPath]);
    await app.waitFor("external-live.txt", { state: "gone", timeout: 3000 });
  } finally {
    FileSystem.stopAllWatchers();
    try {
      FileSystem.deleteEntries([watchDir]);
    } catch {
      // Ignore cleanup errors if already removed
    }
  }
});

test("supports Ctrl+Z / Ctrl+Y undo and redo for rename and copy", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  const tempBase = `${FileSystem.currentDir()}\\.nsh`;
  const undoDir = FileSystem.createDir(tempBase, `undo-test-${Date.now()}`);
  FileSystem.createFile(undoDir, "alpha.txt");

  try {
    await app.keyboard.press("mod+l");
    await app.waitFor("id:path-input");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:path-input", undoDir);
    await app.keyboard.press("enter");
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

    await app.keyboard.press("mod+y");
    await app.waitFor("beta - Copy.txt");
  } finally {
    FileSystem.stopAllWatchers();
    try {
      FileSystem.deleteEntries([undoDir]);
    } catch {
      // Ignore cleanup errors
    }
  }
});

test("previews audio and video files in Quick Look with native players", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  const tempBase = `${FileSystem.currentDir()}\\.nsh`;
  const mediaDir = FileSystem.createDir(tempBase, `media-ql-${Date.now()}`);
  FileSystem.createFile(mediaDir, "demo.mp3");
  FileSystem.createFile(mediaDir, "demo.mp4");

  try {
    await app.keyboard.press("mod+l");
    await app.waitFor("id:path-input");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:path-input", mediaDir);
    await app.keyboard.press("enter");
    await app.waitFor("demo.mp3");

    // Preview audio via Spacebar
    await app.press("label:demo.mp3");
    await app.keyboard.press("space");
    await app.waitFor("id:audio-preview");
    await app.waitFor("id:audio-play-toggle");

    // Step right to demo.mp4 -> switches cleanly to Video player
    await app.keyboard.press("right");
    await app.waitFor("id:video-preview");
    await app.waitFor("1×");

    // Escape closes Quick Look cleanly
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    FileSystem.stopAllWatchers();
    try {
      FileSystem.deleteEntries([mediaDir]);
    } catch {
      // Ignore cleanup errors
    }
  }
});

test("assigns colored file tags, filters via Sidebar Tags view, and searches tag:red in Launcher", async () => {
  const app = await open("./App.tsx", DESKTOP);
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

async function enterFolder(app: Awaited<ReturnType<typeof open>>, path: string) {
  await app.keyboard.press("mod+l");
  await app.waitFor("id:path-input");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("id:path-input", path);
  await app.keyboard.press("enter");
}

test("moves tags to the other pane and restores their paths on undo and redo", async () => {
  const app = await open("./App.tsx", DESKTOP);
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
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("partially completed cut can be undone, redone and retried for remaining files", async () => {
  const app = await open("./App.tsx", DESKTOP);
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
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("retries a partially blocked move undo without replaying files already restored", async () => {
  const app = await open("./App.tsx", DESKTOP);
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
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("cutting a folder preserves nested tags at the collision-resolved destination", async () => {
  const app = await open("./App.tsx", DESKTOP);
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
    await app.waitFor("label:docs - Copy");
    const moved = (dest + "\\docs - Copy\\notes.txt").toLowerCase();
    await app.waitUntil(() => tagPaths().includes(moved));
    expect(tagPaths().includes(file.toLowerCase())).toBe(false);
    await app.keyboard.press("mod+z");
    await app.waitUntil(() => tagPaths().includes(file.toLowerCase()));
    expect(tagPaths().includes(moved)).toBe(false);
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("analyzes folder disk space in a DiskTree tab, drills into subfolders, and lists largest files", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  // Feature is disabled by default until opted-in via Settings.
  await app.waitFor("label:Analyze folder space", { state: "gone" });

  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.press("label:Disk Space Analyzer settings");
  await app.waitFor("Disk Space Analyzer (DiskTree)");
  await app.press("label:Enable Disk Space Analyzer");
  await app.waitFor("Depth 3");
  await app.waitFor("Drain My Battery");
  await app.waitFor("label:DiskTree apparent size");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });
  await app.waitFor("label:Analyze folder space");

  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "disktree-e2e-" + Date.now());
  try {
    const alpha = FileSystem.createDir(root, "alpha");
    const beta = FileSystem.createDir(root, "beta");
    FileSystem.transferEntries([curDir + "\\App.tsx", curDir + "\\nsh.json"], alpha, "copy");
    FileSystem.transferEntries([curDir + "\\README.md"], beta, "copy");

    await enterFolder(app, root);
    await app.waitFor("label:alpha");

    await app.press("label:Analyze folder space");
    await app.waitFor("id:disk-tree-view");
    await app.waitFor("id:disk-tree-treemap");
    await app.waitFor("label:Drill into alpha");
    await app.waitFor("label:Drill into beta");
    await app.waitFor("Depth 2");

    // Switch metric modes (Size / Files), Most files tab, Age sort menu, and Treemap depth cleanly
    await app.waitFor("label:DiskTree Age mode", { state: "gone" });
    await app.press("label:DiskTree Files mode");
    await app.waitFor("2 files");
    await app.press("label:DiskTree Most files tab");
    await app.waitFor("label:alpha");
    await app.press("label:DiskTree Items tab");
    await app.press("label:DiskTree sort order");
    await app.press("label:Oldest first (Age)");
    await app.waitFor("< 7d");
    await app.press("label:DiskTree sort order");
    await app.press("label:Most files (Default)");
    await app.press("label:DiskTree Size mode");
    await app.press("label:Increase Treemap depth");
    await app.waitFor("Depth 3");

    // Drill down into `alpha` -> see App.tsx and nsh.json
    await app.press("label:Drill into alpha");
    await app.waitFor("label:App.tsx");
    await app.waitFor("label:nsh.json");

    // Open a second DiskTree tab on `beta`, then switch back and confirm the first tab retains its drilled state
    const rootName = root.split("\\").pop() ?? root;
    await app.press(`label:${rootName}`);
    await app.waitFor("label:alpha");
    await enterFolder(app, beta);
    await app.waitFor("label:README.md");
    await app.press("label:Analyze folder space");
    await app.waitFor("id:disk-tree-view");
    await app.waitFor("label:README.md");

    await app.press(`label:DiskTree · ${rootName}`);
    await app.waitFor("label:App.tsx");
    await app.waitFor("label:nsh.json");

    await app.press("label:DiskTree · beta");
    await app.waitFor("label:README.md");
    await app.press("label:Close DiskTree · beta tab");

    await app.press(`label:DiskTree · ${rootName}`);
    await app.waitFor("label:App.tsx");

    // Verify DiskTree keyboard shortcuts: Backspace / Alt+Up return to parent folder, F5 rescans
    await app.keyboard.press("backspace");
    await app.waitFor("label:Drill into beta");
    await app.press("label:Drill into alpha");
    await app.waitFor("label:App.tsx");
    await app.keyboard.press("alt+up");
    await app.waitFor("label:Drill into beta");
    await app.keyboard.press("f5");
    await app.waitFor("label:Drill into alpha");
    await app.waitFor("label:Drill into beta");

    // Verify category pill filtering & subtree file search
    await app.press("label:Filter Documents category");
    await app.waitFor("label:README.md");
    await app.waitUntil(() => app.texts().some((t) => /^1 match · \d/.test(t)));
    await app.press("label:Filter Documents category");
    await app.waitFor("label:Drill into alpha");

    await app.type("id:disk-tree-filter-input", ".json");
    await app.waitFor("label:nsh.json");
    await app.waitFor("1 match · 4.00 KB");
    await app.press("label:Clear DiskTree filter");
    await app.waitFor("label:Drill into alpha");
    await app.waitFor("label:Drill into beta");

    // Switch to Largest files tab -> App.tsx must lead
    await app.press("label:DiskTree Largest files tab");
    await app.waitFor("label:App.tsx");

    await app.press("label:Close DiskTree tab");
    await app.waitFor("id:disk-tree-view", { state: "gone" });
  } finally {
    DiskTree.cancelAll();
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("reopens closed tabs with Ctrl+Shift+T, toggles startup restore in Settings, and restores saved session", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  // Open two folder tabs (`src` then `ext`), close both, and reopen LIFO with Ctrl+Shift+T
  await app.press("label:New tab");
  await app.waitFor("Recent locations");
  await enterFolder(app, curDir + "\\src");
  await app.waitFor("label:store");

  await app.press("label:New tab");
  await app.waitFor("Recent locations");
  await enterFolder(app, curDir + "\\ext");
  await app.waitFor("label:disk-tree");

  await app.press("label:Close ext tab");
  await app.waitFor("label:store");

  await app.press("label:Close src tab");
  await app.waitFor("App.tsx");

  await app.keyboard.press("mod+shift+t");
  await app.waitFor("label:store");

  await app.keyboard.press("mod+shift+t");
  await app.waitFor("label:disk-tree");

  // Search for "restore tabs" in Settings and toggle the switch cleanly
  await app.press("label:Settings");
  await app.waitFor("id:settings-view");
  await app.type("id:settings-search-input", "restore tabs");
  await app.waitFor("Restore tabs on startup");
  await app.press("label:Restore tabs on startup");
  await app.press("label:Restore tabs on startup");
  await app.press("label:Close Settings tab");
  await app.waitFor("id:settings-view", { state: "gone" });

  // Verify saved tab session hydration on startup
  const savedApp = await open("./App.tsx", {
    ...DESKTOP,
    storage: {
      "explorer.session.v1": JSON.stringify({
        activeIndex: 1,
        tabs: [
          {
            pinned: true,
            dualPane: false,
            activePane: "left",
            leftPath: curDir,
            rightPath: curDir,
          },
          {
            pinned: false,
            dualPane: false,
            activePane: "left",
            leftPath: curDir + "\\src",
            rightPath: curDir,
          },
        ],
      }),
    },
  });
  await savedApp.waitFor("label:store");
  await savedApp.waitFor("label:Unpin nsh-file-explorer tab");
});

test("resolves copy and move name conflicts with Overwrite, Skip, Keep both, and Apply to all", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open("./App.tsx", DESKTOP);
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
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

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

  // Intra-batch duplicate detection & invalid filename detection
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

test("batch renames multiple selected files with F2, live preview, and Ctrl+Z / Ctrl+Y undo", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open("./App.tsx", DESKTOP);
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
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("drags files into a subfolder (move & Ctrl-copy) and across tabs with Undo", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open("./App.tsx", DESKTOP);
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
      FileSystem.stopAllWatchers();
      FileSystem.deleteEntries([otherTabDir]);
    }
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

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

  // LCP completion before selecting a specific item
  expect(computeTabCompletion("F:\\root\\alp", matched, -1)).toBe("F:\\root\\alpha-");

  // Unique prefix completes with trailing backslash
  const unique = filterDirSuggestions(entries, "bet");
  expect(computeTabCompletion("F:\\root\\bet", unique, -1)).toBe("F:\\root\\beta-alpha\\");

  // Explicit arrow selection completes selected folder with trailing backslash
  expect(computeTabCompletion("F:\\root\\alp", matched, 1)).toBe("F:\\root\\alpha-two\\");
});

test("autocompletes folder paths in AddressBar with Tab, arrow keys, and Enter", async () => {
  const curDir = FileSystem.currentDir();
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  const root = FileSystem.createDir(curDir + "\\.nsh", "autocomplete-e2e-" + Date.now());
  try {
    const a1 = FileSystem.createDir(root, "alpha-one");
    const a2 = FileSystem.createDir(root, "alpha-two");
    const b1 = FileSystem.createDir(root, "beta-dir");
    FileSystem.createFile(root, "alpha-file.txt");
    FileSystem.createFile(a2, "marker-two.txt");
    FileSystem.createFile(b1, "marker-beta.txt");
    expect(a1.length).toBeGreaterThan(0);

    // 1. Click AddressBar to edit -> entire path is auto-selected so a single Backspace clears it
    await app.press("label:Edit path");
    await app.waitFor("id:path-input");
    await app.keyboard.press("backspace");
    await app.type("id:path-input", `${root}\\alp`);

    await app.waitFor("id:path-autocomplete-popup");
    await app.waitFor("label:Autocomplete alpha-one");
    await app.waitFor("label:Autocomplete alpha-two");
    await app.waitFor("label:Autocomplete alpha-file.txt", { state: "gone" });

    await app.keyboard.press("tab");
    await app.waitFor("label:Autocomplete alpha-one");
    await app.keyboard.press("down");
    await app.keyboard.press("down");
    await app.keyboard.press("enter");

    await app.waitFor("label:marker-two.txt");

    // 2. Ctrl+L also auto-selects the whole path so Backspace + typing replaces it directly
    await app.keyboard.press("mod+l");
    await app.waitFor("id:path-input");
    await app.keyboard.press("backspace");
    await app.type("id:path-input", `${root}\\bet`);

    await app.waitFor("label:Autocomplete beta-dir");
    await app.keyboard.press("tab");
    await app.keyboard.press("enter");

    await app.waitFor("label:marker-beta.txt");
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("opens Recycle Bin view, filters trashed items, and restores a trashed file", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "recycle-e2e-" + stamp);
  const fileName = `recycle-probe-${stamp}.txt`;
  try {
    const targetFile = FileSystem.createFile(root, fileName);
    expect(OsShell.trashEntries([targetFile])).toBe(1);
    expect((await FileSystem.listDir(root, true)).entries.length).toBe(0);

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");

    await app.press("label:Recycle Bin");
    await app.waitFor("id:trash-view");

    await app.type("id:trash-filter-input", fileName);
    await app.waitFor(`label:${fileName}`);
    await app.press(`label:${fileName}`);
    await app.press("id:trash-restore-btn");

    await app.waitFor(`label:${fileName}`, { state: "gone" });
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toContain(
      fileName,
    );
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("compresses and extracts archives asynchronously and supports progress banner cancellation", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "archive-progress-e2e-" + stamp);
  try {
    const bundle = FileSystem.createDir(root, "bundle");
    FileSystem.copyEntries([curDir + "\\App.tsx", curDir + "\\README.md"], bundle);

    const corpus = FileSystem.createDir(root, "corpus");
    for (let i = 0; i < 24; i++) {
      const part = FileSystem.createDir(corpus, `part_${i}`);
      FileSystem.copyEntries(
        [
          curDir + "\\App.test.tsx",
          curDir + "\\ext\\explorer-fs\\src",
          curDir + "\\ext\\file-preview\\src",
          curDir + "\\ext\\quick-search\\src",
        ],
        part,
      );
    }

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:bundle");
    await app.waitFor("label:corpus");

    // 1. Async compress to ZIP via context menu and extract into folder
    await app.rightClick("label:bundle");
    await app.press("label:Compress to ZIP");
    await app.waitFor("label:bundle.zip");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Created “bundle.zip”")));

    FileSystem.deleteEntries([bundle]);
    await app.rightClick("label:bundle.zip");
    await app.press("label:Extract to folder");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Extracted to “bundle”")));
    expect((await FileSystem.listDir(bundle + "\\bundle", true)).entries.map((e) => e.name)).toContain(
      "App.tsx",
    );

    // 2. Async compress large Rust corpus as 7z, verify live progress banner & cancel cleanup
    await app.rightClick("label:corpus");
    await app.press("label:Compress as…");
    await app.waitFor("id:dialog-name-input");
    await app.press("label:7z format");
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-name-input", { state: "gone" });

    await app.waitFor("id:transfer-progress-banner");
    await app.press("id:transfer-cancel-btn");
    await app.waitFor("id:transfer-progress-banner", { state: "gone" });

    await app.waitUntil(() =>
      app
        .texts()
        .some(
          (t) =>
            t.includes("Compression cancelled") || t.includes("Created “corpus.7z”"),
        ),
    );
    if (app.texts().some((t) => t.includes("Compression cancelled"))) {
      expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).not.toContain(
        "corpus.7z",
      );
    }
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("sorts folders by calculated size while keeping uncached folders ordered", () => {
  const mk = (name: string, isDir: boolean, size = 0): FileEntry => ({
    name,
    path: `F:\\root\\${name}`,
    isDir,
    isHidden: false,
    size,
    modifiedMs: 1,
    extension: isDir ? "" : "txt",
    kind: isDir ? "folder" : "document",
  });

  const entries = [
    mk("unknown-dir", true),
    mk("small-dir", true),
    mk("large-dir", true),
    mk("file.txt", false, 500),
  ];
  const sizes = new Map<string, number>([
    ["small-dir", 100],
    ["large-dir", 4096],
  ]);

  const desc = sortEntries(entries, "size", "desc", (e) => sizes.get(e.name) ?? null);
  expect(desc.map((e) => e.name)).toEqual(["large-dir", "small-dir", "unknown-dir", "file.txt"]);

  const asc = sortEntries(entries, "size", "asc", (e) => sizes.get(e.name) ?? null);
  expect(asc.map((e) => e.name)).toEqual(["unknown-dir", "small-dir", "large-dir", "file.txt"]);

  // Name sort uses OS-native logical + locale (pinyin) collation matching Windows File Explorer
  const desktopSample = [
    mk("file10.txt", false),
    mk("file2.txt", false),
    mk("雷神加速器.lnk", false),
    mk("百度网盘.lnk", false),
    mk("飞书.lnk", false),
    mk("Visual Studio Code.lnk", false),
    mk("Visual Studio 2022.lnk", false),
  ];
  const byName = sortEntries(desktopSample, "name", "asc").map((e) => e.name);
  expect(byName.indexOf("file2.txt")).toBeLessThan(byName.indexOf("file10.txt"));
  expect(byName.indexOf("Visual Studio 2022.lnk")).toBeLessThan(
    byName.indexOf("Visual Studio Code.lnk"),
  );
  expect(byName.indexOf("百度网盘.lnk")).toBeLessThan(byName.indexOf("飞书.lnk"));
  expect(byName.indexOf("飞书.lnk")).toBeLessThan(byName.indexOf("雷神加速器.lnk"));
});

test("calculates folder sizes on demand, sorts by size, and supports auto-calculate setting", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "folder-size-e2e-" + stamp);
  const autoRoot = FileSystem.createDir(curDir + "\\.nsh", "folder-size-auto-" + stamp);
  const app = await open("./App.tsx", DESKTOP);
  try {
    const smallDir = FileSystem.createDir(root, "small-dir");
    FileSystem.createFile(smallDir, "empty.txt");

    const largeDir = FileSystem.createDir(root, "large-dir");
    FileSystem.copyEntries([curDir + "\\App.test.tsx", curDir + "\\README.md"], largeDir);
    const largeProps = await FileSystem.inspectProperties(largeDir);
    const largeFormatted = formatBytes(largeProps.totalBytes);

    const autoNested = FileSystem.createDir(autoRoot, "auto-sub");
    FileSystem.copyEntries([curDir + "\\App.tsx"], autoNested);
    const autoProps = await FileSystem.inspectProperties(autoNested);
    const autoFormatted = formatBytes(autoProps.totalBytes);

    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:small-dir");
    await app.waitFor("label:large-dir");

    // 1. Calculate all folder sizes via CommandBar Sort menu and sort by Size
    await app.press("label:Sort");
    await app.press("label:Calculate folder sizes");
    await app.waitFor(largeFormatted);
    await app.waitFor("0 B");

    await app.press("label:Sort by Size");
    await app.press("label:large-dir");
    await app.waitFor(`1 selected (${largeFormatted})`);

    // 3. Enable Auto-calculate folder sizes in Settings and verify auto-population
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.type("id:settings-search-input", "folder size");
    await app.waitFor("Auto-calculate folder sizes");
    await app.press("label:Auto-calculate folder sizes");

    await enterFolder(app, autoRoot);
    await app.waitFor("label:auto-sub");
    await app.waitFor(autoFormatted);
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root, autoRoot]);
  }
});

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

test("browses .zip, .7z, and .3mf archives as virtual folders with Quick Look and selective extract", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "archive-browse-e2e-" + stamp);
  const stage = FileSystem.createDir(root, "_stage");
  try {
    // Stage sample files & folders for .zip / .7z
    const sub = FileSystem.createDir(stage, "docs");
    const insideMd = FileSystem.createFile(sub, "inside.md");
    FileSystem.writeTextFile(insideMd, "# Virtual Browse\nHello from inside archive!");
    const topTxt = FileSystem.createFile(stage, "top.txt");
    FileSystem.writeTextFile(topTxt, "top level archive file");

    const zipOut = await FileSystem.compressEntries([sub, topTxt], root, "zip", "sample");
    const szOut = await FileSystem.compressEntries([sub, topTxt], root, "sevenZ", "sample7");
    expect(zipOut.endsWith("sample.zip")).toBe(true);
    expect(szOut.endsWith("sample7.7z")).toBe(true);

    // Stage a synthetic .3mf package with top-level 3D/ and Metadata/ directories
    const stage3mf = FileSystem.createDir(root, "_stage_3mf");
    const dir3d = FileSystem.createDir(stage3mf, "3D");
    const dirMeta = FileSystem.createDir(stage3mf, "Metadata");
    FileSystem.writeTextFile(
      FileSystem.createFile(dir3d, "3dmodel.model"),
      `<?xml version="1.0"?>
<model unit="millimeter">
  <metadata name="Title">Bambu Calibration</metadata>
  <metadata name="Designer">Lovelace</metadata>
  <metadata name="Application">BambuStudio-01.09</metadata>
  <resources/>
</model>`,
    );
    FileSystem.copyEntries([curDir + "\\assets\\icon.png"], dirMeta);
    FileSystem.renameEntry(dirMeta + "\\icon.png", "plate_1.png");
    FileSystem.writeTextFile(FileSystem.createFile(dirMeta, "slice_info.config"), "printer_model=X1C");

    const tmpZip3mf = await FileSystem.compressEntries(
      [dir3d, dirMeta],
      root,
      "zip",
      "cal_temp",
    );
    const threeMfOut = FileSystem.renameEntry(tmpZip3mf, "calibration.3mf");
    expect(threeMfOut.endsWith("calibration.3mf")).toBe(true);

    FileSystem.deleteEntries([stage, stage3mf]);

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sample.zip");
    await app.waitFor("label:sample7.7z");
    await app.waitFor("label:calibration.3mf");

    // Quick Look is disabled for browsable archive files themselves
    await app.press("label:sample.zip");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    expect(app.texts()).not.toContain("Quick Look");

    // 1. Open sample.zip as virtual folder, enter docs/, Quick Look inside.md, extract single file
    await app.rightClick("label:sample.zip");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.waitFor("label:docs");
    await app.waitFor("label:top.txt");

    await app.press("label:docs");
    await app.keyboard.press("enter");
    await app.waitFor("label:inside.md");

    await app.press("label:inside.md");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Hello from inside archive!");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    await app.press("id:archive-extract-selected-btn");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Extracted “inside.md”")));
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toContain(
      "inside.md",
    );

    await app.press("id:archive-exit-btn");
    await app.waitFor("id:archive-view-banner", { state: "gone" });
    await app.waitFor("label:sample7.7z");

    // 2. Browse sample7.7z virtual directory and Quick Look inner file
    await app.rightClick("label:sample7.7z");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.press("label:docs");
    await app.keyboard.press("enter");
    await app.waitFor("label:inside.md");
    await app.press("label:inside.md");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Hello from inside archive!");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    await app.press("id:archive-exit-btn");
    await app.waitFor("label:calibration.3mf");

    // 3. Browse .3mf archive and verify dedicated metadata banner + Metadata/ quick jump
    await app.rightClick("label:calibration.3mf");
    await app.press("label:Browse 3MF contents");
    await app.waitFor("id:threemf-archive-banner");
    await app.waitFor("Bambu Calibration");
    await app.waitFor("BambuStudio-01.09");
    await app.waitFor("id:threemf-jump-3d");
    await app.waitFor("id:threemf-jump-metadata");

    // Info column and action buttons must never overlap horizontally or vertically
    const infoBox = app.layout("id:threemf-banner-info");
    const actionsBox = app.layout("id:threemf-banner-actions");
    expect(infoBox).not.toBeNull();
    expect(actionsBox).not.toBeNull();
    const separatedHorizontally = infoBox!.x + infoBox!.width <= actionsBox!.x + 1;
    const separatedVertically = infoBox!.y + infoBox!.height <= actionsBox!.y + 1;
    expect(separatedHorizontally || separatedVertically).toBe(true);

    await app.press("id:threemf-jump-metadata");
    await app.waitFor("label:plate_1.png");
    await app.waitFor("label:slice_info.config");

    await app.press("label:slice_info.config");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("printer_model=X1C");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("browses .tar.gz and .tar.xz archives as read-only virtual folders with Quick Look and selective extract", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "archive-tar-e2e-" + stamp);
  const stage = FileSystem.createDir(root, "_stage");
  try {
    const docs = FileSystem.createDir(stage, "docs");
    const guide = FileSystem.createFile(docs, "guide.md");
    FileSystem.writeTextFile(guide, "# Tar Guide\nInside compressed tar archive");

    const tgzOut = await FileSystem.compressEntries([docs], root, "tarGz", "docs-pack");
    const txzOut = await FileSystem.compressEntries([docs], root, "tarXz", "docs-xz");
    expect(tgzOut.endsWith("docs-pack.tar.gz")).toBe(true);
    expect(txzOut.endsWith("docs-xz.tar.xz")).toBe(true);

    FileSystem.deleteEntries([stage]);

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:docs-pack.tar.gz");
    await app.waitFor("label:docs-xz.tar.xz");

    // 1. Browse .tar.gz as read-only virtual folder, Quick Look inner Markdown, and selectively extract
    await app.rightClick("label:docs-pack.tar.gz");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.waitFor("Archive root (read-only virtual folder)");
    await app.waitFor("label:docs");

    await app.press("label:docs");
    await app.keyboard.press("enter");
    await app.waitFor("label:guide.md");

    await app.press("label:guide.md");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Inside compressed tar archive");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    await app.press("id:archive-extract-selected-btn");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Extracted “guide.md”")));
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).toContain(
      "guide.md",
    );

    await app.press("id:archive-exit-btn");
    await app.waitFor("label:docs-xz.tar.xz");

    // 2. Browse .tar.xz as read-only virtual folder and Quick Look inner file
    await app.rightClick("label:docs-xz.tar.xz");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.waitFor("Archive root (read-only virtual folder)");
    await app.press("label:docs");
    await app.keyboard.press("enter");
    await app.waitFor("label:guide.md");
    await app.press("label:guide.md");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Inside compressed tar archive");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("constrains long unbroken filenames inside Grid view cards without overlapping neighbors", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(curDir + "\\.nsh", "grid-wrap-e2e-" + Date.now());
  try {
    const f1 = "46abbc885a643700841f745f52c1559243700841f745f52c.gif";
    const f2 = "2024-02-24-185137-very-long-screenshot-filename.jpg";
    const f3 = "微信图片_20240821224930_超长文件名测试.png";
    FileSystem.createFile(root, f1);
    FileSystem.createFile(root, f2);
    FileSystem.createFile(root, f3);

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor(`label:${f1}`);

    await app.press("label:Grid view >> nth=0");
    await app.waitFor("id:pane-left-grid");
    await app.waitFor(`label:${f3}`);

    const c1 = app.layout(`label:${f1}`);
    const c2 = app.layout(`label:${f2}`);
    const c3 = app.layout(`label:${f3}`);
    const t1 = app.layout(`text:${f1}`);
    const t2 = app.layout(`text:${f2}`);
    const t3 = app.layout(`text:${f3}`);

    expect(c1).not.toBeNull();
    expect(c2).not.toBeNull();
    expect(c3).not.toBeNull();
    expect(t1).not.toBeNull();
    expect(t2).not.toBeNull();
    expect(t3).not.toBeNull();

    // Adjacent grid cards in the same row must not overlap
    const sortedCards = [c1!, c2!, c3!].sort((a, b) => a.x - b.x);
    expect(sortedCards[0].x + sortedCards[0].width).toBeLessThanOrEqual(sortedCards[1].x + 0.5);
    expect(sortedCards[1].x + sortedCards[1].width).toBeLessThanOrEqual(sortedCards[2].x + 0.5);

    // Every filename Text node must stay strictly inside its own card width
    for (const [card, txt] of [
      [c1!, t1!],
      [c2!, t2!],
      [c3!, t3!],
    ]) {
      expect(txt.x).toBeGreaterThanOrEqual(card.x - 0.5);
      expect(txt.x + txt.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(txt.width).toBeLessThanOrEqual(card.width);
    }

    // Inline rename works directly inside Grid view tile without opening a dialog
    await app.press(`label:${f1}`);
    await app.keyboard.press("f2");
    await app.waitFor("id:inline-rename-input");
    expect(app.shows("id:dialog-name-input")).toBe(false);
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.type("id:inline-rename-input", "renamed-grid-pic.gif");
    await app.submit("id:inline-rename-input");
    await app.waitFor("id:inline-rename-input", { state: "gone" });
    await app.waitFor("label:renamed-grid-pic.gif");
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("remembers view mode and sort per folder while un-customized folders default to Details", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "per-folder-view-e2e-" + stamp);
  try {
    const dirA = FileSystem.createDir(root, "gallery");
    const dirB = FileSystem.createDir(root, "docs");
    FileSystem.createFile(dirA, "photo.txt");
    FileSystem.createFile(dirB, "notes.txt");

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");

    // 1. Open gallery (starts in default Details view), switch it to Grid view
    await enterFolder(app, dirA);
    await app.waitFor("id:pane-left-list");
    await app.press("label:Grid view >> nth=0");
    await app.waitFor("id:pane-left-grid");

    // 2. Navigate to docs -> remains in default Details view (unaffected by gallery)
    await enterFolder(app, dirB);
    await app.waitFor("id:pane-left-list");
    await app.waitFor("label:notes.txt");

    // 3. Return to gallery -> remembers Grid view automatically
    await enterFolder(app, dirA);
    await app.waitFor("id:pane-left-grid");
    await app.waitFor("label:photo.txt");
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("formats displayEntryName with extension toggle and groups entries like Windows Explorer", () => {
  const mk = (overrides: Partial<FileEntry>): FileEntry => ({
    name: "file.txt",
    path: "C:\\demo\\file.txt",
    isDir: false,
    isHidden: false,
    size: 0,
    modifiedMs: 0,
    extension: "txt",
    kind: "document",
    ...overrides,
  });

  const file = mk({ name: "report.pdf", extension: "pdf" });
  const multiDot = mk({ name: "archive.tar.gz", extension: "gz" });
  const dotfile = mk({ name: ".gitignore", extension: "" });
  const folder = mk({ name: "v1.2.3", isDir: true, extension: "", kind: "folder" });

  expect(displayEntryName(file, true)).toBe("report.pdf");
  expect(displayEntryName(file, false)).toBe("report");
  expect(displayEntryName(multiDot, false)).toBe("archive.tar");
  expect(displayEntryName(dotfile, false)).toBe(".gitignore");
  expect(displayEntryName(folder, false)).toBe("v1.2.3");

  const now = new Date(2026, 11, 6, 14, 0, 0).getTime(); // Sun Dec 6, 2026
  const day = 24 * 60 * 60 * 1000;
  const entries: FileEntry[] = [
    mk({ name: "Docs", path: "C:\\d\\Docs", isDir: true, extension: "", kind: "folder", modifiedMs: now - 1000 }),
    mk({ name: "01-intro.md", path: "C:\\d\\01-intro.md", extension: "md", size: 0, modifiedMs: now - day }),
    mk({ name: "alpha.txt", path: "C:\\d\\alpha.txt", extension: "txt", size: 4096, modifiedMs: now - 2 * day }),
    mk({ name: "notes.txt", path: "C:\\d\\notes.txt", extension: "txt", size: 500_000, modifiedMs: now - 20 * day }),
    mk({ name: "zebra.png", path: "C:\\d\\zebra.png", extension: "png", kind: "image", size: 5_000_000, modifiedMs: now - 400 * day }),
    mk({ name: "中文.txt", path: "C:\\d\\中文.txt", extension: "txt", size: 200_000_000, modifiedMs: 0 }),
  ];

  expect(groupEntries(entries, "none", undefined, now)).toEqual([]);

  const byName = groupEntries(entries, "name", undefined, now);
  expect(byName.map((g) => g.label)).toEqual(["0–9", "A–H", "I–P", "Q–Z", "Other"]);

  const byKind = groupEntries(entries, "kind", undefined, now);
  expect(byKind[0].label).toBe("Folder");
  expect(byKind.map((g) => g.label)).toEqual(["Folder", "MD File", "PNG File", "TXT File"]);

  const bySize = groupEntries(entries, "size", undefined, now);
  expect(bySize.map((g) => g.label)).toEqual([
    "Unspecified",
    "Empty (0 B)",
    "Tiny (0 – 16 KB)",
    "Small (16 KB – 1 MB)",
    "Medium (1 MB – 128 MB)",
    "Large (128 MB – 1 GB)",
  ]);

  const byMod = groupEntries(entries, "modified", undefined, now);
  expect(byMod.map((g) => g.label)).toEqual([
    "Today",
    "Yesterday",
    "Earlier this week",
    "Last month",
    "A long time ago",
    "Unspecified",
  ]);
});

test("supports CommandBar View menu (icon sizes, compact view, show extensions) and Sort Group by per folder", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "sort-view-menus-e2e-" + stamp);
  try {
    const dirA = FileSystem.createDir(root, "workspace");
    const dirB = FileSystem.createDir(root, "plain");
    FileSystem.createDir(dirA, "SubFolder");
    FileSystem.createFile(dirA, "alpha.txt");
    FileSystem.createFile(dirA, "photo.png");
    FileSystem.createFile(dirB, "readme.txt");

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, dirA);
    await app.waitFor("label:alpha.txt");

    // 1. Toggle Compact view from View menu and verify Details row height shrinks
    const normalRow = app.layout("label:alpha.txt");
    expect(normalRow).not.toBeNull();

    await app.press("id:view-menu-trigger");
    await app.waitFor("label:Compact view");
    await app.press("label:Compact view");

    const compactRow = app.layout("label:alpha.txt");
    expect(compactRow).not.toBeNull();
    expect(compactRow!.height).toBeLessThan(normalRow!.height);

    // Restore normal density
    await app.press("id:view-menu-trigger");
    await app.waitFor("label:Compact view");
    await app.press("label:Compact view");

    // 2. Toggle File name extensions off via View -> Show -> File name extensions
    await app.press("id:view-menu-trigger");
    await app.waitFor("Show");
    await app.press("Show");
    await app.waitFor("label:File name extensions");
    await app.press("label:File name extensions");
    await app.waitFor("text:alpha");
    expect(app.shows("text:alpha.txt")).toBe(false);

    // Turn extensions back on so later tests keep default state
    await app.press("id:view-menu-trigger");
    await app.waitFor("Show");
    await app.press("Show");
    await app.waitFor("label:File name extensions");
    await app.press("label:File name extensions");
    await app.waitFor("text:alpha.txt");

    // 3. Switch Grid icon sizes via View menu (Extra large vs Small) and check card widths
    await app.press("id:view-menu-trigger");
    await app.waitFor("label:Extra large icons");
    await app.press("label:Extra large icons");
    await app.waitFor("id:pane-left-grid");
    const xlCard = app.layout("label:alpha.txt");
    expect(xlCard).not.toBeNull();

    await app.press("id:view-menu-trigger");
    await app.waitFor("label:Small icons");
    await app.press("label:Small icons");
    await app.waitFor("label:alpha.txt");
    const smCard = app.layout("label:alpha.txt");
    expect(smCard).not.toBeNull();
    expect(smCard!.width).toBeLessThan(xlCard!.width);

    // Return to Details view before testing Group by
    await app.press("id:view-menu-trigger");
    await app.waitFor("label:Details");
    await app.press("label:Details");
    await app.waitFor("id:pane-left-list");

    // 4. Enable Sort -> Group by -> Type in dirA and verify group headers render
    await app.press("id:sort-menu-trigger");
    await app.waitFor("Group by");
    await app.press("Group by");
    await app.waitFor("label:Type >> nth=1");
    await app.press("label:Type >> nth=1");
    await app.waitFor("id:group-section-header >> nth=0");
    expect(app.texts()).toContain("Folder");
    expect(app.texts()).toContain("PNG File");
    expect(app.texts()).toContain("TXT File");

    // 5. Group by is remembered per folder: dirB has no group headers, returning to dirA restores them
    await enterFolder(app, dirB);
    await app.waitFor("label:readme.txt");
    expect(app.shows("id:group-section-header")).toBe(false);

    await enterFolder(app, dirA);
    await app.waitFor("id:group-section-header >> nth=0");

    // Clear grouping back to (None)
    await app.press("id:sort-menu-trigger");
    await app.waitFor("Group by");
    await app.press("Group by");
    await app.waitFor("label:(None)");
    await app.press("label:(None)");
    await app.waitFor("id:group-section-header", { state: "gone" });
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("supports independent Dual Pane navigation, inline path editing, per-pane views, sync, and swap", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "dual-pane-ux-e2e-" + stamp);
  try {
    const dirA = FileSystem.createDir(root, "left-side");
    const dirB = FileSystem.createDir(root, "right-side");
    FileSystem.createFile(dirA, "left-only.txt");
    FileSystem.createFile(dirB, "right-only.txt");

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, dirA);
    await app.waitFor("label:left-only.txt");

    // 1. Open Dual Pane -> both independent headers appear
    await app.press("label:Dual pane >> nth=0");
    await app.waitFor("id:pane-left-header");
    await app.waitFor("id:pane-right-header");

    // 2. Edit right pane's inline path directly -> right moves to dirB while left stays at dirA
    await app.press("label:Edit right pane path");
    await app.waitFor("id:pane-right-path-input");
    await app.keyboard.press("backspace");
    await app.type("id:pane-right-path-input", dirB);
    await app.keyboard.press("enter");
    await app.waitFor("label:right-only.txt");
    expect(app.shows("label:left-only.txt")).toBe(true);

    // 3. Toggle left pane to Grid view independently while right pane remains in Details view
    await app.press("label:Toggle left pane view");
    await app.waitFor("id:pane-left-grid");
    await app.waitFor("id:pane-right-list");

    // 4. Swap panes -> dirA (Grid) moves to right, dirB (Details) moves to left
    await app.press("label:Swap panes");
    await app.waitFor("id:pane-right-grid");
    await app.waitFor("id:pane-left-list");

    // 5. Per-pane Up and Back work directly on right pane
    await app.press("label:right pane up");
    await app.waitFor("label:left-side");
    await app.press("label:right pane back");
    await app.waitFor("id:pane-right-grid");

    // 6. Sync left pane (dirB) to right -> right navigates to dirB (Details)
    await app.press("label:Sync left pane to right");
    await app.waitFor("id:pane-right-list");

    // Close Dual Pane cleanly
    await app.press("label:Close second pane");
    await app.waitFor("id:pane-right-header", { state: "gone" });
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("drags a top tab onto another tab or workspace half to split into Dual Pane and detaches back", async () => {
  const curDir = FileSystem.currentDir();
  const stamp = Date.now();
  const root = FileSystem.createDir(curDir + "\\.nsh", "tab-drag-split-e2e-" + stamp);
  try {
    const dirA = FileSystem.createDir(root, "tab-alpha");
    const dirB = FileSystem.createDir(root, "tab-beta");
    FileSystem.createFile(dirA, "alpha-item.txt");
    FileSystem.createFile(dirB, "beta-item.txt");

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");

    // Tab 1 -> tab-alpha
    await enterFolder(app, dirA);
    await app.waitFor("label:alpha-item.txt");

    // Tab 2 -> tab-beta
    await app.press("label:New tab");
    await app.waitFor("Recent locations");
    await enterFolder(app, dirB);
    await app.waitFor("label:beta-item.txt");

    // Switch back to Tab 1 (tab-alpha)
    await app.press("role:tab[tab-alpha]");
    await app.waitFor("label:alpha-item.txt");

    // 1. Drag Tab 2 (tab-beta) directly onto Tab 1 (tab-alpha) -> merges into Dual Pane
    const tabA = app.layout("role:tab[tab-alpha]")!;
    const tabB = app.layout("role:tab[tab-beta]")!;
    expect(tabA).not.toBeNull();
    expect(tabB).not.toBeNull();
    await app.drag("role:tab[tab-beta]", {
      x: tabA.x + tabA.width / 2 - (tabB.x + tabB.width / 2),
      y: tabA.y + tabA.height / 2 - (tabB.y + tabB.height / 2),
    });

    await app.waitFor("id:pane-right-header");
    await app.waitFor("role:tab[tab-alpha | tab-beta]");
    await app.waitFor("label:alpha-item.txt");
    await app.waitFor("label:beta-item.txt");
    expect(app.shows("role:tab[tab-beta]")).toBe(false);

    // 2. Detach right pane back into its own standalone tab
    await app.press("label:Open right pane as new tab");
    await app.waitFor("id:pane-right-header", { state: "gone" });
    await app.waitFor("role:tab[tab-alpha]");
    await app.waitFor("role:tab[tab-beta]");
    await app.waitFor("label:beta-item.txt");

    // 3. Switch to tab-alpha and drag tab-beta down into the LEFT half of the workspace
    await app.press("role:tab[tab-alpha]");
    await app.waitFor("label:alpha-item.txt");
    const tabB2 = app.layout("role:tab[tab-beta]")!;
    const pane = app.layout("id:pane-left")!;
    expect(tabB2).not.toBeNull();
    expect(pane).not.toBeNull();

    await app.drag("role:tab[tab-beta]", {
      x: pane.x + pane.width * 0.25 - (tabB2.x + tabB2.width / 2),
      y: pane.y + pane.height * 0.5 - (tabB2.y + tabB2.height / 2),
    });

    await app.waitFor("id:pane-right-header");
    await app.waitFor("role:tab[tab-beta | tab-alpha]");
    await app.waitFor("label:alpha-item.txt");
    await app.waitFor("label:beta-item.txt");
    await app.waitFor("label:left pane: tab-beta");
    await app.waitFor("label:right pane: tab-alpha");

    // 4. Drag right pane header STRAIGHT UP into empty space of the top tab bar -> detaches tab-alpha
    const rightHeader = app.layout("id:pane-right-header")!;
    expect(rightHeader).not.toBeNull();
    await app.drag("id:pane-right-header", {
      x: 0,
      y: 20 - (rightHeader.y + rightHeader.height / 2),
    });

    await app.waitFor("id:pane-right-header", { state: "gone" });
    await app.waitFor("role:tab[tab-alpha]");
    await app.waitFor("role:tab[tab-beta]");
    await app.waitFor("label:alpha-item.txt");
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("context menu shows quick-action bar, type-specific actions, and More options shell extensions", async () => {
  const root = FileSystem.createDir(
    FileSystem.currentDir() + "\\.nsh",
    "ctx-menu-test-" + Date.now(),
  );
  try {
    const imgPath = FileSystem.createFile(root, "wallpaper.png");
    FileSystem.createFile(root, "script.bat");
    FileSystem.createFile(root, "shortcut.lnk");
    FileSystem.createFile(root, "pack.zip");

    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:wallpaper.png");

    // 1. Image file context menu: top quick-action icon bar + Set as desktop background + More options
    await app.rightClick("label:wallpaper.png");
    await app.waitFor("label:Cut");
    await app.waitFor("label:Copy");
    await app.waitFor("label:Rename");
    await app.waitFor("label:Copy path");
    await app.waitFor("label:Move to Recycle Bin…");
    await app.waitFor("label:Set as desktop background");
    await app.waitFor("label:Properties");
    await app.waitFor("More options");
    expect(app.shows("label:Open in VS Code")).toBe(false);
    expect(app.shows("label:Calculate size")).toBe(false);
    expect(app.shows("label:Open in Terminal")).toBe(false);
    expect(app.shows("label:Reveal in File Explorer")).toBe(false);
    expect(app.shows("label:Delete permanently…")).toBe(false);
    const propsBox = app.layout("label:Properties")!;
    const moreBox = app.layout("More options")!;
    expect(propsBox).not.toBeNull();
    expect(moreBox).not.toBeNull();
    expect(propsBox.y).toBeLessThan(moreBox.y);
    await app.keyboard.press("Escape");
    await app.waitFor("label:Set as desktop background", { state: "gone" });

    // 2. Batch script context menu: Run as administrator
    await app.rightClick("label:script.bat");
    await app.waitFor("label:Run as administrator");
    await app.keyboard.press("Escape");
    await app.waitFor("label:Run as administrator", { state: "gone" });

    // 3. Shortcut file context menu: Open file location
    await app.rightClick("label:shortcut.lnk");
    await app.waitFor("label:Open file location");
    await app.keyboard.press("Escape");
    await app.waitFor("label:Open file location", { state: "gone" });

    // 3b. Archive file context menu: shows Extract actions only (no Compress actions)
    await app.rightClick("label:pack.zip");
    await app.waitFor("label:Extract to folder");
    await app.waitFor("label:Extract here");
    expect(app.shows("label:Compress to ZIP")).toBe(false);
    expect(app.shows("label:Compress as…")).toBe(false);
    await app.keyboard.press("Escape");
    await app.waitFor("label:Extract to folder", { state: "gone" });

    // 4. Compact Details columns leave right-side blank gutter & support drag-resizing columns
    const rowBox = app.layout("label:wallpaper.png")!;
    const gutterBox = app.layout("id:pane-left-row-gutter >> nth=0")!;
    expect(rowBox).not.toBeNull();
    expect(gutterBox).not.toBeNull();
    expect(rowBox.width).toBeLessThanOrEqual(645);
    expect(gutterBox.width).toBeGreaterThanOrEqual(100);

    // Drag Name column resize handle +80px and verify both header & rows grow together
    await app.drag("id:col-resize-name", { x: 80, y: 0 });
    await app.waitUntil(() => (app.layout("label:wallpaper.png")?.width ?? 0) > rowBox.width + 60);
    const resizedRowBox = app.layout("label:wallpaper.png")!;
    expect(resizedRowBox.width).toBeGreaterThanOrEqual(rowBox.width + 70);
    // Drag back -80px so persisted default stays clean
    await app.drag("id:col-resize-name", { x: -80, y: 0 });
    await app.waitUntil(() => (app.layout("label:wallpaper.png")?.width ?? 9999) <= rowBox.width + 10);

    await app.rightClick("id:pane-left-row-gutter >> nth=0");
    await app.waitFor("View");
    await app.waitFor("Sort by");
    await app.waitFor("Group by");
    await app.waitFor("New");
    await app.waitFor("label:Properties");
    await app.waitFor("More options");
    expect(app.shows("label:Open in VS Code")).toBe(false);
    expect(app.shows("label:Calculate all folder sizes")).toBe(false);
    expect(app.shows("label:Open in Terminal")).toBe(false);
    expect(app.shows("label:Reveal in File Explorer")).toBe(false);
    const blankPropsBox = app.layout("label:Properties")!;
    const blankMoreBox = app.layout("More options")!;
    expect(blankPropsBox.y).toBeLessThan(blankMoreBox.y);
    await app.keyboard.press("Escape");

    // 5. Native shell menu query & release round-trip through OsShell STA thread
    const shellMenu = await OsShell.queryShellMenu([imgPath], false, false);
    expect(shellMenu.sessionId).toBeGreaterThan(0);
    const items = JSON.parse(shellMenu.itemsJson) as unknown[];
    expect(Array.isArray(items)).toBe(true);
    OsShell.releaseShellMenu(shellMenu.sessionId);

    // 6. Custom reordering of pinned shell items (store logic + Settings UI card)
    clearPinnedShellVerbs();
    togglePinnedShellVerb("verb:alpha", "Alpha Ext");
    togglePinnedShellVerb("verb:beta", "Beta Ext");
    togglePinnedShellVerb("verb:gamma", "Gamma Ext");
    expect(pinnedShellVerbs().map((v) => v.key)).toEqual([
      "verb:alpha",
      "verb:beta",
      "verb:gamma",
    ]);

    movePinnedShellVerb("verb:gamma", "up");
    expect(pinnedShellVerbs().map((v) => v.key)).toEqual([
      "verb:alpha",
      "verb:gamma",
      "verb:beta",
    ]);

    // Visible-subset reorder (e.g. inside a context menu where gamma is absent)
    movePinnedShellVerb("verb:beta", "up", ["verb:alpha", "verb:beta"]);
    expect(pinnedShellVerbs().map((v) => v.key)).toEqual([
      "verb:beta",
      "verb:alpha",
      "verb:gamma",
    ]);
    // Direct drag-to-index reorder
    reorderPinnedShellVerb("verb:gamma", 0);
    expect(pinnedShellVerbs().map((v) => v.key)).toEqual([
      "verb:gamma",
      "verb:beta",
      "verb:alpha",
    ]);
    clearPinnedShellVerbs();
    expect(pinnedShellVerbs().length).toBe(0);

    // Settings UI card for pinned context menu items is searchable and rendered
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.type("id:settings-search-input", "pinned context");
    await app.waitFor("Pinned context menu items");
  } finally {
    clearPinnedShellVerbs();
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("auto-detects Simplified Chinese system locale (zh-Hans-CN and zh-CN)", async () => {
  const app = await open("./App.tsx", { ...DESKTOP, locale: "zh-Hans-CN" });
  await app.waitFor("App.tsx");
  expect(app.texts()).toContain("主页");
  expect(app.texts()).toContain("此电脑");
  expect(app.texts()).toContain("回收站");
  expect(app.texts()).toContain("设置");
  expect(app.texts()).toContain("修改日期");
  expect(app.texts()).toContain("类型");
  expect(app.texts()).toContain("大小");

  await app.press("nsh.json");
  await app.keyboard.press("alt+Enter");
  await app.waitFor("id:properties-dialog");
  expect(app.texts()).toContain("属性");
  expect(app.texts()).toContain("系统属性");
  expect(app.texts()).toContain("关闭");
  await app.keyboard.press("Escape");
});

test("hot-switches display language live in Settings between English and Simplified Chinese", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  expect(app.texts()).toContain("This PC");
  expect(app.texts()).toContain("Recycle Bin");

  // Open Settings -> Appearance and switch to Simplified Chinese
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:language-selector");
  expect(app.texts()).toContain("Language");

  await app.press("id:lang-option-zh-CN");
  await app.waitFor("此电脑");
  expect(app.texts()).toContain("语言");
  expect(app.texts()).toContain("外观");
  expect(app.texts()).toContain("文件与文件夹");
  expect(app.texts()).toContain("回收站");
  expect(app.texts()).toContain("跟随系统");

  // Switch back to English live
  await app.press("id:lang-option-en");
  await app.waitFor("This PC");
  expect(app.texts()).toContain("Language");
  expect(app.texts()).toContain("Appearance");
  expect(app.texts()).toContain("Recycle Bin");

  // Switch to System (which resolves to en-US in this headless test)
  await app.press("id:lang-option-system");
  await app.waitFor("This PC");
});

test("Sidebar This PC rows fill full row height and never drop rapid back-and-forth edge clicks", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  await app.waitFor("id:sidebar-this-pc");

  const home = FileSystem.homeDir();
  const homeName = home.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "Home";
  const driveList = drives();
  expect(driveList.length).toBeGreaterThan(0);

  const homeSel = `id:sidebar-this-pc >> label:${homeName}`;
  const firstDrive = driveList[0];
  const driveSel = `id:sidebar-this-pc >> label:${firstDrive.label}`;
  const driveTabTitle = firstDrive.path.replace(/[\\/]+$/, "");

  await app.waitFor(homeSel);
  await app.waitFor(driveSel);

  // Full-bleed hitbox check: non-drive row button must cover the full min-h-7 (28px) row height
  const homeLayout = app.layout(homeSel);
  const driveLayout = app.layout(driveSel);
  expect(homeLayout).not.toBeNull();
  expect(driveLayout).not.toBeNull();
  expect(homeLayout!.height).toBeGreaterThanOrEqual(26);
  expect(driveLayout!.height).toBeGreaterThanOrEqual(26);

  // Rapidly click back and forth on top edge, bottom edge, and right edge of the rows
  const homeEdgePoints = [
    { x: 40, y: 2 },
    { x: 40, y: Math.max(2, Math.floor(homeLayout!.height) - 2) },
    { x: Math.max(4, Math.floor(homeLayout!.width) - 2), y: Math.floor(homeLayout!.height / 2) },
  ];
  const driveEdgePoints = [
    { x: 40, y: 2 },
    { x: 40, y: Math.max(2, Math.floor(driveLayout!.height) - 2) },
    { x: Math.max(4, Math.floor(driveLayout!.width) - 2), y: Math.floor(driveLayout!.height / 2) },
  ];

  for (let i = 0; i < homeEdgePoints.length; i++) {
    await app.press(driveSel, { position: driveEdgePoints[i] });
    expect(app.texts()[0]).toBe(driveTabTitle);

    await app.press(homeSel, { position: homeEdgePoints[i] });
    expect(app.texts()[0]).toBe(homeName);
  }

  // Hovering a This PC drive shows free/total capacity tooltip
  if (firstDrive.totalBytes > 0) {
    const expectedCapacity = `${formatBytes(firstDrive.freeBytes)} free of ${formatBytes(firstDrive.totalBytes)}`;
    await app.hover(driveSel);
    await app.wait(700);
    expect(app.texts()).toContain(expectedCapacity);
  }

  // Clicking Recycle Bin after a This PC drive must clear the sidebar-tree keyboard zone focus
  await app.press(driveSel);
  expect(app.texts()[0]).toBe(driveTabTitle);
  await app.press("label:Recycle Bin");
  expect(app.texts()[0]).toBe("Recycle Bin");

  FileSystem.stopAllWatchers();
});

test("TruncatedText only shows hover tooltip when text is actually truncated", async () => {
  const dirName = `trunc-tooltip-${Date.now()}`;
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, dirName);
  const shortName = "short.txt";
  const longName =
    "VeryLongFilenameThatDefinitelyExceedsTheDefaultDetailsNameColumnWidthByALot_HalloweenSkullPotionBottleSpookyWitchDecor.txt";
  FileSystem.writeTextFile(`${root}\\${shortName}`, "a");
  FileSystem.writeTextFile(`${root}\\${longName}`, "b");

  try {
    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");

    await app.keyboard.press("mod+l");
    await app.clear("id:path-input");
    await app.type("id:path-input", root);
    await app.submit("id:path-input");
    await app.waitFor(shortName);
    await app.waitFor(longName);

    // Hovering a short filename that fits completely must NOT spawn a duplicate tooltip
    await app.hover(`text:${shortName}`);
    await app.wait(700);
    expect(app.texts().filter((t) => t === shortName).length).toBe(1);

    // Hovering a long truncated filename MUST show its full name in a hover tooltip
    await app.hover(`text:${longName}`);
    await app.wait(700);
    expect(app.texts().filter((t) => t === longName).length).toBeGreaterThanOrEqual(2);
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("uses bundled Noto Sans SC by default, enumerates system fonts, and scales font size live", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  // Default frame 0 uses bundled Noto Sans SC Variable font and default 14px body size
  const initialStyle = app.spanStyle("text:Home");
  expect(initialStyle.fontFamily ?? "").toContain("Noto Sans SC");
  expect(initialStyle.fontSize).toBe(14);

  // Open Settings -> Appearance -> Font & size card
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:font-family-selector");
  await app.waitFor("id:font-size-selector");

  // Open installed system fonts picker and verify real Windows fonts are enumerated & searchable
  await app.press("id:font-picker-toggle");
  await app.waitFor("id:system-fonts-panel");
  await app.waitFor("id:system-font-search");
  const installed = await OsShell.systemFonts();
  expect(installed.length).toBeGreaterThan(0);
  const pickFont =
    installed.find((f) => f.toLowerCase() === "consolas") ??
    installed.find((f) => f.toLowerCase() === "segoe ui") ??
    installed[0];

  await app.type("id:system-font-search", pickFont);
  await app.waitFor(`label:${pickFont}`);
  await app.press(`label:${pickFont}`);
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain(pickFont);
  // Bundled Noto Sans SC remains as CJK fallback behind the selected system font
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain("Noto Sans SC");

  // Switch font size via preset pill and fine + stepper and verify live global scaling
  await app.press("id:font-size-option-16");
  expect(app.spanStyle("text:Home").fontSize).toBe(16);

  await app.press("id:font-size-inc");
  expect(app.spanStyle("text:Home").fontSize).toBe(17);

  // Reset restores bundled Noto Sans SC + 14px default
  await app.press("id:typography-reset-btn");
  expect(app.spanStyle("text:Home").fontFamily ?? "").toContain("Noto Sans SC");
  expect(app.spanStyle("text:Home").fontSize).toBe(14);
});

test("AddressBar toggles between current folder filter and in-explorer full-disk search", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");

  // AddressBar has no zap Quick Launcher button, and shows the Folder/All-disks toggle
  expect(app.shows("label:Quick Launcher")).toBe(false);
  await app.waitFor("id:search-scope-toggle");
  expect(app.texts()).toContain("Folder");

  // Toggle to All disks via Ctrl+K and search directly in the file list
  await app.keyboard.press("mod+k");
  await app.waitFor("All disks");
  await app.type("id:search-input", "nsh.json");
  await app.waitFor("id:global-search-banner");
  await app.waitFor("Location", { timeout: 15000 });
  await app.waitFor("Actions");
  await app.waitFor("nsh.json");

  // Pressing ArrowDown from the search box moves focus into the result list and selects the first hit
  await app.keyboard.press("down");
  expect(app.texts().some((t) => t.startsWith("1 selected"))).toBe(true);

  // One-click Quick Look button works directly on a search result row
  await app.press("label:Quick Look nsh.json >> nth=0");
  await app.waitFor("id:quick-look-modal");
  await app.keyboard.press("escape");
  await app.waitFor("id:quick-look-modal", { state: "gone" });

  // One-click Open Location button jumps directly to the containing folder and clears search
  await app.press("label:Open location for nsh.json >> nth=0");
  await app.waitFor("id:global-search-banner", { state: "gone" });
  await app.waitFor("nsh.json");
});

test("opens independent Explorer windows with Ctrl+N, closes secondary windows cleanly, and toggles Single Window", async () => {
  const app = await open("./App.tsx", DESKTOP);
  await app.waitFor("App.tsx");
  expect(app.windowIds()).toEqual(["main"]);

  // Open a second independent Explorer window with Ctrl+N
  await app.keyboard.press("mod+n");
  await app.waitFor("id:explorer-window-win-2");
  expect(app.windowIds()).toEqual(["main", "win-2"]);

  // Closing the secondary window leaves main window open and app running
  await app.window("win-2").pressClose();
  await app.waitFor("id:explorer-window-win-2", { state: "gone" });
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.quit()).toBe(false);
  expect(app.texts()).toContain("App.tsx");

  // Single Window mode toggle is available under Settings -> General -> Startup
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");
  await app.waitFor("Single window");
  await app.press("label:Enable single window mode");
  await app.press("label:Enable single window mode");

  // Opening another window via Ctrl+N and closing via pressClose works repeatedly
  await app.press("label:Close Settings tab");
  await app.keyboard.press("mod+n");
  expect(app.windowIds().length).toBe(2);
  const newestId = app.windowIds().find((id) => id !== "main")!;
  await app.window(newestId).pressClose();
  expect(app.windowIds()).toEqual(["main"]);
});

test("long hyphenated and underscored filenames stay bounded and single-line in Details view", async () => {
  const dirName = `details-trunc-${Date.now()}`;
  const root = FileSystem.createDir(`${FileSystem.currentDir()}\\.nsh`, dirName);
  const fLong = "win-x64_250_1203_165b886_20261203071423_portable.zip";
  const fFeat = "win-x64_feat-u1c-entry-conversion_81fd2d9_20261127211559_portable.zip";
  const fUnder = "Snapmaker_Orca_Windows_V2.3.3_portable.zip";
  FileSystem.writeTextFile(`${root}\\${fLong}`, "a");
  FileSystem.writeTextFile(`${root}\\${fFeat}`, "b");
  FileSystem.writeTextFile(`${root}\\${fUnder}`, "c");

  try {
    const app = await open("./App.tsx", DESKTOP);
    await app.waitFor("App.tsx");

    await app.keyboard.press("mod+l");
    await app.clear("id:path-input");
    await app.type("id:path-input", root);
    await app.submit("id:path-input");
    await app.waitFor(`label:${fLong}`);

    // Narrow the Name column and verify filename text stays strictly within column bounds
    await app.drag("id:col-resize-name", { x: -100, y: 0 });
    const nameHeader = app.layout("label:Sort by Name");
    const modHeader = app.layout("label:Sort by Date modified");
    const longTextBox = app.layout(`text:${toSingleLineNoBreak(fLong)}`);
    const featTextBox = app.layout(`text:${toSingleLineNoBreak(fFeat)}`);
    const underBox = app.layout(`text:${fUnder}`);

    expect(nameHeader).not.toBeNull();
    expect(modHeader).not.toBeNull();
    expect(longTextBox).not.toBeNull();
    expect(featTextBox).not.toBeNull();
    expect(underBox).not.toBeNull();
    expect(longTextBox!.x + longTextBox!.width).toBeLessThanOrEqual(modHeader!.x + 0.5);
    expect(featTextBox!.x + featTextBox!.width).toBeLessThanOrEqual(modHeader!.x + 0.5);
    expect(underBox!.x + underBox!.width).toBeLessThanOrEqual(modHeader!.x + 0.5);
    expect(longTextBox!.height).toBeLessThanOrEqual(24);
    expect(featTextBox!.height).toBeLessThanOrEqual(24);

    // Hovering a long hyphenated filename shows the clean unmodified name in tooltip
    await app.hover(`text:${toSingleLineNoBreak(fLong)}`);
    await app.wait(700);
    expect(app.texts()).toContain(fLong);
  } finally {
    FileSystem.stopAllWatchers();
    FileSystem.deleteEntries([root]);
  }
});

test("re-launching while hidden in system tray restores one window instead of opening two", async () => {
  // 1. Unit coverage of paired `reopen` + `secondInstance` launch coordination
  let visible = false;
  let singleWin = false;
  let clockMs = 1000;
  const events: string[] = [];
  const coord = createRelaunchCoordinator({
    hasVisibleWindow: () => visible,
    isSingleWindowMode: () => singleWin,
    showActiveWindow: () => {
      visible = true;
      events.push("show");
    },
    openNewTab: (p) => events.push(p ? `tab:${p}` : "tab"),
    openNewWindow: () => events.push("newWindow"),
    openTargetInActiveWindow: (p) => {
      visible = true;
      events.push(`activeTarget:${p}`);
    },
    openTargetInNewWindow: (p) => events.push(`newWinTarget:${p}`),
    deferReopenMs: 25,
    now: () => clockMs,
  });

  // Hidden in tray + multi-window mode + bare relaunch -> restores ONLY the hidden window (no 2nd window)
  coord.handleReopen();
  clockMs += 5;
  coord.handleSecondInstance("");
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["show"]);
  expect(visible).toBe(true);

  // Already visible + multi-window mode + bare relaunch -> opens a 2nd window
  events.length = 0;
  clockMs += 500;
  coord.handleReopen();
  clockMs += 5;
  coord.handleSecondInstance("");
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["newWindow"]);

  // Hidden in tray + multi-window mode + folder path -> opens in restored window (not 2 windows)
  events.length = 0;
  visible = false;
  clockMs += 500;
  coord.handleReopen();
  clockMs += 5;
  coord.handleSecondInstance("D:\\Downloads");
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["activeTarget:D:\\Downloads"]);

  // Hidden in tray + single-window mode + bare relaunch -> restores without adding an extra tab
  events.length = 0;
  visible = false;
  singleWin = true;
  clockMs += 500;
  coord.handleReopen();
  clockMs += 5;
  coord.handleSecondInstance("");
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["show"]);

  // Already visible + single-window mode + bare relaunch -> focuses + opens a new tab
  events.length = 0;
  visible = true;
  clockMs += 500;
  coord.handleReopen();
  clockMs += 5;
  coord.handleSecondInstance("");
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["show", "tab"]);

  // Extreme lag: `secondInstance` arrives AFTER defer timer already fired -> still restores only 1 window
  events.length = 0;
  visible = false;
  singleWin = false;
  clockMs += 500;
  coord.handleReopen();
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["show"]);
  clockMs += 40;
  coord.handleSecondInstance("");
  expect(events).toEqual(["show", "show"]); // still no `newWindow`!

  // Standalone `reopen` (e.g. macOS Dock click, no secondInstance) restores hidden window
  events.length = 0;
  visible = false;
  clockMs += 500;
  coord.handleReopen();
  await new Promise((r) => setTimeout(r, 40));
  expect(events).toEqual(["show"]);
  coord.dispose();

  // 2. End-to-end headless check: minimize to tray + reopen keeps exactly 1 Explorer window
  const app = await open("./App.tsx", {
    ...DESKTOP,
    storage: { "explorer.prefs.v1": JSON.stringify({ minimizeToTray: true, showTrayIcon: true }) },
  });
  await app.waitFor("App.tsx");
  await app.window("main").pressClose();
  await app.waitUntil(() => app.window("main").state()?.visible === false);
  expect(app.quit()).toBe(false);
  expect(app.windowIds()).toEqual(["main"]);

  await app.reopen();
  await app.wait(100);
  await app.waitUntil(() => app.window("main").state()?.visible === true);
  expect(app.windowIds()).toEqual(["main"]);
});
