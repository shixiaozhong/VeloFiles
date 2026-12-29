import { extension } from "./plugin";
import { colorScheme } from "nsh";
import { t } from "./i18n";
import { isGitStatusActive, gitRepoSummaryFor, triggerGitStatusRefresh } from "./gitStatus";
import { gitShowStatusBarBranch } from "./preferences";
import { Button as BaseButton } from "nsh/base";

export function Status() {
  const gitSummary = () => {
    if (!isGitStatusActive() || !gitShowStatusBarBranch()) return null;
    const p = extension.api.workspace.currentDirectory();
    if (!p || extension.api.workspace.isVirtual(p)) return null;
    return gitRepoSummaryFor(p);
  };
  return (
    <If when={gitSummary()}>
      {(repo) => {
        const dirtyTotal = () =>
          repo().modifiedCount + repo().stagedCount + repo().untrackedCount;
        const tooltipText = () => {
          const parts = [t("git.statusBar.branch", { branch: repo().branch })];
          if (repo().conflictCount > 0) {
            parts.push(t("git.statusBar.conflicts", { count: repo().conflictCount }));
          }
          if (repo().modifiedCount > 0) {
            parts.push(t("git.statusBar.modified", { count: repo().modifiedCount }));
          }
          if (repo().untrackedCount > 0) {
            parts.push(t("git.statusBar.untracked", { count: repo().untrackedCount }));
          }
          if (repo().isClean) {
            parts.push(t("git.status.clean"));
          }
          parts.push(t("git.statusBar.clickToRefresh"));
          return parts.join(" · ");
        };
        return (
          <>
            <extension.ui.Separator vertical class="h-3 shrink-0" />
            <BaseButton
              testID="statusbar-git-pill"
              accessibilityLabel={tooltipText()}
              onPress={() => triggerGitStatusRefresh(extension.api.workspace.currentDirectory())}
              style={extension.api.theme.rowShape()}
              focusVisibleStyle={extension.api.theme.focusRing()}
              class={`h-6 shrink-0 flex-row items-center gap-1 px-1.5 ${extension.api.theme.rowFeedback()}`}
            >
              <extension.ui.Icon
                name="git-branch"
                size={11}
                tone={
                  repo().conflictCount > 0
                    ? "warning"
                    : repo().isClean
                      ? "success"
                      : "primary"
                }
              />
              <extension.ui.Text variant="detail" class="max-w-36 truncate font-medium text-foreground">
                {repo().branch}
              </extension.ui.Text>
              <If when={repo().ahead > 0 || repo().behind > 0}>
                <extension.ui.Text variant="detail" class="text-muted-foreground tabular-nums">
                  {`${repo().ahead > 0 ? `↑${repo().ahead}` : ""}${
                    repo().ahead > 0 && repo().behind > 0 ? " " : ""
                  }${repo().behind > 0 ? `↓${repo().behind}` : ""}`}
                </extension.ui.Text>
              </If>
              <If when={repo().conflictCount > 0}>
                <extension.ui.Text variant="detail" style={{ color: colorScheme() === "dark" ? "#fce100" : "#9d5d00" }} class="font-medium tabular-nums">
                  {`${repo().conflictCount}!`}
                </extension.ui.Text>
              </If>
              <If when={repo().conflictCount === 0 && dirtyTotal() > 0}>
                <extension.ui.Text variant="detail" class="text-destructive tabular-nums">
                  {`•${dirtyTotal()}`}
                </extension.ui.Text>
              </If>
              <extension.ui.TooltipBubble label={tooltipText()} placement="top" />
            </BaseButton>
          </>
        );
      }}
    </If>
  );
}
