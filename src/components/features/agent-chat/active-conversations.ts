import type { WorkspaceSummary } from "#/api/workspaces";
import type { ChatSession } from "#/stores/chat-store";

export interface ActiveConversation {
  /** The chat session key — for the chat page, the workspace id. */
  id: string;
  workspaceId: string;
  workspaceName: string;
  /** The prompt that opened the turn, so a row reads as a conversation. */
  title: string;
  running: boolean;
  /** Permission requests still waiting for an answer. */
  waiting: number;
  activity: string | null;
  /** The turn finished and the user has not looked at it yet. */
  unread: boolean;
  completedAt: number | null;
  /** The finished turn ended in an error. */
  failed: boolean;
}

function lastPrompt(session: ChatSession): string | null {
  for (let index = session.entries.length - 1; index >= 0; index -= 1) {
    const entry = session.entries[index];
    if (entry.kind === "user") {
      const text = entry.text.trim().split("\n")[0] ?? "";
      if (text) return text;
    }
  }
  return null;
}

function titleOf(session: ChatSession): string {
  const prompt = lastPrompt(session);
  if (prompt) return prompt;
  // A reopened thread has no transcript yet; say what it is doing rather than
  // pretending the conversation is empty.
  return session.resuming
    ? "Opening previous conversation…"
    : "New conversation";
}

function failed(session: ChatSession): boolean {
  for (let index = session.entries.length - 1; index >= 0; index -= 1) {
    const entry = session.entries[index];
    if (entry.kind === "user") return false;
    if (entry.kind === "error") return true;
    if (entry.kind === "agent") return false;
  }
  return false;
}

/**
 * Conversations worth a glance right now: running, waiting for an answer, or
 * finished while the user was looking elsewhere.
 *
 * A live session for a folder we no longer list (a canvas console, say) is
 * not a chat conversation and stays out of the count.
 */
export function activeConversations(
  sessions: Record<string, ChatSession>,
  workspaces: WorkspaceSummary[],
): ActiveConversation[] {
  const names = new Map<string, string>(
    workspaces.map((workspace) => [workspace.id, workspace.name]),
  );
  return Object.entries(sessions)
    .flatMap(([id, session]) => {
      const workspaceName = names.get(session.workspaceId);
      if (!workspaceName) return [];
      const finished = session.completedAt !== null;
      const unread =
        !session.running &&
        session.permissions.length === 0 &&
        finished &&
        (session.seenAt === null || session.seenAt < session.completedAt!);
      if (!session.running && session.permissions.length === 0 && !unread) {
        return [];
      }
      return [
        {
          id,
          workspaceId: session.workspaceId,
          workspaceName,
          title: titleOf(session),
          running: session.running,
          waiting: session.permissions.length,
          activity: session.activity,
          unread,
          completedAt: session.completedAt,
          failed: unread && failed(session),
        },
      ];
    })
    .sort((left, right) => {
      if (left.waiting !== right.waiting) return right.waiting - left.waiting;
      if (left.running !== right.running) return left.running ? -1 : 1;
      const leftDone = left.completedAt ?? 0;
      const rightDone = right.completedAt ?? 0;
      if (leftDone !== rightDone) return rightDone - leftDone;
      return left.workspaceName.localeCompare(right.workspaceName);
    });
}
