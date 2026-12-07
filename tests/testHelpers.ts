// Shared desktop viewport preset and navigation helpers for E2E test suites.
import { open } from "nsh/test";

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
