import { expect, open, test } from "nsh/test";
import { FileSystem } from "explorer-fs";
import { pathToFileUrl } from "../src/format";
import { APP_ENTRY, DESKTOP, enterFolder } from "./testHelpers";

test("Address bar opens cmd in the active folder, preserves arguments and stays in place (#34)", async () => {
  const launches: string[][] = [];
  const opened: string[] = [];
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.openAddressProgram": (program: string, args: string, cwd: string) => {
          launches.push([program.toLowerCase(), args, cwd]);
        },
        "OsShell.openExternal": (target: string) => {
          opened.push(target);
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await enterFolder(app, "src");
  await app.waitFor("label:store");
  const cwd = FileSystem.currentDir() + "\\src";
  await enterFolder(app, "cmd");
  await app.waitUntil(() => launches.length === 1);
  expect(launches[0][0].endsWith("\\system32\\cmd.exe")).toBe(true);
  expect(launches[0].slice(1)).toEqual(["", cwd]);
  await enterFolder(app, 'CMD.EXE /k echo "hello world"');
  await app.waitUntil(() => launches.length === 2);
  expect(launches[1]).toEqual([launches[0][0], '/k echo "hello world"', cwd]);
  await enterFolder(app, "format.ts");
  await app.waitUntil(() => opened.length === 1);
  await enterFolder(app, "https://example.org/a%20b");
  await app.waitUntil(() => opened.length === 2);
  expect(opened).toEqual([cwd + "\\format.ts", "https://example.org/a%20b"]);
  expect(app.shows("label:store")).toBe(true);
  await enterFolder(app, "..");
  await app.waitFor("App.tsx");
});

test("Address bar preserves the folder on errors and uses the right pane for commands", async () => {
  const launches: string[] = [];
  const app = await open(APP_ENTRY, {
    ...DESKTOP,
    modules: {
      "os-shell": {
        "OsShell.openAddressProgram": (_program: string, _args: string, cwd: string) => {
          launches.push(cwd);
        },
      },
    },
  });
  await app.waitFor("App.tsx");
  await enterFolder(app, ".\\missing-velofiles-address\\folder");
  await app.waitUntil(() => app.texts().some((s) => s.includes("does not exist")));
  expect(app.shows("App.tsx")).toBe(true);
  await app.press("label:Dual pane >> nth=0");
  await app.waitFor("id:pane-right-header");
  for (const input of ["src", "cmd"]) {
    await app.press("label:Edit right pane path");
    await app.waitFor("id:pane-right-path-input");
    await app.keyboard.press("backspace");
    await app.type("id:pane-right-path-input", input);
    await app.keyboard.press("enter");
    if (input === "src") await app.waitFor("label:store");
  }
  await app.waitUntil(() => launches.length === 1);
  expect(launches).toEqual([FileSystem.currentDir() + "\\src"]);
  expect(app.shows("App.tsx")).toBe(true);
});

test("Address bar navigates file URLs and distinguishes archives from folders named .zip", async () => {
  const root = FileSystem.createDir(FileSystem.currentDir() + "\\.nsh", "address test " + Date.now());
  try {
    const folder = FileSystem.createDir(root, "folder.zip");
    const file = FileSystem.createFile(folder, "address-test.txt");
    await FileSystem.compressEntries([file], folder, "zip", "test archive");
    const app = await open(APP_ENTRY, DESKTOP);
    await app.waitFor("App.tsx");
    await enterFolder(app, pathToFileUrl(folder));
    await app.waitFor("label:test archive.zip");
    await enterFolder(app, '"test archive.zip"');
    await app.waitFor("id:archive-view-banner");
    await app.waitFor("label:address-test.txt");
  } finally {
    FileSystem.deleteEntries([root]);
  }
});
