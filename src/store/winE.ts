import { effect, platform, signal } from "nsh";
import { OsShell } from "os-shell";
import { t } from "../i18n";
import { logWarn } from "../logger";

// The registry is the durable preference. All windows and onboarding share
// one listener owned by the application, including when it has no windows.
export const winEHandler = signal(false);
export const winENote = signal<string | null>(null);

export function setWinEHandler(enabled: boolean) {
  winENote.set(null);
  try {
    winEHandler.set(OsShell.setWinEHandler(enabled));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    winENote.set(
      /unavailable/i.test(message) ? t("settings.launcher.shellIntegrationUnavailable") : message,
    );
  }
}

export function bindWinE(activate: () => void) {
  if (platform.os !== "windows") return () => {};
  try {
    const status = OsShell.shellIntegrationStatus();
    winEHandler.set(status.available && status.winEHandler);
  } catch (err) {
    logWarn("app", "Could not read Win+E registration", err);
  }

  let stop: (() => void) | undefined;
  const release = () => {
    stop?.();
    stop = undefined;
  };
  effect(() => {
    if (!winEHandler()) return;
    try {
      let active = true;
      const unsubscribe = OsShell.onWinE(() => {
        if (active && winEHandler()) activate();
      });
      stop = () => {
        active = false;
        unsubscribe();
      };
      return release;
    } catch (err) {
      // The icon registration can still work even if Windows refused the shortcut.
      logWarn("app", "Could not listen for Win+E", err);
      queueMicrotask(() => {
        if (winEHandler()) winENote.set(t("settings.launcher.winEUnavailable"));
      });
    }
  });
  return release;
}
