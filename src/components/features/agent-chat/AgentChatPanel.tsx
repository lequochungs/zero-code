import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronDown,
  Compass,
  FileSearch,
  FlaskConical,
  FolderOpen,
  GitBranch,
  GitCompare,
  MessageSquarePlus,
  PanelRight,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useProviders } from "#/api/providers";
import type { WorkspaceSummary } from "#/api/workspaces";
import { useChatStore } from "#/stores/chat-store";
import { useShellStore } from "#/stores/shell-store";
import type { AgentProviderId } from "#/workflow/core/agent-protocol";
import { cn } from "#/utils/utils";
import { ChatComposer } from "./chat-composer";
import { ChatTurnView, groupTurns } from "./chat-turn";
import { PermissionCard } from "./permission-card";
import { SessionSettings } from "./session-settings";

export interface AgentChatPanelProps {
  workspace: WorkspaceSummary;
  /** Whether the workspace panel is visible (toggle in the header). */
  panelOpen?: boolean;
  onTogglePanel?: () => void;
  className?: string;
}

const SUGGESTIONS = [
  { label: "Give me a tour of this repo", icon: Compass },
  { label: "Run the tests and fix what fails", icon: FlaskConical },
  { label: "Review my uncommitted changes", icon: GitCompare },
  { label: "Where is the entry point?", icon: FileSearch },
];

function providerLabel(provider: AgentProviderId): string {
  if (provider === "simulate") return "Simulated";
  return provider === "agy" ? "AGY" : "Codex";
}

function StatusPill({
  running,
  waiting,
}: {
  running: boolean;
  waiting: number;
}) {
  if (waiting > 0) {
    return (
      <span
        aria-label="Needs you"
        title="Needs you"
        className="flex shrink-0 items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-200"
      >
        <ShieldAlert className="h-3 w-3" aria-hidden />
        <span className="hidden @[24rem]/composer:inline">Needs you</span>
      </span>
    );
  }
  if (running) {
    return (
      <span
        aria-label="Working"
        title="Working"
        className="flex shrink-0 items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
      >
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
        <span className="hidden @[24rem]/composer:inline">Working</span>
      </span>
    );
  }
  return null;
}

/**
 * Chat with the agent for one workspace.
 *
 * Messages live in a store keyed by workspace id, so switching workspaces
 * keeps the other conversation — including a running turn — alive.
 */
export function AgentChatPanel({
  workspace,
  panelOpen = true,
  onTogglePanel,
  className,
}: AgentChatPanelProps) {
  const activeKey = useChatStore(
    (state) => state.activeConversation[workspace.id] ?? workspace.id,
  );
  const session = useChatStore((state) => state.sessions[activeKey]);
  const ensure = useChatStore((state) => state.ensure);
  const llmProviders = useProviders();
  const loadConfig = useChatStore((state) => state.loadConfig);
  const markSeen = useChatStore((state) => state.markSeen);
  const toggleSidebar = useShellStore((state) => state.toggleSidebar);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  // The prompt that owns the top of the viewport, shown as a sticky bar while
  // its own bubble is scrolled out of sight.
  const [pinned, setPinned] = useState<{ id: string; text: string } | null>(
    null,
  );
  const lastPinned = useRef<{ id: string; text: string } | null>(null);
  if (pinned) lastPinned.current = pinned;

  useEffect(() => {
    ensure(activeKey, workspace.id);
  }, [ensure, activeKey, workspace.id]);

  const entries = session?.entries ?? [];
  const permissions = session?.permissions ?? [];
  const running = session?.running ?? false;
  const draft = session?.draft ?? "";
  const draftAttachments = session?.draftAttachments ?? [];
  const provider = session?.provider ?? "codex";
  const turns = useMemo(() => groupTurns(entries), [entries]);
  const streamingTurnId =
    running && turns.length > 0 ? turns[turns.length - 1].id : null;
  const empty = entries.length === 0 && permissions.length === 0 && !running;
  const configOptions = session?.configOptions ?? [];
  const config = session?.config ?? {};

  // Ask the agent for its model list early, so the picker works on turn one.
  useEffect(() => {
    loadConfig(activeKey, session?.provider ?? "codex");
  }, [
    loadConfig,
    activeKey,
    session?.provider,
    session?.config.__llm_provider,
  ]);
  useEffect(() => {
    const refresh = () => loadConfig(activeKey, provider, true);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [loadConfig, activeKey, provider]);
  // Once a turn exists the provider is fixed for the thread.
  const started = !empty || Boolean(session?.sessionId);
  const llmProviderId =
    config.__llm_provider ??
    (started ? "native" : (llmProviders.default_provider ?? "native"));
  const llmProvider = llmProviders.providers.find(
    (p) => p.id === llmProviderId,
  );
  const modelOption = configOptions.find((o) => o.category === "model");
  const modelValue = modelOption
    ? (config[modelOption.id] ?? String(modelOption.currentValue ?? ""))
    : (config.model ?? "");
  const engineModel = modelOption?.options.find((m) => m.value === modelValue);
  const registryModel = llmProvider?.models.find(
    (m) =>
      m.id === modelValue ||
      m.id === engineModel?.name ||
      m.name === engineModel?.name,
  );
  const modelKey = (providerId: string, model: string) =>
    JSON.stringify([providerId, model]);
  const combinedModels = started
    ? (modelOption?.options ?? []).map((m) => ({
        ...m,
        value: modelKey(llmProviderId, m.value),
        name: `${llmProvider?.name ?? "Engine"} · ${
          llmProvider?.models.find(
            (model) =>
              model.id === m.value ||
              model.id === m.name ||
              model.name === m.name,
          )?.name ?? m.name
        }`,
      }))
    : [
        ...(llmProviderId === "native" && modelOption?.options.length
          ? modelOption.options.map((m) => ({
              ...m,
              value: modelKey("native", m.value),
              name: `Engine · ${m.name}`,
            }))
          : [
              {
                value: modelKey("native", ""),
                name: "Engine configuration",
              },
            ]),
        ...llmProviders.providers.flatMap((p) =>
          p.models.map((m) => ({
            value: modelKey(p.id, m.id),
            name: `${p.name} · ${m.name}`,
          })),
        ),
      ];
  const combinedSelection = modelKey(
    llmProviderId,
    started ? modelValue : (registryModel?.id ?? modelValue),
  );
  const combinedLabel = `${
    llmProvider?.name ?? (llmProviderId === "native" ? "Engine" : llmProviderId)
  } · ${(registryModel?.name ?? engineModel?.name ?? config.__model_name ?? modelValue) || "Default"}`;

  const updatePinned = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const top = node.getBoundingClientRect().top;
    let owner: HTMLElement | null = null;
    for (const turn of node.querySelectorAll<HTMLElement>("[data-turn-id]")) {
      if (turn.getBoundingClientRect().top <= top + 8) owner = turn;
      else break;
    }
    const bubble = owner?.querySelector<HTMLElement>(
      '[data-testid="chat-user-message"]',
    );
    // Show the bar only once the real bubble has left the top edge.
    if (
      !owner ||
      !bubble ||
      bubble.getBoundingClientRect().bottom > top + 8 ||
      !owner.dataset.prompt
    ) {
      setPinned(null);
      return;
    }
    const next = {
      id: owner.dataset.turnId ?? "",
      text: owner.dataset.prompt,
    };
    setPinned((current) =>
      current?.id === next.id && current.text === next.text ? current : next,
    );
  }, []);

  const scrollToTurn = (id: string | undefined) => {
    if (!id) return;
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-turn-id="${id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior });
    setAtBottom(true);
  };

  // Follow the conversation while the user stays near the bottom.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !atBottom) return;
    node.scrollTop = node.scrollHeight;
  }, [entries, permissions, atBottom]);

  // A finished turn is only "read" once its last message is actually on
  // screen: the panel is open, the tab and window have focus, and the
  // transcript is scrolled to the end.
  useEffect(() => {
    if (!atBottom || running) return undefined;
    if (session?.completedAt == null) return undefined;
    if (session.seenAt != null && session.seenAt >= session.completedAt) {
      return undefined;
    }
    const mark = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        return;
      }
      markSeen(activeKey);
    };
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [
    atBottom,
    running,
    markSeen,
    session?.completedAt,
    session?.seenAt,
    activeKey,
  ]);

  // The transcript grows as chunks stream in; keep the pinned bar honest.
  useEffect(() => {
    const frame = requestAnimationFrame(updatePinned);
    return () => cancelAnimationFrame(frame);
  }, [entries, permissions, updatePinned]);

  // Resizing = re-wrapping, so a turn that was above the fold may come back.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updatePinned);
    observer.observe(node);
    return () => observer.disconnect();
  }, [updatePinned]);

  const actions = useChatStore.getState();

  const submit = () => {
    const current = useChatStore.getState().sessions[activeKey];
    if (!current) return;
    const text = current.draft.trim();
    if (!text && current.draftAttachments.length === 0) return;
    if (current.sessionId) {
      actions.send(activeKey, text, current.draftAttachments);
    } else {
      actions.start(activeKey, text, current.draftAttachments);
    }
    scrollToBottom();
  };

  const startNewChat = () => {
    actions.startNew(workspace.id);
    scrollToBottom("auto");
  };

  return (
    <section
      className={cn(
        "flex min-h-0 flex-col bg-neutral-950 text-neutral-200",
        className,
      )}
    >
      <header className="flex items-center gap-2 border-b border-neutral-800 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {/* On a phone the rail is gone, so the workspace name is the way
              into the workspace/conversation drawer. */}
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={`Switch workspace (current: ${workspace.name})`}
            className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg lg:hidden"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-neutral-800 bg-neutral-900/60">
              <FolderOpen className="size-3.5 text-emerald-300" aria-hidden />
            </span>
            <span className="min-w-0 truncate text-sm font-semibold text-neutral-100">
              {workspace.name}
            </span>
            <ChevronDown
              className="size-3.5 shrink-0 text-neutral-500"
              aria-hidden
            />
          </button>
          <h1 className="hidden truncate text-sm font-semibold text-neutral-100 lg:block">
            {workspace.name}
          </h1>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={startNewChat}
            disabled={empty}
            title="Start a new chat in this folder"
            aria-label="Start a new chat in this folder"
            className="flex cursor-pointer items-center gap-1.5 rounded-md border border-neutral-800 px-2 py-1 text-[11px] text-neutral-300 hover:border-neutral-700 hover:bg-neutral-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">New chat</span>
          </button>

          {onTogglePanel ? (
            <button
              type="button"
              onClick={onTogglePanel}
              aria-pressed={panelOpen}
              aria-label={
                panelOpen ? "Hide workspace panel" : "Show workspace panel"
              }
              title={
                panelOpen ? "Hide workspace panel" : "Show workspace panel"
              }
              className={cn(
                "flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border md:h-[26px] md:w-[26px]",
                panelOpen
                  ? "border-neutral-700 bg-neutral-800 text-neutral-100"
                  : "border-neutral-800 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200",
              )}
            >
              <PanelRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 z-20 px-3 pt-2 transition-all duration-300 ease-out sm:px-4",
            pinned ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0",
          )}
          aria-hidden={!pinned}
        >
          {/* Frosted shelf: content dissolves under the chip instead of
              butting up against it. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-20 bg-gradient-to-b from-neutral-950 via-neutral-950/85 to-transparent" />
          <div className="mx-auto w-full max-w-3xl">
            <button
              type="button"
              onClick={() => scrollToTurn(pinned?.id)}
              tabIndex={pinned ? 0 : -1}
              title="Jump to this prompt"
              className="pointer-events-auto flex w-full cursor-pointer items-center gap-2 rounded-xl border border-neutral-800/80 bg-neutral-900/70 px-3 py-1.5 text-left shadow-[0_8px_24px_-8px_rgba(0,0,0,0.9)] backdrop-blur-md transition-colors hover:border-neutral-700 hover:bg-neutral-900/90 active:scale-[0.995]"
            >
              <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-sky-300 uppercase">
                You
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-neutral-300">
                {lastPinned.current?.text ?? ""}
              </span>
              <ArrowUp
                className="h-3 w-3 shrink-0 text-neutral-500"
                aria-hidden
              />
            </button>
          </div>
        </div>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const node = event.currentTarget;
            const distance =
              node.scrollHeight - node.scrollTop - node.clientHeight;
            setAtBottom(distance < 80);
            updatePinned();
          }}
          className="h-full overflow-y-auto px-3 py-4 sm:px-4 sm:py-5"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
            {empty ? (
              <EmptyState
                workspace={workspace}
                onPick={(text) => actions.setDraft(activeKey, text)}
              />
            ) : null}

            {turns.map((turn) => (
              <ChatTurnView
                key={turn.id}
                turn={turn}
                streaming={turn.id === streamingTurnId}
                providerLabel={providerLabel(provider)}
                activity={session?.activity}
                workspaceId={workspace.id}
              />
            ))}

            {permissions.map((request) => (
              <PermissionCard
                key={request.requestId}
                request={request}
                onAnswer={(requestId, optionId) =>
                  actions.answerPermission(activeKey, requestId, optionId)
                }
              />
            ))}

            {running && streamingTurnId === null ? (
              <p className="flex items-center gap-2 text-[11px] text-neutral-500">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                {session?.activity ?? "Working…"}
              </p>
            ) : null}
          </div>
        </div>

        {!atBottom ? (
          <button
            type="button"
            onClick={() => scrollToBottom()}
            className="absolute right-4 bottom-4 flex cursor-pointer items-center gap-1.5 rounded-full border border-neutral-700 bg-neutral-900/90 px-3 py-1.5 text-[11px] text-neutral-200 shadow-lg backdrop-blur hover:bg-neutral-800"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            Jump to latest
          </button>
        ) : null}
      </div>

      {session?.configError ? (
        <p role="alert" className="px-4 py-2 text-xs text-rose-300">
          {session.configError}
        </p>
      ) : null}
      <ChatComposer
        controls={
          <>
            <SessionSettings
              options={configOptions}
              config={config}
              models={session?.models ?? []}
              loading={session?.configStatus === "loading"}
              provider={provider}
              modelChoices={
                provider !== "simulate" ? combinedModels : undefined
              }
              modelSelection={
                provider !== "simulate" ? combinedSelection : undefined
              }
              modelLabel={provider !== "simulate" ? combinedLabel : undefined}
              onSelectModel={
                provider !== "simulate"
                  ? (value) => {
                      const [providerId, modelId] = JSON.parse(value) as [
                        string,
                        string,
                      ];
                      const choice = llmProviders.providers
                        .find((p) => p.id === providerId)
                        ?.models.find((m) => m.id === modelId);
                      if (
                        providerId === llmProviderId &&
                        !session?.configError
                      ) {
                        const engineChoice = modelOption?.options.find(
                          (m) =>
                            m.value === modelId ||
                            m.name === modelId ||
                            m.name === choice?.name,
                        );
                        if (engineChoice) return engineChoice.value;
                      }
                      actions.selectProviderModel(
                        activeKey,
                        providerId,
                        modelId,
                        choice?.name,
                      );
                      return undefined;
                    }
                  : undefined
              }
              onChange={(configId, value) =>
                actions.setConfig(activeKey, configId, value)
              }
              onClear={(configId) => actions.clearConfig(activeKey, configId)}
            />

            {started ? (
              <span
                title="Agent provider for this conversation"
                className="flex shrink-0 items-center rounded-md border border-neutral-800 bg-neutral-900/60 px-2 py-1 text-[11px] text-neutral-400"
              >
                {providerLabel(provider)}
              </span>
            ) : (
              <select
                value={provider}
                onChange={(event) =>
                  actions.setProvider(
                    activeKey,
                    event.target.value as AgentProviderId,
                  )
                }
                aria-label="Agent provider"
                title="Agent provider"
                className="max-w-20 shrink-0 cursor-pointer rounded-md border border-neutral-800 bg-neutral-900/60 px-1.5 py-1 text-[11px] text-neutral-300 hover:border-neutral-700"
              >
                <option value="codex">Codex</option>
                <option value="agy">AGY</option>
                <option value="simulate">Simulated</option>
              </select>
            )}
            {workspace.branch ? (
              <span
                title={workspace.branch}
                className="hidden max-w-28 min-w-0 items-center gap-1 rounded-md border border-neutral-800 bg-neutral-900/60 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400 @[28rem]/composer:flex"
              >
                <GitBranch className="h-3 w-3 shrink-0" aria-hidden />
                <span className="truncate">{workspace.branch}</span>
              </span>
            ) : null}
            <StatusPill running={running} waiting={permissions.length} />
            {session && !session.connected ? (
              <button
                type="button"
                onClick={() => actions.reconnect(activeKey)}
                title="The socket to the agent dropped. Click to attach again."
                aria-label="Reconnect"
                className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/20"
              >
                <RefreshCw className="size-3" aria-hidden />
                <span className="hidden @[28rem]/composer:inline">
                  Reconnect
                </span>
              </button>
            ) : null}
          </>
        }
        value={draft}
        onChange={(value) => actions.setDraft(activeKey, value)}
        onSubmit={submit}
        onStop={() => actions.stop(activeKey)}
        running={running}
        disabled={
          !started &&
          (session?.configStatus === "loading" || Boolean(session?.configError))
        }
        attachments={draftAttachments}
        onAddAttachments={(attachments) =>
          actions.addDraftAttachments(activeKey, attachments)
        }
        onRemoveAttachment={(attachmentId) =>
          actions.removeDraftAttachment(activeKey, attachmentId)
        }
        placeholder={
          running
            ? "Send more while the agent works…"
            : session?.sessionId
              ? "Reply to the agent…"
              : `Ask ${providerLabel(provider)} about ${workspace.name}…`
        }
      />
    </section>
  );
}

function EmptyState({
  workspace,
  onPick,
}: {
  workspace: WorkspaceSummary;
  onPick: (text: string) => void;
}) {
  return (
    <div className="mx-auto mt-4 w-full max-w-2xl sm:mt-6">
      <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10">
            <Bot className="h-5 w-5 text-emerald-300" aria-hidden />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-neutral-100">
              Work on {workspace.name}
            </h1>
            <p className="mt-1 flex items-center gap-1 truncate font-mono text-[10px] text-neutral-500">
              {workspace.branch ? (
                <>
                  <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden />
                  <span className="shrink-0">{workspace.branch} ·</span>
                </>
              ) : null}
              <span className="truncate">{workspace.path}</span>
            </p>
          </div>
        </div>

        <p className="mt-3 text-xs leading-5 text-neutral-400">
          The agent runs inside this folder: it reads files, runs commands and
          edits code. Ask for anything, or start with one of these.
        </p>

        <div className="mt-3 grid gap-1.5">
          {SUGGESTIONS.map(({ label, icon: Icon }) => (
            <button
              key={label}
              type="button"
              onClick={() => onPick(label)}
              className="flex cursor-pointer items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-950/50 px-3 py-2 text-left text-xs text-neutral-300 hover:border-emerald-500/40 hover:text-neutral-100"
            >
              <Icon
                className="h-3.5 w-3.5 shrink-0 text-emerald-300/80"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Shown when the registry has no workspaces yet. */
export function NoWorkspace({ onAdd }: { onAdd: () => void }) {
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center justify-center bg-neutral-950 px-6 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-900">
        <Bot className="h-7 w-7 text-neutral-500" aria-hidden />
      </span>
      <h1 className="mt-5 text-lg font-semibold text-neutral-100">
        Add your first workspace
      </h1>
      <p className="mt-2 max-w-sm text-xs leading-5 text-neutral-500">
        A workspace is one folder on this machine. The agent, file tree and
        terminal all work inside it, and you can keep several open at once.
      </p>
      <button
        type="button"
        onClick={onAdd}
        className="mt-5 cursor-pointer rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-neutral-950 hover:bg-emerald-400"
      >
        Choose a folder
      </button>
    </section>
  );
}
