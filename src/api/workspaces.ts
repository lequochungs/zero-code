import type { WorkspaceRecord } from "../workflow/core/workspace";
import type { AgentSessionSummary } from "../workflow/core/agent-protocol";

export interface WorkspaceSummary extends WorkspaceRecord {
  /** Current git branch, or null when the folder is not a checkout. */
  branch?: string | null;
}

export interface BrowseEntry {
  name: string;
  path: string;
  /** True when the folder looks like a git checkout. */
  isRepo: boolean;
}

export interface BrowseListing {
  /** Absolute, symlink-resolved folder that was listed. */
  path: string;
  parent: string | null;
  home: string;
  entries: BrowseEntry[];
  truncated: boolean;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
}

export interface GitChange {
  path: string;
  status: string;
}

export interface WorkspaceFilePreview {
  path: string;
  size: number;
  kind: "text" | "image" | "binary";
  content: string;
  truncated: boolean;
  mimeType?: string;
  dataUrl?: string;
  error?: string;
}

export interface WorkspaceDiff {
  path: string;
  status: string;
  original: string;
  modified: string;
  binary: boolean;
  deleted: boolean;
  truncated: boolean;
}

interface RequestOptions {
  method?: string;
  /** Serialized as JSON when present. */
  body?: unknown;
  headers?: Record<string, string>;
}

async function request<T>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await fetch(url, {
    method: options.method ?? "GET",
    body: hasBody ? JSON.stringify(options.body) : undefined,
    headers: hasBody
      ? { "Content-Type": "application/json", ...options.headers }
      : options.headers,
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Keep the status text.
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

function workspacePath(id: string, action: string, search = ""): string {
  return `/api/workspaces/${encodeURIComponent(id)}/${action}${search}`;
}

/** One directory listing, starting at the home folder when no path is given. */
export function listFolders(path?: string): Promise<BrowseListing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  return request(`/api/fs/dirs${query}`);
}

export function listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }> {
  return request("/api/workspaces");
}

export function createWorkspace(input: {
  path: string;
  name?: string;
}): Promise<{ workspace: WorkspaceSummary; created: boolean }> {
  return request("/api/workspaces", { method: "POST", body: input });
}

export function renameWorkspace(
  id: string,
  name: string,
): Promise<{ workspace: WorkspaceSummary }> {
  return request(`/api/workspaces/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { name },
  });
}

export function deleteWorkspace(id: string): Promise<{ removed: boolean }> {
  return request(`/api/workspaces/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface WorkspaceSessionsResponse {
  sessions: AgentSessionSummary[];
  /** Providers that could not answer, one line each. */
  errors: string[];
}

/** Stored conversations for one workspace, across every ACP provider. */
export function listAgentSessions(
  workspaceId: string,
): Promise<WorkspaceSessionsResponse> {
  return request(
    `/api/agent/sessions?workspaceId=${encodeURIComponent(workspaceId)}`,
  );
}

export function fetchWorkspaceTree(
  id: string,
  path: string,
): Promise<{ path: string; entries: WorkspaceEntry[] }> {
  return request(
    workspacePath(id, "tree", `?path=${encodeURIComponent(path)}`),
  );
}

/** Every path in the workspace, for the flat file tree and quick search. */
export function fetchWorkspacePaths(id: string): Promise<{ paths: string[] }> {
  return request(workspacePath(id, "files"));
}

export function fetchWorkspaceFile(
  id: string,
  path: string,
): Promise<WorkspaceFilePreview> {
  return request(
    workspacePath(id, "file", `?path=${encodeURIComponent(path)}`),
  );
}

export function fetchGitChanges(id: string): Promise<{
  available: boolean;
  changes: GitChange[];
  branch: string | null;
}> {
  return request(workspacePath(id, "git"));
}

export function fetchWorkspaceDiff(
  id: string,
  path: string,
): Promise<WorkspaceDiff> {
  return request(
    workspacePath(id, "diff", `?path=${encodeURIComponent(path)}`),
  );
}

export interface ChatConversationDetail {
  id: string;
  workspace_id: string;
  title: string;
  provider: string;
  model: string | null;
  thinking: string | null;
  config: string | null;
  config_options: string | null;
  models: string | null;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface ChatMessageDetail {
  id: string;
  conversation_id: string;
  kind: "user" | "agent" | "thought" | "tool" | "error";
  text: string;
  metadata: string | null;
  created_at: number;
}

export function fetchChatConversation(
  id: string,
): Promise<{ conversation: ChatConversationDetail }> {
  return request(`/api/chat/conversations/${encodeURIComponent(id)}`);
}

export function fetchChatMessages(
  id: string,
): Promise<{ messages: ChatMessageDetail[] }> {
  return request(`/api/chat/conversations/${encodeURIComponent(id)}/messages`);
}

export function deleteChatConversation(
  id: string,
): Promise<{ deleted: boolean }> {
  return request(`/api/chat/conversations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
