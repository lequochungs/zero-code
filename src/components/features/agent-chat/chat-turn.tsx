import { useState } from "react";
import { Bot, ChevronDown, Loader2, Wrench } from "lucide-react";
import type { ChatEntry } from "#/stores/chat-store";
import { cn } from "#/utils/utils";
import { ChatMessage } from "./chat-message";
import { ToolCallRow } from "./tool-call";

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
  // Nothing has been emitted yet, so the store's activity string is the most
  // specific thing we can say ("Starting codex…", "Opening conversation…").
  const starting = streaming && turn.items.length === 0;
  const status = streaming
    ? starting
      ? activity?.trim() || "Working…"
      : "Working…"
    : lastItem?.kind === "error"
      ? "Failed"
      : "Done";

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
            <div className="flex items-center gap-1.5 text-[11px]">
              <span className="font-medium text-neutral-300">
                {providerLabel}
              </span>
              <span className="text-neutral-700" aria-hidden>
                ·
              </span>
              <span
                className={cn(
                  "flex items-center gap-1.5",
                  streaming ? "text-amber-300" : "text-neutral-500",
                )}
              >
                {streaming ? (
                  <>
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
                    <span className="truncate">{status}</span>
                  </>
                ) : (
                  status
                )}
              </span>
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

/** Steps kept visible before the list folds — a long turn stays readable. */
const VISIBLE_STEPS = 4;

function formatTotal(ms: number): string {
  if (ms < 1000) return "<1s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(0)}s`;
  return `${Math.floor(ms / 60_000)}m ${String(
    Math.round((ms % 60_000) / 1000),
  ).padStart(2, "0")}s`;
}

/**
 * Every tool call of a turn, newest last. Long runs fold to the last few
 * steps so the transcript does not grow without bound; each row expands to
 * the command, its output and the files it touched.
 */
export function ToolGroup({
  entries,
}: {
  entries: Extract<ChatEntry, { kind: "tool" }>[];
}) {
  const [expanded, setExpanded] = useState(false);
  const tail = entries.slice(-VISIBLE_STEPS);
  const visible = expanded
    ? entries
    : entries.filter(
        (entry) => tail.includes(entry) || Boolean(entry.images?.length),
      );
  const hidden = Math.max(0, entries.length - visible.length);
  const running = entries.some(
    (entry) => entry.status === "pending" || entry.status === "in_progress",
  );
  const total = entries.reduce(
    (sum, entry) =>
      sum + Math.max(0, (entry.endedAt ?? Date.now()) - entry.startedAt),
    0,
  );

  return (
    <div className="overflow-hidden rounded-lg border border-neutral-800/70 bg-neutral-900/30">
      <div className="flex items-center gap-1.5 border-b border-neutral-800/60 px-2.5 py-1 text-[10px] tracking-wide text-neutral-500 uppercase">
        <Wrench className="h-3 w-3" aria-hidden />
        <span>
          {entries.length} step{entries.length === 1 ? "" : "s"}
        </span>
        <span className="text-neutral-700" aria-hidden>
          ·
        </span>
        <span className="normal-case">{formatTotal(total)}</span>
        {running ? (
          <Loader2
            className="ml-auto h-3 w-3 animate-spin text-amber-300"
            aria-hidden
          />
        ) : null}
      </div>

      {hidden > 0 && !expanded ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex w-full cursor-pointer items-center gap-1 border-b border-neutral-800/50 px-2.5 py-1 text-[10px] text-neutral-500 hover:bg-neutral-800/40 hover:text-neutral-300"
        >
          <ChevronDown className="h-3 w-3" aria-hidden />
          Show {hidden} earlier step{hidden === 1 ? "" : "s"}
        </button>
      ) : null}

      <ul className="divide-y divide-neutral-800/40">
        {visible.map((entry) => (
          <ToolCallRow key={entry.id} entry={entry} />
        ))}
      </ul>
    </div>
  );
}
