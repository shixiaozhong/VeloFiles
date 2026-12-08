// Live debounced recursive watcher coordinator for active Git repositories across open windows.
import { Git } from "git";
import {
  discoveredChildReposFor,
  gitEnvironment,
  gitRepoSummaryFor,
  gitStatusVersion,
  handleWatchedReposDirty,
} from "./gitStatus";
import { gitLiveWatchEnabled, gitScanChildRepos, gitStatusEnabled } from "./prefs";
import { getAllTabsStores, isNonDirectoryPath } from "./tabs";

const MAX_CHILD_REPO_WATCHES = 12;
const MAX_TOTAL_WATCHED_REPOS = 16;
const GIT_WATCH_POLL_MS = 250;

function normalizeWatchKey(path: string): string {
  const trimmed = path.trim().replace(/\//g, "\\").toLowerCase();
  if (trimmed.length <= 3) return trimmed;
  return trimmed.replace(/\\+$/, "");
}

let gitWatchTimer: ReturnType<typeof setInterval> | null = null;
let lastWatchedRepoSignature = "";

/** Stops all active Git repository watchers and clears the poll interval. */
export function stopGitWatchers() {
  if (gitWatchTimer !== null) {
    clearInterval(gitWatchTimer);
    gitWatchTimer = null;
  }
  lastWatchedRepoSignature = "";
  Git.stopAllWatchers();
}

/**
 * Syncs recursive Git repository watchers with the active tab's visible pane(s) across windows.
 * Pauses cleanly when the app goes to background or when Git status / live watching is disabled.
 */
export function syncGitWatchers(paused = false) {
  const enabled = gitStatusEnabled() && gitLiveWatchEnabled();
  const env = enabled ? gitEnvironment() : null;
  if (paused || !enabled || !env?.available) {
    if (lastWatchedRepoSignature !== "" || gitWatchTimer !== null) {
      stopGitWatchers();
    }
    return;
  }

  // Subscribe to gitStatusVersion so newly discovered repo roots / child repos get watched promptly.
  void gitStatusVersion();
  const scanChildren = gitScanChildRepos();
  const stores = getAllTabsStores();
  const seen = new Set<string>();
  const repoRoots: string[] = [];

  const pushRepo = (root: string) => {
    if (repoRoots.length >= MAX_TOTAL_WATCHED_REPOS) return;
    const k = normalizeWatchKey(root);
    if (!k || seen.has(k)) return;
    seen.add(k);
    repoRoots.push(root);
  };

  const inspectPanePath = (panePath: string) => {
    if (!panePath || isNonDirectoryPath(panePath)) return;
    const summary = gitRepoSummaryFor(panePath);
    if (summary?.repoRoot) {
      pushRepo(summary.repoRoot);
      return;
    }
    if (scanChildren) {
      const childRepos = discoveredChildReposFor(panePath);
      for (let i = 0; i < childRepos.length && i < MAX_CHILD_REPO_WATCHES; i++) {
        pushRepo(childRepos[i]);
      }
    }
  };

  for (const store of stores) {
    const tab = store.activeTab();
    inspectPanePath(tab.left.path);
    if (tab.dualPane) {
      inspectPanePath(tab.right.path);
    }
  }

  const sig = repoRoots.map(normalizeWatchKey).sort().join("|");
  if (sig !== lastWatchedRepoSignature) {
    lastWatchedRepoSignature = sig;
    Git.setWatchedRepos(repoRoots);
  }

  if (repoRoots.length === 0) {
    if (gitWatchTimer !== null) {
      clearInterval(gitWatchTimer);
      gitWatchTimer = null;
    }
    return;
  }

  if (gitWatchTimer === null) {
    gitWatchTimer = setInterval(() => {
      const dirty = Git.takeDirtyRepos();
      if (dirty.length === 0) return;
      handleWatchedReposDirty(dirty);
    }, GIT_WATCH_POLL_MS);
  }
}
