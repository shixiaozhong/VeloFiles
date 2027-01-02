import type { GlobalHotkeyCombo } from "./model";
import {
  _legacySearchOptOut,
  _launcherEnabled,
  _globalHotkeyCombo,
} from "./state";
import { persistPrefs } from "./persistence";

export const quickSearchEnabled = () => !_legacySearchOptOut();
export const launcherEnabled = () => quickSearchEnabled() && _launcherEnabled();
export const globalHotkeyCombo = () => _globalHotkeyCombo();

export function enableBuiltInSearch() {
  _legacySearchOptOut.set(false);
  persistPrefs();
}

export function setLauncherEnabled(enabled: boolean) {
  _launcherEnabled.set(enabled);
  persistPrefs();
}

export function setGlobalHotkeyCombo(combo: GlobalHotkeyCombo) {
  _globalHotkeyCombo.set(combo);
  persistPrefs();
}
