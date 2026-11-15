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
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::{mpsc, oneshot},
};

use crate::{AppState, cua::resolve_cua_mcp_server};

const CODEX_ACP_PACKAGE: &str = "@agentclientprotocol/codex-acp@2.5.0";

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

pub async fn get_agent_config() -> Response {
    Json(serde_json::json!({
        "configOptions": [],
        "models": [],
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsQuery {
    workspace_id: Option<String>,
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
    if state.workspaces.get(&ws_id).is_none() {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    }
    Json(serde_json::json!({
        "sessions": [],
        "errors": [],
    }))
    .into_response()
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

struct LiveAcpProcess {
    session_id: String,
    stdin_tx: mpsc::UnboundedSender<String>,
    pending_rpcs: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<serde_json::Value, String>>>>>,
    next_id: AtomicU64,
    child: Child,
}

impl LiveAcpProcess {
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

    let mut live: Option<Arc<Mutex<Option<LiveAcpProcess>>>> = None;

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
                    .unwrap_or("");
                let _ = tx.send(
                    serde_json::json!({
                        "type": "sessions",
                        "workspaceId": ws_id,
                        "sessions": [],
                    })
                    .to_string(),
                );
            }
            "start" | "resume" => {
                let provider = msg
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex")
                    .to_string();
                let prompt = msg
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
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

                let proc = LiveAcpProcess {
                    session_id: String::new(),
                    stdin_tx: in_tx,
                    pending_rpcs,
                    next_id: AtomicU64::new(1),
                    child,
                };

                let _ = proc
                    .call(
                        "initialize",
                        serde_json::json!({
                            "protocolVersion": 1,
                            "clientCapabilities": {},
                            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
                        }),
                    )
                    .await;

                let session_res = proc
                    .call(
                        "session/new",
                        serde_json::json!({
                            "cwd": ws.path,
                            "mcpServers": mcp_servers,
                        }),
                    )
                    .await;

                match session_res {
                    Ok(res) => {
                        let sid = res
                            .get("sessionId")
                            .and_then(|s| s.as_str())
                            .unwrap_or("session-1")
                            .to_string();
                        let mut proc_with_sid = proc;
                        proc_with_sid.session_id = sid.clone();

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

                        if !prompt.trim().is_empty() {
                            let _ = tx.send(
                                serde_json::json!({ "type": "status", "status": "running" })
                                    .to_string(),
                            );
                            let prompt_res = proc_with_sid
                                .call(
                                    "session/prompt",
                                    serde_json::json!({
                                        "sessionId": sid,
                                        "prompt": [{ "type": "text", "text": prompt }],
                                    }),
                                )
                                .await;
                            match prompt_res {
                                Ok(p_res) => {
                                    let sr = p_res
                                        .get("stopReason")
                                        .and_then(|s| s.as_str())
                                        .unwrap_or("end_turn");
                                    let _ = tx.send(
                                        serde_json::json!({ "type": "done", "stopReason": sr })
                                            .to_string(),
                                    );
                                }
                                Err(err) => {
                                    let _ = tx.send(
                                        serde_json::json!({ "type": "error", "message": err })
                                            .to_string(),
                                    );
                                }
                            }
                        }
                        let _ = tx.send(
                            serde_json::json!({ "type": "status", "status": "idle" }).to_string(),
                        );
                        live = Some(Arc::new(Mutex::new(Some(proc_with_sid))));
                    }
                    Err(err) => {
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": err }).to_string(),
                        );
                    }
                }
            }
            "message" => {
                let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if text.trim().is_empty() {
                    continue;
                }
                if let Some(ref holder) = live {
                    let proc_opt = holder.lock().unwrap().take();
                    if let Some(proc) = proc_opt {
                        let _ = tx.send(
                            serde_json::json!({ "type": "status", "status": "running" })
                                .to_string(),
                        );
                        let res = proc
                            .call(
                                "session/prompt",
                                serde_json::json!({
                                    "sessionId": proc.session_id,
                                    "prompt": [{ "type": "text", "text": text }],
                                }),
                            )
                            .await;
                        match res {
                            Ok(r) => {
                                let sr = r
                                    .get("stopReason")
                                    .and_then(|s| s.as_str())
                                    .unwrap_or("end_turn");
                                let _ = tx.send(
                                    serde_json::json!({ "type": "done", "stopReason": sr })
                                        .to_string(),
                                );
                            }
                            Err(err) => {
                                let _ = tx.send(
                                    serde_json::json!({ "type": "error", "message": err })
                                        .to_string(),
                                );
                            }
                        }
                        let _ = tx.send(
                            serde_json::json!({ "type": "status", "status": "idle" }).to_string(),
                        );
                        *holder.lock().unwrap() = Some(proc);
                    }
                }
            }
            "close" => {
                if let Some(ref holder) = live {
                    let proc_opt = { holder.lock().unwrap().take() };
                    if let Some(mut proc) = proc_opt {
                        let _ = proc.child.kill().await;
                    }
                }
                let _ = tx.send(serde_json::json!({ "type": "closed" }).to_string());
            }
            _ => {}
        }
    }

    if let Some(holder) = live {
        let proc_opt = { holder.lock().unwrap().take() };
        if let Some(mut proc) = proc_opt {
            let _ = proc.child.kill().await;
        }
    }
    writer_task.abort();
}
