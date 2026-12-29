import { extension } from "./plugin";
import { t } from "./i18n";
import { applyGitExecutablePath, clearGitStatusCache, gitEnvironment, refreshGitEnvironment } from "./gitStatus";
import {
  gitExecutablePath,
  gitLiveWatchEnabled,
  gitLocalDrivesOnly,
  gitMaxChildRepos,
  gitMaxConcurrency,
  gitScanChildRepos,
  gitShowCleanBadge,
  gitShowIgnoredBadge,
  gitShowStatusBarBranch,
  gitTimeoutSecs,
  setGitLiveWatchEnabled,
  setGitLocalDrivesOnly,
  setGitMaxChildRepos,
  setGitMaxConcurrency,
  setGitScanChildRepos,
  setGitShowCleanBadge,
  setGitShowIgnoredBadge,
  setGitShowStatusBarBranch,
  setGitTimeoutSecs,
} from "./preferences";
import { GitStatusGlyph, gitStatusLabel } from "./GitStatusBadge";
import type { GitStatusKind } from "./gitTypes";
import { cleanup, linkedSignal, signal, View } from "nsh";

export function createPanel() {

  const TIMEOUT_OPTIONS = [3, 5, 10, 15] as const;
  const MAX_CHILD_REPO_OPTIONS = [32, 64, 128] as const;
  const CONCURRENCY_OPTIONS = [1, 2, 4] as const;

  const LEGEND_KINDS: Exclude<GitStatusKind, "none">[] = [
    "clean",
    "modified",
    "added",
    "deleted",
    "untracked",
    "conflict",
    "ignored",
  ];

  return function GitPluginSettings() {
    const exeDraft = linkedSignal(() => gitExecutablePath());
    const cacheCleared = signal(false);
    let clearedTimer: ReturnType<typeof setTimeout> | null = null;

    cleanup(() => {
      if (clearedTimer !== null) clearTimeout(clearedTimer);
    });

    const env = () => gitEnvironment();

    const applyDraftPath = () => {
      const next = exeDraft().trim();
      exeDraft.set(next);
      void applyGitExecutablePath(next);
    };

    const resetAutoPath = () => {
      exeDraft.set("");
      void applyGitExecutablePath("");
    };

    const handleClearCache = () => {
      clearGitStatusCache();
      cacheCleared.set(true);
      if (clearedTimer !== null) clearTimeout(clearedTimer);
      clearedTimer = setTimeout(() => {
        cacheCleared.set(false);
        clearedTimer = null;
      }, 1800);
    };

    return (
      <View testID="settings-git-section" class="gap-4">
        {/* Card 1: Git CLI detection & optional custom executable path */}
        <extension.ui.SettingCard
          title={t("settings.git.cliTitle")}
          description={t("settings.git.cliDesc")}
          right={
            <View class="flex-row items-center gap-2">
              <extension.ui.Badge
                tone={env().available ? "success" : "muted"}
                label={
                  env().available
                    ? t("settings.git.detectedVersion", { version: env().version })
                    : t("settings.git.notDetected")
                }
              />
              <extension.ui.Button
                testID="settings-git-detect-btn"
                label={t("settings.git.redetect")}
                icon="refresh-cw"
                variant="outline"
                size="xs"
                accessibilityLabel={t("settings.git.redetectA11y")}
                onPress={() => void refreshGitEnvironment()}
              />
            </View>
          }
        >
          <View class="gap-3 border-t border-border pt-3">
            <If when={env().available && env().executablePath.length > 0}>
              <extension.ui.Text variant="detail" class="truncate text-muted-foreground">
                {t("settings.git.resolvedPath", { path: env().executablePath })}
              </extension.ui.Text>
            </If>

            <If when={!env().available}>
              <extension.ui.Text variant="detail" class="text-muted-foreground">
                {t("settings.git.fallbackHint")}
              </extension.ui.Text>
            </If>

            <View class="gap-1.5">
              <extension.ui.Text class="font-medium text-foreground">
                {t("settings.git.executablePathLabel")}
              </extension.ui.Text>
              <View class="flex-row items-center gap-2">
                <extension.ui.Input
                  testID="settings-git-exe-input"
                  value={exeDraft()}
                  onChange={exeDraft.set}
                  onSubmit={applyDraftPath}
                  placeholder={t("settings.git.executablePathPlaceholder")}
                  accessibilityLabel={t("settings.git.executablePathA11y")}
                  class="h-8 flex-1"
                />
                <extension.ui.Button
                  testID="settings-git-exe-apply-btn"
                  label={t("settings.git.applyPath")}
                  variant="outline"
                  size="sm"
                  accessibilityLabel={t("settings.git.applyPathA11y")}
                  onPress={applyDraftPath}
                />
                <If when={gitExecutablePath().length > 0 || exeDraft().trim().length > 0}>
                  <extension.ui.Button
                    testID="settings-git-exe-reset-btn"
                    label={t("settings.git.autoDetect")}
                    variant="ghost"
                    size="sm"
                    accessibilityLabel={t("settings.git.autoDetectA11y")}
                    onPress={resetAutoPath}
                  />
                </If>
              </View>
            </View>
          </View>
        </extension.ui.SettingCard>

        {/* Card 2: Display options & TortoiseGit badge legend */}
        <View style={extension.api.theme.panelStyle("card")} class="overflow-hidden border">
            <extension.ui.SettingGroupRow
              icon="check"
              title={t("settings.git.showCleanTitle")}
              description={t("settings.git.showCleanDesc")}
              right={
                <extension.ui.Switch
                  testID="settings-git-show-clean-switch"
                  checked={gitShowCleanBadge()}
                  onCheckedChange={(checked) => setGitShowCleanBadge(checked)}
                  accessibilityLabel={t("settings.git.showCleanA11y")}
                />
              }
            />
            <extension.ui.SettingGroupRow
              icon="eye-off"
              title={t("settings.git.showIgnoredTitle")}
              description={t("settings.git.showIgnoredDesc")}
              right={
                <extension.ui.Switch
                  testID="settings-git-show-ignored-switch"
                  checked={gitShowIgnoredBadge()}
                  onCheckedChange={(checked) => setGitShowIgnoredBadge(checked)}
                  accessibilityLabel={t("settings.git.showIgnoredA11y")}
                />
              }
            />
            <extension.ui.SettingGroupRow
              icon="git-branch"
              title={t("settings.git.statusBarBranchTitle")}
              description={t("settings.git.statusBarBranchDesc")}
              right={
                <extension.ui.Switch
                  testID="settings-git-statusbar-switch"
                  checked={gitShowStatusBarBranch()}
                  onCheckedChange={(checked) => setGitShowStatusBarBranch(checked)}
                  accessibilityLabel={t("settings.git.statusBarBranchA11y")}
                />
              }
            />
            <View class="gap-2 px-4 py-3">
              <extension.ui.Text variant="detail" class="font-medium text-muted-foreground">
                {t("settings.git.legendTitle")}
              </extension.ui.Text>
              <View class="flex-row flex-wrap items-center gap-3">
                <Each of={LEGEND_KINDS} key={(k) => k}>
                  {(kind) => (
                    <View class="flex-row items-center gap-1.5">
                      <GitStatusGlyph status={kind()} badgeSize={16} />
                      <extension.ui.Text class="text-foreground">{gitStatusLabel(kind())}</extension.ui.Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>

          {/* Card 3: Scope & performance tuning */}
          <extension.ui.SettingCard
            title={t("settings.git.performanceTitle")}
            description={t("settings.git.performanceDesc")}
          >
            <View class="gap-4 border-t border-border pt-3">
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("settings.git.liveWatchTitle")}
                  </extension.ui.Text>
                  <extension.ui.Text variant="detail" class="text-muted-foreground">
                    {t("settings.git.liveWatchDesc")}
                  </extension.ui.Text>
                </View>
                <extension.ui.Switch
                  testID="settings-git-live-watch-switch"
                  checked={gitLiveWatchEnabled()}
                  onCheckedChange={(checked) => setGitLiveWatchEnabled(checked)}
                  accessibilityLabel={t("settings.git.liveWatchA11y")}
                />
              </View>

              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("settings.git.scanChildReposTitle")}
                  </extension.ui.Text>
                  <extension.ui.Text variant="detail" class="text-muted-foreground">
                    {t("settings.git.scanChildReposDesc")}
                  </extension.ui.Text>
                </View>
                <extension.ui.Switch
                  testID="settings-git-child-repos-switch"
                  checked={gitScanChildRepos()}
                  onCheckedChange={(checked) => setGitScanChildRepos(checked)}
                  accessibilityLabel={t("settings.git.scanChildReposA11y")}
                />
              </View>

              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("settings.git.localDrivesOnlyTitle")}
                  </extension.ui.Text>
                  <extension.ui.Text variant="detail" class="text-muted-foreground">
                    {t("settings.git.localDrivesOnlyDesc")}
                  </extension.ui.Text>
                </View>
                <extension.ui.Switch
                  testID="settings-git-local-drives-switch"
                  checked={gitLocalDrivesOnly()}
                  onCheckedChange={(checked) => setGitLocalDrivesOnly(checked)}
                  accessibilityLabel={t("settings.git.localDrivesOnlyA11y")}
                />
              </View>

              <View class="gap-1.5">
                <extension.ui.Text class="font-medium text-foreground">
                  {t("settings.git.timeoutTitle")}
                </extension.ui.Text>
                <View class="flex-row gap-2">
                  <Each of={TIMEOUT_OPTIONS} key={(s) => String(s)}>
                    {(secs) => (
                      <extension.ui.OptionChip
                        label={t("settings.git.secondsValue", { secs: secs() })}
                        a11y={t("settings.git.timeoutOptionA11y", { secs: secs() })}
                        selected={gitTimeoutSecs() === secs()}
                        onPress={() => setGitTimeoutSecs(secs())}
                      />
                    )}
                  </Each>
                </View>
              </View>

              <If when={gitScanChildRepos()}>
                <View class="gap-1.5">
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("settings.git.maxChildReposTitle")}
                  </extension.ui.Text>
                  <View class="flex-row gap-2">
                    <Each of={MAX_CHILD_REPO_OPTIONS} key={(n) => String(n)}>
                      {(limit) => (
                        <extension.ui.OptionChip
                          label={t("settings.git.reposValue", { count: limit() })}
                          a11y={t("settings.git.maxChildReposOptionA11y", { count: limit() })}
                          selected={gitMaxChildRepos() === limit()}
                          onPress={() => setGitMaxChildRepos(limit())}
                        />
                      )}
                    </Each>
                  </View>
                </View>

                <View class="gap-1.5">
                  <extension.ui.Text class="font-medium text-foreground">
                    {t("settings.git.concurrencyTitle")}
                  </extension.ui.Text>
                  <View class="flex-row gap-2">
                    <Each of={CONCURRENCY_OPTIONS} key={(n) => String(n)}>
                      {(workers) => (
                        <extension.ui.OptionChip
                          label={t("settings.git.workersValue", { count: workers() })}
                          a11y={t("settings.git.concurrencyOptionA11y", { count: workers() })}
                          selected={gitMaxConcurrency() === workers()}
                          onPress={() => setGitMaxConcurrency(workers())}
                        />
                      )}
                    </Each>
                  </View>
                </View>
              </If>
            </View>
          </extension.ui.SettingCard>

          {/* Card 4: Cache control */}
          <extension.ui.SettingCard
            title={t("settings.git.cacheTitle")}
            description={t("settings.git.cacheDesc")}
            right={
              <View class="flex-row items-center gap-2">
                <If when={cacheCleared()}>
                  <extension.ui.Badge tone="success" label={t("settings.git.cacheCleared")} />
                </If>
                <extension.ui.Button
                  testID="settings-git-clear-cache-btn"
                  label={t("settings.git.clearCache")}
                  icon="rotate-ccw"
                  variant="outline"
                  size="sm"
                  accessibilityLabel={t("settings.git.clearCacheA11y")}
                  onPress={handleClearCache}
                />
              </View>
            }
          />
      </View>
    );
  };
}
