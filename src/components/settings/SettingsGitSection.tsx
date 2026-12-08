// Dedicated Git settings section (status overlay toggles, executable path, scan limits, cache control).
import { cleanup, effect, signal, View } from "nsh";
import { Switch } from "nsh/base";
import type { GitStatusKind } from "git";
import { t } from "../../i18n";
import {
  applyGitExecutablePath,
  clearGitStatusCache,
  gitEnvironment,
  gitExecutablePath,
  gitLiveWatchEnabled,
  gitLocalDrivesOnly,
  gitMaxChildRepos,
  gitMaxConcurrency,
  gitScanChildRepos,
  gitShowCleanBadge,
  gitShowIgnoredBadge,
  gitShowStatusBarBranch,
  gitStatusEnabled,
  gitTimeoutSecs,
  refreshGitEnvironment,
  setGitLiveWatchEnabled,
  setGitLocalDrivesOnly,
  setGitMaxChildRepos,
  setGitMaxConcurrency,
  setGitScanChildRepos,
  setGitShowCleanBadge,
  setGitShowIgnoredBadge,
  setGitShowStatusBarBranch,
  setGitStatusEnabled,
  setGitTimeoutSecs,
} from "../../store";
import { Badge, Button, Input, Text } from "../../ui";
import { GitStatusGlyph, gitStatusLabel } from "../GitStatusBadge";
import {
  GIT_KEYWORDS,
  OptionChip,
  SettingCard,
  SettingGroupRow,
  type ShowCardFn,
} from "./settingsShared";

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

export function SettingsGitSection(props: { showCard: ShowCardFn }) {
  const exeDraft = signal(gitExecutablePath());
  const cacheCleared = signal(false);
  let clearedTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    exeDraft.set(gitExecutablePath());
  });

  cleanup(() => {
    if (clearedTimer !== null) clearTimeout(clearedTimer);
  });

  const env = () => gitEnvironment();

  const applyDraftPath = () => {
    const next = exeDraft().trim();
    exeDraft.set(next);
    applyGitExecutablePath(next);
  };

  const resetAutoPath = () => {
    exeDraft.set("");
    applyGitExecutablePath("");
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
    <If when={props.showCard("git", GIT_KEYWORDS)}>
      <View testID="settings-git-section" class="gap-4">
        {/* Card 1: Master toggle + Git CLI detection & optional custom executable path */}
        <SettingCard
          title={t("settings.git.enableTitle")}
          description={t("settings.git.enableDesc")}
          right={
            <Switch
              testID="settings-git-enabled-switch"
              checked={gitStatusEnabled()}
              onChange={({ checked }) => setGitStatusEnabled(checked)}
              accessibilityLabel={t("settings.git.enableA11y")}
              trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
              thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
            />
          }
        >
          <View class="gap-3 border-t border-border pt-3">
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-1 min-w-0 flex-row flex-wrap items-center gap-2">
                <Text class="text-xs font-medium text-foreground">
                  {t("settings.git.cliStatus")}
                </Text>
                <Badge
                  tone={env().available ? "success" : "muted"}
                  label={
                    env().available
                      ? t("settings.git.detectedVersion", { version: env().version })
                      : t("settings.git.notDetected")
                  }
                />
              </View>
              <Button
                testID="settings-git-detect-btn"
                label={t("settings.git.redetect")}
                icon="refresh-cw"
                variant="outline"
                size="xs"
                accessibilityLabel={t("settings.git.redetectA11y")}
                onPress={() => refreshGitEnvironment()}
              />
            </View>

            <If when={env().available && env().executablePath.length > 0}>
              <Text class="truncate text-xs text-muted-foreground">
                {t("settings.git.resolvedPath", { path: env().executablePath })}
              </Text>
            </If>

            <If when={!env().available}>
              <Text class="text-xs text-muted-foreground">
                {t("settings.git.fallbackHint")}
              </Text>
            </If>

            <View class="gap-1.5">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.git.executablePathLabel")}
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="settings-git-exe-input"
                  value={exeDraft()}
                  onChange={exeDraft.set}
                  onSubmit={applyDraftPath}
                  placeholder={t("settings.git.executablePathPlaceholder")}
                  accessibilityLabel={t("settings.git.executablePathA11y")}
                  class="h-8 flex-1 text-xs"
                />
                <Button
                  testID="settings-git-exe-apply-btn"
                  label={t("settings.git.applyPath")}
                  variant="outline"
                  size="sm"
                  accessibilityLabel={t("settings.git.applyPathA11y")}
                  onPress={applyDraftPath}
                />
                <If when={gitExecutablePath().length > 0 || exeDraft().trim().length > 0}>
                  <Button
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
        </SettingCard>

        {/* Card 2: Display options & TortoiseGit badge legend */}
        <If when={gitStatusEnabled()}>
          <View class="overflow-hidden rounded-xl border border-border bg-background/50">
            <SettingGroupRow
              icon="check"
              title={t("settings.git.showCleanTitle")}
              description={t("settings.git.showCleanDesc")}
              right={
                <Switch
                  testID="settings-git-show-clean-switch"
                  checked={gitShowCleanBadge()}
                  onChange={({ checked }) => setGitShowCleanBadge(checked)}
                  accessibilityLabel={t("settings.git.showCleanA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
            <SettingGroupRow
              icon="eye-off"
              title={t("settings.git.showIgnoredTitle")}
              description={t("settings.git.showIgnoredDesc")}
              right={
                <Switch
                  testID="settings-git-show-ignored-switch"
                  checked={gitShowIgnoredBadge()}
                  onChange={({ checked }) => setGitShowIgnoredBadge(checked)}
                  accessibilityLabel={t("settings.git.showIgnoredA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
            <SettingGroupRow
              icon="git-branch"
              title={t("settings.git.statusBarBranchTitle")}
              description={t("settings.git.statusBarBranchDesc")}
              right={
                <Switch
                  testID="settings-git-statusbar-switch"
                  checked={gitShowStatusBarBranch()}
                  onChange={({ checked }) => setGitShowStatusBarBranch(checked)}
                  accessibilityLabel={t("settings.git.statusBarBranchA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              }
            />
            <View class="gap-2 px-4 py-3">
              <Text class="text-xs font-medium text-muted-foreground">
                {t("settings.git.legendTitle")}
              </Text>
              <View class="flex-row flex-wrap items-center gap-3">
                <Each of={LEGEND_KINDS} key={(k) => k}>
                  {(kind) => (
                    <View class="flex-row items-center gap-1.5">
                      <GitStatusGlyph status={kind()} badgeSize={16} />
                      <Text class="text-xs text-foreground">{gitStatusLabel(kind())}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>

          {/* Card 3: Scope & performance tuning */}
          <SettingCard
            title={t("settings.git.performanceTitle")}
            description={t("settings.git.performanceDesc")}
          >
            <View class="gap-4 border-t border-border pt-3">
              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.git.liveWatchTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.git.liveWatchDesc")}
                  </Text>
                </View>
                <Switch
                  testID="settings-git-live-watch-switch"
                  checked={gitLiveWatchEnabled()}
                  onChange={({ checked }) => setGitLiveWatchEnabled(checked)}
                  accessibilityLabel={t("settings.git.liveWatchA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              </View>

              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.git.scanChildReposTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.git.scanChildReposDesc")}
                  </Text>
                </View>
                <Switch
                  testID="settings-git-child-repos-switch"
                  checked={gitScanChildRepos()}
                  onChange={({ checked }) => setGitScanChildRepos(checked)}
                  accessibilityLabel={t("settings.git.scanChildReposA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              </View>

              <View class="flex-row items-center justify-between gap-4">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.git.localDrivesOnlyTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.git.localDrivesOnlyDesc")}
                  </Text>
                </View>
                <Switch
                  testID="settings-git-local-drives-switch"
                  checked={gitLocalDrivesOnly()}
                  onChange={({ checked }) => setGitLocalDrivesOnly(checked)}
                  accessibilityLabel={t("settings.git.localDrivesOnlyA11y")}
                  trackClass="w-10 rounded-full bg-muted p-0.5 checked:bg-primary"
                  thumbClass="size-4 rounded-full bg-card shadow-xs transition-transform checked:translate-x-5"
                />
              </View>

              <View class="gap-1.5">
                <Text class="text-xs font-medium text-foreground">
                  {t("settings.git.timeoutTitle")}
                </Text>
                <View class="flex-row gap-2">
                  <Each of={TIMEOUT_OPTIONS} key={(s) => String(s)}>
                    {(secs) => (
                      <OptionChip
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
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.git.maxChildReposTitle")}
                  </Text>
                  <View class="flex-row gap-2">
                    <Each of={MAX_CHILD_REPO_OPTIONS} key={(n) => String(n)}>
                      {(limit) => (
                        <OptionChip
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
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.git.concurrencyTitle")}
                  </Text>
                  <View class="flex-row gap-2">
                    <Each of={CONCURRENCY_OPTIONS} key={(n) => String(n)}>
                      {(workers) => (
                        <OptionChip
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
          </SettingCard>

          {/* Card 4: Cache control */}
          <SettingCard
            title={t("settings.git.cacheTitle")}
            description={t("settings.git.cacheDesc")}
            right={
              <View class="flex-row items-center gap-2">
                <If when={cacheCleared()}>
                  <Badge tone="success" label={t("settings.git.cacheCleared")} />
                </If>
                <Button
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
        </If>
      </View>
    </If>
  );
}
