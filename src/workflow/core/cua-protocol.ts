export type CuaDesktop = "primary" | "secondary";

export type CuaRuntime = "docker" | "podman";

export type CuaLifecycleAction = "pull" | "run" | "start" | "stop" | "remove";

export type CuaComputerUseMode = "none" | "container";

export interface CuaContainerStatus {
  platform: string;
  runtime: CuaRuntime | null;
  available: CuaRuntime[];
  daemonUp: boolean;
  image: boolean;
  imageMatches: boolean;
  managed: boolean;
  container: "running" | "stopped" | "missing";
  desktopReady: boolean;
  desktopError: string | null;
  resumable: boolean;
  ready: boolean;
  problem: string | null;
  imageRef: string;
  baseImageRef: string;
  driverVersion: string;
  containerName: string;
  workspacePath: string;
  workspaceGuestPath: string;
  viewerPort: number | null;
  viewerUrl: string;
}

export interface CuaFrameResponse {
  png: string;
  format: "png" | "jpeg";
  viewerUrl: string;
  capturedAt: string;
}

export interface CuaExecResponse {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface AcpMcpServerSpec {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}
