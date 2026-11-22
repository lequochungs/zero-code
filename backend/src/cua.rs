use axum::{
    extract::{
        ws::{Message, WebSocketUpgrade},
        Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{
    engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    env, fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::process::Command;
use tokio_tungstenite::{connect_async, tungstenite::Message as UpstreamMessage};

use crate::AppState;

pub const CUA_DRIVER_VERSION: &str = "0.37.0";
pub const BASE_IMAGE_REPOSITORY: &str = "docker.io/trycua/xfce-cua";
pub const BASE_IMAGE_DIGEST: &str =
    "sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b";
pub const IMAGE_REPOSITORY: &str = "localhost/zero-code/cua-local-vm";
pub const IMAGE_LAYER_VERSION: &str = "4";
pub const CONTAINER_NAME: &str = "zero-code-computer";

pub const MANAGED_LABEL: &str = "com.zerocode.local-vm";
pub const DRIVER_LABEL: &str = "com.zerocode.cua-driver";
pub const BASE_IMAGE_LABEL: &str = "com.zerocode.cua-base";
pub const IMAGE_LAYER_LABEL: &str = "com.zerocode.image-layer";

pub const VM_WORKSPACE_GUEST: &str = "/home/cua/workspace";
pub const DISPLAY: &str = ":1";
pub const CUA_SOCKET: &str = "/run/user/1000/zero-code-cua.sock";
pub const CUA_EXECUTABLE: &str = "/usr/local/libexec/zero-code/cua-driver";
pub const CUA_MCP_WRAPPER: &str = "/usr/local/bin/zero-code-cua-mcp";
pub const INTERNAL_VIEWER_PORT: u16 = 6901;

const WHEEL_X86_64_URL: &str = "https://files.pythonhosted.org/packages/3b/b0/97f6d8828b8a6ca3649ad7150ddbc23addde56f014c9bd407876484ecb8d/cua_driver-0.37.0-py3-none-manylinux_2_31_x86_64.whl";
const WHEEL_X86_64_SHA256: &str =
    "e530ee36226d99516ef7ec696ba31d516e487ae5e5effdd5e2610c56af3eee19";
const WHEEL_AARCH64_URL: &str = "https://files.pythonhosted.org/packages/dc/33/81e2531353837f80358fbf56629a74f50d7f097af4b5f67626b0afce2d61/cua_driver-0.37.0-py3-none-manylinux_2_31_aarch64.whl";
const WHEEL_AARCH64_SHA256: &str =
    "1a0103fd7fa5e9d51ee3ce26d502eb4187702282b3f4bcf1e9c09c6ce9f9d558";

pub fn base_image_ref() -> String {
    format!("{BASE_IMAGE_REPOSITORY}@{BASE_IMAGE_DIGEST}")
}

pub fn image_ref() -> String {
    format!("{IMAGE_REPOSITORY}:driver-{CUA_DRIVER_VERSION}-v{IMAGE_LAYER_VERSION}")
}

pub fn host_viewer_port() -> u16 {
    env::var("ZC_CUA_VIEWER_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(6081)
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Desktop {
    #[default]
    Primary,
    Secondary,
}

impl Desktop {
    const ALL: [Self; 2] = [Self::Primary, Self::Secondary];

    pub fn name(self) -> &'static str {
        match self {
            Self::Primary => CONTAINER_NAME,
            Self::Secondary => "zero-code-computer-2",
        }
    }

    fn workspace(self) -> &'static str {
        match self {
            Self::Primary => "vm-home",
            Self::Secondary => "vm-home-2",
        }
    }

    fn port(self) -> u16 {
        match self {
            Self::Primary => host_viewer_port(),
            Self::Secondary => env::var("ZC_CUA_SECONDARY_VIEWER_PORT")
                .ok()
                .and_then(|value| value.parse().ok())
                .filter(|port| *port != 0 && *port != host_viewer_port())
                .unwrap_or_else(|| {
                    if host_viewer_port() == 6082 {
                        6083
                    } else {
                        6082
                    }
                }),
        }
    }

    fn try_lock(self, data_dir: &Path) -> Result<Option<fs::File>, String> {
        let name = match self {
            Self::Primary => "workflow-desktop.lock",
            Self::Secondary => "workflow-desktop-2.lock",
        };
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(data_dir.join(name))
            .map_err(|err| format!("Cannot open desktop lock: {err}"))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(err) => Err(format!("Cannot lock desktop: {err}")),
        }
    }
}

pub struct DesktopLease {
    desktop: Desktop,
    runtime: String,
    _lock: fs::File,
}

pub enum DesktopAllocation {
    Reserved(DesktopLease),
    Busy,
    Offline,
}

/// Shared by chat and workflow workers, including workers in other processes.
pub async fn allocate_desktop(data_dir: &Path) -> Result<DesktopAllocation, String> {
    let (runtime, _, daemon_up) = detect_runtimes().await;
    let Some(runtime) = runtime.filter(|_| daemon_up) else {
        return Ok(DesktopAllocation::Offline);
    };
    let args = [
        "ps".to_string(),
        "--filter".to_string(),
        format!("label={MANAGED_LABEL}=1"),
        "--format".to_string(),
        "{{.Names}}".to_string(),
    ];
    let (running, _) = run_cmd(&runtime, &args, 10).await?;
    let mut busy = false;
    for desktop in Desktop::ALL {
        if !running.lines().any(|name| name.trim() == desktop.name()) {
            continue;
        }
        if let Some(lock) = desktop.try_lock(data_dir)? {
            let probe = cua_exec_args(&["status", "--socket", CUA_SOCKET], desktop.name(), false);
            if run_cmd(&runtime, &probe, 8).await.is_ok() {
                return Ok(DesktopAllocation::Reserved(DesktopLease {
                    desktop,
                    runtime,
                    _lock: lock,
                }));
            }
        } else {
            busy = true;
        }
    }
    Ok(if busy {
        DesktopAllocation::Busy
    } else {
        DesktopAllocation::Offline
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CuaContainerStatus {
    pub platform: String,
    pub runtime: Option<String>,
    pub available: Vec<String>,
    pub daemon_up: bool,
    pub image: bool,
    pub image_matches: bool,
    pub managed: bool,
    pub container: String,
    pub desktop_ready: bool,
    pub desktop_error: Option<String>,
    pub resumable: bool,
    pub ready: bool,
    pub problem: Option<String>,
    pub image_ref: String,
    pub base_image_ref: String,
    pub driver_version: String,
    pub container_name: String,
    pub workspace_path: String,
    pub workspace_guest_path: String,
    pub viewer_port: Option<u16>,
    pub viewer_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpMcpServerSpec {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<HashMap<String, String>>,
}

fn augmented_path() -> String {
    let current = env::var("PATH").unwrap_or_default();
    let extras = [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ];
    let mut parts: Vec<String> = current
        .split(':')
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    for extra in extras {
        if !parts.iter().any(|p| p == extra) {
            parts.push(extra.to_string());
        }
    }
    parts.join(":")
}

async fn run_cmd(
    program: &str,
    args: &[String],
    timeout_secs: u64,
) -> Result<(String, String), String> {
    let mut cmd = Command::new(program);
    cmd.args(args).env("PATH", augmented_path());
    let fut = cmd.output();
    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), fut)
        .await
        .map_err(|_| format!("{program} timed out after {timeout_secs}s"))?
        .map_err(|e| format!("{program} failed: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if !output.status.success() {
        return Err(if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            format!(
                "{program} exited with status {}",
                output.status.code().unwrap_or(1)
            )
        });
    }
    Ok((stdout, stderr))
}

pub fn cua_exec_args(args: &[&str], container: &str, interactive: bool) -> Vec<String> {
    let mut out = vec!["exec".to_string()];
    if interactive {
        out.push("-i".to_string());
    }
    out.extend([
        "-u".to_string(),
        "cua".to_string(),
        "-e".to_string(),
        "HOME=/home/cua".to_string(),
        "-e".to_string(),
        format!("DISPLAY={DISPLAY}"),
        "-e".to_string(),
        "CUA_DRIVER_INSTALL_CHANNEL=python_package".to_string(),
        "-e".to_string(),
        "CUA_DRIVER_RS_TELEMETRY_ENABLED=0".to_string(),
        container.to_string(),
        CUA_EXECUTABLE.to_string(),
    ]);
    for a in args {
        out.push((*a).to_string());
    }
    out
}

const CUA_MCP_WRAPPER_SCRIPT: &str = r#"#!/opt/venv/bin/python3
import base64
import json
import os
import shutil
import subprocess
import sys
import threading
import time

CUA_BIN = "/usr/local/libexec/zero-code/cua-driver"
SOCKET_PATH = "/run/user/1000/zero-code-cua.sock"
WORKSPACE_CWD = os.environ.get("ZC_WORKSPACE_CWD", "").strip() or "/home/cua/workspace"
VM_WORKSPACE = "/home/cua/workspace"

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
                    proc.stdin.write(line + "\n")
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
                            'Stay in the background; `delivery_mode:"foreground"` only if refused or unverifiable.',
                            'Interactive desktop actions automatically default to delivery_mode:"foreground" on this X11 desktop.',
                        )
                        inst += "\nHost workspaces and /tmp are shared with this VM. When presenting screenshots, captured images, or files to the user, ALWAYS embed images using Markdown image syntax: ![Description](relative/or/absolute/path) so they render directly in the user's chat bubble."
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
                                    win_lines = "\n".join(
                                        f'- pid={w.get("pid")} window_id={w.get("window_id")} "{w.get("title", "")}" app={w.get("app_name", "")}'
                                        for w in wins
                                    )
                                    for c in content_list:
                                        if isinstance(c, dict) and c.get("type") == "text":
                                            c["text"] = str(c.get("text", "")) + f"\nOpened windows:\n{win_lines}"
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
                                                c["text"] = txt + f"\nMarkdown image syntax: ![Screenshot]({shot_path})"
                                            break
                        out_line = json.dumps(msg)
            except Exception:
                pass
            sys.stdout.write(out_line + "\n")
            sys.stdout.flush()

if __name__ == "__main__":
    main()
"#;

pub fn managed_image_dockerfile() -> String {
    let base = base_image_ref();
    let wrapper_b64 = BASE64_STANDARD.encode(CUA_MCP_WRAPPER_SCRIPT.as_bytes());
    format!(
        r#"FROM {base}
USER root
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) wheel_url='{WHEEL_X86_64_URL}'; wheel_sha='{WHEEL_X86_64_SHA256}'; wheel_path='/tmp/cua_driver-{CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_x86_64.whl' ;; \
      aarch64|arm64) wheel_url='{WHEEL_AARCH64_URL}'; wheel_sha='{WHEEL_AARCH64_SHA256}'; wheel_path='/tmp/cua_driver-{CUA_DRIVER_VERSION}-py3-none-manylinux_2_31_aarch64.whl' ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "$wheel_url" -o "$wheel_path"; \
    echo "$wheel_sha  $wheel_path" | sha256sum -c -; \
    /opt/venv/bin/python -m pip install --no-cache-dir --force-reinstall --no-deps "$wheel_path"; \
    rm -f "$wheel_path"; \
    driver_bin="$(find /opt/venv/lib -path '*/cua_driver/bin/cua-driver' -type f -print -quit)"; \
    test -n "$driver_bin"; \
    install -D -m 0755 "$driver_bin" {CUA_EXECUTABLE}; \
    install -d -o cua -g cua -m 0755 {VM_WORKSPACE_GUEST}; \
    su - cua -c "{CUA_EXECUTABLE} telemetry disable" >/dev/null 2>&1 || true; \
    test "$({CUA_EXECUTABLE} --version)" = "cua-driver {CUA_DRIVER_VERSION}"
RUN printf '%s' '{wrapper_b64}' | base64 -d > {CUA_MCP_WRAPPER} \
    && chmod 0755 {CUA_MCP_WRAPPER}
RUN printf '%s\n' \
      '#!/bin/sh' \
      'attempt=0' \
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \
      '  attempt=$((attempt + 1))' \
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \
      '  sleep 1' \
      'done' \
      'exec env CUA_DRIVER_BROWSER_NO_SANDBOX=1 MOZ_DISABLE_CONTENT_SANDBOX=1 CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=2500 NO_COLOR=1 {CUA_EXECUTABLE} serve --socket {CUA_SOCKET} --permission-mode standard --grant existing-profile --cursor-reduced-motion on' \
      > /usr/local/bin/start-zero-code-cua-driver.sh \
    && chmod 0755 /usr/local/bin/start-zero-code-cua-driver.sh
RUN printf '%s\n' \
      '' \
      '[program:zero-code-cua-driver]' \
      'command=/usr/local/bin/start-zero-code-cua-driver.sh' \
      'user=cua' \
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1",MOZ_DISABLE_CONTENT_SANDBOX="1"' \
      'autorestart=true' \
      'startsecs=2' \
      'stdout_logfile=/var/log/supervisor/cua-driver.log' \
      'stderr_logfile=/var/log/supervisor/cua-driver.error.log' \
      'priority=30' \
      >> /etc/supervisor/supervisord.conf
LABEL {MANAGED_LABEL}="1" \
      {DRIVER_LABEL}="{CUA_DRIVER_VERSION}" \
      {BASE_IMAGE_LABEL}="sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b" \
      {IMAGE_LAYER_LABEL}="{IMAGE_LAYER_VERSION}"
"#
    )
}

async fn detect_runtimes() -> (Option<String>, Vec<String>, bool) {
    let candidates = ["docker", "podman"];
    let mut available = Vec::new();
    for candidate in candidates {
        let which_args = vec![candidate.to_string()];
        if run_cmd("which", &which_args, 3).await.is_ok() {
            available.push(candidate.to_string());
        }
    }

    for candidate in &available {
        let info_args = if candidate == "podman" {
            vec![
                "info".to_string(),
                "--format".to_string(),
                "json".to_string(),
            ]
        } else {
            vec![
                "info".to_string(),
                "--format".to_string(),
                "{{.ServerVersion}}".to_string(),
            ]
        };
        if run_cmd(candidate, &info_args, 8).await.is_ok() {
            return (Some(candidate.clone()), available, true);
        }
    }

    (available.first().cloned(), available, false)
}

fn build_viewer_url(desktop: Desktop, password: Option<&str>, port: Option<u16>) -> String {
    if desktop == Desktop::Secondary {
        let password = urlencoding::encode(password.unwrap_or_default());
        return format!("/chat#path=ws%2Fcua%2Fsecondary&password={password}");
    }
    if let Ok(custom_base) = env::var("ZC_CUA_VIEWER_BASE_URL") {
        let trimmed = custom_base.trim();
        if !trimmed.is_empty() {
            let ws_path = env::var("ZC_CUA_VIEWER_WS_PATH")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "cua-vnc/websockify".to_string());
            let ws_encoded = urlencoding::encode(ws_path.trim());
            return match password {
                Some(pw) if !pw.is_empty() => format!(
                    "{trimmed}#autoconnect=true&resize=scale&path={ws_encoded}&password={}",
                    urlencoding::encode(pw)
                ),
                _ => format!("{trimmed}#autoconnect=true&resize=scale&path={ws_encoded}"),
            };
        }
    }
    let Some(p) = port else {
        return String::new();
    };
    let base = format!("http://127.0.0.1:{p}/vnc.html");
    match password {
        Some(pw) if !pw.is_empty() => format!(
            "{base}#autoconnect=true&resize=scale&password={}",
            urlencoding::encode(pw)
        ),
        _ => format!("{base}#autoconnect=true&resize=scale"),
    }
}

pub async fn get_cua_status(data_dir: &Path, probe_desktop: bool) -> CuaContainerStatus {
    desktop_status(data_dir, probe_desktop, Desktop::Primary).await
}

async fn desktop_status(
    data_dir: &Path,
    probe_desktop: bool,
    desktop: Desktop,
) -> CuaContainerStatus {
    let workspace_path = data_dir
        .join(desktop.workspace())
        .to_string_lossy()
        .to_string();
    let (runtime, available, daemon_up) = detect_runtimes().await;
    let viewer_port = Some(desktop.port());

    let mut status = CuaContainerStatus {
        platform: env::consts::OS.to_string(),
        runtime: runtime.clone(),
        available,
        daemon_up,
        image: false,
        image_matches: false,
        managed: false,
        container: "missing".to_string(),
        desktop_ready: false,
        desktop_error: None,
        resumable: false,
        ready: false,
        problem: None,
        image_ref: image_ref(),
        base_image_ref: base_image_ref(),
        driver_version: CUA_DRIVER_VERSION.to_string(),
        container_name: desktop.name().to_string(),
        workspace_path,
        workspace_guest_path: VM_WORKSPACE_GUEST.to_string(),
        viewer_port,
        viewer_url: build_viewer_url(desktop, None, viewer_port),
    };

    let Some(rt) = runtime else {
        status.problem = Some("Install Docker or Podman to run the TryCua Desktop VM.".to_string());
        return status;
    };
    if !daemon_up {
        status.problem = Some(format!("Start the {rt} daemon first."));
        return status;
    }

    let inspect_img_args = vec!["image".to_string(), "inspect".to_string(), image_ref()];
    if let Ok((stdout, _)) = run_cmd(&rt, &inspect_img_args, 10).await {
        if let Ok(parsed) = serde_json::from_str::<Vec<serde_json::Value>>(&stdout) {
            if let Some(labels) = parsed
                .first()
                .and_then(|v| v.get("Config"))
                .and_then(|c| c.get("Labels"))
            {
                let managed = labels.get(MANAGED_LABEL).and_then(|v| v.as_str()) == Some("1");
                let drv =
                    labels.get(DRIVER_LABEL).and_then(|v| v.as_str()) == Some(CUA_DRIVER_VERSION);
                status.image = managed && drv;
            }
        }
    }

    let inspect_ctr_args = vec!["inspect".to_string(), desktop.name().to_string()];
    if let Ok((stdout, _)) = run_cmd(&rt, &inspect_ctr_args, 10).await {
        if let Ok(parsed) = serde_json::from_str::<Vec<serde_json::Value>>(&stdout) {
            if let Some(detail) = parsed.first() {
                let running = detail
                    .get("State")
                    .and_then(|s| s.get("Running"))
                    .and_then(|r| r.as_bool())
                    .unwrap_or(false);
                status.container = if running {
                    "running".to_string()
                } else {
                    "stopped".to_string()
                };
                if let Some(config) = detail.get("Config") {
                    if let Some(labels) = config.get("Labels") {
                        status.managed =
                            labels.get(MANAGED_LABEL).and_then(|v| v.as_str()) == Some("1");
                        let drv = labels.get(DRIVER_LABEL).and_then(|v| v.as_str())
                            == Some(CUA_DRIVER_VERSION);
                        let img = config.get("Image").and_then(|v| v.as_str())
                            == Some(image_ref().as_str());
                        status.image_matches = drv && img;
                    }
                    if let Some(envs) = config.get("Env").and_then(|e| e.as_array()) {
                        let pw = envs
                            .iter()
                            .filter_map(|e| e.as_str())
                            .find_map(|s| s.strip_prefix("VNC_PW="));
                        status.viewer_url = build_viewer_url(desktop, pw, status.viewer_port);
                    }
                }
            }
        }
    }

    if status.container == "running" && probe_desktop {
        let probe_args = cua_exec_args(&["status", "--socket", CUA_SOCKET], desktop.name(), false);
        match run_cmd(&rt, &probe_args, 8).await {
            Ok(_) => status.desktop_ready = true,
            Err(err) => status.desktop_error = Some(err.chars().take(240).collect()),
        }
    }

    status.resumable =
        status.image && status.container == "stopped" && status.managed && status.image_matches;

    status.problem = if !status.image {
        Some(format!(
            "Prepare the TryCua desktop image (Driver {CUA_DRIVER_VERSION})."
        ))
    } else if status.container == "missing" {
        Some("Desktop VM is not created yet. Click Start Desktop VM.".to_string())
    } else if status.container == "stopped" {
        Some("Desktop VM is stopped. Click Start Desktop VM.".to_string())
    } else if !status.desktop_ready {
        Some(status.desktop_error.clone().unwrap_or_else(|| {
            "Desktop VM container is running, waiting for Cua Driver on :1…".to_string()
        }))
    } else {
        None
    };

    status.ready = status.problem.is_none();
    status
}

pub async fn execute_cua_action(
    data_dir: &Path,
    action: &str,
    workspace_dir_override: Option<String>,
    desktop: Desktop,
) -> Result<CuaContainerStatus, String> {
    let _lease = if action == "pull" {
        None
    } else {
        Some(
            desktop
                .try_lock(data_dir)?
                .ok_or_else(|| "This desktop is reserved by an agent session.".to_string())?,
        )
    };
    let before = desktop_status(data_dir, false, desktop).await;
    let Some(rt) = before.runtime.clone() else {
        return Err(before
            .problem
            .unwrap_or_else(|| "No container runtime installed.".to_string()));
    };
    if !before.daemon_up {
        return Err(format!("Start the {rt} daemon first."));
    }

    if before.container != "missing" && !before.managed && action != "pull" {
        return Err("Refusing to modify a container not managed by Zero Code.".into());
    }
    match action {
        "pull" => {
            let pull_args = vec!["pull".to_string(), base_image_ref()];
            run_cmd(&rt, &pull_args, 600).await?;
            let build_dir =
                env::temp_dir().join(format!("zero-code-cua-image-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&build_dir).map_err(|e| e.to_string())?;
            let dockerfile_path = build_dir.join("Dockerfile");
            fs::write(&dockerfile_path, managed_image_dockerfile()).map_err(|e| e.to_string())?;
            let build_args = vec![
                "build".to_string(),
                "--force-rm".to_string(),
                "-t".to_string(),
                image_ref(),
                build_dir.to_string_lossy().to_string(),
            ];
            let res = run_cmd(&rt, &build_args, 600).await;
            let _ = fs::remove_dir_all(&build_dir);
            res?;
        }
        "remove" => {
            if before.container != "missing" {
                let rm_args = vec![
                    "rm".to_string(),
                    "-f".to_string(),
                    desktop.name().to_string(),
                ];
                run_cmd(&rt, &rm_args, 60).await?;
            }
        }
        "stop" => {
            if before.container == "running" {
                let stop_args = vec!["stop".to_string(), desktop.name().to_string()];
                run_cmd(&rt, &stop_args, 60).await?;
            }
        }
        "start" | "run" if before.container == "running" => {}
        "restart" if before.container != "missing" => {
            run_cmd(&rt, &["restart".into(), desktop.name().into()], 60).await?;
        }
        "start" | "run" if before.container == "stopped" => {
            let start_args = vec!["start".to_string(), desktop.name().to_string()];
            run_cmd(&rt, &start_args, 60).await?;
        }
        "run" | "start" => {
            if !before.image {
                return Err("Prepare the TryCua desktop image first (action: 'pull').".to_string());
            }
            let ws_dir = workspace_dir_override
                .map(PathBuf::from)
                .unwrap_or_else(|| data_dir.join(desktop.workspace()));
            fs::create_dir_all(&ws_dir).map_err(|e| e.to_string())?;

            let mut pw_bytes = [0u8; 6];
            rand::thread_rng().fill_bytes(&mut pw_bytes);
            let password = URL_SAFE_NO_PAD.encode(pw_bytes);
            let port = desktop.port();

            let mut run_args = vec![
                "run".to_string(),
                "-d".to_string(),
                "--restart".to_string(),
                "unless-stopped".to_string(),
                "--name".to_string(),
                desktop.name().to_string(),
                "--hostname".to_string(),
                desktop.name().to_string(),
                "--security-opt".to_string(),
                "seccomp=unconfined".to_string(),
                "--label".to_string(),
                format!("{MANAGED_LABEL}=1"),
                "--label".to_string(),
                format!("{DRIVER_LABEL}={CUA_DRIVER_VERSION}"),
                "--label".to_string(),
                format!("{BASE_IMAGE_LABEL}=sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b"),
                "--label".to_string(),
                format!("{IMAGE_LAYER_LABEL}={IMAGE_LAYER_VERSION}"),
                "--shm-size".to_string(),
                "512m".to_string(),
                "--mount".to_string(),
                format!(
                    "type=bind,source={},target={VM_WORKSPACE_GUEST}",
                    ws_dir.to_string_lossy()
                ),
            ];
            if let Ok(host_home) = env::var("HOME") {
                let trimmed = host_home.trim();
                if !trimmed.is_empty()
                    && trimmed != "/"
                    && trimmed != "/home/cua"
                    && Path::new(trimmed).is_dir()
                {
                    run_args.push("--mount".to_string());
                    run_args.push(format!("type=bind,source={trimmed},target={trimmed}"));
                }
            }
            if Path::new("/tmp").is_dir() {
                run_args.push("--mount".to_string());
                run_args.push("type=bind,source=/tmp,target=/host-tmp".to_string());
            }
            run_args.extend([
                "-e".to_string(),
                format!("VNC_PW={password}"),
                "-e".to_string(),
                "MOZ_DISABLE_CONTENT_SANDBOX=1".to_string(),
                "-p".to_string(),
                format!("127.0.0.1:{port}:{INTERNAL_VIEWER_PORT}"),
                image_ref(),
            ]);
            run_cmd(&rt, &run_args, 120).await?;
        }
        other => return Err(format!("Unsupported CUA action: {other}")),
    }

    Ok(desktop_status(data_dir, true, desktop).await)
}

pub async fn capture_cua_frame(data_dir: &Path) -> Result<serde_json::Value, String> {
    capture_desktop_frame(data_dir, Desktop::Primary).await
}

async fn capture_desktop_frame(
    data_dir: &Path,
    desktop: Desktop,
) -> Result<serde_json::Value, String> {
    let status = desktop_status(data_dir, false, desktop).await;
    let Some(rt) = status.runtime else {
        return Err("No container runtime available.".to_string());
    };
    if status.container != "running" {
        return Err("TryCua Desktop VM is not running.".to_string());
    }

    let shot_path = "/tmp/zero-code-preview.png";
    let call_args = cua_exec_args(
        &[
            "call",
            "get_desktop_state",
            "{}",
            "--socket",
            CUA_SOCKET,
            "--screenshot-out-file",
            shot_path,
        ],
        desktop.name(),
        false,
    );
    run_cmd(&rt, &call_args, 25).await?;

    let b64_args = vec![
        "exec".to_string(),
        desktop.name().to_string(),
        "base64".to_string(),
        "-w0".to_string(),
        shot_path.to_string(),
    ];
    let (stdout, _) = run_cmd(&rt, &b64_args, 15).await?;
    let png = stdout.trim().to_string();
    if png.is_empty() {
        return Err("Cua Driver returned an empty desktop frame.".to_string());
    }

    Ok(serde_json::json!({
        "png": png,
        "format": "png",
        "viewerUrl": status.viewer_url,
        "capturedAt": chrono::Utc::now().to_rfc3339(),
    }))
}

impl DesktopLease {
    pub fn mcp_server(&self, workspace_cwd: &str) -> AcpMcpServerSpec {
        let cwd = workspace_cwd.trim();
        let args = vec![
        "exec".to_string(),
        "-i".to_string(),
        "-u".to_string(),
        "cua".to_string(),
        "-e".to_string(),
        "HOME=/home/cua".to_string(),
        "-e".to_string(),
        format!("DISPLAY={DISPLAY}"),
        "-e".to_string(),
        "CUA_DRIVER_INSTALL_CHANNEL=python_package".to_string(),
        "-e".to_string(),
        "CUA_DRIVER_RS_TELEMETRY_ENABLED=0".to_string(),
        "-e".to_string(),
        format!("ZC_WORKSPACE_CWD={cwd}"),
        self.desktop.name().to_string(),
        "sh".to_string(),
        "-c".to_string(),
        format!(
            "if [ -x {CUA_MCP_WRAPPER} ]; then exec {CUA_MCP_WRAPPER} \"$@\"; else exec {CUA_EXECUTABLE} mcp \"$@\"; fi"
        ),
        "--".to_string(),
        "--socket".to_string(),
        CUA_SOCKET.to_string(),
    ];
        AcpMcpServerSpec {
            name: "trycua-desktop".to_string(),
            command: self.runtime.clone(),
            args,
            env: Vec::new(),
        }
    }
}

#[derive(Deserialize)]
pub struct StatusQuery {
    probe: Option<String>,
    #[serde(default)]
    desktop: Desktop,
}

pub async fn handle_cua_status(
    State(state): State<Arc<AppState>>,
    Query(q): Query<StatusQuery>,
) -> Response {
    let probe = q.probe.as_deref() != Some("0");
    let status = desktop_status(&state.data_dir, probe, q.desktop).await;
    Json(serde_json::json!({ "status": status })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionBody {
    action: String,
    workspace_dir: Option<String>,
    #[serde(default)]
    desktop: Desktop,
}

pub async fn handle_cua_action(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ActionBody>,
) -> Response {
    match execute_cua_action(
        &state.data_dir,
        &body.action,
        body.workspace_dir,
        body.desktop,
    )
    .await
    {
        Ok(status) => Json(serde_json::json!({ "status": status })).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub async fn handle_cua_frame(
    State(state): State<Arc<AppState>>,
    Query(q): Query<StatusQuery>,
) -> Response {
    match capture_desktop_frame(&state.data_dir, q.desktop).await {
        Ok(frame) => Json(frame).into_response(),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct ExecBody {
    command: String,
    timeout_seconds: Option<u64>,
    #[serde(default)]
    desktop: Desktop,
}

pub async fn handle_cua_exec(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ExecBody>,
) -> Response {
    let status = desktop_status(&state.data_dir, false, body.desktop).await;
    let Some(rt) = status.runtime else {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "No container runtime available" })),
        )
            .into_response();
    };
    if status.container != "running" {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "TryCua Desktop VM is not running" })),
        )
            .into_response();
    }
    let secs = body.timeout_seconds.unwrap_or(60).clamp(1, 600);
    let args = vec![
        "exec".to_string(),
        "-u".to_string(),
        "cua".to_string(),
        "-w".to_string(),
        VM_WORKSPACE_GUEST.to_string(),
        "-e".to_string(),
        "HOME=/home/cua".to_string(),
        "-e".to_string(),
        format!("DISPLAY={DISPLAY}"),
        body.desktop.name().to_string(),
        "timeout".to_string(),
        "-k".to_string(),
        "5".to_string(),
        secs.to_string(),
        "sh".to_string(),
        "-lc".to_string(),
        body.command,
    ];
    match run_cmd(&rt, &args, secs + 15).await {
        Ok((stdout, stderr)) => Json(serde_json::json!({
            "exitCode": 0,
            "stdout": stdout,
            "stderr": stderr,
            "timedOut": false,
        }))
        .into_response(),
        Err(err) => Json(serde_json::json!({
            "exitCode": 1,
            "stdout": "",
            "stderr": err,
            "timedOut": false,
        }))
        .into_response(),
    }
}

/// Proxy only the configured secondary desktop over the app's origin.
pub async fn ws_secondary_viewer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if state.auth.read_session(&headers).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let status = desktop_status(&state.data_dir, false, Desktop::Secondary).await;
    if !status.managed || status.container != "running" {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    upgrade.on_upgrade(|mut browser| async move {
        let url = format!("ws://127.0.0.1:{}/websockify", Desktop::Secondary.port());
        let Ok(Ok((mut desktop, _))) =
            tokio::time::timeout(Duration::from_secs(5), connect_async(url)).await
        else {
            return;
        };
        loop {
            tokio::select! {
                message = browser.next() => match message {
                    Some(Ok(Message::Binary(data))) => {
                        if desktop.send(UpstreamMessage::Binary(data)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    _ => break,
                },
                message = desktop.next() => match message {
                    Some(Ok(UpstreamMessage::Binary(data))) => {
                        if browser.send(Message::Binary(data)).await.is_err() { break; }
                    }
                    Some(Ok(UpstreamMessage::Ping(_) | UpstreamMessage::Pong(_))) => {}
                    _ => break,
                },
            }
        }
    })
}
