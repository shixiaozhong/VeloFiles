import {
  _gitStatusEnabled,
  _gitLiveWatchEnabled,
  _gitExecutablePath,
  _gitShowCleanBadge,
  _gitShowIgnoredBadge,
  _gitShowStatusBarBranch,
  _gitScanChildRepos,
  _gitLocalDrivesOnly,
  _gitTimeoutSecs,
  _gitMaxChildRepos,
  _gitMaxConcurrency,
} from "./state";
import { persistPrefs } from "./persistence";

export const gitStatusEnabled = () => _gitStatusEnabled();
export const gitLiveWatchEnabled = () => _gitLiveWatchEnabled();
export const gitExecutablePath = () => _gitExecutablePath();
export const gitShowCleanBadge = () => _gitShowCleanBadge();
export const gitShowIgnoredBadge = () => _gitShowIgnoredBadge();
export const gitShowStatusBarBranch = () => _gitShowStatusBarBranch();
export const gitScanChildRepos = () => _gitScanChildRepos();
export const gitLocalDrivesOnly = () => _gitLocalDrivesOnly();
export const gitTimeoutSecs = () => _gitTimeoutSecs();
export const gitMaxChildRepos = () => _gitMaxChildRepos();
export const gitMaxConcurrency = () => _gitMaxConcurrency();

export function setGitStatusEnabled(enabled: boolean) {
  _gitStatusEnabled.set(enabled);
  persistPrefs();
}

export function setGitLiveWatchEnabled(enabled: boolean) {
  _gitLiveWatchEnabled.set(enabled);
  persistPrefs();
}

export function setGitExecutablePathPref(path: string) {
  _gitExecutablePath.set(path.trim());
  persistPrefs();
}

export function setGitShowCleanBadge(show: boolean) {
  _gitShowCleanBadge.set(show);
  persistPrefs();
}

export function setGitShowIgnoredBadge(show: boolean) {
  _gitShowIgnoredBadge.set(show);
  persistPrefs();
}

export function setGitShowStatusBarBranch(show: boolean) {
  _gitShowStatusBarBranch.set(show);
  persistPrefs();
}

export function setGitScanChildRepos(enabled: boolean) {
  _gitScanChildRepos.set(enabled);
  persistPrefs();
}

export function setGitLocalDrivesOnly(enabled: boolean) {
  _gitLocalDrivesOnly.set(enabled);
  persistPrefs();
}

export function setGitTimeoutSecs(secs: number) {
  _gitTimeoutSecs.set(Math.max(1, Math.min(60, Math.round(secs))));
  persistPrefs();
}

export function setGitMaxChildRepos(limit: number) {
  _gitMaxChildRepos.set(Math.max(8, Math.min(256, Math.round(limit))));
  persistPrefs();
}

export function setGitMaxConcurrency(workers: number) {
  _gitMaxConcurrency.set(Math.max(1, Math.min(4, Math.round(workers))));
  persistPrefs();
}
