import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type {
  TerminalClientMessage,
  TerminalServerMessage,
} from "../../core/terminal-protocol.ts";
import type { WorkspaceLookup } from "../../core/workspace.ts";

export const TERMINAL_SOCKET_PATH = "/ws/terminal";

/** Minimal shape of an HTTP server that can accept WebSocket upgrades. */
export type TerminalWebSocketHost = Pick<Server, "on">;

/**
 * A tiny pty host written in Python, so no native addon is required.
 *
 * `pty.fork()` gives the shell a real terminal (line editing, colours,
 * `isatty()` checks) and this loop pumps bytes between the pty and our
 * pipes. Resize frames travel on stdin as `NUL R <cols>,<rows> LF` — NUL
 * never shows up in ordinary keystrokes — so a resize becomes a real
 * `TIOCSWINSZ` plus `SIGWINCH` instead of a fake `stty` call.
 */
const PTY_HOST_SCRIPT = `
import fcntl, os, pty, select, signal, struct, sys, termios

rows, cols, cwd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
command = sys.argv[4:]
NUL = bytes([0])
LF = bytes([10])
CONTROL = NUL + b"R"

pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except OSError:
        pass
    env = os.environ.copy()
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    try:
        os.execvpe(command[0], command, env)
    except OSError as error:
        os.write(2, str(error).encode())
        os._exit(127)


def apply_size(row_count, col_count):
    try:
        fcntl.ioctl(
            fd,
            termios.TIOCSWINSZ,
            struct.pack("HHHH", row_count, col_count, 0, 0),
        )
        os.kill(pid, signal.SIGWINCH)
    except OSError:
        pass


apply_size(rows, cols)
stdin_fd = sys.stdin.fileno()
pending = b""

while True:
    try:
        ready, _, _ = select.select([fd, stdin_fd], [], [])
    except OSError:
        break
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        try:
            os.write(1, data)
        except OSError:
            break
    if stdin_fd in ready:
        try:
            chunk = os.read(stdin_fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        pending += chunk
        forwarded = b""
        while True:
            index = pending.find(CONTROL)
            if index < 0:
                forwarded += pending
                pending = b""
                break
            forwarded += pending[:index]
            end = pending.find(LF, index)
            if end < 0:
                pending = pending[index:]
                break
            frame = pending[index + 2:end].decode("ascii", "ignore")
            pending = pending[end + 1:]
            try:
                new_cols, new_rows = (int(part) for part in frame.split(","))
                apply_size(new_rows, new_cols)
            except ValueError:
                pass
        if forwarded:
            try:
                os.write(fd, forwarded)
            except OSError:
                break

status = 0
try:
    _, wait_status = os.waitpid(pid, 0)
    status = os.WEXITSTATUS(wait_status) if os.WIFEXITED(wait_status) else 1
except OSError:
    pass
sys.exit(status)
`;

function send(ws: WebSocket, message: TerminalServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function clampDimension(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? Math.round(value) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, 2), 500);
}

/** One WebSocket runs one shell. */
class TerminalSocketSession {
  private child: ChildProcessWithoutNullStreams | null = null;

  private disposed = false;

  private cols = 80;

  private rows = 24;

  constructor(
    private readonly ws: WebSocket,
    private readonly workspaces: WorkspaceLookup,
  ) {
    ws.on("message", (data) => this.handleMessage(data.toString()));
    ws.on("close", () => this.dispose());
    ws.on("error", () => this.dispose());
  }

  private handleMessage(raw: string): void {
    let message: TerminalClientMessage;
    try {
      message = JSON.parse(raw) as TerminalClientMessage;
    } catch {
      send(this.ws, { type: "error", message: "Invalid JSON message" });
      return;
    }

    switch (message.type) {
      case "start":
        this.start(message.workspaceId, message.cols, message.rows);
        break;
      case "input":
        this.child?.stdin.write(message.data);
        break;
      case "resize": {
        this.cols = clampDimension(message.cols, this.cols);
        this.rows = clampDimension(message.rows, this.rows);
        this.child?.stdin.write(`\0R${this.cols},${this.rows}\n`);
        break;
      }
      case "kill":
        this.dispose();
        break;
      default:
        send(this.ws, {
          type: "error",
          message: `Unknown message type: ${String(
            (message as { type?: string }).type,
          )}`,
        });
    }
  }

  private start(workspaceId?: string, cols?: number, rows?: number): void {
    if (this.child) {
      send(this.ws, { type: "error", message: "Terminal already running" });
      return;
    }

    const workspace = this.workspaces.get(workspaceId);
    if (!workspace) {
      send(this.ws, {
        type: "error",
        message: "Pick a workspace before opening a shell.",
      });
      return;
    }

    this.cols = clampDimension(cols, this.cols);
    this.rows = clampDimension(rows, this.rows);
    const workingDirectory = workspace.path;
    const shell = process.env.SHELL || "/bin/zsh";

    const child = spawn(
      "python3",
      [
        "-c",
        PTY_HOST_SCRIPT,
        String(this.rows),
        String(this.cols),
        workingDirectory,
        shell,
        "-il",
      ],
      {
        cwd: workingDirectory,
        env: { ...process.env, TERM: "xterm-256color" },
      },
    );

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) =>
      send(this.ws, { type: "output", data: chunk }),
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) =>
      send(this.ws, { type: "output", data: chunk }),
    );
    child.on("error", (error) => {
      send(this.ws, { type: "error", message: error.message });
      this.dispose();
    });
    child.on("exit", (code) => {
      send(this.ws, { type: "exit", code: code ?? 0 });
      this.child = null;
    });

    this.child = child;
    send(this.ws, {
      type: "ready",
      shell,
      cwd: workingDirectory,
      pid: child.pid,
    });
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.child?.kill();
    this.child = null;
    send(this.ws, { type: "exit", code: 0 });
  }
}

/**
 * Attach the terminal WebSocket endpoint to the dev server. Paths other than
 * `/ws/terminal` are ignored so Vite's own HMR socket keeps working.
 */
export function attachTerminalWebSocket(
  httpServer: TerminalWebSocketHost,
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
      if (pathname !== TERMINAL_SOCKET_PATH) return;
      if (options.authorize && !options.authorize(request, socket)) return;
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    },
  );

  wss.on("connection", (ws) => {
    new TerminalSocketSession(ws, options.workspaces);
  });

  return wss;
}
