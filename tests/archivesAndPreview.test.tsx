// E2E tests for Quick Look previews, DiskTree storage analyzer, and multi-format archive operations.
import type { MediaSessionAction, MediaSessionModule } from "nsh";
import { expect, open, test } from "nsh/test";
import { DiskTree } from "disk-tree";
import { FileSystem } from "explorer-fs";
import { FilePreview } from "file-preview";
import { attachMediaSession } from "../src/components/preview/mediaSession";
import { previewPosition, rememberScroll } from "../src/components/preview/previewPosition";
import { formatBytes } from "../src/format";
import { APP_ENTRY, DESKTOP, enterFolder } from "./testHelpers";

test("preview transport handles duplicate commands, replacement and disposal", () => {
  const actions: Partial<Record<MediaSessionAction, (() => void) | null>> = {};
  const session: MediaSessionModule = {
    metadata: null,
    playbackState: "none",
    setActionHandler(action, handler) { actions[action] = handler; },
  };
  let playing = false;
  let rewinds = 0;
  const controls = {
    playing: () => playing,
    toggle: () => { playing = !playing; },
    rewind: () => { rewinds++; },
  };
  const audio = attachMediaSession("song.mp3", controls, session);
  actions.play!();
  actions.play!();
  expect(playing).toBe(true);
  audio.update(playing);
  expect(session.playbackState).toBe("playing");
  const staleStop = actions.stop!;
  const video = attachMediaSession("film.mp4", controls, session);
  audio.release();
  staleStop();
  expect(playing).toBe(true);
  expect(session.metadata).toEqual({ title: "film.mp4" });
  actions.pause!();
  actions.pause!();
  expect(playing).toBe(false);
  video.update(playing);
  expect(session.playbackState).toBe("paused");
  actions.play!();
  actions.stop!();
  expect(playing).toBe(false);
  expect(rewinds).toBe(1);
  video.release();
  expect(session.metadata).toBe(null);
  expect(session.playbackState).toBe("none");
  expect(actions).toEqual({ play: null, pause: null, stop: null });
});

test("preview position restores both axes once, clamps to the viewport and ignores older revisions", () => {
  const position = previewPosition("1:64:demo.ts");
  position.offset = { x: 30, y: 2100 };
  const restored: { x: number; y: number }[] = [];
  const onScroll = rememberScroll(position, (point) => restored.push(point));
  const event = {
    size: { width: 900, height: 500 },
    contentSize: { width: 1200, height: 2000 },
    offset: { x: 0, y: 0 },
  };
  onScroll({ ...event, size: { width: 0, height: 0 } });
  onScroll(event);
  onScroll({ ...event, offset: { x: 25, y: 95 } });
  expect(restored).toEqual([{ x: 30, y: 1500 }]);
  expect(previewPosition("1:64:demo.ts").offset).toEqual({ x: 25, y: 95 });
  expect(previewPosition("2:64:demo.ts").offset).toEqual({ x: 0, y: 0 });
});

test("opens Quick Look preview via Spacebar on Markdown and Code files with Wrap toggle", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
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

const builtinPreviewDesktop = {
  ...DESKTOP,
  modules: { "plugin-host": { "PluginHost.scanPluginInventory": { installed: [], legacyOfficialIds: [] } } },
};

test("Quick Look owns CSV and TSV even with a legacy plugin and retries other plugin errors", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "preview-retry-" + Date.now());
  try {
    const csv = FileSystem.createFile(root, "sample.csv");
    FileSystem.writeTextFile(csv, "Name,Score\nAlice,42\n");
    FileSystem.writeTextFile(FileSystem.createFile(root, "sample.tsv"), "Name\tScore\nBob\t53\n");
    FileSystem.createFile(root, "other.demo");
    const data = await FilePreview.inspect(csv, 4096);
    const id = "official.test-preview";
    const plugin = {
      id, verifiedOfficial: true, publisher: "Test", installDir: root, approval: "test",
      manifestJson: JSON.stringify({
        id, name: "Test preview", version: "1.0.0", runtime: "sidecar", entry: "preview.exe",
        contributes: { previewers: [{ id: "test", extensions: ["csv", "tsv", "demo"] }] },
      }),
    };
    let attempts = 0;
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "plugin-host": {
          "PluginHost.scanPluginInventory": { installed: [plugin], legacyOfficialIds: [] },
          "PluginHost.setPluginDisabled": () => {},
        },
        "file-preview": {
          "FilePreview.runPreviewSidecar": () => {
            if (++attempts === 1) throw new Error("Test preview unavailable");
            return data;
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sample.csv");
    await app.press("label:sample.csv");
    await app.keyboard.press("space");
    await app.waitFor("Alice");
    expect(attempts).toBe(0);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.press("label:sample.tsv");
    await app.keyboard.press("space");
    await app.waitFor("Bob");
    expect(attempts).toBe(0);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.press("label:other.demo");
    await app.keyboard.press("space");
    await app.waitFor("Test preview unavailable");
    expect(app.shows("Alice")).toBe(false);
    await app.press("id:quick-look-retry");
    await app.waitFor("Alice");
    expect(app.shows("id:quick-look-retry")).toBe(false);
    expect(attempts).toBe(2);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("Quick Look reuses prefetched plugin images and skips unrelated previewers", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "preview-cache-" + Date.now());
  try {
    for (const name of ["a.photo", "b.photo", "c.docdemo"]) FileSystem.createFile(root, name);
    const data = await FilePreview.inspect(FileSystem.currentDir() + "\\assets\\icon.png", 4096);
    const id = "official.test-image-preview";
    const plugin = {
      id, verifiedOfficial: true, publisher: "Test", installDir: root, approval: "test",
      manifestJson: JSON.stringify({
        id, name: "Image preview", version: "1.0.0", runtime: "sidecar", entry: "preview.exe",
        contributes: { previewers: [
          { id: "photo", extensions: ["photo"] },
          { id: "document", extensions: ["docdemo"] },
        ] },
      }),
    };
    const requests: string[] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "plugin-host": {
          "PluginHost.scanPluginInventory": { installed: [plugin], legacyOfficialIds: [] },
          "PluginHost.setPluginDisabled": () => {},
        },
        "file-preview": {
          "FilePreview.runPreviewSidecar": (_id: string, _exe: string, _path: string, request: string) => {
            requests.push(JSON.parse(request).name);
            return data;
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:a.photo");
    await app.press("label:a.photo");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-image-preview");
    await app.waitUntil(() => requests.length >= 2);
    expect(requests).toEqual(["a.photo", "b.photo"]);
    await app.keyboard.press("right");
    await app.wait(150);
    await app.keyboard.press("left");
    await app.wait(150);
    expect(requests).toEqual(["a.photo", "b.photo"]);
    await app.keyboard.press("escape");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("plugin images opt in per previewer, isolate Grid, Details and Quick Look, and fall back to Shell", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "plugin-posters-" + Date.now());
  try {
    for (const name of ["one.photo", "two.legacy", "three.broken"]) FileSystem.createFile(root, name);
    const data = await FilePreview.inspect(FileSystem.currentDir() + "\\assets\\icon.png", 4096);
    const uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const id = "official.test-posters";
    const plugin = {
      id, verifiedOfficial: true, publisher: "Test", installDir: root, approval: "test",
      manifestJson: JSON.stringify({
        id, name: "Posters", version: "1.0.0", runtime: "sidecar", entry: "preview.exe",
        sandbox: "capabilities-v1", capabilities: ["preview-v1"], permissions: ["fs:read"], workerProtocol: "framed-v1",
        contributes: { previewers: [
          { id: "photo", extensions: ["photo", "broken"], thumbnail: true, detailsImage: true },
          { id: "legacy", extensions: ["legacy"] },
        ] },
      }),
    };
    const requests: string[] = [];
    const shell: string[] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "plugin-host": {
          "PluginHost.scanPluginInventory": { installed: [plugin], legacyOfficialIds: [] },
          "PluginHost.setPluginDisabled": () => {},
        },
        "file-preview": {
          "FilePreview.runPreviewSidecar": (_id: string, _exe: string, _path: string, json: string) => {
            const req = JSON.parse(json);
            requests.push([req.name, req.previewerId, req.op, req.maxEdge ?? "full"].join("/"));
            if (req.extension === "broken") {
              if (req.op === "thumbnail") throw new Error("No thumbnail");
              return data; // A file URL is not safe for automatic preview.
            }
            return { ...data, fileUrl: uri };
          },
        },
        "os-shell": {
          "OsShell.fileThumbnailInfo": (path: string) => {
            shell.push("grid/" + path.split("\\").pop());
            return { uri, durationSecs: null };
          },
          "OsShell.fileThumbnail": (path: string) => {
            shell.push("details/" + path.split("\\").pop());
            return uri;
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:one.photo");
    await app.press("label:Show details pane");
    await app.press("label:one.photo");
    await app.waitFor("id:details-image-preview");
    expect(requests).toEqual(["one.photo/photo/preview/512"]);
    await app.press("id:view-menu-trigger");
    await app.press("label:Large icons");
    await app.waitFor("id:grid-plugin-thumbnail");
    await app.waitUntil(() => shell.includes("grid/three.broken") && shell.includes("grid/two.legacy"));
    expect(requests.filter((s) => s === "one.photo/photo/thumbnail/256").length).toBe(1);
    expect(requests.includes("three.broken/photo/thumbnail/256")).toBe(true);
    await app.press("label:three.broken");
    await app.waitUntil(() => shell.includes("details/three.broken"));
    expect(requests.includes("three.broken/photo/preview/512")).toBe(true);
    await app.press("label:two.legacy");
    await app.waitUntil(() => shell.includes("details/two.legacy"));
    expect(requests.some((s) => s.includes("legacy"))).toBe(false);
    await app.press("label:one.photo");
    await app.waitFor("id:details-image-preview");
    expect(requests.filter((s) => s === "one.photo/photo/preview/512").length).toBe(1);
    expect(shell.some((s) => s.endsWith("one.photo"))).toBe(false);
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-image-preview");
    expect(requests.includes("one.photo/photo/preview/full")).toBe(true);
    // Headless Image does not emit onLoad. An unready tile must not block the preview.
    await app.waitFor("id:quick-look-static");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("a loaded plugin tile shares its bounds with Quick Look until the cell is recycled", async () => {
  const id = "official.test-transition";
  const data = await FilePreview.inspect(FileSystem.currentDir() + "\\assets\\icon.png", 4096);
  const app = await open("./fixtures/pluginImage.tsx", {
    ...DESKTOP,
    modules: {
      "plugin-host": {
        "PluginHost.scanPluginInventory": { installed: [{
          id, verifiedOfficial: true, publisher: "Test", installDir: "C:\\plugins", approval: "test",
          manifestJson: JSON.stringify({
            id, name: "Photo", version: "1.0.0", runtime: "sidecar", entry: "preview.exe",
            contributes: { previewers: [{ id: "photo", extensions: ["photo"], thumbnail: true }] },
          }),
        }], legacyOfficialIds: [] },
        "PluginHost.setPluginDisabled": () => {},
      },
      "file-preview": { "FilePreview.runPreviewSidecar": () => data },
    },
  });
  await app.press("id:tile-loaded");
  await app.press("id:open-image");
  await app.waitFor("id:quick-look-shared");
  await app.press("label:Close Quick Look");
  await app.waitFor("id:quick-look-modal", { state: "gone" });
  await app.wait(300);
  await app.press("id:recycle");
  await app.press("id:open-image");
  await app.waitFor("id:quick-look-static");
});

test("archive previews route only selected members to plugins and keep CSV built in", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "member-plugin-" + Date.now());
  try {
    const folder = FileSystem.createDir(root, "photos");
    for (const file of ["first.photo", "second.photo", "locked.photo", "scores.csv"]) {
      FileSystem.writeTextFile(FileSystem.createFile(folder, file), "Name,Score\nAlice,42\n");
    }
    const zip = await FileSystem.compressEntries([folder], root, "zip", "album");
    const id = "official.test-archive";
    const plugin = {
      id, verifiedOfficial: true, publisher: "Test", installDir: root, approval: "test",
      manifestJson: JSON.stringify({
        id, name: "Album", version: "1.0.0", runtime: "sidecar", entry: "preview.exe",
        sandbox: "preview-v1", permissions: ["fs:read"], workerProtocol: "framed-v1",
        contributes: { previewers: [
          { id: "photo", extensions: ["photo"], thumbnail: true, detailsImage: true },
          { id: "table", extensions: ["csv"] },
        ] },
      }),
    };
    const image = await FilePreview.inspect(FileSystem.currentDir() + "\\assets\\icon.png", 4096);
    const requests: string[] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "plugin-host": {
          "PluginHost.scanPluginInventory": { installed: [plugin], legacyOfficialIds: [] },
          "PluginHost.setPluginDisabled": () => {},
        },
        "file-preview": {
          "FilePreview.runPreviewSidecar": () => { requests.push("local"); throw new Error("Unexpected local file"); },
          "FilePreview.runArchivePreviewSidecar": (
            pluginId: string, _exe: string, archive: string, member: string, json: string,
          ) => {
            const req = JSON.parse(json);
            if (pluginId !== id || archive !== zip || req.path !== req.name || req.op !== "preview") {
              throw new Error("Incorrect archive request");
            }
            requests.push([req.previewerId, member, req.maxEdge ?? "full"].join("/"));
            if (member.endsWith("locked.photo")) throw new Error("ARCHIVE_PASSWORD_REQUIRED: locked");
            return { ...image, fileUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
          },
        },
      },
    });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:album.zip");
    await app.rightClick("label:album.zip");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.press("label:photos");
    await app.keyboard.press("enter");
    await app.waitFor("label:first.photo");
    await app.press("id:view-menu-trigger");
    await app.press("label:Large icons");
    await app.press("label:first.photo");
    expect(requests).toEqual([]);
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-image-preview");
    await app.waitFor("id:quick-look-static");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.press("label:Show details pane");
    await app.waitFor("id:details-image-preview");
    expect(requests).toEqual(["photo/photos/first.photo/full", "photo/photos/first.photo/512"]);
    await app.press("label:Hide details pane");
    await app.press("label:scores.csv");
    await app.keyboard.press("space");
    await app.waitFor("Alice");
    expect(requests.some((req) => req.includes("scores.csv"))).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.press("label:locked.photo");
    await app.keyboard.press("space");
    await app.waitFor("label:Enter password");
    expect(requests.includes("photo/photos/locked.photo/full")).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("CSV and archived TSV use the same saved Quick Look row limit without plugins", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "table-prefs-" + Date.now());
  try {
    const rows = Array.from({ length: 300 }, (_, i) => "item-" + i + "," + i);
    const text = ["Name,Score", ...rows].join("\n");
    FileSystem.writeTextFile(FileSystem.createFile(root, "items.csv"), text);
    const tsv = FileSystem.createFile(root, "items.tsv");
    FileSystem.writeTextFile(tsv, text.replace(/,/g, "\t"));
    await FileSystem.compressEntries([tsv], root, "zip", "tables");
    const app = await open(APP_ENTRY, { ...builtinPreviewDesktop, height: 1050 });
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:items.csv");
    await app.press("label:items.csv");
    await app.keyboard.press("space");
    await app.waitFor("Showing first 250 rows");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-view");
    await app.press("id:settings-nav-preview");
    await app.waitFor("CSV / TSV preview rows");
    await app.press("label:100 rows");
    await app.waitUntil(() => JSON.parse(app.storage()["explorer.prefs.v1"] ?? "{}").previewTableRows === 100);
    await app.press("label:Close Settings tab");
    await app.waitFor("id:settings-view", { state: "gone" });
    await app.press("label:items.csv");
    await app.keyboard.press("space");
    await app.waitFor("Showing first 100 rows");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.rightClick("label:tables.zip");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-view-banner");
    await app.waitFor("label:items.tsv");
    await app.press("label:items.tsv");
    await app.keyboard.press("space");
    await app.waitFor("Showing first 100 rows");
    await app.waitFor("2 columns • 300 rows");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("opens CSV previews with auto-fit columns and row headers", async () => {
  const app = await open(APP_ENTRY, builtinPreviewDesktop);
  await app.waitFor("App.tsx");
  const dir = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "csv-preview-" + Date.now());
  try {
    const csv = FileSystem.createFile(dir, "scores.csv");
    FileSystem.writeTextFile(csv, 'Name,Role,Score\nAlice,"Lead, Engineering and Design",98\nBob,Designer,95\n');
    await enterFolder(app, dir);
    await app.waitFor("label:scores.csv");
    await app.press("label:scores.csv");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("Lead, Engineering and Design");
    await app.waitFor("95");
    // The long role should expand beyond the initial 140-point column width.
    const role = app.layout("text:Designer")!;
    const score = app.layout("text:95")!;
    expect(score.x - role.x).toBeGreaterThan(140);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    FileSystem.deleteEntries([dir]);
  }
});

test("Quick Look restores table scroll after reopening a file", async () => {
  const app = await open(APP_ENTRY, builtinPreviewDesktop);
  await app.waitFor("App.tsx");
  const dir = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "table-scroll-" + Date.now());
  try {
    const csv = FileSystem.createFile(dir, "rows.csv");
    const rows = Array.from({ length: 200 }, (_, i) => "item-" + i + "," + i);
    FileSystem.writeTextFile(csv, ["Name,Index", ...rows].join("\n"));
    await enterFolder(app, dir);
    await app.waitFor("label:rows.csv");
    await app.press("label:rows.csv");
    await app.keyboard.press("space");
    await app.waitFor("item-0");
    await app.wheel("id:quick-look-table", { y: 960 });
    await app.wait(400);
    const visible = app.texts().filter((s) => /^item-/.test(s));
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.includes("item-0")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.keyboard.press("space");
    await app.waitFor(visible[Math.floor(visible.length / 2)]);
    expect(app.shows("item-0")).toBe(false);
  } finally {
    FileSystem.deleteEntries([dir]);
  }
});

test("previews audio and video files in Quick Look with native players", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, clock: {} });
  const clock = app.clock!;
  await app.waitFor("App.tsx");

  const tempBase = `${FileSystem.currentDir()}\\.nsh`;
  const mediaDir = FileSystem.createDir(tempBase, `media-ql-${Date.now()}`);
  FileSystem.createFile(mediaDir, "demo.mp3");
  FileSystem.createFile(mediaDir, "demo.mp4");

  try {
    await enterFolder(app, mediaDir);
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

    // Windows needs a source-free frame before the native player is removed.
    await app.waitFor("id:video-player");
    clock.pause();
    await app.keyboard.press("escape");
    expect(app.shows("id:video-player-empty")).toBe(true);
    clock.resume();
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    await app.keyboard.press("space");
    await app.waitFor("id:video-player");
    await app.keyboard.press("left");
    await app.waitFor("id:audio-preview");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
  } finally {
    try {
      FileSystem.deleteEntries([mediaDir]);
    } catch {
      // Ignore cleanup errors
    }
  }
});

test("analyzes folder disk space in a DiskTree tab, drills into subfolders, and lists largest files", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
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
    FileSystem.deleteEntries([root]);
  }
});

test("Extract All browses folders inside VeloFiles and preserves the draft until confirmed", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "picker-" + Date.now());
  try {
    const target = FileSystem.createDir(root, "destination");
    const nested = FileSystem.createDir(target, "nested");
    const source = FileSystem.createFile(root, "source.txt");
    FileSystem.writeTextFile(source, "picked");
    await FileSystem.compressEntries([source], root, "zip", "sample");

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sample.zip");
    await app.press("label:sample.zip");
    await app.press("id:commandbar-extract-all-btn");
    const dest = "id:dialog-extract-dest-input";
    const browse = "id:dialog-extract-browse-btn";
    const path = "id:folder-picker-path";
    await app.waitFor(dest);
    await app.press("id:dialog-extract-show-switch");
    await app.press(browse);
    await app.waitFor("id:folder-picker-entry-destination");
    expect(app.value(path)).toBe(root);
    expect(app.shows("id:folder-picker-entry-source.txt")).toBe(false);
    await app.press("id:folder-picker-entry-destination");
    await app.waitFor("id:folder-picker-entry-nested");
    await app.keyboard.press("alt+up");
    await app.waitFor("id:folder-picker-entry-destination");
    await app.press("id:folder-picker-entry-destination");
    await app.waitFor("id:folder-picker-entry-nested");
    await app.keyboard.press("escape");
    await app.waitFor(dest);
    expect(app.shows("label:sample.zip")).toBe(true);
    expect(app.value(dest)).toBe(root + "\\sample");
    expect(app.accessibility("id:dialog-extract-show-switch")?.checked).toBe("false");

    await app.press(browse);
    await app.waitFor("id:folder-picker-entry-destination");
    await app.press("id:folder-picker-entry-destination");
    await app.waitFor("id:folder-picker-entry-nested");
    await app.press("id:folder-picker-up");
    await app.waitFor("id:folder-picker-entry-destination");
    await app.keyboard.press("mod+l");
    await app.type(path, source);
    expect(app.value(path)).toBe(source);
    await app.keyboard.press("enter");
    await app.waitFor("Could not open folder");
    await app.keyboard.press("mod+a");
    await app.type(path, nested);
    await app.keyboard.press("enter");
    await app.waitFor("No folders in this view");
    await app.press("id:folder-picker-confirm");
    await app.waitFor(dest);
    expect(app.value(dest)).toBe(nested);
    await app.press(browse);
    await app.waitFor("No folders in this view");
    expect(app.value(path)).toBe(nested);
    await app.press("id:folder-picker-cancel");
    await app.waitFor(dest);
    expect(app.value(dest)).toBe(nested);
    await app.press("id:dialog-submit");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Extracted to “nested”")));
    expect((await FileSystem.listDir(nested, true)).entries.map((e) => e.name)).toEqual(["source.txt"]);
    expect(await FileSystem.statEntries([root + "\\sample"])).toEqual([]);
  } finally {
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
          curDir + "\\App.tsx",
          curDir + "\\ext\\explorer-fs\\src",
          curDir + "\\ext\\file-preview\\src",
          curDir + "\\ext\\quick-search\\src",
        ],
        part,
      );
    }

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:bundle");
    await app.waitFor("label:corpus");

    // 1. Async compress to ZIP via context menu -> auto-selects bundle.zip and shows CommandBar Extract all
    expect(app.shows("id:commandbar-extract-all-btn")).toBe(false);
    await app.rightClick("label:bundle");
    await app.press("label:Compress to ZIP");
    await app.waitFor("label:bundle.zip");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Created “bundle.zip”")));

    FileSystem.deleteEntries([bundle]);
    await app.waitFor("id:commandbar-extract-all-btn");
    await app.press("id:commandbar-extract-all-btn");
    await app.waitFor("Extract Compressed Folder");
    await app.waitFor("id:dialog-extract-dest-input");
    await app.waitFor("id:dialog-extract-browse-btn");
    await app.waitFor("id:dialog-extract-show-switch");
    // Uncheck "Show extracted files when complete" to stay in root and verify custom path extraction
    await app.press("id:dialog-extract-show-switch");
    await app.press("id:dialog-submit");
    await app.waitUntil(() => app.texts().some((t) => t.includes("Extracted to “bundle”")));
    expect((await FileSystem.listDir(bundle + "\\bundle", true)).entries.map((e) => e.name)).toContain(
      "App.tsx",
    );
    await app.waitFor("id:dialog-submit", { state: "gone" });
    await app.press("label:corpus");
    await app.waitFor("id:commandbar-extract-all-btn", { state: "gone" });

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
    FileSystem.deleteEntries([root]);
  }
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

    const openedExternal: string[] = [];
    const app = await open(APP_ENTRY, {
      ...DESKTOP,
      modules: {
        "os-shell": {
          "OsShell.openExternal": (p: string) => {
            openedExternal.push(p);
          },
        },
      },
    });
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

    // 3. .3mf opens with system default app on Enter/double-click, supports Space Quick Look,
    //    and can still be opened as a virtual archive folder via Quick Look / context menu.
    await app.press("label:calibration.3mf");
    await app.keyboard.press("enter");
    await app.waitUntil(() => openedExternal.length === 1);
    expect(openedExternal[0].toLowerCase()).toBe(threeMfOut.toLowerCase());
    expect(app.accessibility("id:threemf-archive-banner")).toBeNull();

    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-browse-3mf-btn");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // Browse .3mf archive via context menu and verify dedicated metadata banner + Metadata/ quick jump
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

    const app = await open(APP_ENTRY, DESKTOP);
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
    FileSystem.deleteEntries([root]);
  }
});

test("extracting here prompts on destination conflicts with Cancel, Skip, Keep both, and Overwrite", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `extract-conflict-e2e-${Date.now()}`);
  const stage = FileSystem.createDir(root, "_stage");
  try {
    const aSrc = FileSystem.createFile(stage, "alpha.txt");
    const bSrc = FileSystem.createFile(stage, "beta.txt");
    const cSrc = FileSystem.createFile(stage, "fresh.txt");
    FileSystem.writeTextFile(aSrc, "FROM-ARCHIVE-ALPHA");
    FileSystem.writeTextFile(bSrc, "FROM-ARCHIVE-BETA");
    FileSystem.writeTextFile(cSrc, "FROM-ARCHIVE-FRESH");

    const zipOut = await FileSystem.compressEntries([aSrc, bSrc, cSrc], root, "zip", "bundle");
    expect(zipOut.endsWith("bundle.zip")).toBe(true);
    FileSystem.deleteEntries([stage]);

    // Pre-create colliding files in the extraction directory
    const aDst = FileSystem.createFile(root, "alpha.txt");
    const bDst = FileSystem.createFile(root, "beta.txt");
    FileSystem.writeTextFile(aDst, "ORIGINAL-ALPHA");
    FileSystem.writeTextFile(bDst, "ORIGINAL-BETA");

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:bundle.zip");

    // 1. Extract here -> Conflict dialog appears -> Cancel leaves originals untouched and does not extract fresh.txt
    await app.rightClick("label:bundle.zip");
    await app.press("label:Extract here");
    await app.waitFor("id:transfer-conflict-dialog");
    expect(app.texts()).toContain("Extract");
    expect(app.texts()).toContain("Conflict 1 of 2");
    await app.press("id:conflict-cancel");
    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });
    await app.waitUntil(() => app.texts().some((t) => t.includes("Extraction cancelled")));
    expect((await FileSystem.listDir(root, true)).entries.map((e) => e.name)).not.toContain(
      "fresh.txt",
    );

    // 2. Extract here -> Skip alpha.txt, Keep both beta.txt -> originals preserved, copy created, fresh.txt extracted
    await app.rightClick("label:bundle.zip");
    await app.press("label:Extract here");
    await app.waitFor("id:transfer-conflict-dialog");
    await app.press("id:conflict-skip");
    await app.waitFor("Conflict 2 of 2");
    await app.press("id:conflict-keep-both");
    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });
    await app.waitFor("label:fresh.txt");
    await app.waitFor("label:beta - Copy.txt");
    expect((await FilePreview.readText(aDst, 1024)).content).toBe("ORIGINAL-ALPHA");
    expect((await FilePreview.readText(bDst, 1024)).content).toBe("ORIGINAL-BETA");
    expect((await FilePreview.readText(`${root}\\beta - Copy.txt`, 1024)).content).toBe(
      "FROM-ARCHIVE-BETA",
    );

    // 3. Extract here again -> Apply to all + Overwrite -> replaces alpha.txt and beta.txt
    await app.rightClick("label:bundle.zip");
    await app.press("label:Extract here");
    await app.waitFor("id:transfer-conflict-dialog");
    await app.press("label:Apply to all remaining conflicts");
    await app.press("id:conflict-overwrite");
    await app.waitFor("id:transfer-conflict-dialog", { state: "gone" });
    await app.waitUntil(
      () => app.texts().filter((txt) => txt === "18 B").length >= 2,
    );
    expect((await FilePreview.readText(aDst, 1024)).content).toBe("FROM-ARCHIVE-ALPHA");
    expect((await FilePreview.readText(bDst, 1024)).content).toBe("FROM-ARCHIVE-BETA");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("supports password-protected ZIP and 7z archives for compression, browsing, and extraction", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `archive-password-e2e-${Date.now()}`);
  const stage = FileSystem.createDir(root, "vault");
  try {
    const secretFile = FileSystem.createFile(stage, "secret.txt");
    FileSystem.writeTextFile(secretFile, "TOP-SECRET-CONTENT");

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:vault");

    // 1. Compress folder into a password-protected 7z archive via the Compress dialog
    await app.rightClick("label:vault");
    await app.press("label:Compress as…");
    await app.waitFor("id:dialog-name-input");
    await app.press("label:7z format");
    await app.type("id:dialog-compress-password-input", "pass7z");
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-name-input", { state: "gone" });
    await app.waitFor("label:vault.7z");

    // 2. Also create a password-protected ZIP via FileSystem API
    const encZip = await FileSystem.compressEntries([stage], root, "zip", "locked", "passzip");
    expect(encZip.endsWith("locked.zip")).toBe(true);
    FileSystem.deleteEntries([stage]);
    await app.keyboard.press("f5");
    await app.waitFor("label:locked.zip");

    // 3. Extract password-protected ZIP -> wrong password retries -> right password succeeds
    await app.rightClick("label:locked.zip");
    await app.press("label:Extract to “locked\\”");
    await app.waitFor("id:dialog-password-input");
    await app.type("id:dialog-password-input", "wrong");
    await app.press("id:dialog-submit");
    await app.waitFor("Incorrect password. Try again.");
    await app.type("id:dialog-password-input", "passzip");
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-password-input", { state: "gone" });
    await app.waitUntil(() => app.texts().some((txt) => txt.includes("Extracted to “locked”")));
    expect(
      (await FilePreview.readText(`${root}\\locked\\vault\\secret.txt`, 1024)).content,
    ).toBe("TOP-SECRET-CONTENT");

    // 4. Browse header-encrypted 7z archive -> unlock button -> enter password -> lists inner file
    await app.rightClick("label:vault.7z");
    await app.press("label:Browse archive");
    await app.waitFor("id:archive-unlock-btn");
    await app.press("id:archive-unlock-btn");
    await app.waitFor("id:dialog-password-input");
    await app.type("id:dialog-password-input", "pass7z");
    await app.press("id:dialog-submit");
    await app.waitFor("id:dialog-password-input", { state: "gone" });
    await app.waitFor("label:vault");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("renders SVG files in Details pane, Quick Look (with source & canvas toggles), and Grid thumbnails", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `svg-preview-e2e-${Date.now()}`);
  try {
    const validSvg = FileSystem.createFile(root, "badge.svg");
    FileSystem.writeTextFile(
      validSvg,
      [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 80">`,
        `  <rect width="160" height="80" rx="12" fill="#2563eb"/>`,
        `  <circle cx="80" cy="40" r="22" fill="#ffffff"/>`,
        `</svg>`,
      ].join("\n"),
    );

    const brokenSvg = FileSystem.createFile(root, "broken.svg");
    FileSystem.writeTextFile(brokenSvg, "<svg><unclosed-tag>");

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:badge.svg");
    await app.waitFor("label:broken.svg");

    // 1. Details pane renders valid SVG via resvg and displays intrinsic vector dimensions
    await app.press("label:Show details pane");
    await app.press("label:badge.svg");
    await app.waitFor("id:details-image-preview");
    await app.waitFor("160 × 80 px");

    // 2. Quick Look renders valid SVG with canvas tone toggle and Source/Preview toggle
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-svg-preview");
    await app.waitFor("id:quick-look-svg-bg-btn");
    await app.waitFor("id:quick-look-svg-mode-btn");
    await app.press("id:quick-look-svg-bg-btn");

    // Switch to XML source view and back to rendered SVG preview
    await app.press("id:quick-look-svg-mode-btn");
    await app.waitFor("id:quick-look-svg-preview", { state: "gone" });
    await app.waitUntil(() => app.texts().some((txt) => txt.includes("viewBox")));
    await app.press("id:quick-look-svg-mode-btn");
    await app.waitFor("id:quick-look-svg-preview");

    // Stepping to the next file (SVG -> broken XML code) keeps Next button fixed in place
    const nextBtnBefore = app.layout("id:quick-look-next-btn");
    expect(nextBtnBefore).not.toBeNull();
    await app.press("id:quick-look-next-btn");
    await app.waitUntil(() => app.texts().some((txt) => txt.includes("<unclosed-tag>")));
    expect(app.accessibility("id:quick-look-svg-preview")).toBeNull();
    const nextBtnAfter = app.layout("id:quick-look-next-btn");
    expect(nextBtnAfter).not.toBeNull();
    expect(Math.abs(nextBtnAfter!.x - nextBtnBefore!.x)).toBeLessThanOrEqual(1);
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 3. Re-opening broken.svg directly also falls back to XML source preview cleanly
    await app.press("label:broken.svg");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitUntil(() => app.texts().some((txt) => txt.includes("<unclosed-tag>")));
    expect(app.accessibility("id:quick-look-svg-preview")).toBeNull();
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });

    // 4. Grid Large icons view renders async SVG thumbnail card
    await app.press("id:view-menu-trigger");
    await app.press("label:Large icons");
    await app.waitFor("id:grid-svg-thumbnail");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("raster preview follows incomplete writes and same-path replacements (#24)", async () => {
  const dir = FileSystem.currentDir();
  // Include characters for which the legacy encoder and standard file URLs differ.
  const root = FileSystem.createDir(dir + "\\.nsh", "raster+照片 #%-" + Date.now());
  try {
    const stage = FileSystem.createDir(root, "stage");
    FileSystem.createFile(root, "photo.png");
    const assets = (await FileSystem.listDir(dir + "\\assets", false)).entries;
    const replace = (name: string) => {
      FileSystem.copyEntries([dir + "\\assets\\" + name], stage);
      const source = FileSystem.renameEntry(stage + "\\" + name, "photo.png");
      FileSystem.transferEntryWithPolicy(source, root, "move", "overwrite");
      return formatBytes(assets.find((e) => e.name === name)!.size);
    };
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:photo.png");
    await app.press("id:view-menu-trigger");
    await app.press("label:Large icons");
    await app.press("label:Show details pane");
    await app.press("label:photo.png");
    await app.wait(350);
    expect(app.shows("id:grid-raster-thumbnail")).toBe(false);
    expect(app.shows("id:details-image-preview")).toBe(false);

    const originalSize = replace("icon.png");
    await app.waitFor("id:grid-raster-thumbnail");
    await app.waitFor("id:details-image-preview");
    await app.waitFor(originalSize);
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-image-preview");
    // The headless renderer does not decode image pixels. Fail the original
    // file URL so a replacement must use a fresh source in all three views.
    await app.failImages("file:*photo.png");
    const replacementSize = replace("icon-update.png");
    await app.waitFor("id:quick-look-modal >> text:" + replacementSize);
    await app.waitFor("id:quick-look-image-preview");
    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    await app.waitFor("id:details-image-preview");
    await app.waitFor("id:grid-raster-thumbnail");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});

test("Quick Look image preview auto-enables pixelated rendering for .ico and toggles cleanly", async () => {
  const curDir = FileSystem.currentDir();
  const root = FileSystem.createDir(`${curDir}\\.nsh`, `pixelated-e2e-${Date.now()}`);
  try {
    // Copy the app's bundled icon PNG as both .ico and .png test fixtures
    const srcIcon = `${curDir}\\assets\\icon.png`;
    await FileSystem.copyEntries([srcIcon], root);
    const pngPath = `${root}\\icon.png`;
    const icoPath = FileSystem.renameEntry(pngPath, "sprite.ico");
    await FileSystem.copyEntries([srcIcon], root);

    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, root);
    await app.waitFor("label:sprite.ico");

    // 1. .ico defaults to Pixelated mode (selected=true) and toggles cleanly
    await app.press("label:sprite.ico");
    await app.keyboard.press("space");
    await app.waitFor("id:quick-look-modal");
    await app.waitFor("id:quick-look-pixelated-btn");
    expect(app.accessibility("id:quick-look-pixelated-btn")?.selected).toBe(true);

    await app.press("id:quick-look-pixelated-btn");
    expect(app.accessibility("id:quick-look-pixelated-btn")?.selected).toBe(false);
    await app.press("id:quick-look-pixelated-btn");
    expect(app.accessibility("id:quick-look-pixelated-btn")?.selected).toBe(true);

    // 2. Switching to large .png (1024x1024 > 512px) hides Pixelated mode button on demand
    await app.press("id:quick-look-next-btn");
    await app.waitFor("id:quick-look-pixelated-btn", { state: "gone" });

    await app.keyboard.press("escape");
    await app.waitFor("id:quick-look-modal", { state: "gone" });
    expect(icoPath.endsWith("sprite.ico")).toBe(true);
  } finally {
    FileSystem.deleteEntries([root]);
  }
});
