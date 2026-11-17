/**
 * Wire protocol shared by the agent WebSocket endpoint (server) and the
 * Agent Console UI (browser).
 *
 * Transport: JSON messages over a WebSocket at `/ws/agent`. The socket is
 * bidirectional: the canvas can start a session, send follow-up prompts,
 * answer permission requests, and cancel a running turn.
 */

export type AgentProviderId = "codex" | "agy" | "simulate";

/**
 * One file attached to a prompt. Images travel as ACP image blocks; files
 * travel as embedded resources so the agent does not need a second fetch.
 */
export interface AgentPromptAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  /** Base64 bytes for images and binary files. */
  data?: string;
  /** Decoded UTF-8 text for text-like files. */
  text?: string;
}

/** ACP `session/update` payload (a tolerant subset — see ACP v1 schema). */
export interface AgentSessionUpdate {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  toolCallId?: string;
  [key: string]: unknown;
}

export interface AgentPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

/** One choice of a session setting, e.g. a model or a reasoning effort. */
export interface AgentConfigChoice {
  value: string;
  name: string;
  description?: string | null;
}

/**
 * A setting the agent exposes for the session. `category` is ACP's hint at
 * what the option is for: `model`, `thought_level` (reasoning effort), `mode`
 * (approval preset), and so on.
 */
export interface AgentConfigOption {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: "select" | "boolean";
  currentValue: string | boolean | null;
  options: AgentConfigChoice[];
}

export interface AgentStartMessage {
  type: "start";
  provider?: AgentProviderId;
  prompt: string;
  /** Workspace the agent should run in; resolved server-side. */
  workspaceId: string;
  /** Session settings (id → value). `__llm_provider` is app-owned and never forwarded to ACP. */
  config?: Record<string, string>;
  attachments?: AgentPromptAttachment[];
  nodeId?: string;
  runId?: string;
}

export interface AgentPromptMessage {
  type: "message";
  text: string;
  attachments?: AgentPromptAttachment[];
}

export interface AgentCancelMessage {
  type: "cancel";
}

export interface AgentPermissionReplyMessage {
  type: "permission";
  requestId: string;
  optionId?: string;
}

export interface AgentCloseMessage {
  type: "close";
}

/** Ask the agent for the conversations it has stored for a workspace. */
export interface AgentListSessionsMessage {
  type: "list";
  workspaceId: string;
  /** One provider; omitted lists every ACP provider. */
  provider?: AgentProviderId;
}

/**
 * Reopen a conversation the agent already stored. The agent replays its
 * history as ordinary `session/update` notifications.
 */
export interface AgentResumeMessage {
  type: "resume";
  workspaceId: string;
  sessionId: string;
  provider?: AgentProviderId;
  config?: Record<string, string>;
}

/** Extra input while a turn is running; the agent folds it into that turn. */
export interface AgentSteerMessage {
  type: "steer";
  text: string;
  attachments?: AgentPromptAttachment[];
}

/** Change one session setting; the agent answers with a fresh `config`. */
export interface AgentSetConfigMessage {
  type: "config";
  configId: string;
  value: string;
}

export type AgentClientMessage =
  | AgentStartMessage
  | AgentPromptMessage
  | AgentSteerMessage
  | AgentCancelMessage
  | AgentPermissionReplyMessage
  | AgentSetConfigMessage
  | AgentListSessionsMessage
  | AgentResumeMessage
  | AgentCloseMessage;

/** One stored conversation, as listed by the agent. */
export interface AgentSessionSummary {
  sessionId: string;
  title: string;
  /** ISO timestamp of the last update. */
  updatedAt: string;
  /** Which ACP agent owns the transcript. */
  provider?: AgentProviderId;
  /** Whether the agent turn is currently executing in the backend. */
  running?: boolean;
}

export interface AgentSessionListMessage {
  type: "sessions";
  workspaceId: string;
  sessions: AgentSessionSummary[];
  /** Why the lookup failed, if it did. */
  error?: string;
}

export interface AgentStatusMessage {
  type: "status";
  status: "spawning" | "ready" | "running" | "idle" | "log";
  provider?: string;
  sessionId?: string;
  pid?: number;
  detail?: string;
}

export interface AgentUpdateMessage {
  type: "update";
  update: AgentSessionUpdate;
}

export interface AgentPermissionRequestMessage {
  type: "permission_request";
  requestId: string;
  title?: string;
  toolCallId?: string;
  options: AgentPermissionOption[];
}

/** One entry of the agent's model catalogue (`model[effort]` pairs). */
export interface AgentModelOption {
  modelId: string;
  name: string;
  description?: string | null;
}

/** The session's settings and their current values. */
export interface AgentConfigMessage {
  type: "config";
  configOptions: AgentConfigOption[];
  /**
   * Every model/effort pair the agent accepts. The UI needs it because the
   * reasoning levels differ per model (and some models have none at all).
   */
  models?: AgentModelOption[];
}

export interface AgentDoneMessage {
  type: "done";
  stopReason: string;
}

export interface AgentErrorMessage {
  type: "error";
  message: string;
}

export interface AgentClosedMessage {
  type: "closed";
}

export type AgentServerMessage =
  | AgentStatusMessage
  | AgentConfigMessage
  | AgentUpdateMessage
  | AgentSessionListMessage
  | AgentPermissionRequestMessage
  | AgentDoneMessage
  | AgentErrorMessage
  | AgentClosedMessage;
