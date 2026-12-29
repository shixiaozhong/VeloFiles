// Shared desktop viewport preset and navigation helpers for E2E test suites.
import { open } from "nsh/test";
import { FileSystem } from "explorer-fs";

export const APP_ENTRY = "./fixtures/Explorer.tsx";
export const DESKTOP = { width: 1200, height: 800, platform: "windows" as const };

// NSH on Windows emits both events, even for launches without arguments.
export async function relaunchOnWindows(app: Awaited<ReturnType<typeof open>>, args: string[] = []) {
  await app.reopen();
  await app.host.send("secondInstance", { args, cwd: FileSystem.currentDir() });
}

export async function enterFolder(app: Awaited<ReturnType<typeof open>>, path: string) {
  await app.keyboard.press("mod+l");
  await app.waitFor("id:path-input");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("id:path-input", path);
  await app.keyboard.press("enter");
}

export async function enterPickerPath(app: Awaited<ReturnType<typeof open>>, path: string, mode: "folder" | "file" = "file") {
  const field = "id:" + mode + "-picker-path";
  await app.waitFor(field);
  await app.keyboard.press("mod+l");
  await app.type(field, path);
  await app.keyboard.press("enter");
}

export async function chooseFolder(app: Awaited<ReturnType<typeof open>>, path: string) {
  const field = "id:folder-picker-path";
  const confirm = "id:folder-picker-confirm";
  await enterPickerPath(app, path, "folder");
  await app.waitUntil(() => app.value(field) === path && app.accessibility(confirm)?.disabled === false);
  await app.press(confirm);
  await app.waitFor(field, { state: "gone" });
}

export async function approvePluginReview(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:plugin-review-approve");
  await app.press("id:plugin-review-approve");
  // Installation may finish while the closing dialog still intercepts clicks.
  await app.waitFor("id:plugin-access-dialog", { state: "gone" });
}

/** Windows may still hold the sidecar image briefly after stopService returns. */
export async function deletePluginFixture(path: string) {
  for (const wait of [20, 50, 100, 200, 400, 800, 1600]) {
    try {
      FileSystem.deleteEntries([path]);
      return;
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, wait));
    }
  }
  FileSystem.deleteEntries([path]);
}
