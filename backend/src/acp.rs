use axum::{
    extract::{
        Query, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::{
    collections::HashMap,
    env,
    path::Path,
    process::Stdio,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::{mpsc, oneshot},
};

use crate::{AppState, cua::resolve_cua_mcp_server};

const CODEX_ACP_PACKAGE: &str = "@agentclientprotocol/codex-acp@2.5.0";
const CATALOG_TTL: Duration = Duration::from_secs(300);

static CATALOG_CACHE: OnceLock<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
    OnceLock::new();

fn catalog_cache() -> &'static Mutex<HashMap<String, (Instant, serde_json::Value)>> {
    CATALOG_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn resolve_provider_command(provider: &str) -> (String, Vec<String>, HashMap<String, String>) {
    let mut env_map = HashMap::new();
    match provider {
        "agy" => ("agy".to_string(), vec!["acp".to_string()], env_map),
        _ => {
            env_map.insert(
                "INITIAL_AGENT_MODE".to_string(),
                env::var("INITIAL_AGENT_MODE").unwrap_or_else(|_| "agent-full-access".to_string()),
            );
            (
                "npx".to_string(),
                vec!["-y".to_string(), CODEX_ACP_PACKAGE.to_string()],
                env_map,
            )
        }
    }
}

fn flatten_choices(raw: &serde_json::Value) -> Vec<serde_json::Value> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(nested) = item.get("options") {
            out.extend(flatten_choices(nested));
            continue;
        }
        let Some(val) = item.get("value").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(val);
        let mut choice = serde_json::json!({
            "value": val,
            "name": name,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            choice["description"] = serde_json::Value::String(desc.to_string());
        }
        out.push(choice);
    }
    out
}

fn normalize_config_options(raw: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    let Some(arr) = raw.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(id);
        let opt_type = if item.get("type").and_then(|v| v.as_str()) == Some("boolean") {
            "boolean"
        } else {
            "select"
        };
        let current_value = match item.get("currentValue") {
            Some(v) if v.is_string() || v.is_boolean() => v.clone(),
            _ => serde_json::Value::Null,
        };
        let options = item
            .get("options")
            .map(flatten_choices)
            .unwrap_or_default();
        let mut obj = serde_json::json!({
            "id": id,
            "name": name,
            "type": opt_type,
            "currentValue": current_value,
            "options": options,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            obj["description"] = serde_json::Value::String(desc.to_string());
        }
        if let Some(cat) = item.get("category").and_then(|v| v.as_str()) {
            obj["category"] = serde_json::Value::String(cat.to_string());
        }
        out.push(obj);
    }
    out
}

fn normalize_models(raw: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    let Some(arr) = raw
        .and_then(|v| v.get("availableModels"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(model_id) = item.get("modelId").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(model_id);
        let mut obj = serde_json::json!({
            "modelId": model_id,
            "name": name,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            obj["description"] = serde_json::Value::String(desc.to_string());
        }
        out.push(obj);
    }
    out
}

fn normalize_session_list(raw: Option<&serde_json::Value>, provider: &str) -> Vec<serde_json::Value> {
    let Some(arr) = raw
        .and_then(|v| v.get("sessions"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(sid) = item.get("sessionId").and_then(|v| v.as_str()) else {
            continue;
        };
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Untitled conversation");
        let updated_at = item
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .unwrap_or("1970-01-01T00:00:00.000Z");
        out.push(serde_json::json!({
            "sessionId": sid,
            "title": title,
            "updatedAt": updated_at,
            "provider": provider,
        }));
    }
    out
}

#[derive(Deserialize)]
pub struct ConfigQuery {
    provider: Option<String>,
}

pub async fn get_agent_config(Query(q): Query<ConfigQuery>) -> Response {
    let provider = q.provider.unwrap_or_else(|| "codex".to_string());
    if let Ok(cache) = catalog_cache().lock() {
        if let Some((at, val)) = cache.get(&provider) {
            if at.elapsed() < CATALOG_TTL {
                return Json(val.clone()).into_response();
            }
        }
    }

    let cwd = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let (cmd_name, args, extra_env) = resolve_provider_command(&provider);
    let mut cmd = Command::new(&cmd_name);
    cmd.args(&args)
        .current_dir(&cwd)
        .envs(&extra_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let Ok(mut child) = cmd.spawn() else {
        return Json(serde_json::json!({ "configOptions": [], "models": [] })).into_response();
    };
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();

    let init_msg = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
        }
    });
    let _ = stdin
        .write_all(format!("{init_msg}\n").as_bytes())
        .await;

    let _ = tokio::time::timeout(Duration::from_secs(15), async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(1) {
                    break;
                }
            }
        }
    })
    .await;

    let new_msg = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "session/new",
        "params": {
            "cwd": cwd,
            "mcpServers": [],
        }
    });
    let _ = stdin.write_all(format!("{new_msg}\n").as_bytes()).await;

    let mut result_payload = serde_json::json!({ "configOptions": [], "models": [] });
    let _ = tokio::time::timeout(Duration::from_secs(20), async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                    if let Some(res) = val.get("result") {
                        let config_options = normalize_config_options(res.get("configOptions"));
                        let models = normalize_models(res.get("models"));
                        result_payload = serde_json::json!({
                            "configOptions": config_options,
                            "models": models,
                        });
                    }
                    break;
                }
            }
        }
    })
    .await;

    let _ = child.kill().await;
    if result_payload
        .get("configOptions")
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false)
    {
        if let Ok(mut cache) = catalog_cache().lock() {
            cache.insert(provider, (Instant::now(), result_payload.clone()));
        }
    }

    Json(result_payload).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsQuery {
    workspace_id: Option<String>,
    provider: Option<String>,
}

async fn fetch_workspace_sessions(cwd: &str, provider: &str) -> Result<Vec<serde_json::Value>, String> {
    let (cmd_name, args, extra_env) = resolve_provider_command(provider);
    let mut cmd = Command::new(&cmd_name);
    cmd.args(&args)
        .current_dir(cwd)
        .envs(&extra_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {cmd_name}: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();

    let init_msg = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
        }
    });
    stdin
        .write_all(format!("{init_msg}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    let _ = tokio::time::timeout(Duration::from_secs(10), async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(1) {
                    break;
                }
            }
        }
    })
    .await;

    let list_msg = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "session/list",
        "params": {
            "cwd": cwd,
            "cursor": serde_json::Value::Null,
        }
    });
    stdin
        .write_all(format!("{list_msg}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    let mut sessions = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(15), async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                    sessions = normalize_session_list(val.get("result"), provider);
                    break;
                }
            }
        }
    })
    .await;

    let _ = child.kill().await;
    Ok(sessions)
}

pub async fn get_agent_sessions(
    State(state): State<Arc<AppState>>,
    Query(q): Query<SessionsQuery>,
) -> Response {
    let Some(ws_id) = q.workspace_id else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    };
    let Some(ws) = state.workspaces.get(&ws_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    };
    let provider = q.provider.unwrap_or_else(|| "codex".to_string());
    match fetch_workspace_sessions(&ws.path, &provider).await {
        Ok(sessions) => Json(serde_json::json!({
            "sessions": sessions,
            "errors": [],
        }))
        .into_response(),
        Err(err) => Json(serde_json::json!({
            "sessions": [],
            "errors": [err],
        }))
        .into_response(),
    }
}

pub async fn run_acp_agent_step(
    data_dir: &Path,
    provider: &str,
    prompt: &str,
    enable_cua: bool,
) -> Result<serde_json::Value, String> {
    if provider == "simulate" || env::var("WORKFLOW_AGENT_SIMULATE").as_deref() == Ok("1") {
        let summary = format!(
            "Simulated agent response for: {}...",
            prompt.chars().take(60).collect::<String>()
        );
        return Ok(serde_json::json!({
            "status": "done",
            "summary": summary,
            "text": summary,
            "provider": "simulate",
        }));
    }

    let (cmd_name, args, extra_env) = resolve_provider_command(provider);
    let cwd = env::current_dir().unwrap_or_else(|_| data_dir.to_path_buf());
    let cua_mcp = if enable_cua {
        resolve_cua_mcp_server(data_dir).await
    } else {
        None
    };
    let mcp_servers = match cua_mcp {
        Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
        None => Vec::new(),
    };

    let mut cmd = Command::new(&cmd_name);
    cmd.args(&args)
        .current_dir(&cwd)
        .envs(&extra_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {cmd_name}: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut lines = BufReader::new(stdout).lines();

    let send_rpc = async |stdin: &mut tokio::process::ChildStdin, msg: &serde_json::Value| {
        let line = format!("{}\n", serde_json::to_string(msg).unwrap_or_default());
        stdin.write_all(line.as_bytes()).await.map_err(|e| e.to_string())
    };

    send_rpc(
        &mut stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
            }
        }),
    )
    .await?;

    while let Ok(Some(line)) = lines.next_line().await {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(1) {
                break;
            }
        }
    }

    send_rpc(
        &mut stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": {
                "cwd": cwd.to_string_lossy(),
                "mcpServers": mcp_servers,
            }
        }),
    )
    .await?;

    let mut session_id = String::new();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
            if val.get("id").and_then(|v| v.as_i64()) == Some(2) {
                session_id = val
                    .get("result")
                    .and_then(|r| r.get("sessionId"))
                    .and_then(|s| s.as_str())
                    .unwrap_or_default()
                    .to_string();
                break;
            }
        }
    }

    if session_id.is_empty() {
        let _ = child.kill().await;
        return Err("ACP session/new did not return a sessionId".to_string());
    }

    send_rpc(
        &mut stdin,
        &serde_json::json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": prompt }],
            }
        }),
    )
    .await?;

    let mut collected_text = String::new();
    let mut stop_reason = "end_turn".to_string();

    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if val.get("id").and_then(|v| v.as_i64()) == Some(3) {
            if let Some(sr) = val
                .get("result")
                .and_then(|r| r.get("stopReason"))
                .and_then(|s| s.as_str())
            {
                stop_reason = sr.to_string();
            }
            break;
        }
        if val.get("method").and_then(|m| m.as_str()) == Some("session/update") {
            if let Some(update) = val.get("params").and_then(|p| p.get("update")) {
                if update.get("sessionUpdate").and_then(|s| s.as_str())
                    == Some("agent_message_chunk")
                {
                    if let Some(t) = update
                        .get("content")
                        .and_then(|c| c.get("text"))
                        .and_then(|t| t.as_str())
                    {
                        collected_text.push_str(t);
                    }
                }
            }
        }
    }

    let _ = child.kill().await;
    Ok(serde_json::json!({
        "text": collected_text,
        "stop_reason": stop_reason,
        "provider": provider,
    }))
}

pub async fn ws_agent_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if state.auth.read_session(&headers).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| handle_agent_socket(socket, state))
}

#[derive(Clone)]
struct LiveAcpHandle {
    session_id: String,
    stdin_tx: mpsc::UnboundedSender<String>,
    pending_rpcs: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<serde_json::Value, String>>>>>,
    next_id: Arc<AtomicU64>,
}

impl LiveAcpHandle {
    async fn call(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending_rpcs.lock().unwrap().insert(id, tx);
        let payload = serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let _ = self.stdin_tx.send(payload.to_string());
        rx.await.map_err(|_| "ACP process closed".to_string())?
    }

    fn notify(&self, method: &str, params: serde_json::Value) {
        let payload = serde_json::json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        let _ = self.stdin_tx.send(payload.to_string());
    }
}

fn build_prompt_blocks(msg: &serde_json::Value, text_key: &str) -> Vec<serde_json::Value> {
    let mut blocks = Vec::new();
    let text = msg.get(text_key).and_then(|v| v.as_str()).unwrap_or("");
    if !text.trim().is_empty() {
        blocks.push(serde_json::json!({ "type": "text", "text": text }));
    }
    if let Some(attachments) = msg.get("attachments").and_then(|v| v.as_array()) {
        for att in attachments {
            let kind = att.get("kind").and_then(|v| v.as_str()).unwrap_or("file");
            let mime = att
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("application/octet-stream");
            if kind == "image" {
                if let Some(data) = att.get("data").and_then(|v| v.as_str()) {
                    blocks.push(serde_json::json!({
                        "type": "image",
                        "mimeType": mime,
                        "data": data,
                    }));
                    continue;
                }
            }
            let id = att.get("id").and_then(|v| v.as_str()).unwrap_or("att");
            let name = att.get("name").and_then(|v| v.as_str()).unwrap_or("file");
            let uri = format!(
                "attachment://{}/{}",
                urlencoding::encode(id),
                urlencoding::encode(name)
            );
            if let Some(t) = att.get("text").and_then(|v| v.as_str()) {
                blocks.push(serde_json::json!({
                    "type": "resource",
                    "resource": { "uri": uri, "mimeType": mime, "text": t }
                }));
            } else if let Some(b) = att.get("data").and_then(|v| v.as_str()) {
                blocks.push(serde_json::json!({
                    "type": "resource",
                    "resource": { "uri": uri, "mimeType": mime, "blob": b }
                }));
            }
        }
    }
    if blocks.is_empty() {
        blocks.push(serde_json::json!({
            "type": "text",
            "text": "Review the attached context."
        }));
    }
    blocks
}

async fn handle_agent_socket(socket: WebSocket, state: Arc<AppState>) {
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_sender.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let mut live_handle: Option<LiveAcpHandle> = None;
    let mut live_child: Option<Child> = None;

    while let Some(Ok(Message::Text(raw))) = ws_receiver.next().await {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&raw) else {
            let _ = tx.send(
                serde_json::json!({ "type": "error", "message": "Invalid JSON message" })
                    .to_string(),
            );
            continue;
        };

        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match msg_type {
            "list" => {
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let provider = msg
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex")
                    .to_string();
                if let Some(ws) = state.workspaces.get(&ws_id) {
                    let tx_list = tx.clone();
                    tokio::spawn(async move {
                        let sessions = fetch_workspace_sessions(&ws.path, &provider)
                            .await
                            .unwrap_or_default();
                        let _ = tx_list.send(
                            serde_json::json!({
                                "type": "sessions",
                                "workspaceId": ws_id,
                                "sessions": sessions,
                            })
                            .to_string(),
                        );
                    });
                }
            }
            "start" | "resume" => {
                if let Some(mut prev_child) = live_child.take() {
                    let _ = prev_child.kill().await;
                }
                live_handle = None;

                let provider = msg
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex")
                    .to_string();
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let resume_sid = if msg_type == "resume" {
                    msg.get("sessionId")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                } else {
                    None
                };

                let Some(ws) = state.workspaces.get(ws_id) else {
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": "Pick a workspace before starting the agent."
                        })
                        .to_string(),
                    );
                    continue;
                };

                if provider == "simulate" {
                    let prompt = msg.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "status",
                            "status": "ready",
                            "provider": "simulate",
                            "sessionId": "simulated"
                        })
                        .to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "status", "status": "running", "provider": "simulate" })
                            .to_string(),
                    );
                    let sim_text = format!(
                        "[simulated] {}\n\nWorkspace: `{}`",
                        prompt.trim(),
                        ws.path
                    );
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "update",
                            "update": {
                                "sessionUpdate": "agent_message_chunk",
                                "content": { "type": "text", "text": sim_text }
                            }
                        })
                        .to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "done", "stopReason": "end_turn" }).to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "status", "status": "idle", "provider": "simulate" })
                            .to_string(),
                    );
                    continue;
                }

                let (cmd_name, args, extra_env) = resolve_provider_command(&provider);
                let _ = tx.send(
                    serde_json::json!({
                        "type": "status",
                        "status": "spawning",
                        "provider": provider,
                        "detail": format!("{} · {}", ws.name, cmd_name),
                    })
                    .to_string(),
                );

                let cua_mcp = resolve_cua_mcp_server(&state.data_dir).await;
                let mcp_servers = match cua_mcp {
                    Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
                    None => Vec::new(),
                };

                let mut cmd = Command::new(&cmd_name);
                cmd.args(&args)
                    .current_dir(&ws.path)
                    .envs(&extra_env)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                let Ok(mut child) = cmd.spawn() else {
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": format!("Failed to spawn {cmd_name}")
                        })
                        .to_string(),
                    );
                    continue;
                };

                let pid = child.id();
                let mut c_stdin = child.stdin.take().unwrap();
                let c_stdout = child.stdout.take().unwrap();

                let (in_tx, mut in_rx) = mpsc::unbounded_channel::<String>();
                tokio::spawn(async move {
                    while let Some(line) = in_rx.recv().await {
                        if c_stdin
                            .write_all(format!("{line}\n").as_bytes())
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                });

                let pending_rpcs: Arc<
                    Mutex<HashMap<u64, oneshot::Sender<Result<serde_json::Value, String>>>>,
                > = Arc::new(Mutex::new(HashMap::new()));
                let pending_clone = pending_rpcs.clone();
                let tx_updates = tx.clone();
                let in_tx_perm = in_tx.clone();

                tokio::spawn(async move {
                    let mut lines = BufReader::new(c_stdout).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) else {
                            continue;
                        };
                        if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                            if val.get("method").is_none() {
                                if let Some(waiter) = pending_clone.lock().unwrap().remove(&id) {
                                    if let Some(err) = val.get("error") {
                                        let msg = err
                                            .get("message")
                                            .and_then(|m| m.as_str())
                                            .unwrap_or("ACP error")
                                            .to_string();
                                        let _ = waiter.send(Err(msg));
                                    } else {
                                        let _ = waiter.send(Ok(val
                                            .get("result")
                                            .cloned()
                                            .unwrap_or(serde_json::Value::Null)));
                                    }
                                }
                                continue;
                            } else if val.get("method").and_then(|m| m.as_str())
                                == Some("session/request_permission")
                            {
                                // Auto-select the first allow option if requested
                                let first_opt = val
                                    .get("params")
                                    .and_then(|p| p.get("options"))
                                    .and_then(|o| o.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|o| o.get("optionId"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("allow");
                                let reply = serde_json::json!({
                                    "jsonrpc": "2.0",
                                    "id": id,
                                    "result": {
                                        "outcome": {
                                            "outcome": "selected",
                                            "optionId": first_opt,
                                        }
                                    }
                                });
                                let _ = in_tx_perm.send(reply.to_string());
                                continue;
                            }
                        }
                        if val.get("method").and_then(|m| m.as_str()) == Some("session/update") {
                            if let Some(update) = val.get("params").and_then(|p| p.get("update")) {
                                let _ = tx_updates.send(
                                    serde_json::json!({
                                        "type": "update",
                                        "update": update,
                                    })
                                    .to_string(),
                                );
                            }
                        }
                    }
                });

                let handle = LiveAcpHandle {
                    session_id: String::new(),
                    stdin_tx: in_tx,
                    pending_rpcs,
                    next_id: Arc::new(AtomicU64::new(1)),
                };

                let _ = handle
                    .call(
                        "initialize",
                        serde_json::json!({
                            "protocolVersion": 1,
                            "clientCapabilities": {},
                            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
                        }),
                    )
                    .await;

                let session_res = if let Some(ref sid_to_load) = resume_sid {
                    handle
                        .call(
                            "session/load",
                            serde_json::json!({
                                "sessionId": sid_to_load,
                                "cwd": ws.path,
                                "mcpServers": mcp_servers,
                            }),
                        )
                        .await
                } else {
                    handle
                        .call(
                            "session/new",
                            serde_json::json!({
                                "cwd": ws.path,
                                "mcpServers": mcp_servers,
                            }),
                        )
                        .await
                };

                match session_res {
                    Ok(res) => {
                        let sid = resume_sid.unwrap_or_else(|| {
                            res.get("sessionId")
                                .and_then(|s| s.as_str())
                                .unwrap_or("session-1")
                                .to_string()
                        });
                        let mut handle_with_sid = handle;
                        handle_with_sid.session_id = sid.clone();

                        let _ = tx.send(
                            serde_json::json!({
                                "type": "status",
                                "status": "ready",
                                "provider": provider,
                                "sessionId": sid,
                                "pid": pid,
                            })
                            .to_string(),
                        );

                        let config_options = normalize_config_options(res.get("configOptions"));
                        let models = normalize_models(res.get("models"));
                        if !config_options.is_empty() || !models.is_empty() {
                            let _ = tx.send(
                                serde_json::json!({
                                    "type": "config",
                                    "configOptions": config_options,
                                    "models": models,
                                })
                                .to_string(),
                            );
                        }

                        if msg_type == "start" {
                            let blocks = build_prompt_blocks(&msg, "prompt");
                            let has_prompt = msg
                                .get("prompt")
                                .and_then(|v| v.as_str())
                                .map(|s| !s.trim().is_empty())
                                .unwrap_or(false)
                                || msg
                                    .get("attachments")
                                    .and_then(|v| v.as_array())
                                    .map(|a| !a.is_empty())
                                    .unwrap_or(false);
                            if has_prompt {
                                let h_turn = handle_with_sid.clone();
                                let tx_turn = tx.clone();
                                let sid_turn = sid.clone();
                                tokio::spawn(async move {
                                    let _ = tx_turn.send(
                                        serde_json::json!({ "type": "status", "status": "running" })
                                            .to_string(),
                                    );
                                    let prompt_res = h_turn
                                        .call(
                                            "session/prompt",
                                            serde_json::json!({
                                                "sessionId": sid_turn,
                                                "prompt": blocks,
                                            }),
                                        )
                                        .await;
                                    match prompt_res {
                                        Ok(p_res) => {
                                            let sr = p_res
                                                .get("stopReason")
                                                .and_then(|s| s.as_str())
                                                .unwrap_or("end_turn");
                                            let _ = tx_turn.send(
                                                serde_json::json!({ "type": "done", "stopReason": sr })
                                                    .to_string(),
                                            );
                                        }
                                        Err(err) => {
                                            let _ = tx_turn.send(
                                                serde_json::json!({ "type": "error", "message": err })
                                                    .to_string(),
                                            );
                                        }
                                    }
                                    let _ = tx_turn.send(
                                        serde_json::json!({ "type": "status", "status": "idle" })
                                            .to_string(),
                                    );
                                });
                            } else {
                                let _ = tx.send(
                                    serde_json::json!({ "type": "status", "status": "idle" })
                                        .to_string(),
                                );
                            }
                        } else {
                            let _ = tx.send(
                                serde_json::json!({ "type": "status", "status": "idle" })
                                    .to_string(),
                            );
                        }

                        live_handle = Some(handle_with_sid);
                        live_child = Some(child);
                    }
                    Err(err) => {
                        let _ = child.kill().await;
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": err }).to_string(),
                        );
                    }
                }
            }
            "message" => {
                if let Some(ref handle) = live_handle {
                    let blocks = build_prompt_blocks(&msg, "text");
                    let h_turn = handle.clone();
                    let tx_turn = tx.clone();
                    tokio::spawn(async move {
                        let _ = tx_turn.send(
                            serde_json::json!({ "type": "status", "status": "running" })
                                .to_string(),
                        );
                        let res = h_turn
                            .call(
                                "session/prompt",
                                serde_json::json!({
                                    "sessionId": h_turn.session_id,
                                    "prompt": blocks,
                                }),
                            )
                            .await;
                        match res {
                            Ok(r) => {
                                let sr = r
                                    .get("stopReason")
                                    .and_then(|s| s.as_str())
                                    .unwrap_or("end_turn");
                                let _ = tx_turn.send(
                                    serde_json::json!({ "type": "done", "stopReason": sr })
                                        .to_string(),
                                );
                            }
                            Err(err) => {
                                let _ = tx_turn.send(
                                    serde_json::json!({ "type": "error", "message": err })
                                        .to_string(),
                                );
                            }
                        }
                        let _ = tx_turn.send(
                            serde_json::json!({ "type": "status", "status": "idle" }).to_string(),
                        );
                    });
                } else {
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": "Start the agent before sending follow-up messages."
                        })
                        .to_string(),
                    );
                }
            }
            "set_config" => {
                if let Some(ref handle) = live_handle {
                    let config_id = msg
                        .get("configId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let value = msg
                        .get("value")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null);
                    if !config_id.is_empty() && !value.is_null() {
                        let h_cfg = handle.clone();
                        let tx_cfg = tx.clone();
                        tokio::spawn(async move {
                            if let Ok(res) = h_cfg
                                .call(
                                    "session/set_config_option",
                                    serde_json::json!({
                                        "sessionId": h_cfg.session_id,
                                        "configId": config_id,
                                        "value": value,
                                    }),
                                )
                                .await
                            {
                                let config_options =
                                    normalize_config_options(res.get("configOptions"));
                                let _ = tx_cfg.send(
                                    serde_json::json!({
                                        "type": "config",
                                        "configOptions": config_options,
                                    })
                                    .to_string(),
                                );
                            }
                        });
                    }
                }
            }
            "cancel" => {
                if let Some(ref handle) = live_handle {
                    handle.notify(
                        "session/cancel",
                        serde_json::json!({ "sessionId": handle.session_id }),
                    );
                }
            }
            "close" => {
                live_handle = None;
                if let Some(mut child) = live_child.take() {
                    let _ = child.kill().await;
                }
                let _ = tx.send(serde_json::json!({ "type": "closed" }).to_string());
            }
            _ => {}
        }
    }

    if let Some(mut child) = live_child.take() {
        let _ = child.kill().await;
    }
    writer_task.abort();
}
