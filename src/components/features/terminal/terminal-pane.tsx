import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCw, SquareTerminal, TriangleAlert } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type {
  TerminalClientMessage,
  TerminalServerMessage,
} from "#/workflow/core/terminal-protocol";
import { cn } from "#/utils/utils";

const TERMINAL_THEME = {
  background: "#050505",
  foreground: "#e5e5e5",
  cursor: "#34d399",
  cursorAccent: "#050505",
  selectionBackground: "#33415599",
  black: "#171717",
  red: "#e76a5e",
  green: "#a5e75e",
  yellow: "#e9c46a",
  blue: "#7dd3fc",
  magenta: "#c4b5fd",
  cyan: "#5eead4",
  white: "#e5e5e5",
  brightBlack: "#525252",
  brightRed: "#f87171",
  brightGreen: "#bef264",
  brightYellow: "#fcd34d",
  brightBlue: "#a5b4fc",
  brightMagenta: "#d8b4fe",
  brightCyan: "#99f6e4",
  brightWhite: "#fafafa",
};

function terminalSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${window.location.host}/ws/terminal`;
}

export interface TerminalPaneProps {
  /** Workspace whose folder becomes the shell's working directory. */
  workspaceId: string;
  className?: string;
}

/**
 * An xterm.js pane wired to the `/ws/terminal` pty host.
 *
 * One mount = one shell. The socket forwards keystrokes, viewport resizes
 * and the process exit so the pane can offer a fresh shell afterwards.
 */
export function TerminalPane({ workspaceId, className }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<"starting" | "ready" | "closed">(
    "starting",
  );
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily:
        '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: TERMINAL_THEME,
      allowProposedApi: true,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    termRef.current = term;

    const safeFit = () => {
      try {
        fitAddon.fit();
      } catch {
        // The pane can be measured at 0x0 while hidden; ignore.
      }
    };
    safeFit();

    const socket = new WebSocket(terminalSocketUrl());
    socketRef.current = socket;

    const send = (message: TerminalClientMessage) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    };

    socket.addEventListener("open", () => {
      send({ type: "start", workspaceId, cols: term.cols, rows: term.rows });
    });
    socket.addEventListener("message", (event) => {
      let message: TerminalServerMessage;
      try {
        message = JSON.parse(String(event.data)) as TerminalServerMessage;
      } catch {
        return;
      }
      switch (message.type) {
        case "output":
          term.write(message.data);
          break;
        case "ready":
          setStatus("ready");
          break;
        case "exit":
          setExitCode(message.code);
          setStatus("closed");
          break;
        case "error":
          setError(message.message);
          setStatus("closed");
          break;
        default:
          break;
      }
    });
    socket.addEventListener("close", () => setStatus("closed"));

    const dataSubscription = term.onData((data) => {
      send({ type: "input", data });
    });

    // Clicking anywhere in the pane should focus the shell. Bound
    // imperatively so the wrapper stays a plain container (no handlers on
    // a non-interactive element).
    const focusTerminal = () => term.focus();
    container.addEventListener("click", focusTerminal);

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        safeFit();
        send({ type: "resize", cols: term.cols, rows: term.rows });
      }, 120);
    });
    observer.observe(container);

    return () => {
      container.removeEventListener("click", focusTerminal);
      observer.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
      dataSubscription.dispose();
      socket.close();
      socketRef.current = null;
      termRef.current = null;
      term.dispose();
    };
  }, [workspaceId, generation]);

  const restart = useCallback(() => {
    setError(null);
    setExitCode(null);
    setStatus("starting");
    setGeneration((value) => value + 1);
  }, []);

  return (
    <div
      className={cn("relative flex min-h-0 flex-col bg-neutral-950", className)}
    >
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden p-2" />

      {status === "closed" ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-neutral-950/85 text-center">
          <SquareTerminal className="h-6 w-6 text-neutral-600" aria-hidden />
          <p className="text-xs text-neutral-300">
            {error ? "Terminal failed to start" : "Shell exited"}
            {exitCode !== null && !error ? ` (code ${exitCode})` : ""}
          </p>
          {error ? (
            <p className="flex max-w-sm items-start gap-1.5 px-4 text-[11px] text-rose-400">
              <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
              <span className="break-words">{error}</span>
            </p>
          ) : null}
          <button
            type="button"
            onClick={restart}
            className="flex items-center gap-1.5 rounded border border-neutral-700 px-2.5 py-1 text-[11px] text-neutral-200 hover:bg-neutral-800"
          >
            <RotateCw className="h-3 w-3" />
            New shell
          </button>
        </div>
      ) : null}
    </div>
  );
}
