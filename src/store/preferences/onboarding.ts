import { currentWindowId } from "../windows";
import { _onboardingCompleted, _onboardingModalWindowId } from "./state";
import { persistPrefs } from "./persistence";
import { _onboardingFreshInstall, _onboardingExplicitPending, prefsHydrated } from "./hydrate";

export const onboardingCompleted = () => _onboardingCompleted();

export function onboardingModalOpen(windowId?: string): boolean {
  const cur = _onboardingModalWindowId();
  if (!cur) return false;
  return cur === (windowId ?? currentWindowId());
}

export function anyOnboardingModalOpen(): boolean {
  return _onboardingModalWindowId() !== null;
}

export function openOnboardingModal(windowId?: string): void {
  _onboardingModalWindowId.set(windowId ?? currentWindowId());
}

export function closeOnboardingModal(windowId?: string): void {
  const cur = _onboardingModalWindowId();
  if (!cur) return;
  if (windowId && cur !== windowId) return;
  _onboardingModalWindowId.set(null);
}

export function completeOnboarding(windowId?: string): void {
  if (!_onboardingCompleted()) {
    _onboardingCompleted.set(true);
    persistPrefs();
  }
  closeOnboardingModal(windowId);
}

/**
 * Opens the first-run welcome onboarding modal on a brand-new packaged install (or when
 * `onboardingCompleted: false` is explicitly present in storage), skipping silent autostart
 * and direct external folder launches.
 */
export function maybeOpenFirstRunOnboarding(options: {
  windowId: string;
  isPackaged: boolean;
  skipAutoOpen: boolean;
}): void {
  void prefsHydrated.then(() => {
    if (options.skipAutoOpen) return;
    if (_onboardingCompleted()) return;
    if (_onboardingExplicitPending || (_onboardingFreshInstall && options.isPackaged)) {
      _onboardingModalWindowId.set(options.windowId);
    }
  });
}
