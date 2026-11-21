import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import type {
  AgentConfigChoice,
  AgentConfigOption,
  AgentModelOption,
  AgentPromptAttachment,
  AgentSessionUpdate,
} from "../../core/agent-protocol.ts";
import type { AcpMcpServerSpec } from "../../core/cua-protocol.ts";
import { JsonRpcPeer } from "./jsonrpc.ts";
import type { AcpProvider } from "./providers.ts";

/** ACP v1 protocol version (see @agentclientprotocol/sdk `PROTOCOL_VERSION`). */
export const ACP_PROTOCOL_VERSION = 1;

function toChoices(raw: unknown): AgentConfigChoice[] {
  if (!Array.isArray(raw)) return [];
  const choices: AgentConfigChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    // Select options can be grouped; flatten groups into one list.
    if (Array.isArray(record.options)) {
      choices.push(...toChoices(record.options));
      continue;
    }
    if (typeof record.value !== "string") continue;
    choices.push({
      value: record.value,
      name: typeof record.name === "string" ? record.name : record.value,
      description:
        typeof record.description === "string" ? record.description : undefined,
    });
  }
  return choices;
}

/**
 * ACP `configOptions` → the shape the UI consumes. The agent owns these
 * (model, reasoning effort, approval mode…), so unknown entries are kept
 * rather than dropped: the picker only renders what it recognises.
 */
export function normalizeConfigOptions(raw: unknown): AgentConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AgentConfigOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string") continue;
    const current = record.currentValue;
    options.push({
      id: record.id,
      name: typeof record.name === "string" ? record.name : record.id,
      description:
        typeof record.description === "string" ? record.description : undefined,
      category:
        typeof record.category === "string" ? record.category : undefined,
      type: record.type === "boolean" ? "boolean" : "select",
      currentValue:
        typeof current === "string" || typeof current === "boolean"
          ? current
          : null,
      options: toChoices(record.options),
    });
  }
  return options;
}

/** ACP `models.availableModels` → the flat list the picker needs. */
export function normalizeModels(raw: unknown): AgentModelOption[] {
  const list = (raw as { availableModels?: unknown } | null | undefined)
    ?.availableModels;
  if (!Array.isArray(list)) return [];
  const models: AgentModelOption[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.modelId !== "string") continue;
    models.push({
      modelId: record.modelId,
      name: typeof record.name === "string" ? record.name : record.modelId,
      description:
        typeof record.description === "string" ? record.description : undefined,
    });
  }
  return models;
}

/** ACP `session/list` → the summaries the chat sidebar shows. */
export function normalizeSessionList(raw: unknown): AcpSessionSummary[] {
  if (!Array.isArray(raw)) return [];
  const sessions: AcpSessionSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.sessionId !== "string") continue;
    sessions.push({
      sessionId: record.sessionId,
      title:
        typeof record.title === "string" && record.title.trim()
          ? record.title
          : "Untitled conversation",
      updatedAt:
        typeof record.updatedAt === "string"
          ? record.updatedAt
          : new Date(0).toISOString(),
    });
  }
  return sessions;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall?: {
    toolCallId?: string;
    title?: string | null;
    kind?: string | null;
  };
  options: AcpPermissionOption[];
}

export type AcpPermissionOutcome =
  { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export interface AcpPromptResult {
  stopReason: string;
}

/**
 * Turn the composer's attachments into ACP content blocks. Images stay images
 * so vision models see them; text files become embedded resources; binary
 * files ride along as base64 resources rather than requiring a local path.
 */
export function promptContentBlocks(
  text: string,
  attachments: AgentPromptAttachment[] = [],
): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (text.trim()) blocks.push({ type: "text", text });

  for (const attachment of attachments) {
    if (attachment.kind === "image" && attachment.data) {
      blocks.push({
        type: "image",
        mimeType: attachment.mimeType,
        data: attachment.data,
      });
      continue;
    }
    const uri = `attachment://${encodeURIComponent(
      attachment.id,
    )}/${encodeURIComponent(attachment.name)}`;
    if (attachment.text !== undefined) {
      blocks.push({
        type: "resource",
        resource: {
          uri,
          mimeType: attachment.mimeType,
          text: attachment.text,
        },
      });
    } else if (attachment.data) {
      blocks.push({
        type: "resource",
        resource: {
          uri,
          mimeType: attachment.mimeType,
          blob: attachment.data,
        },
      });
    }
  }

  if (blocks.length === 0) {
    blocks.push({ type: "text", text: "Review the attached context." });
  }
  return blocks;
}

/** The subset of `ChildProcess` the client needs; tests inject a fake. */
export interface AcpChildProcess {
  stdin: { write(chunk: string): boolean };
  stdout: {
    on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  };
  stderr?: {
    on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  } | null;
  pid?: number;
  kill(signal?: NodeJS.Signals): boolean;
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export type AcpSpawner = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdio: ["pipe", "pipe", "pipe"];
  },
) => AcpChildProcess;

export interface AcpClientOptions {
  provider: AcpProvider;
  cwd: string;
  /** Reopen this stored conversation instead of starting a new one. */
  sessionId?: string;
  /** Optional MCP servers (e.g. TryCua Desktop VM) attached to this session. */
  mcpServers?: AcpMcpServerSpec[];
  spawn?: AcpSpawner;
  requestTimeoutMs?: number;
  onUpdate?: (update: AgentSessionUpdate) => void;
  onPermission?: (
    request: AcpPermissionRequest,
  ) => Promise<AcpPermissionOutcome>;
  onStderr?: (line: string) => void;
}

/** One conversation the agent has stored for a working directory. */
export interface AcpSessionSummary {
  sessionId: string;
  title: string;
  updatedAt: string;
}

/** Same folder, tolerating `/tmp` vs `/private/tmp` style symlinks. */
function sameFolder(left: string, right: string): boolean {
  const resolve = (value: string) => {
    try {
      return realpathSync(value);
    } catch {
      return path.resolve(value);
    }
  };
  return resolve(left) === resolve(right);
}

interface AcpConnection {
  child: AcpChildProcess;
  peer: JsonRpcPeer;
}

/**
 * One ACP agent process plus one session.
 *
 * Lifecycle: spawn → initialize → session/new | session/load →
 * N × session/prompt → close.
 */
/**
 * The environment an adapter starts with.
 *
 * AGY reads its gateway and admin-settings paths from `AGY_*`/`ANTIGRAVITY_*`.
 * A runner started from a shell that exported them would quietly drive a
 * different AGY, so they are dropped and AGY starts from its own configuration,
 * exactly like the CLI.
 */
function childEnv(provider: AcpProvider): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...provider.env };
  if (provider.id !== "agy") return env;
  for (const name of Object.keys(env)) {
    if (name.startsWith("AGY_") || name.startsWith("ANTIGRAVITY_"))
      delete env[name];
  }
  return env;
}

export class AcpClient {
  readonly sessionId: string;

  readonly pid?: number;

  private readonly peer: JsonRpcPeer;

  private readonly child: AcpChildProcess;

  private closed = false;

  /** Settings the agent advertised for this session (model, effort, mode…). */
  private config: AgentConfigOption[];

  /** Every model×effort pair the agent accepts. */
  private models: AgentModelOption[];

  private constructor(
    options: AcpClientOptions,
    child: AcpChildProcess,
    sessionId: string,
    peer: JsonRpcPeer,
    config: AgentConfigOption[],
    models: AgentModelOption[],
  ) {
    this.child = child;
    this.sessionId = sessionId;
    this.peer = peer;
    this.config = config;
    this.models = models;
    this.pid = child.pid;
  }

  get modelOptions(): AgentModelOption[] {
    return this.models;
  }

  get configOptions(): AgentConfigOption[] {
    return this.config;
  }

  /** Replace the cached settings, e.g. from a `config_option_update` notice. */
  setConfigOptions(next: AgentConfigOption[]): void {
    if (next.length > 0) this.config = next;
  }

  /** Change one setting and return the agent's updated set. */
  async setConfigOption(
    configId: string,
    value: string | boolean,
  ): Promise<AgentConfigOption[]> {
    const result = (await this.peer.request("session/set_config_option", {
      sessionId: this.sessionId,
      configId,
      value,
    })) as { configOptions?: unknown };
    const next = normalizeConfigOptions(result?.configOptions);
    if (next.length > 0) this.config = next;
    return this.config;
  }

  static async start(options: AcpClientOptions): Promise<AcpClient> {
    const { child, peer } = await AcpClient.open(options);

    try {
      const mcpServers = options.mcpServers ?? [];
      const session = (
        options.sessionId
          ? await peer.request(
              "session/load",
              {
                sessionId: options.sessionId,
                cwd: options.cwd,
                mcpServers,
              },
              0,
            )
          : await peer.request("session/new", {
              cwd: options.cwd,
              mcpServers,
            })
      ) as {
        sessionId?: string;
        configOptions?: unknown;
        models?: unknown;
      };

      const sessionId = options.sessionId ?? session?.sessionId;
      if (!sessionId) {
        throw new Error("ACP session/new did not return a sessionId");
      }

      return new AcpClient(
        options,
        child,
        sessionId,
        peer,
        normalizeConfigOptions(session.configOptions),
        normalizeModels(session.models),
      );
    } catch (error) {
      peer.dispose("failed to start");
      AcpClient.kill(child);
      throw error;
    }
  }

  /**
   * List the conversations the agent already stores for a folder. Codex keeps
   * the transcripts; walking them beats keeping a second copy in the app.
   */
  static async listSessions(
    options: AcpClientOptions & { cursor?: string | null },
  ): Promise<AcpSessionSummary[]> {
    const { child, peer } = await AcpClient.open(options);
    try {
      const result = (await peer.request("session/list", {
        cwd: options.cwd,
        cursor: options.cursor ?? null,
      })) as { sessions?: unknown };
      // Codex filters by `cwd` itself; AGY returns every thread, so filter
      // again here to keep each workspace's history separate.
      const raw = Array.isArray(result?.sessions) ? result.sessions : [];
      return normalizeSessionList(
        raw.filter((item) => {
          const cwd = (item as { cwd?: unknown } | null)?.cwd;
          return typeof cwd !== "string" || sameFolder(cwd, options.cwd);
        }),
      );
    } finally {
      peer.dispose("list finished");
      AcpClient.kill(child);
    }
  }

  private static kill(child: AcpChildProcess): void {
    try {
      child.kill("SIGTERM");
    } catch {
      // Process may already be gone.
    }
  }

  /** Spawn the adapter and complete the ACP handshake. */
  private static async open(options: AcpClientOptions): Promise<AcpConnection> {
    const spawner: AcpSpawner =
      options.spawn ??
      ((command, args, spawnOptions) =>
        spawn(command, args, spawnOptions) as unknown as AcpChildProcess);

    const child = spawner(options.provider.command, options.provider.args, {
      cwd: options.cwd,
      env: childEnv(options.provider),
      stdio: ["pipe", "pipe", "pipe"],
    });

    const peer = new JsonRpcPeer((line) => {
      child.stdin.write(`${line}\n`);
    }, options.requestTimeoutMs);

    child.stdout.on("data", (chunk) => peer.push(chunk));
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString().trim();
      if (text) options.onStderr?.(text);
    });
    child.on("exit", () => peer.dispose("process exited"));
    // A missing binary or a spawn failure is an async "error" event; without
    // a listener Node rethrows it and takes the whole dev server down.
    child.on("error", (error) => {
      const detail = `failed to start ${options.provider.command}: ${error.message}`;
      options.onStderr?.(detail);
      peer.dispose(detail);
    });

    peer.onNotification((method, params) => {
      if (method !== "session/update") return;
      const update = (params as { update?: AgentSessionUpdate } | undefined)
        ?.update;
      if (update) options.onUpdate?.(update);
    });

    peer.onRequest("session/request_permission", async (params) => {
      const request = params as AcpPermissionRequest;
      const outcome = options.onPermission
        ? await options.onPermission(request)
        : ({ outcome: "cancelled" } as const);
      return { outcome };
    });

    try {
      await peer.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "zero-code", version: "0.1.0" },
      });
      return { child, peer };
    } catch (error) {
      peer.dispose("failed to start");
      AcpClient.kill(child);
      throw error;
    }
  }

  async prompt(
    text: string,
    attachments: AgentPromptAttachment[] = [],
  ): Promise<AcpPromptResult> {
    const result = (await this.peer.request(
      "session/prompt",
      {
        sessionId: this.sessionId,
        prompt: promptContentBlocks(text, attachments),
      },
      0,
    )) as { stopReason?: string };
    return { stopReason: result?.stopReason ?? "end_turn" };
  }

  /**
   * Hand the agent more input while a turn is running (ACP
   * `_session/steering`). `idleBehavior: promptRequired` keeps ownership with
   * us when the turn already finished, instead of silently starting a new one.
   */
  async steer(
    text: string,
    attachments: AgentPromptAttachment[] = [],
  ): Promise<{ outcome: string }> {
    const result = (await this.peer.request("_session/steering", {
      sessionId: this.sessionId,
      prompt: promptContentBlocks(text, attachments),
      _meta: { steering: { idleBehavior: "promptRequired" } },
    })) as { outcome?: string } | undefined;
    return { outcome: result?.outcome ?? "failed" };
  }

  cancel(): void {
    this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.peer.dispose("closed by client");
    try {
      this.child.kill("SIGTERM");
    } catch {
      // Process may already be gone.
    }
  }
}
