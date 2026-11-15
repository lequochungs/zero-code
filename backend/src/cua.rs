use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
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

use crate::AppState;

pub const CUA_DRIVER_VERSION: &str = "0.37.0";
pub const BASE_IMAGE_REPOSITORY: &str = "docker.io/trycua/xfce-cua";
pub const BASE_IMAGE_DIGEST: &str =
    "sha256:274eb636f5cf3fc58f705916ee72b7a701270b3877369d08533a385c5325be9b";
pub const IMAGE_REPOSITORY: &str = "localhost/zero-code/cua-local-vm";
pub const IMAGE_LAYER_VERSION: &str = "1";
pub const CONTAINER_NAME: &str = "zero-code-computer";

pub const MANAGED_LABEL: &str = "com.zerocode.local-vm";
pub const DRIVER_LABEL: &str = "com.zerocode.cua-driver";
pub const BASE_IMAGE_LABEL: &str = "com.zerocode.cua-base";
pub const IMAGE_LAYER_LABEL: &str = "com.zerocode.image-layer";

pub const VM_WORKSPACE_GUEST: &str = "/home/cua/workspace";
pub const DISPLAY: &str = ":1";
pub const CUA_SOCKET: &str = "/run/user/1000/zero-code-cua.sock";
pub const CUA_EXECUTABLE: &str = "/usr/local/libexec/zero-code/cua-driver";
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

pub fn managed_image_dockerfile() -> String {
    let base = base_image_ref();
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
    test "$({CUA_EXECUTABLE} --version)" = "cua-driver {CUA_DRIVER_VERSION}"
RUN printf '%s\n' \
      '#!/bin/sh' \
      'attempt=0' \
      'until DISPLAY=:1 xset q >/dev/null 2>&1; do' \
      '  attempt=$((attempt + 1))' \
      '  if [ "$attempt" -ge 45 ]; then echo "X display :1 did not become ready within 45 seconds" >&2; exit 1; fi' \
      '  sleep 1' \
      'done' \
      'exec env CUA_DRIVER_BROWSER_NO_SANDBOX=1 CUA_DRIVER_INSTALL_CHANNEL=python_package CUA_DRIVER_RS_TELEMETRY_ENABLED=0 CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS=200 NO_COLOR=1 {CUA_EXECUTABLE} serve --socket {CUA_SOCKET} --permission-mode standard --grant existing-profile --cursor-reduced-motion on' \
      > /usr/local/bin/start-zero-code-cua-driver.sh \
    && chmod 0755 /usr/local/bin/start-zero-code-cua-driver.sh
RUN printf '%s\n' \
      '' \
      '[program:zero-code-cua-driver]' \
      'command=/usr/local/bin/start-zero-code-cua-driver.sh' \
      'user=cua' \
      'environment=HOME="/home/cua",USER="cua",DISPLAY=":1"' \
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

fn build_viewer_url(password: Option<&str>, port: Option<u16>) -> String {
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
    let workspace_path = data_dir.join("vm-home").to_string_lossy().to_string();
    let (runtime, available, daemon_up) = detect_runtimes().await;
    let viewer_port = Some(host_viewer_port());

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
        container_name: CONTAINER_NAME.to_string(),
        workspace_path,
        workspace_guest_path: VM_WORKSPACE_GUEST.to_string(),
        viewer_port,
        viewer_url: build_viewer_url(None, viewer_port),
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
                let drv = labels.get(DRIVER_LABEL).and_then(|v| v.as_str())
                    == Some(CUA_DRIVER_VERSION);
                status.image = managed && drv;
            }
        }
    }

    let inspect_ctr_args = vec!["inspect".to_string(), CONTAINER_NAME.to_string()];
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
                        status.viewer_url = build_viewer_url(pw, status.viewer_port);
                    }
                }
            }
        }
    }

    if status.container == "running" && probe_desktop {
        let probe_args = cua_exec_args(&["status", "--socket", CUA_SOCKET], CONTAINER_NAME, false);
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
) -> Result<CuaContainerStatus, String> {
    let before = get_cua_status(data_dir, false).await;
    let Some(rt) = before.runtime.clone() else {
        return Err(before
            .problem
            .unwrap_or_else(|| "No container runtime installed.".to_string()));
    };
    if !before.daemon_up {
        return Err(format!("Start the {rt} daemon first."));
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
                    CONTAINER_NAME.to_string(),
                ];
                run_cmd(&rt, &rm_args, 60).await?;
            }
        }
        "stop" => {
            if before.container == "running" {
                let stop_args = vec!["stop".to_string(), CONTAINER_NAME.to_string()];
                run_cmd(&rt, &stop_args, 60).await?;
            }
        }
        "start" if before.container == "stopped" => {
            let start_args = vec!["start".to_string(), CONTAINER_NAME.to_string()];
            run_cmd(&rt, &start_args, 60).await?;
        }
        "run" | "start" => {
            if !before.image {
                return Err(
                    "Prepare the TryCua desktop image first (action: 'pull').".to_string(),
                );
            }
            if before.container != "missing" {
                let rm_args = vec![
                    "rm".to_string(),
                    "-f".to_string(),
                    CONTAINER_NAME.to_string(),
                ];
                let _ = run_cmd(&rt, &rm_args, 60).await;
            }
            let ws_dir = workspace_dir_override
                .map(PathBuf::from)
                .unwrap_or_else(|| data_dir.join("vm-home"));
            fs::create_dir_all(&ws_dir).map_err(|e| e.to_string())?;

            let mut pw_bytes = [0u8; 6];
            rand::thread_rng().fill_bytes(&mut pw_bytes);
            let password = URL_SAFE_NO_PAD.encode(pw_bytes);
            let port = host_viewer_port();

            let run_args = vec![
                "run".to_string(),
                "-d".to_string(),
                "--name".to_string(),
                CONTAINER_NAME.to_string(),
                "--hostname".to_string(),
                CONTAINER_NAME.to_string(),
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
                "-e".to_string(),
                format!("VNC_PW={password}"),
                "-p".to_string(),
                format!("127.0.0.1:{port}:{INTERNAL_VIEWER_PORT}"),
                image_ref(),
            ];
            run_cmd(&rt, &run_args, 120).await?;
        }
        other => return Err(format!("Unsupported CUA action: {other}")),
    }

    Ok(get_cua_status(data_dir, true).await)
}

pub async fn capture_cua_frame(data_dir: &Path) -> Result<serde_json::Value, String> {
    let status = get_cua_status(data_dir, false).await;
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
        CONTAINER_NAME,
        false,
    );
    run_cmd(&rt, &call_args, 25).await?;

    let b64_args = vec![
        "exec".to_string(),
        CONTAINER_NAME.to_string(),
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

pub async fn resolve_cua_mcp_server(data_dir: &Path) -> Option<AcpMcpServerSpec> {
    let status = get_cua_status(data_dir, false).await;
    let rt = status.runtime?;
    if status.container != "running" {
        return None;
    }
    Some(AcpMcpServerSpec {
        name: "trycua-desktop".to_string(),
        command: rt,
        args: cua_exec_args(&["mcp", "--socket", CUA_SOCKET], CONTAINER_NAME, true),
        env: Vec::new(),
    })
}

#[derive(Deserialize)]
pub struct StatusQuery {
    probe: Option<String>,
}

pub async fn handle_cua_status(
    State(state): State<Arc<AppState>>,
    Query(q): Query<StatusQuery>,
) -> Response {
    let probe = q.probe.as_deref() != Some("0");
    let status = get_cua_status(&state.data_dir, probe).await;
    Json(serde_json::json!({ "status": status })).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionBody {
    action: String,
    workspace_dir: Option<String>,
}

pub async fn handle_cua_action(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ActionBody>,
) -> Response {
    match execute_cua_action(&state.data_dir, &body.action, body.workspace_dir).await {
        Ok(status) => Json(serde_json::json!({ "status": status })).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub async fn handle_cua_frame(State(state): State<Arc<AppState>>) -> Response {
    match capture_cua_frame(&state.data_dir).await {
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
}

pub async fn handle_cua_exec(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ExecBody>,
) -> Response {
    let status = get_cua_status(&state.data_dir, false).await;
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
        CONTAINER_NAME.to_string(),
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
