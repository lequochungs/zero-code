import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AcpMcpServerSpec,
  CuaContainerStatus,
  CuaExecResponse,
  CuaFrameResponse,
  CuaLifecycleAction,
  CuaRuntime,
} from "../../core/cua-protocol.ts";

const execFileAsync = promisify(execFile);

export const CUA_DRIVER_VERSION = "0.37.0";
export const BASE_IMAGE_REPOSITORY = "docker.io/trycua/xfce-cua";
export const BASE_IMAGE_DIGEST =
  "sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b";
export const BASE_IMAGE = `${BASE_IMAGE_REPOSITORY}@${BASE_IMAGE_DIGEST}`;
export const IMAGE_REPOSITORY = "localhost/zero-code/cua-local-vm";
export const IMAGE_LAYER_VERSION = "1";
export const IMAGE = `${IMAGE_REPOSITORY}:driver-${CUA_DRIVER_VERSION}-v${IMAGE_LAYER_VERSION}`;
export const CONTAINER_NAME = "zero-code-computer";

export const MANAGED_LABEL = "com.zerocode.local-vm";
export const DRIVER_LABEL = "com.zerocode.cua-driver";
export const BASE_IMAGE_LABEL = "com.zerocode.cua-base";
export const IMAGE_LAYER_LABEL = "com.zerocode.image-layer";

export const VM_WORKSPACE_GUEST = "/home/cua/workspace";
export const DISPLAY = ":1";
export const CUA_SOCKET = "/run/user/1000/zero-code-cua.sock";
export const CUA_EXECUTABLE = "/usr/local/libexec/zero-code/cua-driver";
export const INTERNAL_VIEWER_PORT = 6901;
export const HOST_VIEWER_PORT = Number.parseInt(
  process.env.ZC_CUA_VIEWER_PORT ?? "6081",
  10,
);

const LINUX_WHEELS = {
  x86_64: {
    url: "https://files.pythonhosted.org/packages/3b/b0/97f6d8828b8a6ca3649ad7150ddbc23addde56f014c9bd407876484ecb8d/cua_driver-0.37.0-py3-none-manylinux_2_31_x86_64.whl",
    sha256: "e530ee36226d99516ef7ec696ba31d516e487ae5e5effdd5e2610c56af3eee19",
  },
  aarch64: {
    url: "https://files.pythonhosted.org/packages/dc/33/81e2531353837f80358fbf56629a74f50d7f097af4b5f67626b0afce2d61/cua_driver-0.37.0-py3-none-manylinux_2_31_aarch64.whl",
    sha256: "1a0103fd7fa5e9d51ee3ce26d502eb4187702282b3f4bcf1e9c09c6ce9f9d558",
  },
} as const;

function defaultVmWorkspaceDir(): string {
  const dataDir = path.resolve(
    process.env.ZC_DATA_DIR ?? path.join(process.cwd(), ".zero-code"),
  );
  return path.join(dataDir, "vm-home");
}

function augmentedPath(): string {
  const current = process.env.PATH ?? "";
  const extras = [
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  return [...new Set([...current.split(path.delimiter), ...extras])]
    .filter(Boolean)
    .join(path.delimiter);
}

async function runCmd(
  command: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(command, args, {
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    encoding: "utf8",
    env: { ...process.env, PATH: augmentedPath() },
  });
  return { stdout, stderr };
}

export function managedImageDockerfile(): string {
  return `FROM ${BASE_IMAGE}
USER root
RUN set -eux; \\
    arch="$(uname -m)"; \\
    case "$arch" in \\
      x86_64) wheel_url='${LINUX_WHEELS.x86_64.url}'; wheel_sha='${LINUX_WHEELS.x86_64.sha256}'; wheel_path='/tmp/cua_driver-${CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_x86_64.whl' ;; \\
      aarch64|arm64) wheel_url='${LINUX_WHEELS.aarch64.url}'; wheel_sha='${LINUX_WHEELS.aarch64.sha256}'; wheel_path='/tmp/cua_driver-${CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_aarch64.whl' ;; \\
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \\
    esac; \\
    curl -fsSL "$wheel_url" -o "$wheel_path"; \\
    echo "$wheel_sha  $wheel_path" | sha256sum -c -; \\
    /opt/venv/bin/python -m pip install --no-cache-dir --force-reinstall --no-deps "$wheel_path"; \\
    rm -f "$wheel_path"; \\
    driver_bin="$(find /opt/venv/lib -path '*/cua_driver/bin/cua-driver' -type f -print -quit)"; \\
    test -n "$driver_bin"; \\
    install -D -m 0755 "$driver_bin" ${CUA_EXECUTABLE}; \\
    install -d -o cua -g cua -m 0755 ${VM_WORKSPACE_GUEST}; \\
    test "$(${CUA_EXECUTABLE} --version)" = "cua-driver ${CUA_DRIVER_VERSION}"
RUN printf '%s\\n' \\
      '#!/bin/sh' \\
      'attempt=0' \\
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \\
      '  attempt=$((attempt + 1))' \\
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \\
      '  sleep 1' \\
      'done' \\
      'exec env CUA_DRIVER_BROWSER_NO_SANDBOX=1 CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=200 NO_COLOR=1 ${CUA_EXECUTABLE} serve --socket ${CUA_SOCKET} --permission-mode standard --grant existing-profile --cursor-reduced-motion on' \\
      > /usr/local/bin/start-zero-code-cua-driver.sh \\
    && chmod 0755 /usr/local/bin/start-zero-code-cua-driver.sh
RUN printf '%s\\n' \\
      '' \\
      '[program:zero-code-cua-driver]' \\
      'command=/usr/local/bin/start-zero-code-cua-driver.sh' \\
      'user=cua' \\
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \\
      'autorestart=true' \\
      'startsecs=2' \\
      'stdout_logfile=/var/log/supervisor/cua-driver.log' \\
      'stderr_logfile=/var/log/supervisor/cua-driver.error.log' \\
      'priority=30' \\
      >> /etc/supervisor/supervisord.conf
LABEL ${MANAGED_LABEL}="1" \\
      ${DRIVER_LABEL}="${CUA_DRIVER_VERSION}" \\
      ${BASE_IMAGE_LABEL}="${BASE_IMAGE_DIGEST}" \\
      ${IMAGE_LAYER_LABEL}="${IMAGE_LAYER_VERSION}"
`;
}

export function cuaExecArgs(
  args: string[],
  options: { container?: string; interactive?: boolean } = {},
): string[] {
  return [
    "exec",
    ...(options.interactive ? ["-i"] : []),
    "-u",
    "cua",
    "-e",
    "HOME=/home/cua",
    "-e",
    `DISPLAY=${DISPLAY}`,
    "-e",
    "CUA_DRIVER_INSTALL_CHANNEL=python_package",
    "-e",
    "CUA_DRIVER_RS_TELEMETRY_ENABLED=0",
    options.container ?? CONTAINER_NAME,
    CUA_EXECUTABLE,
    ...args,
  ];
}

async function detectRuntimes(): Promise<{
  runtime: CuaRuntime | null;
  available: CuaRuntime[];
  daemonUp: boolean;
}> {
  const candidates: CuaRuntime[] = ["docker", "podman"];
  const available: CuaRuntime[] = [];
  let activeRuntime: CuaRuntime | null = null;
  let daemonUp = false;

  for (const candidate of candidates) {
    try {
      await runCmd(
        process.platform === "win32" ? "where.exe" : "which",
        [candidate],
        3_000,
      );
      available.push(candidate);
    } catch {
      continue;
    }
  }

  for (const candidate of available) {
    try {
      const infoArgs =
        candidate === "podman"
          ? ["info", "--format", "json"]
          : ["info", "--format", "{{.ServerVersion}}"];
      await runCmd(candidate, infoArgs, 8_000);
      activeRuntime = candidate;
      daemonUp = true;
      break;
    } catch {
      // daemon not up for this candidate
    }
  }

  return {
    runtime: activeRuntime ?? available[0] ?? null,
    available,
    daemonUp,
  };
}

function buildViewerUrl(password: string | null, port: number | null): string {
  const customBase = process.env.ZC_CUA_VIEWER_BASE_URL?.trim();
  if (customBase) {
    const params = new URLSearchParams({
      autoconnect: "true",
      resize: "scale",
      path: process.env.ZC_CUA_VIEWER_WS_PATH?.trim() || "cua-vnc/websockify",
    });
    if (password) params.set("password", password);
    return `${customBase}#${params.toString()}`;
  }
  if (!port) return "";
  const base = `http://127.0.0.1:${port}/vnc.html`;
  if (!password) return `${base}#autoconnect=true&resize=scale`;
  const params = new URLSearchParams({
    autoconnect: "true",
    resize: "scale",
    password,
  });
  return `${base}#${params.toString()}`;
}

export async function getCuaContainerStatus(options?: {
  probeDesktop?: boolean;
  workspaceDir?: string;
}): Promise<CuaContainerStatus> {
  const workspacePath = options?.workspaceDir ?? defaultVmWorkspaceDir();
  const rt = await detectRuntimes();

  const status: CuaContainerStatus = {
    platform: process.platform,
    runtime: rt.runtime,
    available: rt.available,
    daemonUp: rt.daemonUp,
    image: false,
    imageMatches: false,
    managed: false,
    container: "missing",
    desktopReady: false,
    desktopError: null,
    resumable: false,
    ready: false,
    problem: null,
    imageRef: IMAGE,
    baseImageRef: BASE_IMAGE,
    driverVersion: CUA_DRIVER_VERSION,
    containerName: CONTAINER_NAME,
    workspacePath,
    workspaceGuestPath: VM_WORKSPACE_GUEST,
    viewerPort: HOST_VIEWER_PORT,
    viewerUrl: buildViewerUrl(null, HOST_VIEWER_PORT),
  };

  if (!rt.runtime) {
    status.problem = "Install Docker or Podman to run the TryCua Desktop VM.";
    return status;
  }
  if (!rt.daemonUp) {
    status.problem = `Start the ${rt.runtime} daemon first.`;
    return status;
  }

  try {
    const { stdout } = await runCmd(rt.runtime, ["image", "inspect", IMAGE]);
    const parsed = JSON.parse(stdout) as Array<{
      Config?: { Labels?: Record<string, string> };
    }>;
    const labels = parsed[0]?.Config?.Labels;
    status.image =
      labels?.[MANAGED_LABEL] === "1" &&
      labels?.[DRIVER_LABEL] === CUA_DRIVER_VERSION;
  } catch {
    status.image = false;
  }

  try {
    const { stdout } = await runCmd(rt.runtime, ["inspect", CONTAINER_NAME]);
    const parsed = JSON.parse(stdout) as Array<{
      Config?: {
        Image?: string;
        Labels?: Record<string, string>;
        Env?: string[];
      };
      State?: { Running?: boolean };
      NetworkSettings?: {
        Ports?: Record<
          string,
          Array<{ HostIp?: string; HostPort?: string }> | null
        >;
      };
    }>;
    const detail = parsed[0];
    if (detail) {
      status.container = detail.State?.Running ? "running" : "stopped";
      const labels = detail.Config?.Labels;
      status.managed = labels?.[MANAGED_LABEL] === "1";
      status.imageMatches =
        detail.Config?.Image === IMAGE &&
        labels?.[DRIVER_LABEL] === CUA_DRIVER_VERSION;
      const portBinding =
        detail.NetworkSettings?.Ports?.[`${INTERNAL_VIEWER_PORT}/tcp`]?.[0]
          ?.HostPort;
      if (portBinding) {
        status.viewerPort =
          Number.parseInt(portBinding, 10) || HOST_VIEWER_PORT;
      }
      const vncPw =
        detail.Config?.Env?.find((entry) => entry.startsWith("VNC_PW="))?.slice(
          "VNC_PW=".length,
        ) ?? null;
      status.viewerUrl = buildViewerUrl(vncPw, status.viewerPort);
    }
  } catch {
    status.container = "missing";
  }

  if (status.container === "running" && options?.probeDesktop !== false) {
    try {
      await runCmd(
        rt.runtime,
        cuaExecArgs(["status", "--socket", CUA_SOCKET]),
        8_000,
      );
      status.desktopReady = true;
    } catch (error) {
      status.desktopError =
        error instanceof Error ? error.message.slice(0, 240) : String(error);
    }
  }

  status.resumable =
    status.image &&
    status.container === "stopped" &&
    status.managed &&
    status.imageMatches;

  if (!status.image) {
    status.problem = `Prepare the TryCua desktop image (Driver ${CUA_DRIVER_VERSION}).`;
  } else if (status.container === "missing") {
    status.problem = "Desktop VM is not created yet. Click Start Desktop VM.";
  } else if (status.container === "stopped") {
    status.problem = "Desktop VM is stopped. Click Start Desktop VM.";
  } else if (!status.desktopReady) {
    status.problem =
      status.desktopError ??
      "Desktop VM container is running, waiting for Cua Driver on :1…";
  } else {
    status.problem = null;
  }

  status.ready = status.problem === null;
  return status;
}

export async function runCuaContainerAction(
  action: CuaLifecycleAction,
  options?: { workspaceDir?: string },
): Promise<CuaContainerStatus> {
  const before = await getCuaContainerStatus({
    probeDesktop: false,
    workspaceDir: options?.workspaceDir,
  });
  const runtime = before.runtime;
  if (!runtime || !before.daemonUp) {
    throw new Error(before.problem ?? "Container runtime is not available.");
  }

  if (action === "pull") {
    await runCmd(runtime, ["pull", BASE_IMAGE], 10 * 60_000);
    const context = await mkdtemp(path.join(tmpdir(), "zero-code-cua-image-"));
    try {
      await writeFile(
        path.join(context, "Dockerfile"),
        managedImageDockerfile(),
        { mode: 0o600 },
      );
      await runCmd(
        runtime,
        ["build", "--force-rm", "-t", IMAGE, context],
        10 * 60_000,
      );
    } finally {
      await rm(context, { recursive: true, force: true });
    }
    return getCuaContainerStatus({ workspaceDir: options?.workspaceDir });
  }

  if (action === "remove") {
    if (before.container !== "missing") {
      await runCmd(runtime, ["rm", "-f", CONTAINER_NAME], 60_000);
    }
    return getCuaContainerStatus({ workspaceDir: options?.workspaceDir });
  }

  if (action === "stop") {
    if (before.container === "running") {
      await runCmd(runtime, ["stop", CONTAINER_NAME], 60_000);
    }
    return getCuaContainerStatus({ workspaceDir: options?.workspaceDir });
  }

  if (action === "start") {
    if (before.container === "stopped") {
      await runCmd(runtime, ["start", CONTAINER_NAME], 60_000);
      return getCuaContainerStatus({ workspaceDir: options?.workspaceDir });
    }
    // Fall through to "run" if missing
  }

  if (action === "run" || action === "start") {
    if (!before.image) {
      throw new Error(
        "Prepare the TryCua desktop image first (action: 'pull').",
      );
    }
    if (before.container !== "missing") {
      await runCmd(runtime, ["rm", "-f", CONTAINER_NAME], 60_000).catch(
        () => {},
      );
    }
    const workspaceDir = options?.workspaceDir ?? defaultVmWorkspaceDir();
    await mkdir(workspaceDir, { recursive: true, mode: 0o755 });
    if (process.platform !== "win32") {
      await chmod(workspaceDir, 0o755).catch(() => {});
    }

    const password = randomBytes(6).toString("base64url");
    const runArgs = [
      "run",
      "-d",
      "--name",
      CONTAINER_NAME,
      "--hostname",
      CONTAINER_NAME,
      "--label",
      `${MANAGED_LABEL}=1`,
      "--label",
      `${DRIVER_LABEL}=${CUA_DRIVER_VERSION}`,
      "--label",
      `${BASE_IMAGE_LABEL}=${BASE_IMAGE_DIGEST}`,
      "--label",
      `${IMAGE_LAYER_LABEL}=${IMAGE_LAYER_VERSION}`,
      "--shm-size",
      "512m",
      "--mount",
      `type=bind,source=${workspaceDir},target=${VM_WORKSPACE_GUEST}`,
      "-e",
      `VNC_PW=${password}`,
      "-p",
      `127.0.0.1:${HOST_VIEWER_PORT}:${INTERNAL_VIEWER_PORT}`,
      IMAGE,
    ];
    await runCmd(runtime, runArgs, 2 * 60_000);
    return getCuaContainerStatus({ workspaceDir });
  }

  return getCuaContainerStatus({ workspaceDir: options?.workspaceDir });
}

export async function captureCuaFrame(): Promise<CuaFrameResponse> {
  const status = await getCuaContainerStatus({ probeDesktop: false });
  if (!status.runtime || status.container !== "running") {
    throw new Error(status.problem ?? "TryCua Desktop VM is not running.");
  }

  const screenshotPath = "/tmp/zero-code-preview.png";
  await runCmd(
    status.runtime,
    cuaExecArgs([
      "call",
      "get_desktop_state",
      "{}",
      "--socket",
      CUA_SOCKET,
      "--screenshot-out-file",
      screenshotPath,
    ]),
    25_000,
  );
  const { stdout } = await runCmd(
    status.runtime,
    ["exec", CONTAINER_NAME, "base64", "-w0", screenshotPath],
    15_000,
  );
  const png = stdout.trim();
  if (!png) {
    throw new Error("Cua Driver returned an empty desktop frame.");
  }

  return {
    png,
    format: "png",
    viewerUrl: status.viewerUrl,
    capturedAt: new Date().toISOString(),
  };
}

export async function callCuaTool(
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const status = await getCuaContainerStatus({ probeDesktop: false });
  if (!status.runtime || status.container !== "running") {
    throw new Error(status.problem ?? "TryCua Desktop VM is not running.");
  }
  const { stdout } = await runCmd(
    status.runtime,
    cuaExecArgs([
      "call",
      toolName,
      JSON.stringify(args),
      "--socket",
      CUA_SOCKET,
    ]),
    30_000,
  );
  try {
    return JSON.parse(stdout);
  } catch {
    return { raw: stdout.trim() };
  }
}

export async function execInCuaContainer(
  command: string,
  timeoutSeconds = 60,
): Promise<CuaExecResponse> {
  const status = await getCuaContainerStatus({ probeDesktop: false });
  if (!status.runtime || status.container !== "running") {
    throw new Error(status.problem ?? "TryCua Desktop VM is not running.");
  }
  const clamped = Math.min(Math.max(Math.floor(timeoutSeconds), 1), 600);
  try {
    const { stdout, stderr } = await runCmd(
      status.runtime,
      [
        "exec",
        "-u",
        "cua",
        "-w",
        VM_WORKSPACE_GUEST,
        "-e",
        "HOME=/home/cua",
        "-e",
        `DISPLAY=${DISPLAY}`,
        CONTAINER_NAME,
        "timeout",
        "-k",
        "5",
        String(clamped),
        "sh",
        "-lc",
        command,
      ],
      (clamped + 15) * 1_000,
    );
    return {
      exitCode: 0,
      stdout,
      stderr,
      timedOut: false,
    };
  } catch (error) {
    const err = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const exitCode = typeof err.code === "number" ? err.code : 1;
    return {
      exitCode,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? err.message ?? "",
      timedOut: exitCode === 124 || exitCode === 137,
    };
  }
}

/**
 * Returns the ACP MCP server descriptor for the running TryCua Desktop VM,
 * or null if the container is not currently running.
 */
export async function resolveCuaMcpServer(): Promise<AcpMcpServerSpec | null> {
  const status = await getCuaContainerStatus({ probeDesktop: false });
  if (!status.runtime || status.container !== "running") {
    return null;
  }
  return {
    name: "trycua-desktop",
    command: status.runtime,
    args: cuaExecArgs(["mcp", "--socket", CUA_SOCKET], {
      container: CONTAINER_NAME,
      interactive: true,
    }),
    env: [],
  };
}
