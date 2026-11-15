/**
 * Minimal JSON-RPC 2.0 peer for ACP's newline-delimited JSON stream.
 *
 * ACP v1 exchanges one JSON object per line over the agent's stdio. This peer
 * owns framing, request/response correlation, and agent-initiated requests
 * (notably `session/request_permission`).
 */

export type JsonRpcId = number | string;

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcOutgoing {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorShape;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export type JsonRpcRequestHandler = (
  params: unknown,
) => unknown | Promise<unknown>;
export type JsonRpcNotificationHandler = (
  method: string,
  params: unknown,
) => void;
export type JsonRpcWriteLine = (line: string) => void;

export class JsonRpcPeer {
  private nextId = 1;

  private readonly pending = new Map<JsonRpcId, PendingRequest>();

  private readonly requestHandlers = new Map<string, JsonRpcRequestHandler>();

  private readonly notificationHandlers = new Set<JsonRpcNotificationHandler>();

  private buffer = "";

  private disposed = false;

  constructor(
    private readonly writeLine: JsonRpcWriteLine,
    private readonly requestTimeoutMs = 120_000,
  ) {}

  /** Feed raw bytes from the agent's stdout into the line decoder. */
  push(chunk: string | Uint8Array): void {
    this.buffer +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) void this.dispatch(line);
      newlineIndex = this.buffer.indexOf("\n");
    }
  }

  request(
    method: string,
    params?: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new Error("ACP connection is closed"));
    }
    const effectiveTimeout =
      timeoutMs !== undefined ? timeoutMs : this.requestTimeoutMs;
    if (effectiveTimeout <= 0) {
      return new Promise((resolve, reject) => {
        const id = this.nextId++;
        this.pending.set(id, { resolve, reject });
        this.send({ jsonrpc: "2.0", id, method, params });
      });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request timed out: ${method}`));
      }, effectiveTimeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.disposed) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  onRequest(method: string, handler: JsonRpcRequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(handler: JsonRpcNotificationHandler): void {
    this.notificationHandlers.add(handler);
  }

  dispose(reason = "closed"): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(`ACP connection ${reason}`));
      this.pending.delete(id);
    }
  }

  private send(message: JsonRpcOutgoing): void {
    this.writeLine(JSON.stringify(message));
  }

  private async dispatch(line: string): Promise<void> {
    let message: {
      id?: JsonRpcId;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: JsonRpcErrorShape;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }

    const hasId = message.id !== undefined;

    if (hasId && message.method === undefined) {
      const pending = this.pending.get(message.id as JsonRpcId);
      if (!pending) return;
      this.pending.delete(message.id as JsonRpcId);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error(message.error.message || "ACP error"));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method === undefined) return;

    if (hasId) {
      const handler = this.requestHandlers.get(message.method);
      if (!handler) {
        this.send({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32601,
            message: `Method not found: ${message.method}`,
          },
        });
        return;
      }
      try {
        const result = await handler(message.params);
        this.send({ jsonrpc: "2.0", id: message.id, result: result ?? {} });
      } catch (error) {
        this.send({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
      return;
    }

    for (const handler of this.notificationHandlers) {
      handler(message.method, message.params);
    }
  }
}
