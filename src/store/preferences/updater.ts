import type { UpdateRouteMode, UpdateProxyPreset } from "./model";
import {
  _autoCheckUpdates,
  _autoDownloadUpdates,
  _notifyOnUpdate,
  _showReleaseNotesAfterUpdate,
  _updateRouteMode,
  _updateProxyPreset,
  _updateCustomProxyUrl,
} from "./state";
import { persistPrefs } from "./persistence";

export const autoCheckUpdates = () => _autoCheckUpdates();
export const autoDownloadUpdates = () => _autoDownloadUpdates();
export const notifyOnUpdate = () => _notifyOnUpdate();
export const showReleaseNotesAfterUpdate = () => _showReleaseNotesAfterUpdate();
export const updateRouteMode = () => _updateRouteMode();
export const updateProxyPreset = () => _updateProxyPreset();
export const updateCustomProxyUrl = () => _updateCustomProxyUrl();

export function setAutoCheckUpdates(enabled: boolean) {
  _autoCheckUpdates.set(enabled);
  persistPrefs();
}

export function setAutoDownloadUpdates(enabled: boolean) {
  _autoDownloadUpdates.set(enabled);
  persistPrefs();
}

export function setNotifyOnUpdate(enabled: boolean) {
  _notifyOnUpdate.set(enabled);
  persistPrefs();
}

export function setShowReleaseNotesAfterUpdate(enabled: boolean) {
  _showReleaseNotesAfterUpdate.set(enabled);
  persistPrefs();
}

export function setUpdateRouteMode(mode: UpdateRouteMode) {
  if (_updateRouteMode() === mode) return;
  _updateRouteMode.set(mode);
  persistPrefs();
}

export function setUpdateProxyPreset(preset: UpdateProxyPreset) {
  if (_updateProxyPreset() === preset) return;
  _updateProxyPreset.set(preset);
  persistPrefs();
}

export function setUpdateCustomProxyUrl(url: string) {
  const trimmed = url.trim();
  if (_updateCustomProxyUrl() === trimmed) return;
  _updateCustomProxyUrl.set(trimmed);
  persistPrefs();
}
