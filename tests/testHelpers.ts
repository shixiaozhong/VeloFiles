// Shared desktop viewport preset and navigation helpers for E2E test suites.
import { open } from "nsh/test";
import { FileSystem } from "explorer-fs";

export const APP_ENTRY = "../App.tsx";
export const DESKTOP = { width: 1200, height: 800, platform: "windows" as const };

export async function enterFolder(app: Awaited<ReturnType<typeof open>>, path: string) {
  await app.keyboard.press("mod+l");
  await app.waitFor("id:path-input");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("backspace");
  await app.type("id:path-input", path);
  await app.keyboard.press("enter");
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
