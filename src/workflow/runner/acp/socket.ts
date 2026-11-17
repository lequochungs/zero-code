import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type {
  AgentClientMessage,
  AgentPromptAttachment,
  AgentProviderId,
  AgentServerMessage,
} from "../../core/agent-protocol.ts";
import { AcpClient } from "./client.ts";
import { resolveAcpProvider } from "./providers.ts";
import { listWorkspaceSessions } from "./sessions.ts";
import type { WorkspaceLookup } from "../../core/workspace.ts";
import { ManagedAgentSession, agentSessionManager } from "./session-manager.ts";
import { resolveCuaMcpServer } from "../cua/container.ts";

export const AGENT_SOCKET_PATH = "/ws/agent";

/** Minimal shape of an HTTP server that can accept WebSocket upgrades. */
export type AgentWebSocketHost = Pick<Server, "on">;

function send(ws: WebSocket, message: AgentServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

/**
 * WebSocket connection handler for ACP agent sessions.
 * A connection attaches to a ManagedAgentSession in the background session manager.
 * Closing the WebSocket detaches the socket but keeps the session running in the background.
 *
 * Client → server: start | message | cancel | permission | close
 * Server → client: status | update | permission_request | done | error | closed
 */
class AgentSocketSession {
  private session: ManagedAgentSession | null = null;

  /** A history lookup spawns a short-lived adapter; keep it single-flight. */
  private listing = false;

  constructor(
    private readonly ws: WebSocket,
    private readonly workspaces: WorkspaceLookup,
  ) {
    ws.on("message", (data) => {
      void this.handleMessage(data.toString());
    });
    ws.on("close", () => this.detach());
    ws.on("error", () => this.detach());
  }

  private async handleMessage(raw: string): Promise<void> {
    let message: AgentClientMessage;
    try {
      message = JSON.parse(raw) as AgentClientMessage;
    } catch {
      send(this.ws, { type: "error", message: "Invalid JSON message" });
      return;
    }

    try {
      switch (message.type) {
        case "start":
          await this.start(
            message.provider,
            message.prompt,
            message.workspaceId,
            message.config,
            undefined,
            message.attachments,
          );
          break;
        case "resume":
          await this.start(
            message.provider,
            "",
            message.workspaceId,
            message.config,
            message.sessionId,
          );
          break;
        case "list":
          await this.listSessions(message.workspaceId, message.provider);
          break;
        case "config":
          if (this.session && !message.configId.startsWith("__")) {
            await this.session.setConfig(message.configId, message.value);
          }
          break;
        case "steer":
          if (this.session) {
            await this.session.steer(message.text, message.attachments);
          }
          break;
        case "message":
          if (this.session) {
            await this.session.runPrompt(message.text, message.attachments);
          }
          break;
        case "cancel":
          this.session?.cancel();
          break;
        case "permission":
          this.session?.resolvePermission(message.requestId, message.optionId);
          break;
        case "close":
          this.closeSession();
          break;
        default:
          send(this.ws, {
            type: "error",
            message: `Unknown message type: ${String(
              (message as { type?: string }).type,
            )}`,
          });
      }
    } catch (error) {
      send(this.ws, {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async start(
    providerId: AgentProviderId | undefined,
    prompt: string,
    workspaceId: string | undefined,
    config?: Record<string, string>,
    sessionId?: string,
    attachments: AgentPromptAttachment[] = [],
  ): Promise<void> {
    if (this.session) {
      this.session.detach(this.ws);
      this.session = null;
    }

    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      send(this.ws, {
        type: "error",
        message: "Pick a workspace before starting the agent.",
      });
      return;
    }

    if (providerId === "simulate") {
      await this.simulate(prompt, workspace.path, workspace.id, attachments);
      return;
    }

    // If this session is already running or managed in memory, reattach to it.
    if (sessionId) {
      const existing = agentSessionManager.get(sessionId);
      if (existing) {
        this.session = existing;
        existing.attach(this.ws);
        if (config) {
          await this.applyConfig(existing, config);
        }
        if (prompt.trim() || attachments.length > 0) {
          await existing.runPrompt(prompt, attachments);
        }
        return;
      }
    }

    const provider = resolveAcpProvider(
      providerId ?? "codex",
      config?.__llm_provider ?? (sessionId ? "native" : undefined),
    );
    if (!provider) {
      send(this.ws, {
        type: "error",
        message: `Unknown ACP provider: ${providerId ?? "codex"}`,
      });
      return;
    }

    const workingDir = workspace.path;
    send(this.ws, {
      type: "status",
      status: "spawning",
      provider: provider.id,
      detail: `${workspace.name} · ${provider.command}`,
    });

    const targetSessionId = sessionId ?? `init-${Date.now()}`;
    const managedSession = new ManagedAgentSession({
      id: targetSessionId,
      workspaceId: workspace.id,
      providerId: provider.id,
    });

    // Wire update events while start/load is running
    managedSession.subscribers.add(this.ws);

    const cuaMcp = await resolveCuaMcpServer(workingDir).catch(() => null);
    const client = await AcpClient.start({
      provider,
      cwd: workingDir,
      sessionId,
      mcpServers: cuaMcp ? [cuaMcp] : [],
      onUpdate: (update) => managedSession.onUpdate(update),
      onPermission: (request) => managedSession.requestPermission(request),
      onStderr: (line) => managedSession.onStderr(line),
    });

    // Use the actual sessionId returned by the client
    (managedSession as { id: string }).id = client.sessionId;
    managedSession.client = client;
    agentSessionManager.register(managedSession);
    this.session = managedSession;

    send(this.ws, {
      type: "status",
      status: "ready",
      provider: provider.id,
      sessionId: client.sessionId,
      pid: client.pid,
    });

    // The agent decides which settings exist; the UI mirrors them.
    managedSession.sendConfigTo(this.ws);
    await this.applyConfig(managedSession, config);

    if (prompt.trim() || attachments.length > 0) {
      await managedSession.runPrompt(prompt, attachments);
    } else if (sessionId) {
      send(this.ws, { type: "done", stopReason: "resumed" });
      send(this.ws, { type: "status", status: "idle" });
    } else {
      send(this.ws, { type: "status", status: "idle" });
    }
  }

  /**
   * Hand the UI the conversations the ACP agents already have for this
   * folder. Each adapter keeps its own transcripts; we only read its index.
   */
  private async listSessions(
    workspaceId: string,
    providerId?: AgentProviderId,
  ): Promise<void> {
    if (this.listing) return;
    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      send(this.ws, {
        type: "sessions",
        workspaceId,
        sessions: [],
        error: "Unknown workspace.",
      });
      return;
    }
    this.listing = true;
    try {
      const { sessions, errors } = await listWorkspaceSessions(
        workspace.path,
        providerId,
      );

      const activeSessions = agentSessionManager.listForWorkspace(workspaceId);
      for (const active of activeSessions) {
        const found = sessions.find((s) => s.sessionId === active.id);
        if (found) {
          found.running = active.status === "running";
        } else {
          sessions.unshift({
            sessionId: active.id,
            title: active.currentPrompt
              ? active.currentPrompt.slice(0, 60)
              : "Active conversation",
            updatedAt: new Date(active.lastActivityAt).toISOString(),
            provider: active.providerId,
            running: active.status === "running",
          });
        }
      }

      send(this.ws, {
        type: "sessions",
        workspaceId,
        sessions,
        // A single unavailable agent should not hide the others' history.
        error:
          sessions.length === 0 && errors.length > 0
            ? errors.join("; ")
            : undefined,
      });
    } catch (error) {
      send(this.ws, {
        type: "sessions",
        workspaceId,
        sessions: [],
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.listing = false;
    }
  }

  /**
   * Apply the settings the user picked before the session existed. The order
   * follows the agent's own list because some options depend on others
   * (reasoning effort is limited by the chosen model).
   */
  private async applyConfig(
    session: ManagedAgentSession,
    config?: Record<string, string>,
  ): Promise<void> {
    if (!session.client || !config) return;
    const order = session.client.configOptions.map((option) => option.id);
    const entries = Object.entries(config).sort(
      ([a], [b]) => order.indexOf(a) - order.indexOf(b),
    );
    for (const [configId, value] of entries) {
      // Availability is re-checked each time: switching to a model with a
      // fixed reasoning level removes the `reasoning_effort` option.
      const known = session.client.configOptions.some(
        (option) => option.id === configId,
      );
      if (!known) continue;
      try {
        await session.client.setConfigOption(configId, value);
      } catch {
        // A rejected setting should not keep the session from starting.
      }
    }
    session.sendConfig();
  }

  private async simulate(
    prompt: string,
    workspacePath: string,
    workspaceId: string,
    attachments: AgentPromptAttachment[],
  ): Promise<void> {
    const simSession = new ManagedAgentSession({
      id: `sim-${Date.now()}`,
      workspaceId,
      providerId: "simulate",
    });
    this.session = simSession;
    simSession.attach(this.ws);

    send(this.ws, { type: "status", status: "running", provider: "simulate" });
    const attachmentNote =
      attachments.length > 0
        ? `\nAttachments: ${attachments
            .map((attachment) => attachment.name)
            .join(", ")}`
        : "";
    const promptText = prompt.trim()
      ? `[simulated] ${prompt.trim().slice(0, 200)}`
      : "[simulated] (attachment-only prompt)";
    const text = `${promptText}\n\nWorkspace: \`${workspacePath}\`${attachmentNote}`;
    send(this.ws, {
      type: "update",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    });
    send(this.ws, { type: "done", stopReason: "end_turn" });
    send(this.ws, { type: "status", status: "idle", provider: "simulate" });
  }

  private detach(): void {
    if (this.session) {
      this.session.detach(this.ws);
      this.session = null;
    }
  }

  private closeSession(): void {
    if (this.session) {
      const sessionId = this.session.id;
      this.session = null;
      agentSessionManager.remove(sessionId);
    }
  }
}

/**
 * Attach the ACP WebSocket endpoint to the dev server. Returns the server so
 * the caller can close it on shutdown.
 */
export function attachAgentWebSocket(
  httpServer: AgentWebSocketHost,
  options: {
    workspaces: WorkspaceLookup;
    /** Reject an upgrade that is not carrying a valid session cookie. */
    authorize?: (request: IncomingMessage, socket: Duplex) => boolean;
  },
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on(
    "upgrade",
    (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      if (pathname !== AGENT_SOCKET_PATH) return;
      if (options.authorize && !options.authorize(request, socket)) return;
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    },
  );

  wss.on("connection", (ws) => {
    new AgentSocketSession(ws, options.workspaces);
  });

  wss.on("close", () => {
    agentSessionManager.disposeAll();
  });

  return wss;
}
