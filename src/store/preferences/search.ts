import type { GlobalHotkeyCombo } from "./model";
import {
  _quickSearchEnabled,
  _globalHotkeyEnabled,
  _globalHotkeyCombo,
  _floatingLauncher,
} from "./state";
import { persistPrefs } from "./persistence";

export const quickSearchEnabled = () => _quickSearchEnabled();
export const globalHotkeyEnabled = () => _globalHotkeyEnabled();
export const globalHotkeyCombo = () => _globalHotkeyCombo();
export const floatingLauncher = () => _floatingLauncher();

export function setQuickSearchEnabled(enabled: boolean) {
  _quickSearchEnabled.set(enabled);
  persistPrefs();
}

export function setGlobalHotkeyEnabled(enabled: boolean) {
  _globalHotkeyEnabled.set(enabled);
  persistPrefs();
}

export function setGlobalHotkeyCombo(combo: GlobalHotkeyCombo) {
  _globalHotkeyCombo.set(combo);
  persistPrefs();
}

export function setFloatingLauncher(enabled: boolean) {
  _floatingLauncher.set(enabled);
  persistPrefs();
}
