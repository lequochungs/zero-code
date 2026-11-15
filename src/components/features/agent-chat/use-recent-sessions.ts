import { useCallback, useEffect, useRef, useState } from "react";
import { listAgentSessions, type WorkspaceSummary } from "#/api/workspaces";
import type { AgentSessionSummary } from "#/workflow/core/agent-protocol";

export interface RecentSession extends AgentSessionSummary {
  workspaceId: string;
  workspaceName: string;
}

interface RecentState {
  sessions: RecentSession[];
  loading: boolean;
  error: string | null;
}

function byRecency(left: RecentSession, right: RecentSession): number {
  return (
    new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
  );
}

/**
 * Conversations stored by the ACP agents for several folders at once.
 * The agents own the transcripts; this only merges their indexes.
 */
export function useRecentSessions(workspaces: WorkspaceSummary[]) {
  const [state, setState] = useState<RecentState>({
    sessions: [],
    loading: workspaces.length > 0,
    error: null,
  });
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const run = ++requestRef.current;
    if (workspaces.length === 0) {
      setState({ sessions: [], loading: false, error: null });
      return;
    }
    setState((current) => ({ ...current, loading: true, error: null }));

    const results = await Promise.allSettled(
      workspaces.map(async (workspace) => {
        const { sessions } = await listAgentSessions(workspace.id);
        return sessions.map((session) => ({
          ...session,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
        }));
      }),
    );
    if (run !== requestRef.current) return;

    const sessions = results
      .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
      .sort(byRecency);
    const failed = results.filter(
      (result) => result.status === "rejected",
    ).length;
    setState({
      sessions,
      loading: false,
      error:
        failed > 0 ? `${failed} workspace folder(s) could not be read.` : null,
    });
  }, [workspaces]);

  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
    };
  }, [refresh]);

  return { ...state, refresh };
}
