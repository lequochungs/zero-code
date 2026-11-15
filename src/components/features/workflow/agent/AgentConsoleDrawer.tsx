import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Columns2,
  Monitor,
  Play,
  Send,
  ShieldAlert,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useChatStore } from "#/stores/chat-store";
import type { AgentProviderId } from "#/workflow/core/agent-protocol";
import { CuaScreenPane } from "../../cua/cua-screen-pane";

export type AgentConsoleView = "console" | "screen" | "split";

interface AgentConsoleDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Workspace the console session runs in. */
  workspaceId: string | null;
  defaultPrompt?: string;
  defaultProvider?: AgentProviderId;
  initialView?: AgentConsoleView;
}

const CONSOLE_KEY = "console";

const LOG_STYLES: Record<string, string> = {
  user: "text-sky-300",
  agent: "text-neutral-100",
  thought: "text-neutral-500 italic",
  tool: "text-amber-300",
  error: "text-rose-400",
};

export function AgentConsoleDrawer({
  open,
  onClose,
  workspaceId,
  defaultPrompt = "",
  defaultProvider = "codex",
  initialView = "console",
}: AgentConsoleDrawerProps) {
  const session = useChatStore((state) => state.sessions[CONSOLE_KEY]);
  const ensure = useChatStore((state) => state.ensure);
  const actions = useChatStore.getState();
  const logRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<AgentConsoleView>(initialView);

  useEffect(() => {
    if (open) setView(initialView);
  }, [initialView, open]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    ensure(CONSOLE_KEY, workspaceId);
  }, [ensure, open, workspaceId]);

  useEffect(() => {
    if (!open) return;
    const current = useChatStore.getState().sessions[CONSOLE_KEY];
    if (current && !current.sessionId) {
      actions.setProvider(CONSOLE_KEY, defaultProvider);
      actions.setDraft(CONSOLE_KEY, defaultPrompt);
    }
    // Only react to the selected node changing while the drawer is closed.
  }, [defaultPrompt, defaultProvider, open]);

  const entries = session?.entries ?? [];
  const permissions = session?.permissions ?? [];
  const running = session?.running ?? false;
  const draft = session?.draft ?? "";

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [entries, permissions]);

  if (!open) return null;

  const handleSubmit = () => {
    if (!workspaceId) return;
    const text = draft.trim();
    if (!text) return;
    if (session?.sessionId) actions.send(CONSOLE_KEY, text);
    else actions.start(CONSOLE_KEY, text);
  };

  return (
    <div
      className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-full ${
        view === "split" ? "sm:w-[1040px]" : "sm:w-[640px]"
      } flex-col border-l border-neutral-800 bg-neutral-950 text-neutral-200 shadow-2xl`}
    >
      <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-emerald-400" aria-hidden />
          <div>
            <h2 className="text-sm font-semibold text-neutral-100">
              Agent Console &amp; TryCua Desktop
            </h2>
            <p className="text-xs text-neutral-400">
              Live ACP session + isolated XFCE container preview
            </p>
          </div>
          <span
            className={`ml-2 h-2 w-2 rounded-full ${
              session?.connected ? "bg-emerald-400" : "bg-neutral-600"
            }`}
            title={session?.connected ? "socket connected" : "socket idle"}
          />
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded border border-neutral-800 bg-neutral-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setView("console")}
              className={`flex items-center gap-1 rounded px-2 py-0.5 ${
                view === "console"
                  ? "bg-neutral-800 text-white"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
            >
              <Bot className="h-3 w-3" />
              <span>Console</span>
            </button>
            <button
              type="button"
              onClick={() => setView("screen")}
              className={`flex items-center gap-1 rounded px-2 py-0.5 ${
                view === "screen"
                  ? "bg-neutral-800 text-white"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
            >
              <Monitor className="h-3 w-3" />
              <span>Desktop</span>
            </button>
            <button
              type="button"
              onClick={() => setView("split")}
              className={`hidden sm:flex items-center gap-1 rounded px-2 py-0.5 ${
                view === "split"
                  ? "bg-neutral-800 text-white"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
            >
              <Columns2 className="h-3 w-3" />
              <span>Split</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => actions.reset(CONSOLE_KEY)}
            className="flex items-center gap-1 rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-700"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close agent console"
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {(view === "console" || view === "split") && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-neutral-800 px-5 py-2.5">
              <span className="text-xs text-neutral-500">Provider</span>
              <select
                value={session?.provider ?? defaultProvider}
                onChange={(event) =>
                  actions.setProvider(
                    CONSOLE_KEY,
                    event.target.value as AgentProviderId,
                  )
                }
                className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs text-neutral-200"
              >
                <option value="codex">Codex (ACP)</option>
                <option value="agy">AGY (ACP)</option>
                <option value="simulate">Simulated</option>
              </select>
              {session?.activity ? (
                <span className="ml-auto flex items-center gap-1.5 text-[10px] text-neutral-500">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  {session.activity}
                </span>
              ) : (
                <span className="ml-auto font-mono text-[10px] text-neutral-500">
                  /ws/agent
                </span>
              )}
            </div>

            <div
              ref={logRef}
              className="flex-1 space-y-1 overflow-y-auto px-5 py-3 font-mono text-[11px] leading-5"
              data-testid="agent-console-log"
            >
              {!workspaceId ? (
                <p className="text-amber-300">
                  Pick a workspace first — the console runs the agent inside it.
                </p>
              ) : entries.length === 0 ? (
                <p className="text-neutral-600">
                  Start a session with a prompt. When the TryCua Desktop VM is
                  running, ACP agents automatically receive the{" "}
                  <code>trycua-desktop</code> MCP tools.
                </p>
              ) : (
                entries.map((entry) => (
                  <div
                    key={entry.id}
                    className={`whitespace-pre-wrap break-words ${
                      LOG_STYLES[entry.kind] ?? "text-neutral-300"
                    }`}
                  >
                    {entry.kind === "tool"
                      ? `▸ ${entry.title} (${entry.status})`
                      : entry.text}
                  </div>
                ))
              )}
            </div>

            {permissions.length > 0 && (
              <div className="space-y-2 border-t border-neutral-800 px-5 py-3">
                {permissions.map((request) => (
                  <div
                    key={request.requestId}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
                  >
                    <div className="flex items-center gap-1.5 text-xs text-amber-300">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>{request.title ?? "Tool call"}</span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {request.options.map((option) => (
                        <button
                          key={option.optionId}
                          type="button"
                          onClick={() =>
                            actions.answerPermission(
                              CONSOLE_KEY,
                              request.requestId,
                              option.optionId,
                            )
                          }
                          className="rounded border border-neutral-700 bg-neutral-800 px-2.5 py-1 text-xs text-neutral-200 hover:bg-neutral-700"
                        >
                          {option.name}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          actions.answerPermission(
                            CONSOLE_KEY,
                            request.requestId,
                          )
                        }
                        className="rounded border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-neutral-800 p-4">
              <textarea
                value={draft}
                onChange={(event) =>
                  actions.setDraft(CONSOLE_KEY, event.target.value)
                }
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey)
                  ) {
                    event.preventDefault();
                    handleSubmit();
                  }
                }}
                rows={3}
                disabled={!workspaceId}
                placeholder="Ask the agent to inspect the repo or use the TryCua desktop…"
                className="w-full resize-none rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs text-neutral-100 placeholder:text-neutral-600 focus:border-emerald-500/60 focus:outline-none disabled:opacity-50"
              />
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={!draft.trim() || !workspaceId}
                  className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {running ? (
                    <Send className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>{running ? "Send" : "Run"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => actions.stop(CONSOLE_KEY)}
                  disabled={!running}
                  className="flex items-center gap-1.5 rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {(view === "screen" || view === "split") && (
          <div
            className={`flex min-h-0 flex-1 flex-col ${
              view === "split" ? "border-l border-neutral-800" : ""
            }`}
          >
            <CuaScreenPane className="min-h-0 flex-1" />
          </div>
        )}
      </div>
    </div>
  );
}
