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
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptsRef = useRef(0);

  const refresh = useCallback(async () => {
    const run = ++requestRef.current;
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    if (workspaces.length === 0) {
      retryAttemptsRef.current = 0;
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
    const failedWorkspaceIds = new Set(
      results.flatMap((result, index) =>
        result.status === "rejected" ? [workspaces[index]?.id] : [],
      ),
    );
    setState((current) => {
      // A temporary 502 must not make every conversation from that folder
      // disappear. Keep the last good index while its next probe runs.
      const retained = current.sessions.filter((session) =>
        failedWorkspaceIds.has(session.workspaceId),
      );
      const merged = new Map<string, RecentSession>();
      for (const session of [...retained, ...sessions]) {
        merged.set(`${session.workspaceId}:${session.sessionId}`, session);
      }
      return {
        sessions: [...merged.values()].sort(byRecency),
        loading: false,
        error:
          failed > 0 ? `Reconnecting to ${failed} workspace folder(s)…` : null,
      };
    });

    if (failed === 0) {
      retryAttemptsRef.current = 0;
      return;
    }

    const attempt = ++retryAttemptsRef.current;
    const delay = Math.min(1_000 * 2 ** (attempt - 1), 30_000);
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      void refresh();
    }, delay);
  }, [workspaces]);

  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    };
  }, [refresh]);

  // Mobile tabs and sleeping laptops can miss several retry windows. A quick
  // probe when the app becomes visible or comes back online closes the gap.
  useEffect(() => {
    const refreshWhenAvailable = () => void refresh();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshWhenAvailable();
    };
    window.addEventListener("online", refreshWhenAvailable);
    window.addEventListener("focus", refreshWhenAvailable);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("online", refreshWhenAvailable);
      window.removeEventListener("focus", refreshWhenAvailable);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh]);

  return { ...state, refresh };
}
