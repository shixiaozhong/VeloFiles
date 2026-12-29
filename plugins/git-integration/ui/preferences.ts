import { extension } from "./plugin";
import { signal } from "nsh";

const _gitStatusEnabled = signal(true);
const _gitLiveWatchEnabled = signal(true);
const _gitExecutablePath = signal("");
const _gitShowCleanBadge = signal(true);
const _gitShowIgnoredBadge = signal(false);
const _gitShowStatusBarBranch = signal(true);
const _gitScanChildRepos = signal(true);
const _gitLocalDrivesOnly = signal(true);
const _gitTimeoutSecs = signal(5);
const _gitMaxChildRepos = signal(64);
const _gitMaxConcurrency = signal(2);

export function restorePreferences() {
  const saved = extension.api.settings.read();
  _gitStatusEnabled.set(typeof saved.gitStatusEnabled === "boolean" ? saved.gitStatusEnabled : true);
  _gitLiveWatchEnabled.set(typeof saved.gitLiveWatchEnabled === "boolean" ? saved.gitLiveWatchEnabled : true);
  _gitExecutablePath.set(typeof saved.gitExecutablePath === "string" ? saved.gitExecutablePath.trim() : "");
  _gitShowCleanBadge.set(typeof saved.gitShowCleanBadge === "boolean" ? saved.gitShowCleanBadge : true);
  _gitShowIgnoredBadge.set(typeof saved.gitShowIgnoredBadge === "boolean" ? saved.gitShowIgnoredBadge : false);
  _gitShowStatusBarBranch.set(typeof saved.gitShowStatusBarBranch === "boolean" ? saved.gitShowStatusBarBranch : true);
  _gitScanChildRepos.set(typeof saved.gitScanChildRepos === "boolean" ? saved.gitScanChildRepos : true);
  _gitLocalDrivesOnly.set(typeof saved.gitLocalDrivesOnly === "boolean" ? saved.gitLocalDrivesOnly : true);
  _gitTimeoutSecs.set(
    typeof saved.gitTimeoutSecs === "number" && Number.isFinite(saved.gitTimeoutSecs)
      ? Math.max(1, Math.min(60, Math.round(saved.gitTimeoutSecs)))
      : 5,
  );
  _gitMaxChildRepos.set(
    typeof saved.gitMaxChildRepos === "number" && Number.isFinite(saved.gitMaxChildRepos)
      ? Math.max(8, Math.min(256, Math.round(saved.gitMaxChildRepos)))
      : 64,
  );
  _gitMaxConcurrency.set(
    typeof saved.gitMaxConcurrency === "number" && Number.isFinite(saved.gitMaxConcurrency)
      ? Math.max(1, Math.min(4, Math.round(saved.gitMaxConcurrency)))
      : 2,
  );
}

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
  extension.api.settings.set("gitStatusEnabled", _gitStatusEnabled());
}

export function setGitLiveWatchEnabled(enabled: boolean) {
  _gitLiveWatchEnabled.set(enabled);
  extension.api.settings.set("gitLiveWatchEnabled", _gitLiveWatchEnabled());
}

export function setGitExecutablePathPref(path: string) {
  _gitExecutablePath.set(path.trim());
  extension.api.settings.set("gitExecutablePath", _gitExecutablePath());
}

export function setGitShowCleanBadge(show: boolean) {
  _gitShowCleanBadge.set(show);
  extension.api.settings.set("gitShowCleanBadge", _gitShowCleanBadge());
}

export function setGitShowIgnoredBadge(show: boolean) {
  _gitShowIgnoredBadge.set(show);
  extension.api.settings.set("gitShowIgnoredBadge", _gitShowIgnoredBadge());
}

export function setGitShowStatusBarBranch(show: boolean) {
  _gitShowStatusBarBranch.set(show);
  extension.api.settings.set("gitShowStatusBarBranch", _gitShowStatusBarBranch());
}

export function setGitScanChildRepos(enabled: boolean) {
  _gitScanChildRepos.set(enabled);
  extension.api.settings.set("gitScanChildRepos", _gitScanChildRepos());
}

export function setGitLocalDrivesOnly(enabled: boolean) {
  _gitLocalDrivesOnly.set(enabled);
  extension.api.settings.set("gitLocalDrivesOnly", _gitLocalDrivesOnly());
}

export function setGitTimeoutSecs(secs: number) {
  _gitTimeoutSecs.set(Math.max(1, Math.min(60, Math.round(secs))));
  extension.api.settings.set("gitTimeoutSecs", _gitTimeoutSecs());
}

export function setGitMaxChildRepos(limit: number) {
  _gitMaxChildRepos.set(Math.max(8, Math.min(256, Math.round(limit))));
  extension.api.settings.set("gitMaxChildRepos", _gitMaxChildRepos());
}

export function setGitMaxConcurrency(workers: number) {
  _gitMaxConcurrency.set(Math.max(1, Math.min(4, Math.round(workers))));
  extension.api.settings.set("gitMaxConcurrency", _gitMaxConcurrency());
}
