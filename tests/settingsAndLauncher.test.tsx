// E2E tests for Settings, Quick Launcher, i18n locale switching, and typography customization.
import { expect, open, test } from "nsh/test";
import { OsShell } from "os-shell";
import { APP_ENTRY, DESKTOP } from "./testHelpers";

test("opens Settings tab, searches settings, and switches file icon style, theme, and accent color", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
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

test("opens Quick Launcher in a floating popup window, searches apps, evaluates math, and closes", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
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
  const app = await open(APP_ENTRY, DESKTOP);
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

test("auto-detects Simplified Chinese system locale (zh-Hans-CN and zh-CN)", async () => {
  const app = await open(APP_ENTRY, { ...DESKTOP, locale: "zh-Hans-CN" });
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
  const app = await open(APP_ENTRY, DESKTOP);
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

test("uses bundled Noto Sans SC by default, enumerates system fonts, and scales font size live", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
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

test("Settings About exposes whole-app update check, search match, and auto-check toggle", async () => {
  const app = await open(APP_ENTRY, DESKTOP);
  await app.waitFor("App.tsx");

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-view");

  // Search for "update" surfaces the About section
  await app.type("id:settings-search-input", "update");
  await app.waitFor("id:settings-about-section");
  await app.waitFor("id:about-check-updates-btn");
  await app.waitFor("id:about-auto-update-switch");

  // Toggle startup auto-check switch off and back on
  await app.press("id:about-auto-update-switch");
  await app.press("id:about-auto-update-switch");

  // Trigger manual check in dev/test runtime -> shows friendly non-packaged notice
  await app.press("id:about-check-updates-btn");
  await app.waitFor("id:about-update-status");
  await app.waitFor("Automatic updates are only available in packaged release builds.");
});
