import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Loader2,
  PencilLine,
  Sparkles,
  SquareTerminal,
  XCircle,
} from "lucide-react";
import type { ChatEntry } from "#/stores/chat-store";
import { cn } from "#/utils/utils";
import { ChatMessage } from "./chat-message";
import { ActiveToolSpotlight, ToolCallRow } from "./tool-call";

export interface ChatTurn {
  id: string;
  /** The message that started the turn. */
  prompt?: ChatEntry;
  /** Everything the agent did in response, in order. */
  items: ChatEntry[];
}

export type ToolEntry = Extract<ChatEntry, { kind: "tool" }>;
export type ThoughtEntry = Extract<ChatEntry, { kind: "thought" }>;
export type IntermediateEntry = ToolEntry | ThoughtEntry;

export type ItemGroup =
  | { kind: "single"; entry: ChatEntry }
  | { kind: "activity"; id: string; entries: IntermediateEntry[] };

/**
 * Split the flat transcript into turns: one prompt plus the work it caused.
 * A turn that starts before the first prompt (an agent greeting, say) still
 * gets a card so nothing is dropped.
 */
export function groupTurns(entries: ChatEntry[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let current: ChatTurn | null = null;

  for (const entry of entries) {
    // A steer lands inside the turn that is already running; keep it there
    // instead of opening a new one.
    if (entry.kind === "user" && !entry.steering) {
      current = { id: entry.id, prompt: entry, items: [] };
      turns.push(current);
      continue;
    }
    if (!current) {
      current = { id: `turn-${entry.id}`, items: [] };
      turns.push(current);
    }
    current.items.push(entry);
  }

  return turns;
}

function isIntermediate(entry: ChatEntry): entry is IntermediateEntry {
  return entry.kind === "tool" || entry.kind === "thought";
}

/** Consecutive intermediate steps (tools + thoughts) group into one activity block. */
function groupItems(items: ChatEntry[]): ItemGroup[] {
  const groups: ItemGroup[] = [];
  for (const entry of items) {
    const previous = groups[groups.length - 1];
    if (isIntermediate(entry) && previous?.kind === "activity") {
      previous.entries.push(entry);
      continue;
    }
    if (isIntermediate(entry)) {
      groups.push({
        kind: "activity",
        id: `activity-${entry.id}`,
        entries: [entry],
      });
      continue;
    }
    groups.push({ kind: "single", entry });
  }
  return groups;
}

export interface ChatTurnProps {
  turn: ChatTurn;
  /** True while the turn is the one still streaming. */
  streaming: boolean;
  /** What to call the agent at the top of the card. */
  providerLabel: string;
  /** What the agent is doing before it has produced any output. */
  activity?: string | null;
  workspaceId?: string;
}

export type AgentTurnPhase =
  | "starting"
  | "thinking"
  | "tool_calling"
  | "processing"
  | "responding"
  | "idle_done"
  | "error";

export function getTurnPhase(
  turn: ChatTurn,
  streaming: boolean,
  activity?: string | null,
): {
  phase: AgentTurnPhase;
  label: string;
  detail?: string;
} {
  const lastItem = turn.items[turn.items.length - 1];

  if (!streaming) {
    const hasError =
      lastItem?.kind === "error" ||
      turn.items.some(
        (item) =>
          item.kind === "tool" &&
          (item.status === "failed" || (item.exitCode ?? 0) !== 0),
      );
    return {
      phase: hasError ? "error" : "idle_done",
      label: hasError ? "Failed" : "Done",
    };
  }

  if (turn.items.length === 0) {
    return {
      phase: "starting",
      label: activity?.trim() || "Starting agent…",
    };
  }

  // Check if any tool is actively running
  const runningTool = turn.items
    .filter((item): item is ToolEntry => item.kind === "tool")
    .find((tool) => tool.status === "pending" || tool.status === "in_progress");

  if (runningTool) {
    const cmd = runningTool.command ?? runningTool.title;
    return {
      phase: "tool_calling",
      label: cmd ? `$ ${cmd}` : "Running tool…",
      detail: runningTool.kindLabel || "Processing",
    };
  }

  if (lastItem?.kind === "thought") {
    return {
      phase: "thinking",
      label: "Thinking…",
      detail: "Reasoning",
    };
  }

  if (lastItem?.kind === "agent") {
    return {
      phase: "responding",
      label: "Writing response…",
    };
  }

  if (lastItem?.kind === "tool") {
    return {
      phase: "processing",
      label: "Processing next step…",
    };
  }

  return {
    phase: "starting",
    label: activity?.trim() || "Working…",
  };
}

/** One prompt and the agent's response, grouped so a turn reads as a unit. */
export function ChatTurnView({
  turn,
  streaming,
  providerLabel,
  activity,
  workspaceId,
}: ChatTurnProps) {
  const groups = groupItems(turn.items);
  const lastItem = turn.items[turn.items.length - 1];
  const turnPhase = useMemo(
    () => getTurnPhase(turn, streaming, activity),
    [turn, streaming, activity],
  );

  return (
    <div
      className="space-y-3"
      data-testid="chat-turn"
      data-turn-id={turn.id}
      data-prompt={turn.prompt?.kind === "user" ? turn.prompt.text : ""}
    >
      {turn.prompt ? <ChatMessage entry={turn.prompt} /> : null}

      {groups.length > 0 || streaming ? (
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10">
            <Bot className="h-3.5 w-3.5 text-emerald-300" aria-hidden />
          </span>

          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-medium text-neutral-300">
                {providerLabel}
              </span>
              <span className="text-neutral-700" aria-hidden>
                ·
              </span>

              {/* Rich Phase Indicator */}
              {turnPhase.phase === "thinking" ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-[10.5px] font-medium text-purple-200 shadow-sm animate-glow-purple">
                  <Sparkles
                    className="h-3 w-3 animate-pulse text-purple-400"
                    aria-hidden
                  />
                  <span>Thinking…</span>
                </span>
              ) : turnPhase.phase === "tool_calling" ? (
                <span className="inline-flex max-w-[280px] sm:max-w-[420px] items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-200 shadow-sm animate-glow-amber">
                  <SquareTerminal
                    className="h-3 w-3 shrink-0 animate-pulse text-amber-400"
                    aria-hidden
                  />
                  <span className="truncate font-mono">{turnPhase.label}</span>
                </span>
              ) : turnPhase.phase === "processing" ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-200 shadow-sm animate-pulse">
                  <Cpu className="h-3 w-3 shrink-0 text-sky-400" aria-hidden />
                  <span>Processing next step…</span>
                </span>
              ) : turnPhase.phase === "responding" ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 shadow-sm">
                  <PencilLine
                    className="h-3 w-3 shrink-0 animate-pulse text-emerald-400"
                    aria-hidden
                  />
                  <span>Writing response…</span>
                </span>
              ) : turnPhase.phase === "starting" ? (
                <span className="inline-flex items-center gap-1.5 text-neutral-400">
                  <Loader2
                    className="h-3 w-3 animate-spin text-neutral-500"
                    aria-hidden
                  />
                  <span className="truncate">{turnPhase.label}</span>
                </span>
              ) : turnPhase.phase === "error" ? (
                <span className="inline-flex items-center gap-1 font-medium text-rose-400">
                  <XCircle className="h-3 w-3 shrink-0" aria-hidden />
                  <span>Failed</span>
                </span>
              ) : (
                <span className="text-neutral-500">Done</span>
              )}
            </div>

            {groups.map((group, groupIdx) =>
              group.kind === "single" ? (
                <ChatMessage
                  key={group.entry.id}
                  entry={group.entry}
                  streaming={streaming && group.entry === lastItem}
                  workspaceId={workspaceId}
                />
              ) : (
                <ActivityGroup
                  key={group.id}
                  entries={group.entries}
                  streaming={streaming}
                  isLastGroup={groupIdx === groups.length - 1}
                  workspaceId={workspaceId}
                />
              ),
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function formatTotal(ms: number): string {
  if (ms < 1000) return "<1s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(0)}s`;
  return `${Math.floor(ms / 60_000)}m ${String(
    Math.round((ms % 60_000) / 1000),
  ).padStart(2, "0")}s`;
}

function ThoughtRow({ entry }: { entry: ThoughtEntry }) {
  const [open, setOpen] = useState(false);
  const preview =
    entry.text.trim().split("\n")[0]?.slice(0, 90) || "Thought process";

  return (
    <li className="px-3 py-1.5 transition-colors hover:bg-neutral-900/40">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center gap-2 text-left text-[11px] text-neutral-400 hover:text-neutral-200"
        aria-expanded={open}
      >
        <Sparkles className="h-3 w-3 shrink-0 text-purple-400" aria-hidden />
        <span className="font-mono text-[10px] text-purple-300/80">
          thought
        </span>
        <span className="truncate text-neutral-300">{preview}</span>
        <ChevronDown
          className={cn(
            "ml-auto h-3 w-3 shrink-0 transition-transform duration-200",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      {open ? (
        <div className="mt-2 rounded-md border border-purple-500/20 bg-purple-950/20 p-2.5 text-xs italic leading-relaxed text-purple-200/90 whitespace-pre-wrap break-words">
          {entry.text}
        </div>
      ) : null}
    </li>
  );
}

export interface ActivityGroupProps {
  entries: IntermediateEntry[];
  streaming?: boolean;
  isLastGroup?: boolean;
  workspaceId?: string;
}

/**
 * ActivityGroup: Consolidates all intermediate execution steps (tools and thoughts).
 * Only the single active step (active tool spotlight OR live reasoning card) is shown,
 * while all past/completed steps collapse into a single compact summary bar.
 */
export function ActivityGroup({
  entries,
  streaming = false,
  isLastGroup = false,
  workspaceId,
}: ActivityGroupProps) {
  const [showHistory, setShowHistory] = useState(false);

  // Locate active running tool (if any)
  const activeTool = entries.find(
    (entry): entry is ToolEntry =>
      entry.kind === "tool" &&
      (entry.status === "pending" || entry.status === "in_progress"),
  );

  // Locate active live reasoning thought (if any)
  const lastEntry = entries[entries.length - 1];
  const activeThought =
    streaming && isLastGroup && !activeTool && lastEntry?.kind === "thought"
      ? (lastEntry as ThoughtEntry)
      : null;

  // All past completed steps (excluding the currently active one)
  const completedEntries = entries.filter((e) => {
    if (activeTool && e.id === activeTool.id) return false;
    if (activeThought && e.id === activeThought.id) return false;
    return true;
  });

  const completedTools = completedEntries.filter(
    (e): e is ToolEntry => e.kind === "tool",
  );
  const completedThoughts = completedEntries.filter(
    (e): e is ThoughtEntry => e.kind === "thought",
  );

  const completedDuration = completedTools.reduce(
    (sum, entry) =>
      sum + Math.max(0, (entry.endedAt ?? Date.now()) - entry.startedAt),
    0,
  );

  const failedTools = completedTools.filter(
    (e) => e.status === "failed" || (e.exitCode != null && e.exitCode !== 0),
  );

  // Any images from completed tools to preview inline
  const completedImages = completedTools.flatMap((t) => t.images ?? []);

  return (
    <div className="my-2 space-y-2">
      {/* Consolidated Minimal Summary Bar for all past completed steps */}
      {completedEntries.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-neutral-800/70 bg-neutral-900/30">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[11px] text-neutral-400 transition-colors hover:bg-neutral-800/40 hover:text-neutral-200"
            aria-expanded={showHistory}
          >
            {failedTools.length > 0 ? (
              <XCircle
                className="h-3.5 w-3.5 shrink-0 text-rose-400"
                aria-hidden
              />
            ) : (
              <CheckCircle2
                className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                aria-hidden
              />
            )}
            <span
              className={cn(
                "font-medium",
                failedTools.length > 0 ? "text-rose-300" : "text-neutral-300",
              )}
            >
              {completedEntries.length} step
              {completedEntries.length > 1 ? "s" : ""} completed
            </span>
            {completedTools.length > 0 && completedThoughts.length > 0 ? (
              <span className="text-[10px] text-neutral-500">
                ({completedTools.length} tool
                {completedTools.length > 1 ? "s" : ""},{" "}
                {completedThoughts.length} thought
                {completedThoughts.length > 1 ? "s" : ""})
              </span>
            ) : null}
            {completedDuration > 0 ? (
              <>
                <span className="text-neutral-600">·</span>
                <span className="font-mono text-[10px] text-neutral-500">
                  {formatTotal(completedDuration)}
                </span>
              </>
            ) : null}
            <span className="ml-auto flex items-center gap-1 text-[10px] text-neutral-500">
              {showHistory ? "Hide steps" : "View steps"}
              <ChevronDown
                className={cn(
                  "h-3 w-3 transition-transform duration-200",
                  showHistory && "rotate-180",
                )}
                aria-hidden
              />
            </span>
          </button>

          {/* Collapsible history of past steps */}
          {showHistory ? (
            <ul className="max-h-80 divide-y divide-neutral-800/40 overflow-y-auto border-t border-neutral-800/60 bg-neutral-950/40">
              {completedEntries.map((entry) =>
                entry.kind === "tool" ? (
                  <ToolCallRow key={entry.id} entry={entry} />
                ) : (
                  <ThoughtRow key={entry.id} entry={entry} />
                ),
              )}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* Active Running Tool Spotlight */}
      {activeTool ? <ActiveToolSpotlight entry={activeTool} /> : null}

      {/* Active Live Reasoning Thought */}
      {activeThought ? (
        <ChatMessage
          entry={activeThought}
          streaming={true}
          workspaceId={workspaceId}
        />
      ) : null}

      {/* In-between steps indicator while turn is streaming but no tool/thought is active yet */}
      {streaming &&
      isLastGroup &&
      !activeTool &&
      !activeThought &&
      completedEntries.length > 0 ? (
        <div className="flex items-center gap-2 py-1 text-xs text-neutral-400">
          <Loader2
            className="h-3 w-3 animate-spin text-amber-400"
            aria-hidden
          />
          <span className="text-[11px] text-neutral-400">
            Processing next step…
          </span>
        </div>
      ) : null}

      {/* If all steps finished and history is closed, but images were returned, show thumbnails */}
      {!activeTool &&
      !activeThought &&
      !showHistory &&
      completedImages.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {completedTools
            .filter((t) => t.images?.length)
            .map((tool) => (
              <ToolCallRow key={`img-preview-${tool.id}`} entry={tool} />
            ))}
        </div>
      ) : null}
    </div>
  );
}

/** Error boundary to prevent a malformed turn from crashing the entire chat view. */
export class TurnErrorBoundary extends Component<
  { children: ReactNode; fallbackPrompt?: string },
  { hasError: boolean; error: Error | null }
> {
  state: { hasError: boolean; error: Error | null } = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Chat turn render error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="my-2 rounded-lg border border-rose-500/30 bg-rose-950/20 p-3 text-xs text-rose-200">
          <p className="font-medium text-rose-300">
            Unable to display this turn properly.
          </p>
          <p className="mt-1 font-mono text-[10px] text-rose-400/80">
            {this.state.error?.message ?? "An error occurred during render."}
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

// Backward-compatible alias
export const ToolGroup = ActivityGroup;
