import { useMemo } from "react";
import { useChatStore } from "#/stores/chat-store";
import {
  collectAgentChanges,
  type AgentChangeScope,
} from "#/utils/agent-changes";
import { AgentChangeList } from "./agent-change-list";

export interface AgentChangesPaneProps {
  workspaceId: string;
  /** Absolute workspace root, used to show workspace-relative paths. */
  workspacePath?: string;
  scope: AgentChangeScope;
}

/**
 * The Changes tab as the agent saw it: files edited by tool calls in the
 * current turn (or conversation), with the diff content they streamed.
 *
 * Subscribing here rather than in `WorkspacePanel` keeps the streaming
 * transcript from re-rendering the file preview and the terminal.
 */
export function AgentChangesPane({
  workspaceId,
  workspacePath,
  scope,
}: AgentChangesPaneProps) {
  const entries = useChatStore((store) => {
    const key = store.activeConversation[workspaceId] ?? workspaceId;
    return store.sessions[key]?.entries;
  });
  const changes = useMemo(
    () => collectAgentChanges(entries ?? [], { scope, workspacePath }),
    [entries, scope, workspacePath],
  );

  if (changes.length === 0) {
    return (
      <p className="px-3 py-4 text-[11px] text-neutral-600">
        {scope === "turn"
          ? "The agent has not edited any files in this turn yet."
          : "The agent has not edited any files in this conversation."}
      </p>
    );
  }

  return <AgentChangeList changes={changes} />;
}

/** File count for the tab badge; re-renders only when the number changes. */
export function useAgentChangeCount(
  workspaceId: string,
  scope: AgentChangeScope,
  workspacePath?: string,
): number {
  return useChatStore((store) => {
    const key = store.activeConversation[workspaceId] ?? workspaceId;
    const entries = store.sessions[key]?.entries;
    if (!entries?.length) return 0;
    return collectAgentChanges(entries, { scope, workspacePath }).length;
  });
}
