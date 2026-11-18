import { useMemo, useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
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

type ToolEntry = Extract<ChatEntry, { kind: "tool" }>;

type ItemGroup =
  | { kind: "single"; entry: ChatEntry }
  | { kind: "tools"; id: string; entries: ToolEntry[] };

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

/** Consecutive tool calls read as one block, not as separate messages. */
function groupItems(items: ChatEntry[]): ItemGroup[] {
  const groups: ItemGroup[] = [];
  for (const entry of items) {
    const previous = groups[groups.length - 1];
    if (entry.kind === "tool" && previous?.kind === "tools") {
      previous.entries.push(entry);
      continue;
    }
    if (entry.kind === "tool") {
      groups.push({ kind: "tools", id: `tools-${entry.id}`, entries: [entry] });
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
      phase: "tool_calling",
      label: "Processing result…",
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

            {groups.map((group) =>
              group.kind === "single" ? (
                <ChatMessage
                  key={group.entry.id}
                  entry={group.entry}
                  streaming={streaming && group.entry === lastItem}
                  workspaceId={workspaceId}
                />
              ) : (
                <ToolGroup key={group.id} entries={group.entries} />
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

/**
 * ToolGroup: Focuses strictly on the active running tool (spotlight view)
 * and collapses completed/past tools into a clean, minimal summary bar.
 */
export function ToolGroup({
  entries,
}: {
  entries: Extract<ChatEntry, { kind: "tool" }>[];
}) {
  const [showHistory, setShowHistory] = useState(false);

  // Locate the single active tool that is currently executing
  const activeTool = entries.find(
    (entry) => entry.status === "pending" || entry.status === "in_progress",
  );

  // All past completed tools (excluding the active one)
  const completedTools = activeTool
    ? entries.filter((e) => e.id !== activeTool.id)
    : entries;

  const total = entries.reduce(
    (sum, entry) =>
      sum + Math.max(0, (entry.endedAt ?? Date.now()) - entry.startedAt),
    0,
  );

  const completedDuration = completedTools.reduce(
    (sum, entry) =>
      sum + Math.max(0, (entry.endedAt ?? Date.now()) - entry.startedAt),
    0,
  );

  // Any images from completed tools to preview inline
  const completedImages = completedTools.flatMap((t) => t.images ?? []);

  return (
    <div className="my-2 space-y-2">
      {/* Completed Tools Minimal Summary Pill */}
      {completedTools.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-neutral-800/70 bg-neutral-900/30">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[11px] text-neutral-400 transition-colors hover:bg-neutral-800/40 hover:text-neutral-200"
            aria-expanded={showHistory}
          >
            <CheckCircle2
              className="h-3.5 w-3.5 shrink-0 text-emerald-400"
              aria-hidden
            />
            <span className="font-medium text-neutral-300">
              {completedTools.length} step{completedTools.length > 1 ? "s" : ""}{" "}
              completed
            </span>
            <span className="text-neutral-600">·</span>
            <span className="font-mono text-[10px] text-neutral-500">
              {formatTotal(completedDuration || total)}
            </span>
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

          {/* Collapsible history of past tool rows */}
          {showHistory ? (
            <ul className="divide-y divide-neutral-800/40 border-t border-neutral-800/60 bg-neutral-950/40">
              {completedTools.map((entry) => (
                <ToolCallRow key={entry.id} entry={entry} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* Active Running Tool Spotlight */}
      {activeTool ? <ActiveToolSpotlight entry={activeTool} /> : null}

      {/* If all tools finished and history is closed, but images were returned, show thumbnails */}
      {!activeTool && !showHistory && completedImages.length > 0 ? (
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
