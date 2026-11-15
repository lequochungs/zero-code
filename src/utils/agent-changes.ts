import type { ChatEntry } from "#/stores/chat-store";

/** How a file changed while the agent worked. */
export type AgentChangeStatus = "A" | "M" | "D";

/** One file the agent edited, with the content before and after. */
export interface AgentFileChange {
  /** Workspace-relative path when the workspace root is known. */
  path: string;
  status: AgentChangeStatus;
  /** Content before the agent's first edit in scope. */
  original: string;
  /** Content after the agent's last edit in scope. */
  modified: string;
  /** Tool calls that touched this file. */
  edits: number;
  /**
   * False when a tool only reported the path it touched (no inline diff was
   * streamed), so there is nothing to render side by side.
   */
  hasDiff: boolean;
}

/** `turn` is the newest prompt and the work it caused; `session` is everything. */
export type AgentChangeScope = "turn" | "session";

export interface CollectAgentChangesOptions {
  scope: AgentChangeScope;
  /** Absolute workspace root, so paths read the way git reports them. */
  workspacePath?: string;
}

/** Trim the workspace root off an absolute path; leave anything else alone. */
function relativeTo(path: string, root: string | undefined): string {
  if (!root) return path;
  const base = root.replace(/[\\/]+$/, "");
  if (!base) return path;
  if (path.startsWith(`${base}/`) || path.startsWith(`${base}\\`)) {
    return path.slice(base.length + 1);
  }
  return path;
}

/**
 * Index right after the prompt that opened the newest turn.
 *
 * A steering message lands inside the turn that is already running, so it
 * does not open a new one.
 */
export function turnStartIndex(entries: ChatEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.kind === "user" && !entry.steering) return index + 1;
  }
  return 0;
}

type ToolEntry = Extract<ChatEntry, { kind: "tool" }>;

function isDeletion(entry: ToolEntry): boolean {
  return entry.kindLabel === "delete" || /^delete\b/i.test(entry.title);
}

/**
 * Results are derived from an immutable entry list, so two subscribers (the
 * tab badge and the list itself) can share one pass per transcript update.
 */
const cache = new WeakMap<ChatEntry[], Map<string, AgentFileChange[]>>();

function collect(
  entries: ChatEntry[],
  { scope, workspacePath }: CollectAgentChangesOptions,
): AgentFileChange[] {
  const key = `${scope}:${workspacePath ?? ""}`;
  const cachedByEntries = cache.get(entries);
  const cached = cachedByEntries?.get(key);
  if (cached) return cached;

  // Keyed by the path exactly as the agent reported it (usually absolute);
  // `AgentFileChange.path` is only the display form.
  const found = new Map<string, AgentFileChange>();
  const add = (rawPath: string, change: AgentFileChange) =>
    found.set(rawPath, change);

  const start = scope === "turn" ? turnStartIndex(entries) : 0;

  for (let index = start; index < entries.length; index += 1) {
    const entry = entries[index];
    // A failed call did not apply its edit, so it changed nothing.
    if (entry.kind !== "tool" || entry.status === "failed") continue;

    if (isDeletion(entry)) {
      const diffs = entry.diffs ?? [];
      const paths = new Set([
        ...(entry.paths ?? []),
        ...diffs.map((diff) => diff.path),
      ]);
      const oldText = diffs[0]?.oldText ?? "";
      for (const path of paths) {
        const existing = found.get(path);
        if (existing) {
          existing.status = "D";
          existing.modified = "";
          existing.edits += 1;
          continue;
        }
        add(path, {
          path: relativeTo(path, workspacePath),
          status: "D",
          original: oldText,
          modified: "",
          edits: 1,
          hasDiff: diffs.length > 0,
        });
      }
      continue;
    }

    for (const diff of entry.diffs ?? []) {
      const existing = found.get(diff.path);
      if (!existing) {
        add(diff.path, {
          path: relativeTo(diff.path, workspacePath),
          // ACP omits `oldText` when the tool created the file.
          status: diff.oldText === undefined ? "A" : "M",
          original: diff.oldText ?? "",
          modified: diff.newText,
          edits: 1,
          hasDiff: true,
        });
        continue;
      }
      // Keep the oldest "before" and the newest "after": consecutive edits
      // then read as one net change for the turn.
      existing.modified = diff.newText;
      existing.hasDiff = true;
      existing.edits += 1;
      if (existing.status === "A") existing.original = "";
    }

    // Tools that edit without streaming a diff only report locations.
    if (!entry.diffs?.length) {
      for (const path of entry.paths ?? []) {
        const existing = found.get(path);
        if (existing) {
          existing.edits += 1;
          continue;
        }
        add(path, {
          path: relativeTo(path, workspacePath),
          status: "M",
          original: "",
          modified: "",
          edits: 1,
          hasDiff: false,
        });
      }
    }
  }

  const changes = [...found.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
  const perScope = cachedByEntries ?? new Map<string, AgentFileChange[]>();
  perScope.set(key, changes);
  cache.set(entries, perScope);
  return changes;
}

/** Every file the agent edited in the requested scope, in path order. */
export function collectAgentChanges(
  entries: ChatEntry[],
  options: CollectAgentChangesOptions,
): AgentFileChange[] {
  if (entries.length === 0) return [];
  return collect(entries, options);
}
