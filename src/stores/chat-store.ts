import { create } from "zustand";
import { fetchAgentConfig } from "../api/agent-config";
import {
  fetchChatConversation,
  fetchChatMessages,
  type ChatMessageDetail,
} from "../api/workspaces";
import type {
  AgentClientMessage,
  AgentConfigOption,
  AgentModelOption,
  AgentPermissionRequestMessage,
  AgentPromptAttachment,
  AgentProviderId,
  AgentSessionSummary,
  AgentServerMessage,
} from "../workflow/core/agent-protocol";

export interface ToolDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export interface ToolImage {
  mimeType: string;
  dataUrl: string;
}

/** What the transcript keeps after sending: metadata plus an image preview. */
export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  previewUrl?: string;
}

export type ChatEntry =
  | {
      id: string;
      kind: "user";
      text: string;
      steering?: boolean;
      attachments?: ChatAttachment[];
    }
  | { id: string; kind: "agent"; text: string }
  | { id: string; kind: "thought"; text: string }
  | {
      id: string;
      kind: "tool";
      toolCallId: string;
      title: string;
      status: string;
      kindLabel?: string;
      /** Command line for `execute` calls. */
      command?: string;
      cwd?: string;
      /** Captured output (terminal deltas, text content blocks). */
      output?: string;
      exitCode?: number | null;
      /** Files the call touched. */
      paths?: string[];
      diffs?: ToolDiff[];
      /** Images returned by MCP or tool content blocks. */
      images?: ToolImage[];
      rawInput?: unknown;
      rawOutput?: unknown;
      startedAt: number;
      endedAt?: number;
    }
  | { id: string; kind: "error"; text: string };

export interface ChatSession {
  workspaceId: string;
  provider: AgentProviderId;
  draft: string;
  draftAttachments: AgentPromptAttachment[];
  connected: boolean;
  running: boolean;
  /** Human-readable current step, e.g. "Starting Codex…". */
  activity: string | null;
  sessionId: string | null;
  entries: ChatEntry[];
  /** Outgoing text awaiting an optional ACP user-message echo. */
  pendingUserEchoes: string[];
  permissions: AgentPermissionRequestMessage[];
  /** Settings the agent exposes for this thread (model, reasoning effort…). */
  configOptions: AgentConfigOption[];
  /** Every model×effort pair the agent accepts (reasoning differs per model). */
  models: AgentModelOption[];
  /** True when the engine approves tool requests without asking. */
  autoApprove: boolean;
  /** Current selection by option id; sent with the start and on change. */
  config: Record<string, string>;
  configStatus: "idle" | "loading" | "ready";
  configError?: string;
  /**
   * Which provider produced `configOptions`/`models`. Every agent advertises
   * its own model ids and option ids (`reasoning_effort` vs `thought_level`),
   * so the picker must never show one agent's catalogue under another.
   */
  catalogProvider: string | null;
  /** Conversations the agent already stores for this workspace. */
  history: AgentSessionSummary[];
  historyStatus: "idle" | "loading" | "ready" | "error";
  historyError?: string;
  /** Session being reopened; cleared once the agent replays it. */
  resuming: string | null;
  /** When the last turn finished, so the sidebar can flag a fresh answer. */
  completedAt: number | null;
  /** When the user last looked at this conversation. */
  seenAt: number | null;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function emptySession(
  workspaceId: string,
  provider: AgentProviderId,
): ChatSession {
  return {
    workspaceId,
    provider,
    draft: "",
    draftAttachments: [],
    connected: false,
    running: false,
    activity: null,
    sessionId: null,
    entries: [],
    pendingUserEchoes: [],
    permissions: [],
    configOptions: [],
    models: [],
    autoApprove: false,
    config: {},
    configStatus: "idle",
    catalogProvider: null,
    history: [],
    historyStatus: "idle",
    resuming: null,
    completedAt: null,
    seenAt: null,
  };
}

/**
 * The agent owns the transcript; we only remember which conversation was
 * open, so a reload lands back in it.
 */
const SESSION_KEY_PREFIX = "zero-code:chat-session:";
const ACTIVITY_KEY_PREFIX = "zero-code:chat-activity:";
/** Keep a recently used agent warm without pinning every opened thread forever. */
const IDLE_SOCKET_GRACE_MS = 45_000;

interface StoredSession {
  sessionId: string;
  provider: AgentProviderId;
}

/** Per-conversation bookkeeping for the "finished, not read yet" marker. */
interface StoredActivity {
  sessionId: string | null;
  completedAt: number | null;
  seenAt: number | null;
}

function rememberActivity(session: ChatSession): void {
  if (typeof window === "undefined") return;
  try {
    const key = `${ACTIVITY_KEY_PREFIX}${session.workspaceId}`;
    if (session.completedAt === null && session.seenAt === null) {
      window.localStorage.removeItem(key);
      return;
    }
    const stored: StoredActivity = {
      sessionId: session.sessionId,
      completedAt: session.completedAt,
      seenAt: session.seenAt,
    };
    window.localStorage.setItem(key, JSON.stringify(stored));
  } catch {
    // Storage can be disabled; the marker still works for this tab.
  }
}

function storedActivity(workspaceId: string): StoredActivity | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(
      `${ACTIVITY_KEY_PREFIX}${workspaceId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredActivity>;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
      completedAt:
        typeof parsed.completedAt === "number" ? parsed.completedAt : null,
      seenAt: typeof parsed.seenAt === "number" ? parsed.seenAt : null,
    };
  } catch {
    return null;
  }
}

function forgetActivity(workspaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${ACTIVITY_KEY_PREFIX}${workspaceId}`);
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
}

function rememberSession(
  workspaceId: string,
  session: StoredSession | null,
): void {
  if (typeof window === "undefined") return;
  try {
    const key = `${SESSION_KEY_PREFIX}${workspaceId}`;
    if (session) window.localStorage.setItem(key, JSON.stringify(session));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be disabled; the chat still works without the shortcut.
  }
}

function storedSession(workspaceId: string): StoredSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(
      `${SESSION_KEY_PREFIX}${workspaceId}`,
    );
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredSession> | string;
      if (typeof parsed === "string")
        return { sessionId: parsed, provider: "codex" };
      if (typeof parsed?.sessionId === "string") {
        return {
          sessionId: parsed.sessionId,
          provider:
            parsed.provider === "agy" || parsed.provider === "simulate"
              ? parsed.provider
              : "codex",
        };
      }
    } catch {
      // Value written before providers were tracked: a bare session id.
    }
    return { sessionId: raw, provider: "codex" };
  } catch {
    return null;
  }
}

/**
 * Keep a choice the user already made when the agent still offers it,
 * otherwise fall back to whatever the agent reports as current.
 */
function seedConfig(
  options: AgentConfigOption[],
  existing: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = existing.__llm_provider
    ? { __llm_provider: existing.__llm_provider }
    : {};
  for (const option of options) {
    if (option.type !== "select") continue;
    const kept = existing[option.id];
    const choice = option.options.find(
      (choice) =>
        choice.value === kept ||
        (option.category === "model" &&
          kept &&
          (choice.name === kept || choice.name === existing.__model_name)),
    );
    if (kept && choice) {
      next[option.id] = choice.value;
    } else if (typeof option.currentValue === "string") {
      next[option.id] = option.currentValue;
    }
  }
  return next;
}

function valuesOf(options: AgentConfigOption[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const option of options) {
    if (typeof option.currentValue === "string") {
      values[option.id] = option.currentValue;
    }
  }
  return values;
}

function isIgnoredModelWarning(text: string | null | undefined): boolean {
  if (!text) return false;
  return (
    text.startsWith("Warning: This session was recorded with model ") ||
    (text.includes("This session was recorded with model ") &&
      text.includes("Consider switching back to"))
  );
}

/**
 * Rebuild a transcript from rows stored in SQLite, using the same reducers as
 * the live socket (`appendChunk` for text, `upsertTool` for tool calls), so a
 * reopened thread renders identically without replaying thousand updates.
 */
function entriesFromStore(messages: ChatMessageDetail[]): ChatEntry[] {
  let entries: ChatEntry[] = [];
  for (const message of messages) {
    const at = message.created_at || Date.now();
    if (message.kind === "tool") {
      let meta: Record<string, unknown> | null = null;
      try {
        meta = message.metadata
          ? (JSON.parse(message.metadata) as Record<string, unknown>)
          : null;
      } catch {
        meta = null;
      }
      if (meta) entries = upsertTool(entries, meta, at);
      continue;
    }
    if (message.kind === "agent" || message.kind === "thought") {
      if (!message.text || isIgnoredModelWarning(message.text)) continue;
      entries = appendChunk(entries, message.kind, message.text);
      continue;
    }
    entries = [
      ...entries,
      {
        id: message.id,
        kind: message.kind === "user" ? "user" : "error",
        text: message.text,
      },
    ];
  }
  return entries;
}

/** Merge streamed chunks into the trailing message of the same kind. */
function appendChunk(
  entries: ChatEntry[],
  kind: "agent" | "thought",
  text: string,
): ChatEntry[] {
  const last = entries[entries.length - 1];
  if (last?.kind === kind) {
    return [...entries.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [...entries, { id: newId(), kind, text }];
}

function transcriptAttachments(
  attachments: AgentPromptAttachment[],
): ChatAttachment[] {
  return attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachment.kind,
    previewUrl:
      attachment.kind === "image" && attachment.data
        ? `data:${attachment.mimeType};base64,${attachment.data}`
        : undefined,
  }));
}

const MAX_TOOL_OUTPUT = 12_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

interface ToolPatch {
  title?: string;
  status?: string;
  kind?: string;
  command?: string;
  cwd?: string;
  outputDelta?: string;
  exitCode?: number | null;
  paths?: string[];
  diffs?: ToolDiff[];
  images?: ToolImage[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

function extractToolBlocks(
  blocks: unknown[],
  texts: string[],
  images: ToolImage[],
  diffs: ToolDiff[],
): void {
  for (const block of blocks) {
    const record = asRecord(block);
    if (!record) continue;
    if (record.type === "diff" && typeof record.path === "string") {
      diffs.push({
        path: record.path,
        oldText:
          typeof record.oldText === "string" ? record.oldText : undefined,
        newText: typeof record.newText === "string" ? record.newText : "",
      });
      continue;
    }
    if (record.type === "content") {
      const inner = asRecord(record.content);
      if (inner) {
        extractToolBlocks([inner], texts, images, diffs);
      }
      continue;
    }
    if (
      record.type === "image" &&
      typeof record.data === "string" &&
      record.data
    ) {
      const mimeType =
        typeof record.mimeType === "string" && record.mimeType
          ? record.mimeType
          : "image/png";
      const dataUrl = record.data.startsWith("data:")
        ? record.data
        : `data:${mimeType};base64,${record.data}`;
      if (!images.some((img) => img.dataUrl === dataUrl)) {
        images.push({ mimeType, dataUrl });
      }
      continue;
    }
    if (record.type === "text" && typeof record.text === "string") {
      const trimmed = record.text.trim();
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          const parsed = asRecord(JSON.parse(trimmed));
          if (parsed && Array.isArray(parsed.content)) {
            extractToolBlocks(parsed.content, texts, images, diffs);
            continue;
          }
        } catch {
          // Normal text that happens to start with `{`
        }
      }
      if (trimmed && !texts.includes(record.text)) {
        texts.push(record.text);
      }
    }
  }
}

/**
 * Flatten the parts of an ACP `tool_call(_update)` the UI can show: the
 * command, its output, the files it touched and any diff it produced.
 */
function parseToolUpdate(update: Record<string, unknown>): ToolPatch {
  const patch: ToolPatch = {};
  if (typeof update.title === "string") patch.title = update.title;
  if (typeof update.status === "string") patch.status = update.status;
  if (typeof update.kind === "string") patch.kind = update.kind;

  const input = asRecord(update.rawInput);
  if (input) {
    patch.rawInput = update.rawInput;
    const command = input.command ?? input.cmd;
    if (typeof command === "string") patch.command = command;
    if (typeof input.cwd === "string") patch.cwd = input.cwd;
  }

  const diffs: ToolDiff[] = [];
  const texts: string[] = [];
  const images: ToolImage[] = [];

  if (Array.isArray(update.content)) {
    extractToolBlocks(update.content, texts, images, diffs);
  }

  const output = asRecord(update.rawOutput);
  if (output) {
    patch.rawOutput = update.rawOutput;
    if (typeof output.exit_code === "number") patch.exitCode = output.exit_code;
    const resultRecord = asRecord(output.result) ?? output;
    if (Array.isArray(resultRecord.content)) {
      extractToolBlocks(resultRecord.content, texts, images, diffs);
    } else if (
      typeof resultRecord.output === "string" &&
      resultRecord.output.trim()
    ) {
      extractToolBlocks(
        [{ type: "text", text: resultRecord.output }],
        texts,
        images,
        diffs,
      );
    }
    const errRecord = asRecord(output.error);
    if (
      typeof errRecord?.message === "string" &&
      errRecord.message.trim() &&
      !texts.includes(errRecord.message)
    ) {
      texts.push(errRecord.message);
    }
  }

  if (Array.isArray(update.locations)) {
    const paths = update.locations.flatMap((location) => {
      const path = asRecord(location)?.path;
      return typeof path === "string" ? [path] : [];
    });
    if (paths.length > 0) patch.paths = paths;
  }

  if (diffs.length > 0) patch.diffs = diffs;
  if (images.length > 0) patch.images = images;
  if (texts.length > 0) patch.outputDelta = texts.join("\n");

  // codex-acp streams terminal output through `_meta`, not `content`.
  const meta = asRecord(update._meta);
  if (meta) {
    const delta = asRecord(meta.terminal_output_delta);
    if (typeof delta?.data === "string") {
      patch.outputDelta = (patch.outputDelta ?? "") + delta.data;
    }
    const exit = asRecord(meta.terminal_exit);
    if (typeof exit?.exit_code === "number") patch.exitCode = exit.exit_code;
  }

  return patch;
}

function capOutput(text: string): string {
  return text.length > MAX_TOOL_OUTPUT
    ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n…`
    : text;
}

/** One tool call: created once, then patched as the agent reports progress. */
function upsertTool(
  entries: ChatEntry[],
  update: Record<string, unknown>,
  now: number,
): ChatEntry[] {
  const toolCallId = update.toolCallId;
  if (typeof toolCallId !== "string") return entries;
  const patch = parseToolUpdate(update);
  const index = entries.findIndex(
    (entry) => entry.kind === "tool" && entry.toolCallId === toolCallId,
  );

  if (index === -1) {
    const status = patch.status ?? "pending";
    return [
      ...entries,
      {
        id: newId(),
        kind: "tool",
        toolCallId,
        title: patch.title?.trim() || patch.command || "Tool call",
        status,
        kindLabel: patch.kind,
        command: patch.command,
        cwd: patch.cwd,
        output: patch.outputDelta ? capOutput(patch.outputDelta) : undefined,
        exitCode: patch.exitCode ?? null,
        paths: patch.paths,
        diffs: patch.diffs,
        images: patch.images,
        rawInput: patch.rawInput,
        rawOutput: patch.rawOutput,
        startedAt: now,
        endedAt:
          status === "completed" || status === "failed" ? now : undefined,
      },
    ];
  }

  const current = entries[index];
  if (current.kind !== "tool") return entries;
  const status = patch.status ?? current.status;
  const finished = status === "completed" || status === "failed";
  let mergedImages = current.images;
  if (patch.images?.length) {
    const existing = current.images ?? [];
    const combined = [...existing];
    for (const img of patch.images) {
      if (!combined.some((item) => item.dataUrl === img.dataUrl)) {
        combined.push(img);
      }
    }
    mergedImages = combined;
  }
  const nextOutput = patch.outputDelta
    ? (current.output ?? "").includes(patch.outputDelta)
      ? current.output
      : capOutput((current.output ?? "") + patch.outputDelta)
    : current.output;

  const next: ChatEntry = {
    ...current,
    title: patch.title?.trim() || current.title,
    status,
    kindLabel: patch.kind ?? current.kindLabel,
    command: patch.command ?? current.command,
    cwd: patch.cwd ?? current.cwd,
    output: nextOutput,
    exitCode: patch.exitCode ?? current.exitCode,
    paths: patch.paths ?? current.paths,
    diffs: patch.diffs ?? current.diffs,
    images: mergedImages,
    rawInput: patch.rawInput ?? current.rawInput,
    rawOutput: patch.rawOutput ?? current.rawOutput,
    endedAt: finished ? (current.endedAt ?? now) : current.endedAt,
  };
  return [...entries.slice(0, index), next, ...entries.slice(index + 1)];
}

function interruptTools(entries: ChatEntry[]): ChatEntry[] {
  return entries.map((entry) =>
    entry.kind === "tool" &&
    (entry.status === "pending" || entry.status === "in_progress")
      ? { ...entry, status: "failed", endedAt: Date.now() }
      : entry,
  );
}

function applyMessage(
  session: ChatSession,
  message: AgentServerMessage,
): ChatSession {
  switch (message.type) {
    case "config": {
      // The agent owns these values; mirror them so the picker is truthful.
      const nextConfig = {
        ...session.config,
        ...valuesOf(message.configOptions),
      };
      // Options can disappear (a model with a fixed reasoning level drops
      // `reasoning_effort`), so drop values the agent no longer offers.
      // An adapter that advertises nothing must not wipe the stored choice.
      if (message.configOptions.length > 0) {
        const offered = new Set(
          message.configOptions.map((option) => option.id),
        );
        for (const id of Object.keys(nextConfig)) {
          if (!id.startsWith("__") && !offered.has(id)) delete nextConfig[id];
        }
      }
      return {
        ...session,
        configOptions: message.configOptions,
        models: message.models?.length ? message.models : session.models,
        config: nextConfig,
        configStatus: "ready",
        catalogProvider: `${session.provider}:${session.config.__llm_provider ?? "default"}`,
      };
    }

    case "status": {
      switch (message.status) {
        case "spawning":
          return {
            ...session,
            activity: `Starting ${message.provider ?? "agent"}…`,
            running: true,
          };
        case "ready":
          return {
            ...session,
            sessionId: message.sessionId ?? null,
            resuming: null,
          };
        case "running":
          return { ...session, running: true, activity: "Working…" };
        case "idle":
          return { ...session, running: false, activity: null };
        default:
          // `log` lines are adapter stderr; they belong in a debug view, not
          // in the conversation.
          return session;
      }
    }
    case "update": {
      const update = message.update;
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          const text = update.content?.text;
          if (!text || isIgnoredModelWarning(text)) return session;
          return {
            ...session,
            entries: appendChunk(session.entries, "agent", text),
          };
        }
        case "agent_thought_chunk": {
          const text = update.content?.text;
          if (!text) return session;
          return {
            ...session,
            entries: appendChunk(session.entries, "thought", text),
          };
        }
        case "user_message_chunk": {
          const text = update.content?.text;
          if (!text) return session;
          const echoIndex = session.pendingUserEchoes.findIndex((pending) =>
            pending.startsWith(text),
          );
          if (echoIndex >= 0) {
            const remaining = session.pendingUserEchoes[echoIndex].slice(
              text.length,
            );
            return {
              ...session,
              pendingUserEchoes: session.pendingUserEchoes.flatMap(
                (pending, index) =>
                  index !== echoIndex
                    ? [pending]
                    : remaining
                      ? [remaining]
                      : [],
              ),
            };
          }
          return {
            ...session,
            entries: [...session.entries, { id: newId(), kind: "user", text }],
          };
        }
        case "tool_call":
        case "tool_call_update":
          return {
            ...session,
            entries: upsertTool(
              session.entries,
              update as Record<string, unknown>,
              Date.now(),
            ),
          };
        default:
          return session;
      }
    }
    case "permission_request":
      return {
        ...session,
        permissions: [
          ...session.permissions.filter(
            (request) => request.requestId !== message.requestId,
          ),
          message,
        ],
      };
    case "sessions":
      return {
        ...session,
        history: message.sessions,
        historyStatus: message.error ? "error" : "ready",
        historyError: message.error,
      };
    case "done":
      return {
        ...session,
        pendingUserEchoes: [],
        entries:
          message.stopReason === "cancelled"
            ? interruptTools(session.entries)
            : session.entries,
        permissions: [],
        running: false,
        activity: null,
        // A turn the user stopped is not something to catch up on later.
        completedAt:
          message.stopReason === "cancelled" ? session.completedAt : Date.now(),
      };
    case "error":
      if (session.resuming) rememberSession(session.workspaceId, null);
      return {
        ...session,
        pendingUserEchoes: [],
        running: false,
        activity: null,
        resuming: null,
        // Reopening a thread can fail too; that is not a new answer to read.
        completedAt: session.resuming ? null : Date.now(),
        entries: [
          ...interruptTools(session.entries),
          { id: newId(), kind: "error", text: message.message },
        ],
      };
    case "closed":
      return {
        ...session,
        running: false,
        connected: false,
        activity: null,
        sessionId: null,
      };
    default:
      return session;
  }
}

function socketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.host}/ws/agent`;
}

interface ChatStore {
  sessions: Record<string, ChatSession>;
  activeConversation: Record<string, string>;
  setActive: (workspaceId: string, key: string) => void;
  startNew: (workspaceId: string, provider?: AgentProviderId) => string;
  openStored: (
    workspaceId: string,
    key: string,
    sessionId: string,
    provider?: AgentProviderId,
    makeActive?: boolean,
    live?: boolean,
  ) => void;
  /** `restore: false` skips reopening the last conversation of the folder. */
  ensure: (key: string, workspaceId: string, restore?: boolean) => void;
  dispose: (key: string) => void;
  setDraft: (key: string, draft: string) => void;
  addDraftAttachments: (
    key: string,
    attachments: AgentPromptAttachment[],
  ) => void;
  removeDraftAttachment: (key: string, attachmentId: string) => void;
  setProvider: (key: string, provider: AgentProviderId) => void;
  /** Fetch the agent's settings once, so the picker works before turn one. */
  loadConfig: (key: string, provider: AgentProviderId, force?: boolean) => void;
  setConfig: (key: string, configId: string, value: string) => void;
  /** Forget a value the agent no longer offers (e.g. effort on a fixed model). */
  clearConfig: (key: string, configId: string) => void;
  /** Ask the agent which conversations it has stored for this workspace. */
  loadHistory: (key: string) => void;
  /** Reopen a stored conversation; the agent replays its transcript. */
  resume: (key: string, sessionId: string, provider?: AgentProviderId) => void;
  /** Drop the current socket and attach again, e.g. after a half-open one. */
  reconnect: (key: string) => void;
  start: (
    key: string,
    prompt: string,
    attachments?: AgentPromptAttachment[],
  ) => void;
  send: (
    key: string,
    text: string,
    attachments?: AgentPromptAttachment[],
  ) => void;
  /** Add input to the turn that is already running. */
  steer: (
    key: string,
    text: string,
    attachments?: AgentPromptAttachment[],
  ) => void;
  stop: (key: string) => void;
  /** The user looked at the finished turn; drop the unread marker. */
  markSeen: (key: string) => void;
  answerPermission: (key: string, requestId: string, optionId?: string) => void;
  reset: (key: string) => void;
}

/**
 * One live agent session per key.
 *
 * The chat page keys sessions by workspace id, so switching workspaces keeps
 * the other conversation (and a running turn) alive; the canvas console keys
 * its own session separately.
 */
export const useChatStore = create<ChatStore>((set, get) => {
  const sockets = new Map<string, WebSocket>();
  const pending = new Map<string, AgentClientMessage[]>();
  /** Backoff state for a socket that dropped without us closing it. */
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const reconnectAttempts = new Map<string, number>();
  const configRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const configRetryAttempts = new Map<string, number>();
  const configRequestIds = new Map<string, number>();
  const openedOnce = new Set<string>();
  /** The stored thread currently attached to the open websocket per chat. */
  const attachedSessions = new Map<string, string>();
  /** Keepalive beats, so the server can tell a live tab from a half-open one. */
  const keepaliveTimers = new Map<string, ReturnType<typeof setInterval>>();
  const idleDisconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sockets we closed ourselves must not trigger the reconnect loop. */
  const intentionalCloses = new WeakSet<WebSocket>();

  const update = (
    key: string,
    patch: (session: ChatSession) => ChatSession,
  ) => {
    const session = get().sessions[key];
    if (!session) return;
    const next = patch(session);
    set({
      sessions: { ...get().sessions, [key]: next },
    });
    // A conversation's read marker follows the thread it belongs to.
    if (
      next.completedAt !== session.completedAt ||
      next.seenAt !== session.seenAt ||
      next.sessionId !== session.sessionId
    ) {
      rememberActivity(next);
    }
  };

  /**
   * Fill a session from the backend's own SQLite transcript: messages, the
   * selected model/thinking level, and whether the turn is still running.
   */
  const hydrateFromStore = async (
    key: string,
    sessionId: string,
  ): Promise<Record<string, string> | null> => {
    const [conversation, messages] = await Promise.all([
      fetchChatConversation(sessionId).catch(() => null),
      fetchChatMessages(sessionId).catch(() => null),
    ]);
    const conv = conversation?.conversation;
    const rows = messages?.messages;
    if (!conv && !rows?.length) return null;
    update(key, (current) => {
      const parse = <T>(raw: string | null | undefined, fallback: T): T => {
        if (!raw) return fallback;
        try {
          return JSON.parse(raw) as T;
        } catch {
          return fallback;
        }
      };
      // If we have live entries in memory:
      // - while running, NEVER overwrite live in-flight turn entries.
      // - when idle, only replace if SQLite has more rows than memory.
      // If memory has 0 entries (e.g. initial load / reconnect of unloaded session):
      // - populate from SQLite if rows exist.
      const hasLocalEntries = current.entries.length > 0;
      let entries: ChatEntry[];
      if (hasLocalEntries) {
        if (current.running) {
          entries = current.entries;
        } else if (rows && rows.length > current.entries.length) {
          entries = entriesFromStore(rows);
        } else {
          entries = current.entries;
        }
      } else {
        entries = rows?.length ? entriesFromStore(rows) : current.entries;
      }
      const running = conv ? conv.status === "running" : current.running;
      return {
        ...current,
        sessionId: conv?.id ?? current.sessionId,
        running,
        activity: running ? (current.activity ?? "Working…") : null,
        resuming: null,
        provider:
          (conv?.provider as AgentProviderId | undefined) ?? current.provider,
        config: parse<Record<string, string>>(conv?.config, current.config),
        configOptions: parse<AgentConfigOption[]>(
          conv?.config_options,
          current.configOptions,
        ),
        models: parse<AgentModelOption[]>(conv?.models, current.models),
        pendingUserEchoes: running
          ? [
              entries.filter((entry) => entry.kind === "user").at(-1)?.text ??
                "",
            ].filter(Boolean)
          : [],
        catalogProvider:
          conv?.config_options && current.catalogProvider === null
            ? ((conv.provider as AgentProviderId | undefined) ?? null)
            : current.catalogProvider,
        entries,
      };
    });
    const stored = conversation?.conversation?.config;
    if (!stored) return null;
    try {
      const parsed = JSON.parse(stored) as Record<string, string>;
      return Object.keys(parsed).length > 0 ? parsed : null;
    } catch {
      return null;
    }
  };

  const send = (key: string, message: AgentClientMessage) => {
    const socket = sockets.get(key);
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      const queue = pending.get(key) ?? [];
      queue.push(message);
      pending.set(key, queue);
      return;
    }
    if (message.type === "resume") attachedSessions.set(key, message.sessionId);
    socket.send(JSON.stringify(message));
  };

  const clearIdleDisconnect = (key: string) => {
    const timer = idleDisconnectTimers.get(key);
    if (timer) clearTimeout(timer);
    idleDisconnectTimers.delete(key);
  };

  const scheduleIdleDisconnect = (key: string) => {
    clearIdleDisconnect(key);
    const session = get().sessions[key];
    if (
      !session?.sessionId ||
      session.running ||
      session.permissions.length > 0 ||
      session.pendingUserEchoes.length > 0
    ) {
      return;
    }
    const timer = setTimeout(() => {
      idleDisconnectTimers.delete(key);
      const current = get().sessions[key];
      const socket = sockets.get(key);
      if (
        !current ||
        !socket ||
        current.running ||
        current.permissions.length > 0 ||
        current.pendingUserEchoes.length > 0 ||
        (pending.get(key)?.length ?? 0) > 0
      ) {
        return;
      }
      intentionalCloses.add(socket);
      sockets.delete(key);
      stopKeepalive(key);
      socket.close();
      update(key, (sessionNow) => ({
        ...sessionNow,
        connected: false,
      }));
    }, IDLE_SOCKET_GRACE_MS);
    idleDisconnectTimers.set(key, timer);
  };

  const resumeStored = (key: string, sessionId: string) => {
    const session = get().sessions[key];
    if (!session) return;
    if (session.connected && attachedSessions.get(key) === sessionId) {
      return;
    }
    if (
      pending
        .get(key)
        ?.some(
          (message) =>
            message.type === "resume" && message.sessionId === sessionId,
        )
    ) {
      return;
    }
    clearIdleDisconnect(key);
    connect(key);
    send(key, {
      type: "resume",
      workspaceId: session.workspaceId,
      sessionId,
      provider: session.provider,
      ...(Object.keys(session.config).length > 0
        ? { config: session.config }
        : {}),
    });
  };

  const flush = (key: string) => {
    const queue = pending.get(key);
    if (!queue?.length) return;
    pending.delete(key);
    for (const message of queue) send(key, message);
  };

  /** Reconnect a socket that dropped, so a lost connection is not a dead UI. */
  const scheduleReconnect = (key: string) => {
    if (reconnectTimers.has(key)) return;
    const attempt = (reconnectAttempts.get(key) ?? 0) + 1;
    reconnectAttempts.set(key, attempt);
    const delay = Math.min(1_000 * 2 ** (attempt - 1), 10_000);
    const timer = setTimeout(() => {
      reconnectTimers.delete(key);
      if (!get().sessions[key]) return;
      connect(key);
    }, delay);
    reconnectTimers.set(key, timer);
  };

  const stopKeepalive = (key: string) => {
    const timer = keepaliveTimers.get(key);
    if (timer) clearInterval(timer);
    keepaliveTimers.delete(key);
  };

  const clearConfigRetry = (key: string) => {
    const timer = configRetryTimers.get(key);
    if (timer) clearTimeout(timer);
    configRetryTimers.delete(key);
  };

  const scheduleConfigRetry = (
    key: string,
    provider: AgentProviderId,
    catalogKey: string,
  ) => {
    if (configRetryTimers.has(key)) return;
    const attempt = (configRetryAttempts.get(key) ?? 0) + 1;
    configRetryAttempts.set(key, attempt);
    const delay = Math.min(1_000 * 2 ** (attempt - 1), 30_000);
    const timer = setTimeout(() => {
      configRetryTimers.delete(key);
      const session = get().sessions[key];
      if (
        !session ||
        session.provider !== provider ||
        session.catalogProvider !== catalogKey
      ) {
        configRetryAttempts.delete(key);
        return;
      }
      get().loadConfig(key, provider, true);
    }, delay);
    configRetryTimers.set(key, timer);
  };

  const connect = (key: string) => {
    if (sockets.has(key)) return;
    clearIdleDisconnect(key);
    const socket = new WebSocket(socketUrl());
    sockets.set(key, socket);

    socket.addEventListener("open", () => {
      // A reset() may have replaced this socket while it was connecting.
      if (sockets.get(key) !== socket) return;
      const first = !openedOnce.has(key);
      openedOnce.add(key);
      reconnectAttempts.delete(key);
      // A new WebSocket has no backend session until it receives `resume`.
      attachedSessions.delete(key);
      update(key, (session) => ({ ...session, connected: true }));
      const current = get().sessions[key];
      if (current) {
        // HTTP and WebSocket can recover on different schedules. A healthy
        // socket is also a useful signal to retry a catalogue that failed
        // while the backend was unavailable.
        // Reopened threads already have their provider selection in SQLite.
        // Probing here before `resume` answers would incorrectly launch the
        // engine's native catalogue and can start a second expensive adapter.
        if (!current.sessionId || current.config.__llm_provider) {
          get().loadConfig(key, current.provider, Boolean(current.configError));
        }
      }
      stopKeepalive(key);
      keepaliveTimers.set(
        key,
        setInterval(() => {
          const live = sockets.get(key);
          if (live !== socket || live.readyState !== WebSocket.OPEN) return;
          live.send(JSON.stringify({ type: "ping" }));
        }, 25_000),
      );
      // A reconnect must re-attach to the thread, otherwise the server has no
      // session for the prompt we are about to send and the UI waits forever.
      // It has to go out before the queue, or a prompt typed while offline
      // reaches a connection with no session and is dropped.
      if (!first) {
        const session = get().sessions[key];
        if (session?.sessionId) {
          void hydrateFromStore(key, session.sessionId).then((config) => {
            if (sockets.get(key) !== socket) return;
            send(key, {
              type: "resume",
              workspaceId: session.workspaceId,
              sessionId: session.sessionId!,
              provider: session.provider,
              ...(config ? { config } : {}),
            });
            flush(key);
          });
          return;
        }
      }
      flush(key);
    });
    socket.addEventListener("close", () => {
      // Ignore the close of a socket that reset() already replaced.
      if (sockets.get(key) !== socket) return;
      sockets.delete(key);
      attachedSessions.delete(key);
      stopKeepalive(key);
      clearIdleDisconnect(key);
      const onPurpose = intentionalCloses.has(socket);
      update(key, (session) => ({
        ...session,
        connected: false,
        // A dropped socket must not leave the history spinner stuck.
        historyStatus:
          session.historyStatus === "loading" ? "idle" : session.historyStatus,
        // Nor should it look like the agent is still thinking.
        activity:
          session.running && !onPurpose ? "Reconnecting…" : session.activity,
      }));
      const current = get().sessions[key];
      // Idle history should stay closed until the user sends another prompt.
      // Reconnecting every closed history socket was the route to repeated
      // adapter starts and the production-wide resource spike.
      const stillNeeded =
        current?.running || (pending.get(key)?.length ?? 0) > 0;
      if (!onPurpose && stillNeeded) scheduleReconnect(key);
    });
    socket.addEventListener("message", (event) => {
      let message: AgentServerMessage;
      try {
        message = JSON.parse(String(event.data)) as AgentServerMessage;
      } catch {
        return;
      }
      update(key, (session) => applyMessage(session, message));
      if (
        message.type === "done" ||
        (message.type === "status" &&
          (message.status === "idle" || message.status === "ready")) ||
        message.type === "error"
      ) {
        scheduleIdleDisconnect(key);
      } else if (
        message.type === "status" &&
        (message.status === "spawning" || message.status === "running")
      ) {
        clearIdleDisconnect(key);
      }
      if (
        message.type === "status" &&
        message.status === "ready" &&
        message.sessionId
      ) {
        const session = get().sessions[key];
        if (session) {
          const activeKey =
            get().activeConversation[session.workspaceId] ??
            session.workspaceId;
          if (key === activeKey || key === session.workspaceId) {
            rememberSession(session.workspaceId, {
              sessionId: message.sessionId,
              provider:
                (message.provider as AgentProviderId | undefined) ??
                session.provider ??
                "codex",
            });
          }
        }
      }
    });
  };

  return {
    sessions: {},
    activeConversation: {},

    setActive: (workspaceId, key) => {
      const session = get().sessions[key];
      set({
        activeConversation: {
          ...get().activeConversation,
          [workspaceId]: key,
        },
      });
      if (session?.sessionId) {
        rememberSession(workspaceId, {
          sessionId: session.sessionId,
          provider: session.provider,
        });
      }
    },

    startNew: (workspaceId, provider) => {
      const currentActiveKey =
        get().activeConversation[workspaceId] ?? workspaceId;
      const currentSession = get().sessions[currentActiveKey];
      const nextProvider = provider ?? currentSession?.provider ?? "codex";
      const usedLlmProvider = Boolean(currentSession?.config.__llm_provider);
      const config = { ...(currentSession?.config ?? {}) };
      delete config.__llm_provider;
      if (usedLlmProvider) {
        delete config.model;
        delete config.__model_name;
      }
      const key = `${workspaceId}:new-${Date.now()}`;
      const newSession = {
        ...emptySession(workspaceId, nextProvider),
        configOptions: usedLlmProvider
          ? []
          : (currentSession?.configOptions ?? []),
        models: usedLlmProvider ? [] : (currentSession?.models ?? []),
        autoApprove: usedLlmProvider
          ? false
          : (currentSession?.autoApprove ?? false),
        config,
        configStatus: usedLlmProvider
          ? "idle"
          : (currentSession?.configStatus ?? "idle"),
        catalogProvider: usedLlmProvider
          ? null
          : (currentSession?.catalogProvider ?? null),
      };
      set({
        sessions: {
          ...get().sessions,
          [key]: newSession,
        },
        activeConversation: {
          ...get().activeConversation,
          [workspaceId]: key,
        },
      });
      rememberSession(workspaceId, null);
      connect(key);
      get().loadConfig(key, nextProvider);
      return key;
    },

    openStored: (
      workspaceId,
      key,
      sessionId,
      provider = "codex",
      makeActive = true,
      live = false,
    ) => {
      let session = get().sessions[key];
      if (!session || session.sessionId !== sessionId) {
        session = emptySession(workspaceId, provider);
        session.sessionId = sessionId;
        session.running = live;
        session.activity = live ? "Opening conversation…" : null;
        session.resuming = sessionId;
        set({
          sessions: {
            ...get().sessions,
            [key]: session,
          },
        });
      } else if (live && !session.running) {
        update(key, (current) => ({
          ...current,
          running: true,
          activity: "Opening conversation…",
          resuming: sessionId,
        }));
      }
      if (makeActive) {
        set({
          activeConversation: {
            ...get().activeConversation,
            [workspaceId]: key,
          },
        });
        rememberSession(workspaceId, { sessionId, provider });
      }

      if (live) resumeStored(key, sessionId);
      // Opening a stored thread is a read operation. SQLite owns the
      // transcript; starting ACP is deferred until a prompt is actually sent.
      void hydrateFromStore(key, sessionId).finally(() => {
        const current = get().sessions[key];
        if (!current || current.sessionId !== sessionId) return;
        update(key, (sessionNow) => ({
          ...sessionNow,
          resuming: null,
          activity: sessionNow.running ? sessionNow.activity : null,
        }));
      });
    },

    reconnect: (key) => {
      const timer = reconnectTimers.get(key);
      if (timer) clearTimeout(timer);
      reconnectTimers.delete(key);
      reconnectAttempts.delete(key);
      const socket = sockets.get(key);
      if (socket) {
        // Close it ourselves, so its close handler does not queue a second,
        // delayed reconnect on top of this immediate one.
        intentionalCloses.add(socket);
        socket.close();
        sockets.delete(key);
      }
      stopKeepalive(key);
      clearIdleDisconnect(key);
      if (get().sessions[key]) connect(key);
    },

    ensure: (key, workspaceId, restore = true) => {
      const existing = get().sessions[key];
      if (existing) {
        if (existing.workspaceId !== workspaceId) {
          // Same key, different checkout: start from a clean thread but keep
          // the model choice, which belongs to the person, not the folder.
          update(key, () => ({
            ...emptySession(workspaceId, existing.provider),
            configOptions: existing.configOptions,
            models: existing.models,
            config: existing.config,
            configStatus: existing.configStatus,
            catalogProvider: existing.catalogProvider,
          }));
        }
      } else {
        set({
          sessions: {
            ...get().sessions,
            [key]: emptySession(workspaceId, "codex"),
          },
        });
      }
      // Land back in the conversation that was open before the reload without
      // launching an adapter. The recent-session probe will attach only when
      // that thread is actually running; otherwise a prompt attaches lazily.
      const stored =
        restore && key === workspaceId ? storedSession(workspaceId) : null;
      const activity =
        restore && key === workspaceId ? storedActivity(workspaceId) : null;
      // Only the conversation the marker belongs to keeps its unread state.
      if (
        activity &&
        (activity.sessionId ?? null) === (stored?.sessionId ?? null)
      ) {
        update(key, (current) => ({
          ...current,
          completedAt: activity.completedAt,
          seenAt: activity.seenAt,
        }));
      }
      const session = get().sessions[key];
      if (
        stored &&
        session &&
        !session.sessionId &&
        !session.running &&
        session.entries.length === 0
      ) {
        update(key, (current) => ({
          ...current,
          provider: stored.provider,
          sessionId: stored.sessionId,
          resuming: stored.sessionId,
        }));
        void hydrateFromStore(key, stored.sessionId).finally(() => {
          const current = get().sessions[key];
          if (!current || current.sessionId !== stored.sessionId) return;
          update(key, (sessionNow) => ({
            ...sessionNow,
            resuming: null,
          }));
        });
      }
    },

    dispose: (key) => {
      const keysToDispose = Object.keys(get().sessions).filter(
        (k) => k === key || get().sessions[k]?.workspaceId === key,
      );
      if (!keysToDispose.includes(key)) keysToDispose.push(key);

      const nextSessions = { ...get().sessions };
      const nextActive = { ...get().activeConversation };

      for (const k of keysToDispose) {
        const session = nextSessions[k];
        if (
          session &&
          (k === session.workspaceId || session.workspaceId === key)
        ) {
          rememberSession(session.workspaceId, null);
        }
        const socket = sockets.get(k);
        if (socket) intentionalCloses.add(socket);
        socket?.close();
        sockets.delete(k);
        attachedSessions.delete(k);
        pending.delete(k);
        stopKeepalive(k);
        clearIdleDisconnect(k);
        clearConfigRetry(k);
        configRetryAttempts.delete(k);
        configRequestIds.delete(k);
        openedOnce.delete(k);
        const timer = reconnectTimers.get(k);
        if (timer) clearTimeout(timer);
        reconnectTimers.delete(k);
        reconnectAttempts.delete(k);
        delete nextSessions[k];
        delete nextActive[k];
      }

      delete nextActive[key];
      set({ sessions: nextSessions, activeConversation: nextActive });
    },

    setDraft: (key, draft) => update(key, (session) => ({ ...session, draft })),

    addDraftAttachments: (key, attachments) => {
      if (attachments.length === 0) return;
      update(key, (session) => ({
        ...session,
        draftAttachments: [...session.draftAttachments, ...attachments],
      }));
    },

    removeDraftAttachment: (key, attachmentId) =>
      update(key, (session) => ({
        ...session,
        draftAttachments: session.draftAttachments.filter(
          (attachment) => attachment.id !== attachmentId,
        ),
      })),

    setProvider: (key, provider) =>
      update(key, (session) => {
        if (session.provider === provider) return session;
        clearConfigRetry(key);
        configRetryAttempts.delete(key);
        // Settings belong to the agent that advertised them: model ids and
        // option ids differ per provider, and `simulate` has none at all.
        // Drop them so the picker cannot show the previous agent's models;
        // `loadConfig` fetches the new agent's catalogue (cheap, the server
        // caches it).
        return {
          ...session,
          provider,
          configOptions: [],
          models: [],
          autoApprove: false,
          config: session.config.__llm_provider
            ? { __llm_provider: session.config.__llm_provider }
            : {},
          configStatus: "idle",
          configError: undefined,
          catalogProvider: null,
        };
      }),

    loadConfig: (key, provider, force = false) => {
      const session = get().sessions[key];
      if (!session || provider === "simulate") return;
      // Only trust a catalogue that belongs to this provider. Checking
      // `configOptions.length` alone kept the old agent's models when the
      // picker switched providers.
      const catalogKey = `${provider}:${session.config.__llm_provider ?? "default"}`;
      const fresh =
        session.catalogProvider === catalogKey &&
        session.configOptions.length > 0 &&
        !session.configError;
      if (fresh && !force) return;
      if (
        !force &&
        session.catalogProvider === catalogKey &&
        session.configStatus === "loading"
      ) {
        return;
      }
      clearConfigRetry(key);
      const requestId = (configRequestIds.get(key) ?? 0) + 1;
      configRequestIds.set(key, requestId);
      update(key, (current) => ({
        ...current,
        configStatus: "loading",
        configError: undefined,
        catalogProvider: catalogKey,
      }));
      // Omitting the provider lets the backend resolve the app's default.
      // Codex then serves the app catalogue; AGY always answers with its own
      // models, because zero-code is only the UI in front of that engine.
      void fetchAgentConfig(provider, session.config.__llm_provider)
        .then(
          ({
            configOptions,
            models,
            llmProvider,
            autoApprove,
            error,
            retryable,
          }) => {
            // The picker may have moved on while the probe was in flight; a
            // late answer must not relabel the newly selected provider.
            if (
              get().sessions[key]?.provider !== provider ||
              get().sessions[key]?.catalogProvider !== catalogKey ||
              configRequestIds.get(key) !== requestId
            )
              return;
            if (configOptions.length === 0) {
              update(key, (current) => ({
                ...current,
                configStatus: "idle",
                configError:
                  error ?? "Cannot load models for this engine and provider.",
              }));
              if (retryable) {
                scheduleConfigRetry(key, provider, catalogKey);
              } else {
                configRetryAttempts.delete(key);
              }
              return;
            }
            clearConfigRetry(key);
            configRetryAttempts.delete(key);
            update(key, (current) => {
              const requested = current.config.model;
              const modelOption = configOptions.find(
                (o) => o.category === "model",
              );
              const supported =
                !current.config.__model_name ||
                modelOption?.options.some(
                  (choice) =>
                    choice.value === requested ||
                    choice.name === requested ||
                    choice.name === current.config.__model_name,
                );
              return {
                ...current,
                configOptions,
                models: models ?? [],
                autoApprove: Boolean(autoApprove),
                config: supported
                  ? {
                      ...seedConfig(configOptions, current.config),
                      ...(llmProvider ? { __llm_provider: llmProvider } : {}),
                    }
                  : current.config,
                configStatus: "ready",
                configError: supported
                  ? undefined
                  : "This model is not available in this engine. Choose another model.",
                catalogProvider: `${provider}:${llmProvider ?? session.config.__llm_provider ?? "default"}`,
              };
            });
          },
        )
        .catch(() => {
          if (
            get().sessions[key]?.provider !== provider ||
            get().sessions[key]?.catalogProvider !== catalogKey ||
            configRequestIds.get(key) !== requestId
          )
            return;
          update(key, (current) => ({
            ...current,
            configStatus: "idle",
            configError: "Cannot load models yet. Retrying…",
          }));
          scheduleConfigRetry(key, provider, catalogKey);
        });
    },

    clearConfig: (key, configId) => {
      update(key, (current) => {
        if (!(configId in current.config)) return current;
        const { [configId]: _dropped, ...rest } = current.config;
        return { ...current, config: rest };
      });
    },

    loadHistory: (key) => {
      const session = get().sessions[key];
      if (!session || session.historyStatus === "loading") return;
      update(key, (current) => ({
        ...current,
        historyStatus: "loading",
        historyError: undefined,
      }));
      send(key, { type: "list", workspaceId: session.workspaceId });
    },

    resume: (key, sessionId, provider = "codex") => {
      const session = get().sessions[key];
      if (
        !session ||
        (session.sessionId === sessionId &&
          session.provider === provider &&
          !session.running)
      ) {
        return;
      }
      const { history, historyStatus, workspaceId } = session;
      update(key, (current) => ({
        ...current,
        provider,
        running: true,
        activity: "Opening conversation…",
        resuming: sessionId,
        history,
        historyStatus,
      }));
      rememberSession(workspaceId, { sessionId, provider });
      resumeStored(key, sessionId);
    },

    setConfig: (key, configId, value) => {
      const session = get().sessions[key];
      if (!session || (configId === "__llm_provider" && session.sessionId))
        return;
      update(key, (current) => ({
        ...current,
        config: { ...current.config, [configId]: value },
      }));
      // Before the first turn there is no agent process yet; the value rides
      // along with the start message instead.
      if (configId === "__llm_provider") {
        if (session.sessionId) return;
        clearConfigRetry(key);
        configRetryAttempts.delete(key);
        update(key, (current) => ({
          ...current,
          config: { __llm_provider: value },
          configOptions: [],
          models: [],
          configStatus: "idle",
          catalogProvider: null,
        }));
        return;
      }
      if (session.sessionId) send(key, { type: "config", configId, value });
    },

    start: (key, prompt, attachments) => {
      const session = get().sessions[key];
      const text = prompt.trim();
      const files = attachments ?? session?.draftAttachments ?? [];
      if (
        !session ||
        (!text && files.length === 0) ||
        session.running ||
        session.configStatus === "loading" ||
        session.configError
      )
        return;
      update(key, (current) => ({
        ...current,
        draft: "",
        draftAttachments: [],
        running: true,
        activity: "Starting…",
        pendingUserEchoes: [...current.pendingUserEchoes, text],
        completedAt: null,
        entries: [
          ...current.entries,
          {
            id: newId(),
            kind: "user",
            text,
            ...(files.length > 0
              ? { attachments: transcriptAttachments(files) }
              : {}),
          },
        ],
      }));
      clearIdleDisconnect(key);
      connect(key);
      send(key, {
        type: "start",
        provider: session.provider,
        prompt: text,
        workspaceId: session.workspaceId,
        attachments: files.length > 0 ? files : undefined,
        config:
          Object.keys(session.config).length > 0 ? session.config : undefined,
      });
    },

    send: (key, text, attachments) => {
      const session = get().sessions[key];
      const trimmed = text.trim();
      const files = attachments ?? session?.draftAttachments ?? [];
      if (!session || (!trimmed && files.length === 0)) return;
      if (!session.sessionId) {
        get().start(key, trimmed, files);
        return;
      }
      if (session.running) {
        get().steer(key, trimmed, files);
        return;
      }
      clearIdleDisconnect(key);
      connect(key);
      // A follow-up after an idle thread was detached must attach first. The
      // queue preserves resume-before-message ordering while the socket opens.
      send(key, {
        type: "resume",
        workspaceId: session.workspaceId,
        sessionId: session.sessionId,
        provider: session.provider,
        ...(Object.keys(session.config).length > 0
          ? { config: session.config }
          : {}),
      });
      update(key, (current) => ({
        ...current,
        draft: "",
        draftAttachments: [],
        running: true,
        activity: "Working…",
        pendingUserEchoes: [...current.pendingUserEchoes, trimmed],
        completedAt: null,
        entries: [
          ...current.entries,
          {
            id: newId(),
            kind: "user",
            text: trimmed,
            ...(files.length > 0
              ? { attachments: transcriptAttachments(files) }
              : {}),
          },
        ],
      }));
      send(key, {
        type: "message",
        text: trimmed,
        attachments: files.length > 0 ? files : undefined,
      });
    },

    steer: (key, text, attachments) => {
      const session = get().sessions[key];
      const trimmed = text.trim();
      const files = attachments ?? session?.draftAttachments ?? [];
      if (!session || (!trimmed && files.length === 0)) return;
      update(key, (current) => ({
        ...current,
        draft: "",
        draftAttachments: [],
        pendingUserEchoes: [...current.pendingUserEchoes, trimmed],
        entries: [
          ...current.entries,
          {
            id: newId(),
            kind: "user",
            text: trimmed,
            steering: true,
            ...(files.length > 0
              ? { attachments: transcriptAttachments(files) }
              : {}),
          },
        ],
      }));
      send(key, {
        type: "steer",
        text: trimmed,
        attachments: files.length > 0 ? files : undefined,
      });
    },

    stop: (key) => {
      send(key, { type: "cancel" });
      update(key, (session) => ({
        ...session,
        activity: "Cancelling…",
      }));
    },

    markSeen: (key) => {
      const session = get().sessions[key];
      if (!session || session.completedAt === null) return;
      if (session.seenAt !== null && session.seenAt >= session.completedAt) {
        return;
      }
      update(key, (current) => ({ ...current, seenAt: Date.now() }));
    },

    answerPermission: (key, requestId, optionId) => {
      send(key, { type: "permission", requestId, optionId });
      update(key, (session) => ({
        ...session,
        permissions: session.permissions.filter(
          (request) => request.requestId !== requestId,
        ),
      }));
    },

    reset: (key) => {
      const session = get().sessions[key];
      if (!session) return;
      if (key === session.workspaceId) {
        rememberSession(key, null);
        forgetActivity(key);
      }
      send(key, { type: "close" });
      const socket = sockets.get(key);
      if (socket) intentionalCloses.add(socket);
      socket?.close();
      sockets.delete(key);
      pending.delete(key);
      openedOnce.delete(key);
      stopKeepalive(key);
      clearConfigRetry(key);
      configRetryAttempts.delete(key);
      configRequestIds.delete(key);
      reconnectAttempts.delete(key);
      const reconnectTimer = reconnectTimers.get(key);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimers.delete(key);
      const provider = session.provider;
      set({
        sessions: {
          ...get().sessions,
          [key]: {
            ...emptySession(session.workspaceId, provider),
            configOptions: session.configOptions,
            models: session.models,
            config: session.config,
            configStatus: session.configStatus,
            catalogProvider: session.catalogProvider,
          },
        },
      });
      connect(key);
    },
  };
});

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__chatStore = useChatStore;
}
