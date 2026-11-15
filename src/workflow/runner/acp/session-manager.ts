import { WebSocket } from "ws";
import type {
  AgentPermissionRequestMessage,
  AgentPromptAttachment,
  AgentProviderId,
  AgentServerMessage,
  AgentSessionUpdate,
} from "../../core/agent-protocol.ts";
import {
  AcpClient,
  normalizeConfigOptions,
  type AcpPermissionOutcome,
  type AcpPermissionRequest,
} from "./client.ts";

function send(ws: WebSocket, message: AgentServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

export class ManagedAgentSession {
  readonly id: string;
  readonly workspaceId: string;
  readonly providerId: AgentProviderId;
  client: AcpClient | null = null;
  status: "ready" | "running" | "idle" = "ready";
  currentPrompt: string | null = null;
  lastStopReason: string | null = null;
  lastActivityAt = Date.now();

  readonly subscribers = new Set<WebSocket>();
  readonly allUpdates: AgentSessionUpdate[] = [];
  readonly pendingPermissions = new Map<
    string,
    {
      request: AgentPermissionRequestMessage;
      resolve: (outcome: AcpPermissionOutcome) => void;
    }
  >();

  private permissionSeq = 0;
  private disposed = false;

  constructor(options: {
    id: string;
    workspaceId: string;
    providerId: AgentProviderId;
    client?: AcpClient | null;
  }) {
    this.id = options.id;
    this.workspaceId = options.workspaceId;
    this.providerId = options.providerId;
    this.client = options.client ?? null;
  }

  attach(ws: WebSocket): void {
    this.subscribers.add(ws);
    this.lastActivityAt = Date.now();

    send(ws, {
      type: "status",
      status: "ready",
      provider: this.providerId,
      sessionId: this.id,
      pid: this.client?.pid,
    });

    this.sendConfigTo(ws);

    for (const update of this.allUpdates) {
      send(ws, { type: "update", update });
    }

    if (this.status === "running") {
      send(ws, { type: "status", status: "running" });
      for (const pending of this.pendingPermissions.values()) {
        send(ws, pending.request);
      }
    } else if (this.status === "idle") {
      if (this.lastStopReason) {
        send(ws, { type: "done", stopReason: this.lastStopReason });
      }
      send(ws, { type: "status", status: "idle" });
    }
  }

  detach(ws: WebSocket): void {
    this.subscribers.delete(ws);
    this.lastActivityAt = Date.now();
  }

  broadcast(message: AgentServerMessage): void {
    for (const ws of this.subscribers) {
      send(ws, message);
    }
  }

  onUpdate(update: AgentSessionUpdate): void {
    if (update.sessionUpdate === "config_option_update") {
      const options = normalizeConfigOptions(update.configOptions);
      this.client?.setConfigOptions(options);
      if (options.length > 0) this.sendConfig();
      return;
    }
    // If we're receiving agent content updates while marked idle, restore running status
    if (this.status !== "running" && this.currentPrompt !== null) {
      this.status = "running";
      this.broadcast({ type: "status", status: "running" });
    }
    this.allUpdates.push(update);
    this.lastActivityAt = Date.now();
    this.broadcast({ type: "update", update });
  }

  onStderr(line: string): void {
    this.broadcast({ type: "status", status: "log", detail: line });
  }

  requestPermission(
    request: AcpPermissionRequest,
  ): Promise<AcpPermissionOutcome> {
    this.permissionSeq += 1;
    const requestId = `perm-${this.permissionSeq}`;
    const message: AgentPermissionRequestMessage = {
      type: "permission_request",
      requestId,
      title:
        request.toolCall?.title ?? request.toolCall?.toolCallId ?? "Tool call",
      toolCallId: request.toolCall?.toolCallId,
      options: (request.options ?? []).map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
    };
    return new Promise<AcpPermissionOutcome>((resolve) => {
      this.pendingPermissions.set(requestId, { request: message, resolve });
      this.broadcast(message);
    });
  }

  resolvePermission(requestId: string, optionId?: string): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;
    this.pendingPermissions.delete(requestId);
    if (optionId) {
      pending.resolve({ outcome: "selected", optionId });
    } else {
      pending.resolve({ outcome: "cancelled" });
    }
  }

  sendConfigTo(ws: WebSocket): void {
    if (!this.client) return;
    send(ws, {
      type: "config",
      configOptions: this.client.configOptions,
      models: this.client.modelOptions,
    });
  }

  sendConfig(): void {
    if (!this.client) return;
    this.broadcast({
      type: "config",
      configOptions: this.client.configOptions,
      models: this.client.modelOptions,
    });
  }

  async setConfig(configId: string, value: string): Promise<void> {
    if (!this.client) return;
    await this.client.setConfigOption(configId, value);
    this.sendConfig();
  }

  async runPrompt(
    text: string,
    attachments: AgentPromptAttachment[] = [],
  ): Promise<void> {
    if (!text.trim() && attachments.length === 0) return;
    this.status = "running";
    this.currentPrompt = text;
    this.lastActivityAt = Date.now();
    this.broadcast({ type: "status", status: "running" });

    if (!this.client) {
      this.status = "idle";
      this.currentPrompt = null;
      this.broadcast({
        type: "error",
        message: "No agent client attached to this session",
      });
      this.broadcast({ type: "status", status: "idle" });
      return;
    }

    try {
      const { stopReason } = await this.client.prompt(text, attachments);
      this.status = "idle";
      this.currentPrompt = null;
      this.lastStopReason = stopReason;
      this.lastActivityAt = Date.now();
      this.broadcast({ type: "done", stopReason });
      this.broadcast({ type: "status", status: "idle" });
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        error.message.includes("timed out") &&
        this.client !== null;
      if (isTimeout) {
        this.broadcast({
          type: "status",
          status: "log",
          detail: `[warning] ${error.message} (continuing in background)`,
        });
        return;
      }

      this.status = "idle";
      this.currentPrompt = null;
      this.lastActivityAt = Date.now();
      const message = error instanceof Error ? error.message : String(error);
      this.broadcast({ type: "error", message });
      this.broadcast({ type: "status", status: "idle" });
    }
  }

  async steer(
    text: string,
    attachments: AgentPromptAttachment[] = [],
  ): Promise<void> {
    if (!this.client || (!text.trim() && attachments.length === 0)) return;
    this.broadcast({ type: "status", status: "running", detail: "Updating…" });
    const { outcome } = await this.client.steer(text, attachments);
    if (outcome !== "accepted") {
      await this.runPrompt(text, attachments);
    }
  }

  cancel(): void {
    this.client?.cancel();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const pending of this.pendingPermissions.values()) {
      pending.resolve({ outcome: "cancelled" });
    }
    this.pendingPermissions.clear();
    this.broadcast({ type: "closed" });
    this.subscribers.clear();

    try {
      this.client?.close();
    } catch {
      // Process may already be dead
    }
    this.client = null;
  }
}

export class AgentSessionManager {
  private readonly sessions = new Map<string, ManagedAgentSession>();

  get(sessionId: string): ManagedAgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  isRunning(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return session?.status === "running";
  }

  listForWorkspace(workspaceId: string): ManagedAgentSession[] {
    const results: ManagedAgentSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.workspaceId === workspaceId) {
        results.push(session);
      }
    }
    return results;
  }

  register(session: ManagedAgentSession): void {
    this.sessions.set(session.id, session);
  }

  remove(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.dispose();
      this.sessions.delete(sessionId);
    }
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
  }
}

export const agentSessionManager = new AgentSessionManager();
