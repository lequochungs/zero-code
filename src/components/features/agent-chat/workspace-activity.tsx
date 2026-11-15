import type { ChatSession } from "#/stores/chat-store";

/** Per-workspace chat state, so turns running elsewhere stay visible. */
export type WorkspaceActivity = Record<
  string,
  Pick<ChatSession, "running" | "permissions">
>;

/** What a workspace is doing right now, in one word. */
export function activityLabel(
  activity: WorkspaceActivity | undefined,
  id: string,
): string | null {
  const entry = activity?.[id];
  if (!entry) return null;
  if (entry.permissions.length > 0) return "Needs you";
  if (entry.running) return "Working";
  return null;
}

/**
 * Small status marker for a workspace: a count of pending permission
 * requests, a pulsing dot while the agent works, or nothing.
 */
export function ActivityDot({
  running,
  waiting,
}: {
  running: boolean;
  waiting: number;
}) {
  if (waiting > 0) {
    return (
      <span
        title={`${waiting} request${waiting === 1 ? "" : "s"} waiting for you`}
        className="flex h-4 shrink-0 items-center justify-center rounded-full bg-rose-500/20 px-1 font-mono text-[9px] text-rose-300"
      >
        {waiting}
      </span>
    );
  }
  if (running) {
    return (
      <span
        title="Agent is working"
        className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-400"
      />
    );
  }
  return null;
}
