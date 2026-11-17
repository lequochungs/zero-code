import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  Check,
  FolderPlus,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { useChatStore } from "#/stores/chat-store";
import { useWorkspaceActions } from "#/stores/use-workspace-actions";
import { useWorkspacePanelStore } from "#/stores/workspace-panel-store";
import { useWorkspacesStore } from "#/stores/workspaces-store";
import type { AgentProviderId } from "#/workflow/core/agent-protocol";
import { cn } from "#/utils/utils";
import {
  activeConversations,
  type ActiveConversation,
} from "./active-conversations";
import { WorkspaceList } from "./workspace-list";
import { useRecentSessions, type RecentSession } from "./use-recent-sessions";

export interface WorkspaceSidebarProps {
  id?: string;
  onClose: () => void;
  className?: string;
}

const PROVIDER_LABEL: Record<Exclude<AgentProviderId, "simulate">, string> = {
  codex: "Codex",
  agy: "AGY",
};

const SCOPE_KEY = "zero-code:recent-scope";

function readScope(): "all" | "project" {
  if (typeof window === "undefined") return "all";
  try {
    return window.localStorage.getItem(SCOPE_KEY) === "project"
      ? "project"
      : "all";
  } catch {
    return "all";
  }
}

/** Stored conversations only come from real ACP agents. */
function providerOf(
  entry: RecentSession,
): Exclude<AgentProviderId, "simulate"> {
  return entry.provider === "agy" ? "agy" : "codex";
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(then).toLocaleDateString();
}

/**
 * Folders and the conversations the ACP agents store for them.
 *
 * "All" spans every folder; "This" narrows to the open one. Opening a row
 * switches workspace and asks that agent to replay the transcript.
 */
export function WorkspaceSidebar({
  id,
  onClose,
  className,
}: WorkspaceSidebarProps) {
  const workspaces = useWorkspacesStore((state) => state.workspaces);
  const activeId = useWorkspacesStore((state) => state.activeId);
  const status = useWorkspacesStore((state) => state.status);
  const setActive = useWorkspacesStore((state) => state.setActive);
  const openPanelTab = useWorkspacePanelStore((state) => state.openTab);
  const navigate = useNavigate();
  const actions = useWorkspaceActions();
  const sessions = useChatStore((state) => state.sessions);
  const [scope, setScope] = useState<"all" | "project">(readScope);
  const recent = useRecentSessions(workspaces);
  const live = useMemo(
    () => activeConversations(sessions, workspaces),
    [sessions, workspaces],
  );

  const chooseScope = (value: "all" | "project") => {
    setScope(value);
    try {
      window.localStorage.setItem(SCOPE_KEY, value);
    } catch {
      // Scope still applies for this session.
    }
  };

  const sessionStates = useMemo(
    () =>
      Object.values(sessions)
        .map(
          (session) =>
            `${session.sessionId ?? ""}:${session.running}:${session.completedAt ?? ""}`,
        )
        .join(","),
    [sessions],
  );

  // A finished turn becomes a new conversation row; refresh shortly after
  // the agent reports it so the sidebar stays current.
  useEffect(() => {
    if (!sessionStates) return undefined;
    const timer = setTimeout(() => void recent.refresh(), 1_500);
    return () => clearTimeout(timer);
  }, [sessionStates, recent.refresh]);

  // Auto-connect to any background sessions that are running
  useEffect(() => {
    if (!recent.sessions?.length) return;
    const chat = useChatStore.getState();
    for (const entry of recent.sessions) {
      if (entry.running) {
        const existingKey = Object.keys(chat.sessions).find((key) => {
          const session = chat.sessions[key];
          return (
            session.workspaceId === entry.workspaceId &&
            (session.sessionId === entry.sessionId ||
              session.resuming === entry.sessionId)
          );
        });
        const sessionKey =
          existingKey ?? `${entry.workspaceId}:${entry.sessionId}`;
        const provider = providerOf(entry);
        chat.openStored(
          entry.workspaceId,
          sessionKey,
          entry.sessionId,
          provider,
          false,
          true,
        );
      }
    }
  }, [recent.sessions]);

  const visible = useMemo(
    () =>
      scope === "project" && activeId
        ? recent.sessions.filter((session) => session.workspaceId === activeId)
        : recent.sessions,
    [activeId, recent.sessions, scope],
  );

  // The sidebar is a static column on desktop and an overlay on phones.
  const closeOnMobile = () => {
    if (window.matchMedia("(max-width: 1023px)").matches) onClose();
  };

  const openFiles = (id: string) => {
    setActive(id);
    navigate("/chat");
    openPanelTab(id, "files");
    closeOnMobile();
  };

  const startNewChat = (id: string) => {
    setActive(id);
    const chat = useChatStore.getState();
    chat.startNew(id);
    navigate("/chat");
    closeOnMobile();
  };

  const openSession = (entry: RecentSession) => {
    const chat = useChatStore.getState();
    const provider = providerOf(entry);
    setActive(entry.workspaceId);

    const existingKey = Object.keys(chat.sessions).find((k) => {
      const s = chat.sessions[k];
      return (
        s.workspaceId === entry.workspaceId && s.sessionId === entry.sessionId
      );
    });

    if (existingKey) {
      chat.setActive(entry.workspaceId, existingKey);
    }
    const sessionKey = existingKey ?? `${entry.workspaceId}:${entry.sessionId}`;
    chat.openStored(
      entry.workspaceId,
      sessionKey,
      entry.sessionId,
      provider,
      true,
      entry.running,
    );
    navigate("/chat");
    closeOnMobile();
  };

  // The conversation is already live in the store, so switching is enough.
  const openLive = (entry: ActiveConversation) => {
    setActive(entry.workspaceId);
    useChatStore.getState().setActive(entry.workspaceId, entry.id);
    navigate("/chat");
    closeOnMobile();
  };

  return (
    <aside
      id={id}
      className={cn(
        "flex h-full w-[272px] shrink-0 flex-col border-r border-neutral-800 bg-neutral-950",
        className,
      )}
      aria-label="Workspaces and recent conversations"
    >
      <div className="flex min-h-12 shrink-0 items-center justify-between px-3 pt-[env(safe-area-inset-top)] lg:pt-0">
        <span className="text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
          Workspaces
        </span>
        <span className="flex items-center gap-1">
          <button
            type="button"
            onClick={actions.openAddDialog}
            aria-label="Add a folder"
            title="Add a folder"
            className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-emerald-300"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Hide sidebar"
            title="Hide sidebar"
            className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 lg:hidden"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </span>
      </div>

      <div className="flex max-h-[38%] flex-col overflow-y-auto px-2 pt-2 pb-2 md:pt-0">
        <WorkspaceList
          workspaces={workspaces}
          loading={status !== "ready"}
          activeId={activeId}
          activity={sessions}
          onSelect={(id) => {
            setActive(id);
            closeOnMobile();
          }}
          onRename={actions.rename}
          onRemove={actions.remove}
          onOpenFiles={openFiles}
          onNewChat={startNewChat}
        />
        <button
          type="button"
          onClick={actions.openAddDialog}
          className="mt-1 flex w-full items-center gap-1.5 rounded-lg border border-dashed border-neutral-800 px-2 py-1.5 text-[11px] text-neutral-500 hover:border-emerald-500/40 hover:bg-neutral-900 hover:text-neutral-200"
        >
          <FolderPlus className="h-3.5 w-3.5" aria-hidden />
          Add a folder
        </button>
      </div>

      {live.length > 0 ? (
        <div className="border-t border-neutral-800/80 pt-2">
          <div className="flex items-center gap-1.5 px-3 pb-1">
            <span className="flex-1 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
              Activity
            </span>
            <span className="rounded-full bg-neutral-800 px-1.5 py-0.5 font-mono text-[9px] leading-none text-neutral-300">
              {live.length}
            </span>
          </div>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto px-1.5 pt-0.5 pb-2">
            {live.map((entry) => {
              const waiting = entry.waiting > 0;
              const done = !entry.running && !waiting;
              const status = waiting
                ? `${entry.waiting} waiting`
                : done
                  ? `${entry.failed ? "Failed" : "Done"}${
                      entry.completedAt
                        ? ` · ${relativeTime(
                            new Date(entry.completedAt).toISOString(),
                          )}`
                        : ""
                    }`
                  : (entry.activity ?? "Working…");
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => openLive(entry)}
                    title={entry.title}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-neutral-900",
                      entry.workspaceId === activeId && "bg-neutral-800/60",
                    )}
                  >
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                      {waiting ? (
                        <ShieldAlert
                          className="h-3.5 w-3.5 text-rose-300"
                          aria-hidden
                        />
                      ) : entry.running ? (
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-amber-300"
                          aria-hidden
                        />
                      ) : (
                        <Check
                          className={cn(
                            "h-3.5 w-3.5",
                            entry.failed ? "text-rose-300" : "text-emerald-300",
                          )}
                          aria-hidden
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-neutral-200">
                        {entry.title}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-[10px] text-neutral-500">
                        <span className="truncate">{entry.workspaceName}</span>
                        <span className="shrink-0 text-neutral-700" aria-hidden>
                          ·
                        </span>
                        <span
                          className={cn(
                            "truncate",
                            waiting
                              ? "text-rose-300"
                              : entry.running
                                ? "text-amber-300/80"
                                : entry.failed
                                  ? "text-rose-300/80"
                                  : "text-emerald-300/80",
                          )}
                        >
                          {status}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="flex items-center gap-1.5 border-t border-neutral-800/80 px-3 py-2">
        <span className="flex-1 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
          Recent
        </span>
        <div className="flex rounded-md border border-neutral-800 p-0.5">
          <button
            type="button"
            onClick={() => chooseScope("all")}
            aria-pressed={scope === "all"}
            className={cn(
              "cursor-pointer rounded px-1.5 py-0.5 text-[10px]",
              scope === "all"
                ? "bg-neutral-800 text-neutral-100"
                : "text-neutral-500 hover:text-neutral-300",
            )}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => chooseScope("project")}
            aria-pressed={scope === "project"}
            className={cn(
              "cursor-pointer rounded px-1.5 py-0.5 text-[10px]",
              scope === "project"
                ? "bg-neutral-800 text-neutral-100"
                : "text-neutral-500 hover:text-neutral-300",
            )}
          >
            This
          </button>
        </div>
        <button
          type="button"
          onClick={() => void recent.refresh()}
          aria-label="Refresh conversations"
          title="Refresh conversations"
          className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
        >
          <RefreshCw
            className={cn("h-3 w-3", recent.loading && "animate-spin")}
            aria-hidden
          />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {recent.loading && visible.length === 0 ? (
          <p className="flex items-center gap-2 px-2 py-2 text-[11px] text-neutral-500">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            Loading conversations…
          </p>
        ) : null}

        {recent.error && visible.length === 0 ? (
          <p className="px-2 py-2 text-[11px] leading-4 text-rose-300/90">
            {recent.error}
          </p>
        ) : null}

        {!recent.loading && !recent.error && visible.length === 0 ? (
          <p className="px-2 py-2 text-[11px] leading-4 text-neutral-600">
            No earlier conversations here yet.
          </p>
        ) : null}

        <ul className="space-y-0.5">
          {visible.map((entry) => {
            const provider = providerOf(entry);
            const activeKey =
              useChatStore.getState().activeConversation[entry.workspaceId] ??
              entry.workspaceId;
            const currentSession = sessions[activeKey];
            const active =
              currentSession?.sessionId === entry.sessionId &&
              currentSession.provider === provider;
            const matchedSession = Object.values(sessions).find(
              (s) =>
                s.workspaceId === entry.workspaceId &&
                s.sessionId === entry.sessionId,
            );
            const isRunning = matchedSession?.running ?? Boolean(entry.running);
            return (
              <li key={`${entry.workspaceId}:${entry.sessionId}`}>
                <button
                  type="button"
                  onClick={() => openSession(entry)}
                  title={entry.title}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left",
                    active ? "bg-neutral-800/80" : "hover:bg-neutral-900",
                  )}
                >
                  <span
                    className={cn(
                      "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                      isRunning
                        ? "animate-pulse bg-amber-400"
                        : provider === "agy"
                          ? "bg-sky-400"
                          : "bg-emerald-400",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 truncate text-xs text-neutral-200">
                      <span className="truncate">{entry.title}</span>
                      {isRunning ? (
                        <Loader2
                          className="h-3 w-3 shrink-0 animate-spin text-amber-300"
                          aria-hidden
                        />
                      ) : null}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 text-[10px] text-neutral-500">
                      <span
                        className={cn(
                          "shrink-0 rounded px-1 text-[9px] font-medium",
                          provider === "agy"
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-emerald-500/15 text-emerald-300",
                        )}
                      >
                        {PROVIDER_LABEL[provider]}
                      </span>
                      {scope === "all" ? (
                        <span className="truncate">{entry.workspaceName}</span>
                      ) : null}
                      <span className="shrink-0">
                        · {relativeTime(entry.updatedAt)}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
