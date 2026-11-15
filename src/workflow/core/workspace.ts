/**
 * A workspace is one checkout the app can talk to: its own agent session,
 * file tree, diffs and shell. The registry persists the list so the same
 * workspaces come back after a restart.
 */
export interface WorkspaceRecord {
  id: string;
  /** Display name; defaults to the folder name. */
  name: string;
  /** Absolute, symlink-resolved path on the machine running the server. */
  path: string;
  createdAt: string;
}

/** Minimal lookup used by the socket handlers. */
export interface WorkspaceLookup {
  get(id: string | undefined): WorkspaceRecord | undefined;
}
