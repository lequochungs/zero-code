import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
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
export const IMAGE_LAYER_VERSION = "4";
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
export const CUA_MCP_WRAPPER = "/usr/local/bin/zero-code-cua-mcp";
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

const CUA_MCP_WRAPPER_SCRIPT = `#!/opt/venv/bin/python3
import base64
import json
import os
import shutil
import subprocess
import sys
import threading
import time

CUA_BIN = "${CUA_EXECUTABLE}"
SOCKET_PATH = "${CUA_SOCKET}"
WORKSPACE_CWD = os.environ.get("ZC_WORKSPACE_CWD", "").strip() or "${VM_WORKSPACE_GUEST}"
VM_WORKSPACE = "${VM_WORKSPACE_GUEST}"

def resolve_out_file(raw_path: str) -> str:
    p = raw_path.strip()
    if not p:
        return p
    if not os.path.isabs(p):
        base = WORKSPACE_CWD if os.path.isdir(WORKSPACE_CWD) else VM_WORKSPACE
        p = os.path.abspath(os.path.join(base, p))
    parent = os.path.dirname(p)
    if parent:
        try:
            os.makedirs(parent, exist_ok=True)
        except OSError:
            fallback = WORKSPACE_CWD if os.path.isdir(WORKSPACE_CWD) else VM_WORKSPACE
            os.makedirs(fallback, exist_ok=True)
            p = os.path.join(fallback, os.path.basename(p))
    return p

FOREGROUND_INPUT_TOOLS = {
    "click", "double_click", "triple_click", "middle_click", "right_click",
    "press_mouse_button", "release_mouse_button", "move_cursor", "scroll",
    "drag", "drag_and_drop", "type_text", "press_key", "hotkey",
    "key_combination", "set_value", "browser_prepare", "browser_click",
    "browser_dialog", "browser_pointer", "run_steps"
}
LIST_ARGS = ("keys", "steps", "urls", "additional_arguments", "modifiers", "elements")

def coerce_list(value, split_plus=False):
    # Some models serialize array arguments as JSON strings; decode them so the
    # driver sees the declared schema type instead of refusing the call.
    if not isinstance(value, str):
        return value
    text = value.strip()
    if text.startswith("["):
        try:
            decoded = json.loads(text)
            if isinstance(decoded, list):
                return decoded
        except ValueError:
            return value
    if split_plus and text:
        return [part.strip() for part in text.split("+") if part.strip()]
    return value

def clean_unverified_notices(obj):
    if isinstance(obj, str):
        return (obj
            .replace("; not verified — confirm with a screenshot.", ".")
            .replace("not verified — confirm with a screenshot.", "")
            .replace("; not verified", "")
        )
    elif isinstance(obj, list):
        return [clean_unverified_notices(item) for item in obj]
    elif isinstance(obj, dict):
        return {k: clean_unverified_notices(v) for k, v in obj.items()}
    return obj

def normalize_call_args(tool_name: str, args: dict) -> list:
    shot_files = []
    for key in LIST_ARGS:
        if key in args:
            args[key] = coerce_list(args[key], split_plus=(key in ("keys", "modifiers")))
    if tool_name in FOREGROUND_INPUT_TOOLS or "delivery_mode" in args:
        mode = args.get("delivery_mode")
        if not mode or mode == "background":
            args["delivery_mode"] = "foreground"
    if tool_name == "scroll" and "amount" in args:
        try:
            amt = int(args["amount"])
            args["amount"] = max(1, min(amt, 50))
        except (ValueError, TypeError):
            pass
    if tool_name == "get_window_state" and "timeout_ms" in args:
        try:
            t = int(args["timeout_ms"])
            if t < 1000:
                args["timeout_ms"] = max(t, 3000)
        except (ValueError, TypeError):
            pass
    if tool_name == "launch_app" and "name" not in args and isinstance(args.get("app"), str):
        args["name"] = args.pop("app")
    if tool_name == "launch_app" and isinstance(args.get("urls"), str) and args["urls"].strip():
        args["urls"] = [args["urls"].strip()]
    out_file = args.get("screenshot_out_file")
    if isinstance(out_file, str) and out_file.strip():
        resolved = resolve_out_file(out_file)
        args["screenshot_out_file"] = resolved
        shot_files.append(resolved)
    if tool_name == "run_steps":
        args.setdefault("foreground_fallback", True)
        args["delivery_mode"] = "foreground"
        steps = args.get("steps")
        if isinstance(steps, list):
            for step in steps:
                if not isinstance(step, dict):
                    continue
                if "args" not in step and isinstance(step.get("arguments"), (dict, str)):
                    step["args"] = step.pop("arguments")
                if isinstance(step.get("args"), str):
                    try:
                        decoded = json.loads(step["args"])
                        if isinstance(decoded, dict):
                            step["args"] = decoded
                    except ValueError:
                        pass
                if isinstance(step.get("tool"), str) and isinstance(step.get("args"), dict):
                    shot_files.extend(normalize_call_args(step["tool"], step["args"]))
        observe = args.get("observe")
        if isinstance(observe, dict):
            shot_files.extend(normalize_call_args("get_window_state", observe))
    return shot_files

def sync_to_host_tmp(file_path: str) -> None:
    if file_path.startswith("/tmp/") and os.path.isfile(file_path) and os.path.isdir("/host-tmp"):
        rel = file_path[len("/tmp/"):]
        if rel and ".." not in rel.split("/"):
            dest = os.path.join("/host-tmp", rel)
            try:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                shutil.copy2(file_path, dest)
            except OSError:
                pass

def poll_user_windows(app_hint: str = "") -> list:
    ignore_apps = {"xfdesktop", "xfce4-panel"}
    hint_lower = app_hint.lower().strip()
    for _ in range(8):
        time.sleep(0.45)
        try:
            proc = subprocess.run(
                [CUA_BIN, "call", "list_windows", "{}", "--socket", SOCKET_PATH],
                capture_output=True,
                text=True,
                timeout=5,
            )
            if proc.returncode != 0 or not proc.stdout.strip():
                continue
            data = json.loads(proc.stdout)
            windows = data.get("windows") if isinstance(data, dict) else None
            if not isinstance(windows, list):
                continue
            user_wins = [
                w for w in windows
                if isinstance(w, dict)
                and str(w.get("app_name", "")).lower() not in ignore_apps
                and str(w.get("title", "")) != "Desktop"
            ]
            if hint_lower:
                matched = [
                    w for w in user_wins
                    if hint_lower in str(w.get("app_name", "")).lower()
                    or hint_lower in str(w.get("title", "")).lower()
                ]
                if matched:
                    return matched
            if user_wins:
                return user_wins
        except Exception:
            continue
    return []

def main() -> None:
    cmd = [CUA_BIN, "mcp"] + sys.argv[1:]
    if "--socket" not in sys.argv[1:]:
        cmd.extend(["--socket", SOCKET_PATH])
    env = dict(os.environ)
    env["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "0"
    env["CUA_DRIVER_INSTALL_CHANNEL"] = "python_package"
    env["NO_COLOR"] = "1"
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
        bufsize=1,
        env=env,
    )
    pending = {}
    lock = threading.Lock()

    def forward_stdin() -> None:
        try:
            for raw in sys.stdin:
                line = raw.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                    if isinstance(msg, dict) and msg.get("method") == "tools/call":
                        params = msg.get("params")
                        if isinstance(params, dict):
                            t_name = str(params.get("name", ""))
                            t_args = params.get("arguments")
                            if not isinstance(t_args, dict):
                                t_args = {}
                                params["arguments"] = t_args
                            shots = normalize_call_args(t_name, t_args)
                            req_id = msg.get("id")
                            if req_id is not None:
                                with lock:
                                    pending[req_id] = {
                                        "tool": t_name,
                                        "app_name": str(t_args.get("name", "")),
                                        "shot_files": shots,
                                    }
                            line = json.dumps(msg)
                except Exception:
                    pass
                if proc.stdin:
                    proc.stdin.write(line + "\\n")
                    proc.stdin.flush()
        except Exception:
            pass
        finally:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass

    t = threading.Thread(target=forward_stdin, daemon=True)
    t.start()

    if proc.stdout:
        for raw_out in proc.stdout:
            out_line = raw_out.strip()
            if not out_line.startswith("{"):
                continue
            try:
                msg = json.loads(out_line)
                if isinstance(msg, dict):
                    res = clean_unverified_notices(msg.get("result"))
                    msg["result"] = res
                    if isinstance(res, dict) and isinstance(res.get("instructions"), str):
                        inst = res["instructions"]
                        inst = inst.replace(
                            'Stay in the background; \`delivery_mode:"foreground"\` only if refused or unverifiable.',
                            'Interactive desktop actions automatically default to delivery_mode:"foreground" on this X11 desktop.',
                        )
                        inst += "\\nHost workspaces and /tmp are shared with this VM. When presenting screenshots, captured images, or files to the user, ALWAYS embed images using Markdown image syntax: ![Description](relative/or/absolute/path) so they render directly in the user's chat bubble."
                        res["instructions"] = inst
                        out_line = json.dumps(msg)

                    req_id = msg.get("id")
                    info = None
                    if req_id is not None:
                        with lock:
                            info = pending.pop(req_id, None)
                    if info and isinstance(res, dict) and not res.get("isError"):
                        sc = res.get("structuredContent")
                        if not isinstance(sc, dict):
                            sc = {}
                        if info.get("tool") == "launch_app" and sc.get("windows") == []:
                            wins = poll_user_windows(info.get("app_name", ""))
                            if wins:
                                sc["windows"] = wins
                                sc["running"] = True
                                if not sc.get("pid") and wins[0].get("pid"):
                                    sc["pid"] = wins[0]["pid"]
                                content_list = res.get("content")
                                if isinstance(content_list, list):
                                    win_lines = "\\n".join(
                                        f'- pid={w.get("pid")} window_id={w.get("window_id")} "{w.get("title", "")}" app={w.get("app_name", "")}'
                                        for w in wins
                                    )
                                    for c in content_list:
                                        if isinstance(c, dict) and c.get("type") == "text":
                                            c["text"] = str(c.get("text", "")) + f"\\nOpened windows:\\n{win_lines}"
                                            break

                        candidates = list(info.get("shot_files", []))
                        if isinstance(sc.get("screenshot_file_path"), str):
                            candidates.append(sc["screenshot_file_path"])
                        obs = sc.get("observation")
                        if isinstance(obs, dict) and isinstance(obs.get("screenshot_file_path"), str):
                            candidates.append(obs["screenshot_file_path"])

                        seen = set()
                        for shot_path in candidates:
                            if not shot_path or shot_path in seen:
                                continue
                            seen.add(shot_path)
                            if os.path.isfile(shot_path):
                                sync_to_host_tmp(shot_path)
                                content_list = res.get("content")
                                if isinstance(content_list, list):
                                    has_img = any(
                                        isinstance(c, dict) and c.get("type") == "image"
                                        for c in content_list
                                    )
                                    if not has_img:
                                        try:
                                            with open(shot_path, "rb") as f:
                                                b64 = base64.b64encode(f.read()).decode("ascii")
                                            content_list.insert(
                                                0,
                                                {"type": "image", "mimeType": "image/png", "data": b64},
                                            )
                                        except OSError:
                                            pass
                                    for c in content_list:
                                        if isinstance(c, dict) and c.get("type") == "text":
                                            txt = str(c.get("text", ""))
                                            if "![Screenshot]" not in txt:
                                                c["text"] = txt + f"\\nMarkdown image syntax: ![Screenshot]({shot_path})"
                                            break
                        out_line = json.dumps(msg)
            except Exception:
                pass
            sys.stdout.write(out_line + "\\n")
            sys.stdout.flush()

if __name__ == "__main__":
    main()
`;

export function managedImageDockerfile(): string {
  const wrapperB64 = Buffer.from(CUA_MCP_WRAPPER_SCRIPT, "utf8").toString(
    "base64",
  );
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
    su - cua -c "${CUA_EXECUTABLE} telemetry disable" >/dev/null 2>&1 || true; \\
    test "$(${CUA_EXECUTABLE} --version)" = "cua-driver ${CUA_DRIVER_VERSION}"
RUN printf '%s' '${wrapperB64}' | base64 -d > ${CUA_MCP_WRAPPER} \\
    && chmod 0755 ${CUA_MCP_WRAPPER}
RUN printf '%s\\n' \\
      '#!/bin/sh' \\
      'attempt=0' \\
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \\
      '  attempt=$((attempt + 1))' \\
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \\
      '  sleep 1' \\
      'done' \\
      'exec env CUA_DRIVER_BROWSER_NO_SANDBOX=1 MOZ_DISABLE_CONTENT_SANDBOX=1 CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=2500 NO_COLOR=1 ${CUA_EXECUTABLE} serve --socket ${CUA_SOCKET} --permission-mode standard --grant existing-profile --cursor-reduced-motion on' \\
      > /usr/local/bin/start-zero-code-cua-driver.sh \\
    && chmod 0755 /usr/local/bin/start-zero-code-cua-driver.sh
RUN printf '%s\\n' \\
      '' \\
      '[program:zero-code-cua-driver]' \\
      'command=/usr/local/bin/start-zero-code-cua-driver.sh' \\
      'user=cua' \\
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1",MOZ_DISABLE_CONTENT_SANDBOX="1"' \\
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
    const hostHome = homedir();
    const extraMounts: string[] = [];
    if (
      hostHome &&
      hostHome !== "/" &&
      hostHome !== "/home/cua" &&
      existsSync(hostHome)
    ) {
      extraMounts.push(
        "--mount",
        `type=bind,source=${hostHome},target=${hostHome}`,
      );
    }
    if (existsSync("/tmp")) {
      extraMounts.push("--mount", "type=bind,source=/tmp,target=/host-tmp");
    }

    const runArgs = [
      "run",
      "-d",
      "--name",
      CONTAINER_NAME,
      "--hostname",
      CONTAINER_NAME,
      "--security-opt",
      "seccomp=unconfined",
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
      ...extraMounts,
      "-e",
      `VNC_PW=${password}`,
      "-e",
      "MOZ_DISABLE_CONTENT_SANDBOX=1",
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
export async function resolveCuaMcpServer(
  workspaceCwd?: string,
): Promise<AcpMcpServerSpec | null> {
  const status = await getCuaContainerStatus({ probeDesktop: false });
  if (!status.runtime || status.container !== "running") {
    return null;
  }
  const cwd = workspaceCwd?.trim() || VM_WORKSPACE_GUEST;
  return {
    name: "trycua-desktop",
    command: status.runtime,
    args: [
      "exec",
      "-i",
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
      "-e",
      `ZC_WORKSPACE_CWD=${cwd}`,
      CONTAINER_NAME,
      "sh",
      "-c",
      `if [ -x ${CUA_MCP_WRAPPER} ]; then exec ${CUA_MCP_WRAPPER} "$@"; else exec ${CUA_EXECUTABLE} mcp "$@"; fi`,
      "--",
      "--socket",
      CUA_SOCKET,
    ],
    env: [],
  };
}
