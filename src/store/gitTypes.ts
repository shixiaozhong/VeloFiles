// Shared TypeScript DTO types for the optional `official.git-integration` sidecar plugin.

export type GitStatusKind =
  | "none"
  | "clean"
  | "ignored"
  | "untracked"
  | "added"
  | "deleted"
  | "modified"
  | "conflict";

export interface GitEnvironment {
  available: boolean;
  version: string;
  executablePath: string;
  error: string | null;
}

export interface GitEntryStatus {
  path: string;
  status: GitStatusKind;
  isRepoRoot: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
}

export interface GitRepoSummary {
  repoRoot: string;
  branch: string;
  detached: boolean;
  ahead: number;
  behind: number;
  modifiedCount: number;
  stagedCount: number;
  untrackedCount: number;
  conflictCount: number;
  isClean: boolean;
}

export interface GitPollSnapshot {
  jobId: number;
  done: boolean;
  repoSummary: GitRepoSummary | null;
  updates: GitEntryStatus[];
}
