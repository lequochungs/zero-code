/**
 * Wire protocol for the terminal WebSocket at `/ws/terminal`.
 *
 * One socket owns one shell. The browser sends keystrokes as `input`
 * frames and viewport changes as `resize` frames; the server streams the
 * pty output back as `output` frames.
 */

export interface TerminalStartMessage {
  type: "start";
  /** Workspace whose folder becomes the shell's cwd. */
  workspaceId: string;
  cols?: number;
  rows?: number;
}

export interface TerminalInputMessage {
  type: "input";
  data: string;
}

export interface TerminalResizeMessage {
  type: "resize";
  cols: number;
  rows: number;
}

export interface TerminalKillMessage {
  type: "kill";
}

export type TerminalClientMessage =
  | TerminalStartMessage
  | TerminalInputMessage
  | TerminalResizeMessage
  | TerminalKillMessage;

export interface TerminalReadyMessage {
  type: "ready";
  shell: string;
  cwd: string;
  pid?: number;
}

export interface TerminalOutputMessage {
  type: "output";
  data: string;
}

export interface TerminalExitMessage {
  type: "exit";
  code: number;
}

export interface TerminalErrorMessage {
  type: "error";
  message: string;
}

export type TerminalServerMessage =
  | TerminalReadyMessage
  | TerminalOutputMessage
  | TerminalExitMessage
  | TerminalErrorMessage;
