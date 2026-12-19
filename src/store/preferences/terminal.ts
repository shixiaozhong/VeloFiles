import { OsShell } from "os-shell";
import type { DetectedTerminalApp, TerminalAppPreference } from "./model";
import { persistPrefs } from "./persistence";
import {
  _detectedTerminals,
  _detectedTerminalsLoaded,
  _detectedTerminalsLoading,
  _terminalApp,
  _terminalCustomPath,
} from "./state";

let _terminalScanPromise: Promise<DetectedTerminalApp[]> | null = null;

export const terminalApp = () => _terminalApp();
export const terminalCustomPath = () => _terminalCustomPath();
export const detectedTerminals = () => _detectedTerminals();
export const detectedTerminalsLoading = () => _detectedTerminalsLoading();
export const detectedTerminalsLoaded = () => _detectedTerminalsLoaded();

export function setTerminalApp(app: TerminalAppPreference) {
  const next = app.trim() || "system";
  _terminalApp.set(next);
  persistPrefs();
}

export function setTerminalCustomPath(path: string) {
  _terminalCustomPath.set(path.trim());
  persistPrefs();
}

/** Scans installed common terminals off the UI thread and caches the list in the store. */
export async function loadDetectedTerminals(force = false): Promise<DetectedTerminalApp[]> {
  if (!force && _detectedTerminalsLoaded()) {
    return _detectedTerminals();
  }
  if (_terminalScanPromise) {
    return _terminalScanPromise;
  }
  _detectedTerminalsLoading.set(true);
  const scan = Promise.resolve()
    .then(async () => {
      if (typeof OsShell.detectedTerminalsAsync === "function") {
        return await OsShell.detectedTerminalsAsync();
      }
      if (typeof OsShell.detectedTerminals === "function") {
        return OsShell.detectedTerminals();
      }
      return [];
    })
    .then((list) => {
      const normalized = Array.isArray(list)
        ? list.map((item) => ({
            id: item.id,
            name: item.name,
            path: item.path,
            iconUri: item.iconUri ?? null,
          }))
        : [];
      _detectedTerminals.set(normalized);
      _detectedTerminalsLoaded.set(true);
      return normalized;
    })
    .catch(() => {
      _detectedTerminalsLoaded.set(true);
      return _detectedTerminals();
    })
    .finally(() => {
      _detectedTerminalsLoading.set(false);
      if (_terminalScanPromise === scan) {
        _terminalScanPromise = null;
      }
    });
  _terminalScanPromise = scan;
  return scan;
}
