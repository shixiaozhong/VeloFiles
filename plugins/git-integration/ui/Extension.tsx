import { extension } from "./plugin";
import { Status } from "./Status";
import { GitStatusBadgeOverlay } from "./GitStatusBadge";
import {
  restorePreferences,
  gitShowIgnoredBadge,
  gitScanChildRepos,
  gitLocalDrivesOnly,
  gitTimeoutSecs,
  gitMaxChildRepos,
  gitMaxConcurrency,
} from "./preferences";
import {
  startGit,
  cleanupGitStatusJobs,
  bumpGitRefreshSeq,
  invalidateGitStatusForDir,
  gitRefreshSeq,
  requestGitStatusForDir,
  cancelGitStatusChannel,
} from "./gitStatus";
import { stopGitWatchers, syncGitWatchers, unwatchGitPaths } from "./gitWatch";
import { createPanel } from "./Settings";

export default extension.activate((plugin) => {
  plugin.ui.registerSettings(createPanel());
  plugin.ui.registerView({ id: "branch", slot: "statusbar.left", render: Status });
  plugin.ui.registerView({
    id: "badge", slot: "explorer.overlay",
    render: (props) => <GitStatusBadgeOverlay path={props.path!} iconSize={props.iconSize} />,
  });
  plugin.contribute({
    start() { restorePreferences(); startGit(); },
    sync: syncGitWatchers,
    stop() { stopGitWatchers(); cleanupGitStatusJobs(); },
    focus: bumpGitRefreshSeq,
    beforeDelete: unwatchGitPaths,
    invalidate: (path) => invalidateGitStatusForDir(path, { listingWillReload: true }),
    cancelJobs() { stopGitWatchers(); cleanupGitStatusJobs(); },
    observeDirectory(path, entries, channel) {
      gitShowIgnoredBadge();
      gitScanChildRepos();
      gitLocalDrivesOnly();
      gitTimeoutSecs();
      gitMaxChildRepos();
      gitMaxConcurrency();
      gitRefreshSeq();
      let live = true;
      queueMicrotask(() => {
        if (live) requestGitStatusForDir(path, entries, { channel, force: false });
      });
      return () => { live = false; cancelGitStatusChannel(channel); };
    },
  });
});
