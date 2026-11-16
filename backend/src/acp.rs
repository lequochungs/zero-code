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
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::{mpsc, oneshot},
};

use crate::{AppState, acp_sdk, cua::resolve_cua_mcp_server};

const CODEX_ACP_PACKAGE: &str = "@agentclientprotocol/codex-acp";
/// Pinned adapter release. The shim's behaviour moves between versions (codeg
/// carries thousands of lines of version-specific notes), so an unpinned
/// upgrade must not silently change how our threads behave.
const CODEX_ACP_VERSION: &str = "2.5.0";
const CATALOG_TTL: Duration = Duration::from_secs(300);

static CATALOG_CACHE: OnceLock<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
    OnceLock::new();

fn catalog_cache() -> &'static Mutex<HashMap<String, (Instant, serde_json::Value)>> {
    CATALOG_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn spawn_acp_command(
    cmd_name: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
    piped_stderr: bool,
) -> std::io::Result<Child> {
    let mut cmd = Command::new(cmd_name);
    cmd.args(args)
        .current_dir(cwd)
        .envs(extra_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(if piped_stderr {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.spawn()
}

async fn kill_acp_child(child: &mut Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &format!("-{pid}")])
            .status();
    }
    let _ = child.kill().await;
}

fn resolve_provider_command(provider: &str) -> (String, Vec<String>, HashMap<String, String>) {
    let mut env_map = HashMap::new();
    match provider {
        "agy" => {
            if let Ok(raw) = env::var("WORKFLOW_ACP_AGY_CMD") {
                let mut parts = raw.split_whitespace().map(str::to_string);
                if let Some(command) = parts.next() {
                    if !command.is_empty() {
                        return (command, parts.collect(), env_map);
                    }
                }
            }
            ("agy".to_string(), vec!["acp".to_string()], env_map)
        }
        _ => {
            env_map.insert(
                "INITIAL_AGENT_MODE".to_string(),
                env::var("INITIAL_AGENT_MODE").unwrap_or_else(|_| "agent-full-access".to_string()),
            );
            // The adapter otherwise predicts the user's next message after
            // every turn with a model it pins (`gpt-5.6-luna`). Nothing here
            // renders those suggestions, so the call is pure cost.
            env_map.insert(
                "CODEX_ACP_PROMPT_SUGGESTIONS".to_string(),
                env::var("CODEX_ACP_PROMPT_SUGGESTIONS").unwrap_or_else(|_| "false".to_string()),
            );
            if let Some((command, args)) = local_codex_acp() {
                return (command, args, env_map);
            }
            (
                "npx".to_string(),
                vec!["-y".to_string(), codex_acp_package_spec()],
                env_map,
            )
        }
    }
}

/// `@agentclientprotocol/codex-acp@<pinned>`, overridable for a deliberate bump.
fn codex_acp_package_spec() -> String {
    let version =
        env::var("CODEX_ACP_VERSION").unwrap_or_else(|_| CODEX_ACP_VERSION.to_string());
    format!("{CODEX_ACP_PACKAGE}@{version}")
}

/// `npx -y pkg@version` still asks the registry before running, which costs
/// seconds on every session. Prefer an explicit command, then the copy npx
/// already unpacked, and only fall back to npm when neither exists.
fn local_codex_acp() -> Option<(String, Vec<String>)> {
    if let Ok(raw) = env::var("WORKFLOW_ACP_CODEX_CMD") {
        let mut parts = raw.split_whitespace().map(str::to_string);
        if let Some(command) = parts.next() {
            if !command.is_empty() {
                return Some((command, parts.collect()));
            }
        }
    }

    // Only reuse an unpacked copy that is the pinned release; a different one
    // would quietly change adapter behaviour, so let npx fetch the pinned one.
    let wanted = env::var("CODEX_ACP_VERSION").unwrap_or_else(|_| CODEX_ACP_VERSION.to_string());
    let root = Path::new(&env::var("HOME").ok()?).join(".npm/_npx");
    for entry in std::fs::read_dir(root).ok()?.flatten() {
        let dir = entry.path().join("node_modules/@agentclientprotocol/codex-acp");
        let Ok(raw) = std::fs::read_to_string(dir.join("package.json")) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if manifest.get("version").and_then(|v| v.as_str()) != Some(wanted.as_str()) {
            continue;
        }
        let bin = entry.path().join("node_modules/.bin/codex-acp");
        if bin.exists() {
            return Some((bin.to_string_lossy().to_string(), Vec::new()));
        }
    }
    None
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

/// A model the adapter does not list makes codex fall back to generic metadata
/// (usually slower, sometimes a different wire shape). Say so instead of
/// running quiet: this is how a stale `model` in `~/.codex/config.toml` hides.
fn unknown_model(options: &[serde_json::Value]) -> Option<String> {
    let Some(option) = options
        .iter()
        .find(|o| o.get("id").and_then(|v| v.as_str()) == Some("model"))
    else {
        return None;
    };
    let Some(current) = option.get("currentValue").and_then(|v| v.as_str()) else {
        return None;
    };
    let choices = option.get("options").and_then(|v| v.as_array());
    let Some(choices) = choices.filter(|c| !c.is_empty()) else {
        return None;
    };
    let known = choices
        .iter()
        .any(|choice| choice.get("value").and_then(|v| v.as_str()) == Some(current));
    (!known).then(|| current.to_string())
}

fn warn_unknown_model(options: &[serde_json::Value]) {
    if let Some(current) = unknown_model(options) {
        eprintln!(
            "[zero-code-rust] model {current:?} is not in the agent's model list; \
             codex will use fallback metadata (check ~/.codex/config.toml)"
        );
    }
}

/// `clientCapabilities` for `initialize`.
///
/// `jetbrains.air.sessionIndex` is the switch `codex-acp` gates its `_session/*`
/// extensions on. Without it, `_session/rename` answers "method not found", and
/// the adapter has no way to learn a thread's title before the first turn ends;
/// it then asks a model it pins (`gpt-5.6-luna`) to name the thread, a second
/// model call nobody asked for that also fails wherever that model is not
/// provisioned. Declaring the capability is what lets us send the title first.
fn client_capabilities() -> serde_json::Value {
    serde_json::json!({
        "_meta": {
            "jetbrains": {
                "air": {
                    "version": 1,
                    "capabilities": ["sessionIndex"],
                }
            }
        }
    })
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

    let Ok(mut child) = spawn_acp_command(&cmd_name, &args, &cwd, &extra_env, false) else {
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
                        warn_unknown_model(&config_options);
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

    kill_acp_child(&mut child).await;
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

    // The sidebar reads our own store: the agent CLIs are only asked to run a
    // thread, never to be the index of one.
    let mut sessions: Vec<serde_json::Value> = Vec::new();
    for conv in state.store.list_conversations_for_workspace(&ws_id) {
        if let Some(provider) = q.provider.as_deref() {
            if provider != conv.provider {
                continue;
            }
        }
        sessions.push(conversation_summary(&conv));
    }

    Json(serde_json::json!({ "sessions": sessions, "errors": [] })).into_response()
}

fn conversation_summary(conv: &crate::store::ChatConversationRecord) -> serde_json::Value {
    let updated_at = chrono::DateTime::from_timestamp_millis(conv.updated_at)
        .map(|d| d.to_rfc3339())
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_string());
    let config: serde_json::Value = conv
        .config
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or(serde_json::json!({}));
    let config_options: serde_json::Value = conv
        .config_options
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_else(|| serde_json::json!([]));
    let models: serde_json::Value = conv
        .models
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_else(|| serde_json::json!([]));
    serde_json::json!({
        "sessionId": conv.id,
        "title": if conv.title.is_empty() { "Untitled conversation" } else { conv.title.as_str() },
        "provider": conv.provider,
        "updatedAt": updated_at,
        "status": conv.status,
        "running": conv.status == "running",
        "model": conv.model,
        "thinking": conv.thinking,
        "config": config,
        "configOptions": config_options,
        "models": models,
    })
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
    let cwd_str = cwd.to_string_lossy().to_string();
    let cua_mcp = if enable_cua && provider != "agy" {
        resolve_cua_mcp_server(data_dir, Some(&cwd_str)).await
    } else {
        None
    };
    let mcp_servers = match cua_mcp {
        Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
        None => Vec::new(),
    };

    let mut child = spawn_acp_command(&cmd_name, &args, &cwd_str, &extra_env, false)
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
                "clientCapabilities": client_capabilities(),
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
        kill_acp_child(&mut child).await;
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

    kill_acp_child(&mut child).await;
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

    /// Same as `call`, but gives up instead of leaving the UI on "Starting…".
    async fn call_within(
        &self,
        method: &str,
        params: serde_json::Value,
        limit: Duration,
    ) -> Result<serde_json::Value, String> {
        match tokio::time::timeout(limit, self.call(method, params)).await {
            Ok(result) => result,
            Err(_) => Err(format!(
                "{method} did not answer within {}s",
                limit.as_secs()
            )),
        }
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

/// Fold an incremental `tool_call_update` into the tool call recorded so far.
fn merge_tool_update(target: &mut serde_json::Value, update: &serde_json::Value) {
    let (Some(t), Some(u)) = (target.as_object_mut(), update.as_object()) else {
        return;
    };
    for (key, value) in u {
        if value.is_null() {
            continue;
        }
        if key == "content" {
            // Content arrives as incremental item arrays; keep the latest one
            // that actually carries items.
            if value.as_array().map(|a| !a.is_empty()).unwrap_or(true) {
                t.insert("content".to_string(), value.clone());
            }
            continue;
        }
        t.insert(key.clone(), value.clone());
    }
}

/// Checks if an update chunk is an adapter advisory warning (e.g. model mismatch
/// notice from Codex on resume) that should not be displayed or persisted.
fn is_ignored_warning_chunk(update: &serde_json::Value) -> bool {
    let kind = update.get("sessionUpdate").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "agent_message_chunk" {
        if let Some(text) = update
            .get("content")
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
        {
            if text.starts_with("Warning: This session was recorded with model ")
                || (text.contains("This session was recorded with model ")
                    && text.contains("Consider switching back to"))
            {
                return true;
            }
        }
    }
    false
}

/// Collapse one turn of ACP updates into the rows worth persisting.
///
/// Streamed chunks become at most one message per contiguous kind, tool calls
/// keep their final merged payload, and both stay in the order they happened.
fn turn_rows(updates: &[serde_json::Value]) -> Vec<(String, String, Option<String>)> {
    let mut rows: Vec<(String, String, Option<String>)> = Vec::new();
    let mut pending: Option<(String, String)> = None;
    let mut tools: Vec<(String, serde_json::Value)> = Vec::new();

    let flush_pending = |pending: &mut Option<(String, String)>,
                         rows: &mut Vec<(String, String, Option<String>)>| {
        if let Some(p) = pending.take() {
            rows.push((p.0, p.1, None));
        }
    };

    for u in updates {
        let kind = u.get("sessionUpdate").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "agent_message_chunk" | "agent_thought_chunk" => {
                if is_ignored_warning_chunk(u) {
                    continue;
                }
                let role = if kind == "agent_thought_chunk" { "thought" } else { "agent" };
                let text = u
                    .get("content")
                    .and_then(|c| c.get("text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                let same_kind = matches!(&pending, Some((k, _)) if k == role);
                if same_kind {
                    if let Some((_, buf)) = pending.as_mut() {
                        buf.push_str(text);
                    }
                } else {
                    flush_pending(&mut pending, &mut rows);
                    pending = Some((role.to_string(), text.to_string()));
                }
            }
            "tool_call" | "tool_call_update" => {
                let Some(tool_id) = u.get("toolCallId").and_then(|v| v.as_str()) else {
                    continue;
                };
                if let Some(existing) = tools.iter_mut().find(|(id, _)| id == tool_id) {
                    merge_tool_update(&mut existing.1, u);
                    continue;
                }
                // A new tool call closes the text block that led to it, so the
                // transcript keeps the agent's real ordering on reload.
                flush_pending(&mut pending, &mut rows);
                let mut merged = serde_json::json!({});
                merge_tool_update(&mut merged, u);
                tools.push((tool_id.to_string(), merged));
                rows.push(("tool".to_string(), tool_id.to_string(), None));
            }
            _ => {}
        }
    }
    flush_pending(&mut pending, &mut rows);

    // Attach the final merged payload to the placeholder row it belongs to.
    for (tool_id, merged) in tools {
        if let Some(row) = rows.iter_mut().find(|r| r.0 == "tool" && r.1 == tool_id) {
            row.2 = Some(merged.to_string());
        }
    }
    rows
}

struct ManagedAcpSession {
    session_id: String,
    workspace_id: String,
    provider: String,
    pid: Option<u32>,
    handle: AcpHandle,
    process: tokio::sync::Mutex<Option<ProcessHandle>>,
    subscribers: Arc<Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>>,
    all_updates: Arc<Mutex<Vec<serde_json::Value>>>,
    config_options: Mutex<Vec<serde_json::Value>>,
    models: Mutex<Vec<serde_json::Value>>,
    status: Mutex<String>,
    last_stop_reason: Mutex<Option<String>>,
    alive: Arc<AtomicBool>,
    store: Arc<crate::store::WorkflowStore>,
    /// Full ACP config map for this session (model, reasoning effort, ...).
    config_map: Mutex<serde_json::Map<String, serde_json::Value>>,
    /// Index into `all_updates` where the current turn started.
    turn_start: Mutex<usize>,
    /// When the last client detached; `None` while a client is attached.
    idle_since: Mutex<Option<std::time::Instant>>,
    /// Last time this connection heard from its client (any frame, incl. ping).
    last_seen: Mutex<std::time::Instant>,
    /// True once the client has sent a keepalive, so older clients that never
    /// ping are not mistaken for half-open sockets.
    saw_ping: AtomicBool,
    /// Permission requests the agent is waiting on, keyed by our own request id.
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
}

/// A `session/request_permission` the agent is blocked on. The browser answers
/// it with `{"type":"permission"}`, or it expires and is cancelled.
///
/// The answer travels back through the transport that asked the question: a
/// stdin line for the legacy connection, the parked responder for the SDK.
enum PendingPermission {
    Legacy {
        rpc_id: u64,
        reply: mpsc::UnboundedSender<String>,
    },
    Sdk {
        responder: agent_client_protocol::v1::Responder<serde_json::Value>,
    },
}

impl PendingPermission {
    fn select(self, option_id: &str) {
        match self {
            PendingPermission::Legacy { rpc_id, reply } => {
                let _ = reply.send(selected_permission_reply(rpc_id, option_id));
            }
            PendingPermission::Sdk { responder } => {
                let _ = responder.respond(permission_outcome(Some(option_id)));
            }
        }
    }

    fn cancel(self) {
        match self {
            PendingPermission::Legacy { rpc_id, reply } => {
                let _ = reply.send(cancelled_permission_reply(rpc_id));
            }
            PendingPermission::Sdk { responder } => {
                let _ = responder.respond(permission_outcome(None));
            }
        }
    }
}

/// The `RequestPermissionResponse` both transports end up sending.
fn permission_outcome(option_id: Option<&str>) -> serde_json::Value {
    match option_id {
        Some(option) => serde_json::json!({
            "outcome": { "outcome": "selected", "optionId": option }
        }),
        None => serde_json::json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// ACP's "no decision" answer: the tool call is refused, the turn continues.
fn cancelled_permission_reply(rpc_id: u64) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "result": { "outcome": { "outcome": "cancelled" } }
    })
    .to_string()
}

/// The answer the browser picked for one option.
fn selected_permission_reply(rpc_id: u64, option_id: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "result": {
            "outcome": { "outcome": "selected", "optionId": option_id }
        }
    })
    .to_string()
}

/// The transport used for agent processes.
///
/// `sdk` runs the connection through the community `agent-client-protocol`
/// crate. `legacy` keeps the hand-rolled JSON-RPC framing for one release so a
/// host can fall back without rebuilding.
fn acp_backend() -> String {
    env::var("WORKFLOW_ACP_BACKEND").unwrap_or_else(|_| "sdk".to_string())
}

/// One session's shared state. Every transport writes here, so `start`,
/// `message`, `config` and the permission replies all read one place.
#[derive(Clone)]
struct SessionHub {
    subscribers: Arc<Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>>,
    all_updates: Arc<Mutex<Vec<serde_json::Value>>>,
    replayed: Arc<Mutex<Vec<serde_json::Value>>>,
    replaying: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
}

impl SessionHub {
    fn new(conn_id: u64, tx: mpsc::UnboundedSender<String>) -> Self {
        Self {
            subscribers: Arc::new(Mutex::new(vec![(conn_id, tx)])),
            all_updates: Arc::new(Mutex::new(Vec::new())),
            replayed: Arc::new(Mutex::new(Vec::new())),
            replaying: Arc::new(AtomicBool::new(false)),
            alive: Arc::new(AtomicBool::new(true)),
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn broadcast(&self, payload: &serde_json::Value) {
        let text = payload.to_string();
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(_, tx)| tx.send(text.clone()).is_ok());
    }
}

/// A session's handle to its agent, independent of the transport.
#[derive(Clone)]
struct AcpHandle {
    inner: AcpHandleInner,
}

#[derive(Clone)]
enum AcpHandleInner {
    Legacy(LiveAcpHandle),
    Sdk(acp_sdk::SdkClient),
}

impl AcpHandle {
    async fn call(
        &self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        match &self.inner {
            AcpHandleInner::Legacy(handle) => handle.call(method, params).await,
            AcpHandleInner::Sdk(client) => client.call(method, params).await,
        }
    }

    async fn call_within(
        &self,
        method: &str,
        params: serde_json::Value,
        limit: Duration,
    ) -> Result<serde_json::Value, String> {
        match &self.inner {
            AcpHandleInner::Legacy(handle) => handle.call_within(method, params, limit).await,
            AcpHandleInner::Sdk(client) => client.call_within(method, params, limit).await,
        }
    }

    fn notify(&self, method: &str, params: serde_json::Value) {
        match &self.inner {
            AcpHandleInner::Legacy(handle) => handle.notify(method, params),
            AcpHandleInner::Sdk(client) => client.notify(method, params),
        }
    }
}

/// The child process behind a session, and how to stop it.
enum ProcessHandle {
    Child(Child),
    Sdk(acp_sdk::SdkClient),
}

async fn stop_process(process: ProcessHandle) {
    match process {
        ProcessHandle::Child(mut child) => kill_acp_child(&mut child).await,
        ProcessHandle::Sdk(client) => client.shutdown().await,
    }
}

/// Forward one `session/request_permission` to the browser and remember how to
/// answer it until the browser replies (or the request expires).
fn announce_permission(
    hub: &SessionHub,
    request_id: String,
    params: &serde_json::Value,
    answer: PendingPermission,
) {
    let tool_call = params.get("toolCall");
    let title = tool_call
        .and_then(|t| t.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or("The agent asks for permission")
        .to_string();
    let tool_call_id = tool_call
        .and_then(|t| t.get("toolCallId"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let options = params
        .get("options")
        .and_then(|o| o.as_array())
        .cloned()
        .unwrap_or_default();

    hub.pending_permissions
        .lock()
        .unwrap()
        .insert(request_id.clone(), answer);
    hub.broadcast(&serde_json::json!({
        "type": "permission_request",
        "requestId": request_id,
        "title": title,
        "toolCallId": tool_call_id,
        "options": options,
    }));

    let pending = hub.pending_permissions.clone();
    tokio::spawn(async move {
        // Nobody answered: cancel rather than block the agent's turn forever.
        tokio::time::sleep(Duration::from_secs(600)).await;
        if let Some(entry) = pending.lock().unwrap().remove(&request_id) {
            entry.cancel();
        }
    });
}

/// The title stored for a prompt: one line, at most 80 characters. Mirrors what
/// `add_chat_message` writes, so the thread and the sidebar agree.
fn conversation_title(text: &str) -> String {
    text.replace('\n', " ")
        .replace('\r', " ")
        .chars()
        .take(80)
        .collect()
}

/// Name the thread before its first turn finishes.
///
/// `codex-acp` otherwise asks a model it pins (`gpt-5.6-luna`) for a title: a
/// second model call nobody asked for, and one that fails on hosts where that
/// model is not provisioned. An explicit `_session/rename` flips the adapter's
/// title source to "explicit", which skips that generation; the same text is
/// what SQLite already stores for the sidebar.
async fn name_conversation(handle: &AcpHandle, session_id: &str, text: &str) {
    let title = conversation_title(text);
    if title.trim().is_empty() {
        return;
    }
    if let Err(err) = handle
        .call_within(
            "_session/rename",
            serde_json::json!({ "sessionId": session_id, "title": title }),
            Duration::from_secs(5),
        )
        .await
    {
        // A rejected rename is not fatal (the adapter then titles the thread
        // itself, with a model call of its own), but it is worth a line.
        eprintln!("[zero-code-rust] naming session {session_id} failed: {err}");
    }
}

/// Start the adapter over our own JSON-RPC framing (the pre-SDK transport).
fn spawn_legacy_agent(
    cmd_name: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
    hub: &SessionHub,
) -> Result<(AcpHandle, ProcessHandle, Option<u32>), String> {
    let mut child = spawn_acp_command(cmd_name, args, cwd, extra_env, true)
        .map_err(|_| format!("Failed to spawn {cmd_name}"))?;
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

    let pending_rpcs: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<serde_json::Value, String>>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let pending_clone = pending_rpcs.clone();
    let in_tx_perm = in_tx.clone();
    let events = hub.clone();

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
                    // Approval belongs to the person, not to us: forward the
                    // request and wait for an answer.
                    let params = val.get("params").cloned().unwrap_or_default();
                    announce_permission(
                        &events,
                        format!("perm-{id}"),
                        &params,
                        PendingPermission::Legacy {
                            rpc_id: id,
                            reply: in_tx_perm.clone(),
                        },
                    );
                    continue;
                }
            }
            // Any other agent-initiated request must get a reply, or the
            // adapter blocks forever waiting on it.
            if let (Some(id), Some(method)) =
                (val.get("id"), val.get("method").and_then(|m| m.as_str()))
            {
                if method != "session/request_permission" {
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {
                            "code": -32601,
                            "message": format!("Method not supported by client: {method}"),
                        }
                    });
                    let _ = in_tx_perm.send(reply.to_string());
                    continue;
                }
            }
            if val.get("method").and_then(|m| m.as_str()) == Some("session/update") {
                if let Some(update) = val.get("params").and_then(|p| p.get("update")) {
                    if is_ignored_warning_chunk(update) {
                        continue;
                    }
                    if events.replaying.load(Ordering::SeqCst) {
                        // Replay of a loaded thread: keep it as a fallback only,
                        // never stream it live.
                        let mut buf = events.replayed.lock().unwrap();
                        if buf.len() < 8000 {
                            buf.push(update.clone());
                        }
                        continue;
                    }
                    events.all_updates.lock().unwrap().push(update.clone());
                    events.broadcast(&serde_json::json!({
                        "type": "update",
                        "update": update,
                    }));
                }
            }
        }
        events.alive.store(false, Ordering::SeqCst);
        // Fail in-flight RPCs so callers never hang on a dead adapter.
        for (_, waiter) in pending_clone.lock().unwrap().drain() {
            let _ = waiter.send(Err("ACP agent process exited".to_string()));
        }
        events.broadcast(&serde_json::json!({
            "type": "error",
            "message": "ACP agent process exited",
        }));
    });

    let handle = AcpHandle {
        inner: AcpHandleInner::Legacy(LiveAcpHandle {
            stdin_tx: in_tx,
            pending_rpcs,
            next_id: Arc::new(AtomicU64::new(1)),
        }),
    };
    Ok((handle, ProcessHandle::Child(child), pid))
}

/// Start the adapter through the SDK connection.
async fn spawn_sdk_agent(
    cmd_name: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
    hub: &SessionHub,
) -> Result<(AcpHandle, ProcessHandle, Option<u32>), String> {
    let updates = hub.clone();
    let permissions = hub.clone();
    let exit = hub.clone();

    let client = acp_sdk::spawn(
        cmd_name,
        args,
        cwd,
        extra_env,
        acp_sdk::Hooks {
            on_notification: move |method: String, params: serde_json::Value| {
                if method != "session/update" {
                    return;
                }
                let Some(update) = params.get("update") else {
                    return;
                };
                if is_ignored_warning_chunk(update) {
                    return;
                }
                if updates.replaying.load(Ordering::SeqCst) {
                    // Replay of a loaded thread: keep it as a fallback only,
                    // never stream it live.
                    let mut buf = updates.replayed.lock().unwrap();
                    if buf.len() < 8000 {
                        buf.push(update.clone());
                    }
                    return;
                }
                updates.all_updates.lock().unwrap().push(update.clone());
                updates.broadcast(&serde_json::json!({
                    "type": "update",
                    "update": update,
                }));
            },
            on_permission: move |params: serde_json::Value,
                                 responder: agent_client_protocol::v1::Responder<
                serde_json::Value,
            >| {
                let request_id =
                    format!("perm-sdk-{}", NEXT_PERMISSION_ID.fetch_add(1, Ordering::SeqCst));
                announce_permission(
                    &permissions,
                    request_id,
                    &params,
                    PendingPermission::Sdk { responder },
                );
            },
            on_exit: move |message: String| {
                exit.alive.store(false, Ordering::SeqCst);
                // Dropping the responders closes every question the browser
                // can no longer answer.
                exit.pending_permissions.lock().unwrap().clear();
                exit.broadcast(&serde_json::json!({ "type": "error", "message": message }));
            },
        },
    )
    .await?;

    Ok((
        AcpHandle {
            inner: AcpHandleInner::Sdk(client.clone()),
        },
        ProcessHandle::Sdk(client),
        None,
    ))
}

impl ManagedAcpSession {
    fn broadcast(&self, payload: &serde_json::Value) {
        let s = payload.to_string();
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(_, tx)| tx.send(s.clone()).is_ok());
    }

    fn attach(&self, conn_id: u64, tx: mpsc::UnboundedSender<String>) {
        *self.idle_since.lock().unwrap() = None;
        {
            let mut subs = self.subscribers.lock().unwrap();
            subs.retain(|(id, _)| *id != conn_id);
            subs.push((conn_id, tx.clone()));
        }
        let _ = tx.send(
            serde_json::json!({
                "type": "status",
                "status": "ready",
                "provider": self.provider,
                "sessionId": self.session_id,
                "pid": self.pid,
            })
            .to_string(),
        );
        let cfg = self.advertised_config();
        let mdls = self.models.lock().unwrap().clone();
        if !cfg.is_empty() || !mdls.is_empty() {
            let _ = tx.send(
                serde_json::json!({
                    "type": "config",
                    "configOptions": cfg,
                    "models": mdls,
                })
                .to_string(),
            );
        }
        let st = self.status.lock().unwrap().clone();
        // Replaying every historical update is what turned a reopened thread
        // into a socket storm. Idle threads already live in SQLite, so only a
        // turn that is still running needs its partial progress replayed.
        let has_stored_history = !self.store.get_chat_messages(&self.session_id).is_empty();
        if st == "running" || !has_stored_history {
            let updates = self.all_updates.lock().unwrap().clone();
            for u in updates {
                let _ = tx.send(
                    serde_json::json!({
                        "type": "update",
                        "update": u,
                    })
                    .to_string(),
                );
            }
        }
        if st == "running" {
            let _ = tx.send(serde_json::json!({ "type": "status", "status": "running" }).to_string());
        } else {
            let sr = self
                .last_stop_reason
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_else(|| "resumed".to_string());
            let _ = tx.send(serde_json::json!({ "type": "done", "stopReason": sr }).to_string());
            let _ = tx.send(serde_json::json!({ "type": "status", "status": "idle" }).to_string());
        }
    }

    fn detach(&self, conn_id: u64) {
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(id, _)| *id != conn_id);
        if subs.is_empty() {
            *self.idle_since.lock().unwrap() = Some(std::time::Instant::now());
        }
    }

    /// The options the adapter advertises, with the values this thread actually
    /// chose applied on top. Adapters routinely report their own default here,
    /// so merging is what keeps a reopened thread on the model it was running.
    fn advertised_config(&self) -> Vec<serde_json::Value> {
        let mut options = self.config_options.lock().unwrap().clone();
        let requested = self.config_map.lock().unwrap().clone();
        for option in options.iter_mut() {
            let Some(id) = option.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            if let Some(value) = requested.get(id) {
                option["currentValue"] = value.clone();
            }
        }
        options
    }

    /// Push a saved selection into the live process, so reattaching a thread
    /// restores its model/thinking instead of inheriting whatever the process
    /// happens to have.
    async fn apply_config(&self, config: &serde_json::Map<String, serde_json::Value>) {
        let mut keys: Vec<&String> = config.keys().collect();
        // Set model first so adapter can update dependent options like thought_level/reasoning_effort
        keys.sort_by(|a, b| {
            if a.as_str() == "model" {
                std::cmp::Ordering::Less
            } else if b.as_str() == "model" {
                std::cmp::Ordering::Greater
            } else {
                a.cmp(b)
            }
        });

        for config_id in keys {
            let Some(value) = config.get(config_id) else {
                continue;
            };
            let Some(value_str) = value.as_str() else {
                continue;
            };

            // Map reasoning_effort <-> thought_level based on provider
            let actual_id = if self.provider == "agy" && config_id == "reasoning_effort" {
                "thought_level"
            } else if self.provider == "codex" && config_id == "thought_level" {
                "reasoning_effort"
            } else {
                config_id.as_str()
            };

            // Re-check advertised options dynamically because setting model can reveal thought_level
            let is_advertised = {
                let current_opts = self.config_options.lock().unwrap();
                current_opts.is_empty()
                    || current_opts.iter().any(|option| {
                        option.get("id").and_then(|v| v.as_str()) == Some(actual_id)
                    })
            };
            if !is_advertised {
                continue;
            }

            // `config_map` only ever records a value after the adapter accepted
            // it, so an unchanged value is already live in the process.
            let applied = self.config_map.lock().unwrap().get(actual_id) == Some(value);
            if applied {
                continue;
            }
            match self
                .handle
                .call_within(
                    "session/set_config_option",
                    serde_json::json!({
                        "sessionId": self.session_id,
                        "configId": actual_id,
                        "value": value_str,
                    }),
                    Duration::from_secs(10),
                )
                .await
            {
                Ok(res) => {
                    let next_options = normalize_config_options(res.get("configOptions"));
                    if !next_options.is_empty() {
                        *self.config_options.lock().unwrap() = next_options;
                    }
                    self.remember_config(actual_id, value);
                    if actual_id != config_id {
                        self.remember_config(config_id, value);
                    }
                }
                Err(err) => eprintln!(
                    "[zero-code-rust] set_config_option {actual_id}={value_str} failed: {err}"
                ),
            }
        }
    }

    async fn run_prompt(self: &Arc<Self>, blocks: Vec<serde_json::Value>) {
        {
            let len = self.all_updates.lock().unwrap().len();
            *self.turn_start.lock().unwrap() = len;
            // Bound memory: a long-lived session must not grow without limit.
            if len > 8000 {
                let mut all = self.all_updates.lock().unwrap();
                let drop = all.len().saturating_sub(4000);
                all.drain(0..drop);
                *self.turn_start.lock().unwrap() = 0;
            }
        }
        *self.status.lock().unwrap() = "running".to_string();
        self.store.update_conversation_status(&self.session_id, "running");
        self.broadcast(&serde_json::json!({ "type": "status", "status": "running" }));
        let res = self
            .handle
            .call_within(
                "session/prompt",
                serde_json::json!({
                    "sessionId": self.session_id,
                    "prompt": blocks,
                }),
                Duration::from_secs(60 * 60),
            )
            .await;
        match res {
            Ok(p_res) => {
                let sr = p_res
                    .get("stopReason")
                    .and_then(|s| s.as_str())
                    .unwrap_or("end_turn")
                    .to_string();
                *self.last_stop_reason.lock().unwrap() = Some(sr.clone());
                *self.status.lock().unwrap() = "idle".to_string();
                self.flush_turn();
                self.store.update_conversation_status(&self.session_id, "idle");
                self.broadcast(&serde_json::json!({ "type": "done", "stopReason": sr }));
            }
            Err(err) => {
                *self.status.lock().unwrap() = "idle".to_string();
                self.flush_turn();
                self.store.update_conversation_status(&self.session_id, "idle");
                self.broadcast(&serde_json::json!({ "type": "error", "message": err }));
            }
        }
        self.broadcast(&serde_json::json!({ "type": "status", "status": "idle" }));
    }

    /// Record one config selection and mirror the whole map into SQLite, so a
    /// reopened thread comes back with the same model and thinking level.
    fn remember_config(&self, config_id: &str, value: &serde_json::Value) {
        let (model, thinking, config_json) = {
            let mut map = self.config_map.lock().unwrap();
            map.insert(config_id.to_string(), value.clone());
            let model = map
                .get("model")
                .or_else(|| map.get("model_id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let thinking = map
                .get("reasoning_effort")
                .or_else(|| map.get("thinking"))
                .or_else(|| map.get("thought_level"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            (model, thinking, serde_json::Value::Object(map.clone()).to_string())
        };
        self.store.update_conversation_config(
            &self.session_id,
            model.as_deref(),
            thinking.as_deref(),
            Some(&config_json),
            None,
            None,
        );
    }

    /// Write the turn that just finished into SQLite as whole messages.
    ///
    /// Streaming chunks are merged per kind, tool calls keep their final
    /// merged update as metadata, so a reload renders the same transcript
    /// without replaying thousands of WebSocket frames.
    fn flush_turn(&self) {
        let start = *self.turn_start.lock().unwrap();
        let updates: Vec<serde_json::Value> = {
            let all = self.all_updates.lock().unwrap();
            if start >= all.len() {
                return;
            }
            all[start..].to_vec()
        };

        for (index, (kind, text, meta)) in turn_rows(&updates).iter().enumerate() {
            let id = format!("m{}-{}-{}", start, index, kind);
            self.store
                .add_chat_message(&id, &self.session_id, kind, text, meta.as_deref());
        }
    }

    async fn kill_process(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(process) = self.process.lock().await.take() {
            stop_process(process).await;
        }
    }
}

static MANAGED_SESSIONS: OnceLock<Mutex<HashMap<String, Arc<ManagedAcpSession>>>> = OnceLock::new();
static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_PERMISSION_ID: AtomicU64 = AtomicU64::new(1);

fn managed_sessions() -> &'static Mutex<HashMap<String, Arc<ManagedAcpSession>>> {
    MANAGED_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// How long a thread may sit with nobody attached before its agent is killed.
/// Every refresh used to leak a `codex-acp` process until the host ran out of
/// memory (and swap), which then made new sessions crawl or hang.
const IDLE_GRACE: Duration = Duration::from_secs(3 * 60);

/// A client that sends keepalives but has gone quiet for this long is holding
/// a half-open socket (laptop asleep, network gone); the agent is nobody's
/// any more even though the socket looks attached.
const KEEPALIVE_SILENCE: Duration = Duration::from_secs(90);

fn keepalive_silence() -> Duration {
    std::env::var("ZC_KEEPALIVE_SILENCE_SECS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(KEEPALIVE_SILENCE)
}

/// The grace period, overridable for tests and for hosts that want a tighter
/// budget. A turn still in flight gets three times as long to finish.
fn idle_grace() -> Duration {
    std::env::var("ZC_IDLE_GRACE_SECS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(IDLE_GRACE)
}

/// Stop every agent process the server still owns.
///
/// A `systemctl restart` briefly runs without our cleanup, which left the
/// adapters behind; the supervisor stops them here before the process exits.
pub async fn shutdown_all_sessions() {
    let sessions: Vec<Arc<ManagedAcpSession>> = managed_sessions()
        .lock()
        .unwrap()
        .drain()
        .map(|(_, session)| session)
        .collect();
    futures_util::future::join_all(sessions.iter().map(|session| session.kill_process())).await;
}

/// Kill agents nobody is attached to any more, plus sessions whose process
/// already died. Called on a timer from `main`.
pub fn reap_idle_sessions() {
    let now = std::time::Instant::now();
    let mut stale: Vec<(String, Arc<ManagedAcpSession>)> = Vec::new();
    {
        let sessions = managed_sessions().lock().unwrap();
        for (sid, sess) in sessions.iter() {
            // Drop a connection whose client stopped answering, so the grace
            // period below can reap it instead of waiting for a TCP timeout.
            if sess.saw_ping.load(Ordering::SeqCst)
                && now.duration_since(*sess.last_seen.lock().unwrap()) >= keepalive_silence()
            {
                let mut subs = sess.subscribers.lock().unwrap();
                if !subs.is_empty() {
                    subs.clear();
                    *sess.idle_since.lock().unwrap() = Some(now);
                }
            }
            if !sess.subscribers.lock().unwrap().is_empty() {
                continue;
            }
            if !sess.alive.load(Ordering::SeqCst) {
                stale.push((sid.clone(), sess.clone()));
                continue;
            }
            let grace = idle_grace();
            let limit = if *sess.status.lock().unwrap() == "running" {
                // A turn that is still working keeps the old 30 minute budget
                // even if the browser went away; an idle thread gets 3.
                grace.saturating_mul(10)
            } else {
                grace
            };
            let idle_for = sess
                .idle_since
                .lock()
                .unwrap()
                .map(|since| now.duration_since(since));
            if idle_for.is_some_and(|idle| idle >= limit) {
                stale.push((sid.clone(), sess.clone()));
            }
        }
    }
    for (sid, sess) in stale {
        managed_sessions().lock().unwrap().remove(&sid);
        tokio::spawn(async move { sess.kill_process().await });
    }
}

async fn handle_agent_socket(socket: WebSocket, state: Arc<AppState>) {
    let conn_id = NEXT_CONN_ID.fetch_add(1, Ordering::SeqCst);
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_sender.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let mut current_session: Option<Arc<ManagedAcpSession>> = None;

    while let Some(Ok(Message::Text(raw))) = ws_receiver.next().await {
        let Ok(msg) = serde_json::from_str::<serde_json::Value>(&raw) else {
            let _ = tx.send(
                serde_json::json!({ "type": "error", "message": "Invalid JSON message" })
                    .to_string(),
            );
            continue;
        };

        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if let Some(ref sess) = current_session {
            *sess.last_seen.lock().unwrap() = std::time::Instant::now();
            if msg_type == "ping" {
                sess.saw_ping.store(true, Ordering::SeqCst);
            }
        }
        match msg_type {
            "list" => {
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if state.workspaces.get(&ws_id).is_some() {
                    // Same source as the REST endpoint: our own store. An
                    // in-memory session that is still streaming is the only
                    // thing that can make a stored row "running".
                    let mut sessions: Vec<serde_json::Value> = state
                        .store
                        .list_conversations_for_workspace(&ws_id)
                        .iter()
                        .map(conversation_summary)
                        .collect();
                    let live: Vec<(String, bool)> = managed_sessions()
                        .lock()
                        .unwrap()
                        .values()
                        .filter(|s| s.workspace_id == ws_id && s.alive.load(Ordering::SeqCst))
                        .map(|s| (s.session_id.clone(), *s.status.lock().unwrap() == "running"))
                        .collect();
                    for (session_id, running) in live {
                        if let Some(found) = sessions
                            .iter_mut()
                            .find(|item| item["sessionId"].as_str() == Some(session_id.as_str()))
                        {
                            found["running"] = serde_json::Value::Bool(running);
                            found["status"] = serde_json::Value::String(
                                if running { "running" } else { "idle" }.to_string(),
                            );
                        }
                    }
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "sessions",
                            "workspaceId": ws_id,
                            "sessions": sessions,
                        })
                        .to_string(),
                    );
                }
            }
            "start" | "resume" => {
                if let Some(prev) = current_session.take() {
                    prev.detach(conn_id);
                }

                let provider = msg
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex")
                    .to_string();
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let resume_sid = if msg_type == "resume" {
                    msg.get("sessionId")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                } else {
                    None
                };

                let Some(ws) = state.workspaces.get(&ws_id) else {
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

                // If resuming an already-active managed session, reattach without spawning a duplicate process
                if let Some(ref sid_to_load) = resume_sid {
                    let existing = managed_sessions().lock().unwrap().get(sid_to_load).cloned();
                    if let Some(sess) = existing {
                        if sess.alive.load(Ordering::SeqCst) {
                            // A reattach must honour the selection the thread
                            // was running, not the adapter's own default.
                            if let Some(cfg) = msg.get("config").and_then(|v| v.as_object()) {
                                sess.apply_config(cfg).await;
                            }
                            sess.attach(conn_id, tx.clone());
                            current_session = Some(sess);
                            continue;
                        } else {
                            managed_sessions().lock().unwrap().remove(sid_to_load);
                            sess.kill_process().await;
                        }
                    }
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

                let cua_mcp = if provider != "agy" {
                    resolve_cua_mcp_server(&state.data_dir, Some(&ws.path)).await
                } else {
                    None
                };
                let mcp_servers = match cua_mcp {
                    Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
                    None => Vec::new(),
                };

                let hub = SessionHub::new(conn_id, tx.clone());
                let spawned = if acp_backend() == "sdk" {
                    spawn_sdk_agent(&cmd_name, &args, &ws.path, &extra_env, &hub).await
                } else {
                    spawn_legacy_agent(&cmd_name, &args, &ws.path, &extra_env, &hub)
                };
                let (handle, process, pid) = match spawned {
                    Ok(spawned) => spawned,
                    Err(message) => {
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": message })
                                .to_string(),
                        );
                        continue;
                    }
                };
                let SessionHub {
                    subscribers,
                    all_updates,
                    replayed,
                    replaying,
                    alive: alive_flag,
                    pending_permissions,
                } = hub;
                if let Err(err) = handle
                    .call_within(
                        "initialize",
                        serde_json::json!({
                            "protocolVersion": 1,
                            "clientCapabilities": client_capabilities(),
                            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
                        }),
                        Duration::from_secs(30),
                    )
                    .await
                {
                    stop_process(process).await;
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": format!("The agent did not start: {err}"),
                        })
                        .to_string(),
                    );
                    continue;
                }

                // Drop the replayed history instead of streaming it; the same
                // messages are already persisted.
                replaying.store(resume_sid.is_some(), Ordering::SeqCst);
                let session_res = if let Some(ref sid_to_load) = resume_sid {
                    handle
                        .call_within(
                            "session/load",
                            serde_json::json!({
                                "sessionId": sid_to_load,
                                "cwd": ws.path,
                                "mcpServers": mcp_servers,
                            }),
                            Duration::from_secs(60),
                        )
                        .await
                } else {
                    handle
                        .call_within(
                            "session/new",
                            serde_json::json!({
                                "cwd": ws.path,
                                "mcpServers": mcp_servers,
                            }),
                            Duration::from_secs(60),
                        )
                        .await
                };
                replaying.store(false, Ordering::SeqCst);

                match session_res {
                    Ok(res) => {
                        let sid = resume_sid.clone().unwrap_or_else(|| {
                            res.get("sessionId")
                                .and_then(|s| s.as_str())
                                .unwrap_or("session-1")
                                .to_string()
                        });

                        // A thread whose first turn never finished has no rows
                        // in SQLite, so its replayed updates are all we have.
                        if resume_sid.is_some()
                            && state.store.get_chat_messages(&sid).is_empty()
                        {
                            let buffered = replayed.lock().unwrap().clone();
                            if !buffered.is_empty() {
                                *all_updates.lock().unwrap() = buffered;
                            }
                        }

                        let config_options = normalize_config_options(res.get("configOptions"));
                        let models = normalize_models(res.get("models"));

                        let initial_cfg: Option<serde_json::Map<String, serde_json::Value>> =
                            msg.get("config").and_then(|v| v.as_object()).cloned();
                        let initial_model = initial_cfg
                            .as_ref()
                            .and_then(|c| c.get("model").or_else(|| c.get("model_id")))
                            .and_then(|v| v.as_str());
                        let initial_thinking = initial_cfg
                            .as_ref()
                            .and_then(|c| {
                                c.get("reasoning_effort")
                                    .or_else(|| c.get("thinking"))
                                    .or_else(|| c.get("thought_level"))
                            })
                            .and_then(|v| v.as_str());
                        let initial_cfg_json = initial_cfg
                            .as_ref()
                            .map(|c| serde_json::Value::Object(c.clone()).to_string());
                        let cfg_opts_json = serde_json::to_string(&config_options).ok();
                        let models_json = serde_json::to_string(&models).ok();

                        state.store.upsert_conversation(
                            &sid,
                            &ws_id,
                            "",
                            &provider,
                            initial_model,
                            initial_thinking,
                            initial_cfg_json.as_deref(),
                            cfg_opts_json.as_deref(),
                            models_json.as_deref(),
                            "idle",
                        );

                        let managed = Arc::new(ManagedAcpSession {
                            session_id: sid.clone(),
                            workspace_id: ws_id,
                            provider: provider.clone(),
                            pid,
                            handle,
                            process: tokio::sync::Mutex::new(Some(process)),
                            subscribers,
                            all_updates,
                            config_options: Mutex::new(config_options.clone()),
                            models: Mutex::new(models.clone()),
                            status: Mutex::new("idle".to_string()),
                            last_stop_reason: Mutex::new(if resume_sid.is_some() {
                                Some("resumed".to_string())
                            } else {
                                None
                            }),
                            alive: alive_flag,
                            store: state.store.clone(),
                            // Start empty: this map records the values the
                            // adapter has *accepted*. Seeding it with the
                            // caller's selection made `apply_config` treat
                            // every value as live and skip `set_config_option`,
                            // so a fresh session silently ran on the agent's
                            // own default model.
                            config_map: Mutex::new(serde_json::Map::new()),
                            turn_start: Mutex::new(0),
                            idle_since: Mutex::new(None),
                            last_seen: Mutex::new(std::time::Instant::now()),
                            saw_ping: AtomicBool::new(false),
                            pending_permissions,
                        });

                        managed_sessions()
                            .lock()
                            .unwrap()
                            .insert(sid.clone(), managed.clone());

                        managed.broadcast(&serde_json::json!({
                            "type": "status",
                            "status": "ready",
                            "provider": provider,
                            "sessionId": sid,
                            "pid": pid,
                        }));

                        // Apply the caller's saved selection before advertising
                        // anything: a reopened thread must keep the model and
                        // thinking level it was running, not the adapter default.
                        if let Some(cfg_obj) = msg.get("config").and_then(|v| v.as_object()) {
                            managed.apply_config(cfg_obj).await;
                        }

                        let advertised = managed.advertised_config();
                        if !advertised.is_empty() || !models.is_empty() {
                            managed.broadcast(&serde_json::json!({
                                "type": "config",
                                "configOptions": advertised,
                                "models": models,
                            }));
                        }

                        if msg_type == "start" {
                            let text = msg.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
                            if !text.is_empty() {
                                if managed.provider == "codex"
                                    && state.store.conversation_is_unnamed(&managed.session_id)
                                {
                                    name_conversation(&managed.handle, &managed.session_id, text)
                                        .await;
                                }
                                let msg_id = format!("user-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
                                state.store.add_chat_message(&msg_id, &managed.session_id, "user", text, None);
                            }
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
                                let sess_turn = managed.clone();
                                tokio::spawn(async move {
                                    sess_turn.run_prompt(blocks).await;
                                });
                            } else {
                                managed.broadcast(
                                    &serde_json::json!({ "type": "status", "status": "idle" }),
                                );
                            }
                        } else {
                            managed.broadcast(
                                &serde_json::json!({ "type": "done", "stopReason": "resumed" }),
                            );
                            managed.broadcast(
                                &serde_json::json!({ "type": "status", "status": "idle" }),
                            );
                        }

                        current_session = Some(managed);
                    }
                    Err(err) => {
                        stop_process(process).await;
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": err }).to_string(),
                        );
                    }
                }
            }
            "message" => {
                if let Some(ref sess) = current_session {
                    let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        if sess.provider == "codex"
                            && state.store.conversation_is_unnamed(&sess.session_id)
                        {
                            name_conversation(&sess.handle, &sess.session_id, text).await;
                        }
                        let msg_id = format!("user-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
                        state.store.add_chat_message(&msg_id, &sess.session_id, "user", text, None);
                    }
                    let blocks = build_prompt_blocks(&msg, "text");
                    let sess_turn = sess.clone();
                    tokio::spawn(async move {
                        sess_turn.run_prompt(blocks).await;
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
            "steer" => {
                if let Some(ref sess) = current_session {
                    let blocks = build_prompt_blocks(&msg, "text");
                    let sess_steer = sess.clone();
                    tokio::spawn(async move {
                        let steer_res = sess_steer
                            .handle
                            .call(
                                "_session/steering",
                                serde_json::json!({
                                    "sessionId": sess_steer.session_id,
                                    "prompt": blocks,
                                    "_meta": { "steering": { "idleBehavior": "promptRequired" } }
                                }),
                            )
                            .await;
                        let accepted = steer_res
                            .ok()
                            .and_then(|r| {
                                r.get("outcome").and_then(|o| o.as_str()).map(String::from)
                            })
                            .as_deref()
                            == Some("accepted");
                        if !accepted {
                            sess_steer.run_prompt(blocks).await;
                        }
                    });
                }
            }
            "config" | "set_config" => {
                if let Some(ref sess) = current_session {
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
                        let sess_cfg = sess.clone();
                        tokio::spawn(async move {
                            if let Ok(res) = sess_cfg
                                .handle
                                .call(
                                    "session/set_config_option",
                                    serde_json::json!({
                                        "sessionId": sess_cfg.session_id,
                                        "configId": config_id,
                                        "value": value,
                                    }),
                                )
                                .await
                            {
                                let config_options =
                                    normalize_config_options(res.get("configOptions"));
                                if !config_options.is_empty() {
                                    *sess_cfg.config_options.lock().unwrap() =
                                        config_options.clone();
                                }
                                sess_cfg.remember_config(&config_id, &value);
                                sess_cfg.broadcast(&serde_json::json!({
                                    "type": "config",
                                    "configOptions": sess_cfg.advertised_config(),
                                }));
                            }
                        });
                    }
                }
            }
            "permission" => {
                // The browser answered a `permission_request`. Until now the
                // agent is blocked, so an unknown id means it already expired.
                if let Some(ref sess) = current_session {
                    let request_id = msg
                        .get("requestId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let option_id = msg.get("optionId").and_then(|v| v.as_str());
                    let pending = sess
                        .pending_permissions
                        .lock()
                        .unwrap()
                        .remove(request_id);
                    if let Some(pending) = pending {
                        match option_id {
                            Some(option) => pending.select(option),
                            None => pending.cancel(),
                        }
                    }
                }
            }
            // Keepalive: `last_seen` was already bumped above.
            "ping" => {}
            "cancel" => {
                if let Some(ref sess) = current_session {
                    sess.handle.notify(
                        "session/cancel",
                        serde_json::json!({ "sessionId": sess.session_id }),
                    );
                }
            }
            "close" => {
                if let Some(sess) = current_session.take() {
                    managed_sessions().lock().unwrap().remove(&sess.session_id);
                    sess.kill_process().await;
                }
                let _ = tx.send(serde_json::json!({ "type": "closed" }).to_string());
            }
            _ => {}
        }
    }

    if let Some(sess) = current_session.take() {
        sess.detach(conn_id);
    }
    writer_task.abort();
}

pub async fn get_chat_conversation(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    if let Some(conv) = state.store.get_conversation(&id) {
        Json(serde_json::json!({ "conversation": conv })).into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Conversation not found" })),
        )
            .into_response()
    }
}

pub async fn get_chat_messages(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let messages = state.store.get_chat_messages(&id);
    Json(serde_json::json!({ "messages": messages })).into_response()
}

pub async fn delete_chat_conversation(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let deleted = state.store.delete_conversation(&id);
    Json(serde_json::json!({ "deleted": deleted })).into_response()
}

#[cfg(test)]
mod tests {
    use super::turn_rows;

    fn model_option(model: &str, choices: &[&str]) -> Vec<serde_json::Value> {
        vec![serde_json::json!({
            "id": "model",
            "currentValue": model,
            "options": choices
                .iter()
                .map(|value| serde_json::json!({ "value": value }))
                .collect::<Vec<_>>(),
        })]
    }

    #[test]
    fn flags_a_model_the_agent_does_not_offer() {
        // Exactly the case that wasted a run: a model id from a stale config.
        assert_eq!(
            super::unknown_model(&model_option("gpt-5.6-luna", &["gpt-6.1-sol"])),
            Some("gpt-5.6-luna".to_string())
        );
    }

    #[test]
    fn accepts_a_listed_model_and_an_empty_catalogue() {
        assert_eq!(
            super::unknown_model(&model_option("gpt-6.1-sol", &["gpt-6.1-sol"])),
            None
        );
        // An adapter that advertises no choices cannot be checked.
        assert_eq!(super::unknown_model(&model_option("anything", &[])), None);
    }

    fn chunk(kind: &str, text: &str) -> serde_json::Value {
        serde_json::json!({
            "sessionUpdate": kind,
            "content": { "type": "text", "text": text }
        })
    }

    fn tool(id: &str, call: bool, title: &str, output: Option<&str>) -> serde_json::Value {
        let mut v = serde_json::json!({
            "sessionUpdate": if call { "tool_call" } else { "tool_call_update" },
            "toolCallId": id,
            "title": title,
            "status": if call { "pending" } else { "completed" },
        });
        if let Some(out) = output {
            v["rawOutput"] = serde_json::Value::String(out.to_string());
        }
        v
    }

    #[test]
    fn merges_streamed_chunks_per_kind() {
        let updates = vec![
            chunk("user_message_chunk", "hi"),
            chunk("agent_thought_chunk", "thinking "),
            chunk("agent_thought_chunk", "hard"),
            chunk("agent_message_chunk", "Hel"),
            chunk("agent_message_chunk", "lo"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "thought");
        assert_eq!(rows[0].1, "thinking hard");
        assert_eq!(rows[1].0, "agent");
        assert_eq!(rows[1].1, "Hello");
    }

    #[test]
    fn folds_tool_updates_and_keeps_ordering() {
        let updates = vec![
            chunk("agent_message_chunk", "running it"),
            tool("t1", true, "Run tests", None),
            tool("t1", false, "Run tests", Some("ok")),
            chunk("agent_message_chunk", "done"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 3, "agent text, tool, agent text");
        assert_eq!(rows[0].0, "agent");
        assert_eq!(rows[1].0, "tool");
        assert_eq!(rows[1].1, "t1");
        let meta: serde_json::Value =
            serde_json::from_str(rows[1].2.as_deref().expect("tool metadata")).unwrap();
        assert_eq!(meta["status"], "completed");
        assert_eq!(meta["rawOutput"], "ok");
        assert_eq!(rows[2].0, "agent");
        assert_eq!(rows[2].1, "done");
    }

    #[test]
    fn ignores_other_update_kinds() {
        let updates = vec![serde_json::json!({ "sessionUpdate": "available_commands_update" })];
        assert!(turn_rows(&updates).is_empty());
    }

    #[test]
    fn ignores_model_warning_chunks() {
        let updates = vec![
            chunk(
                "agent_message_chunk",
                "Warning: This session was recorded with model deepseek-v4.1-flash but is resuming with gpt-6.1-terra. Consider switching back to deepseek-v4.1-flash as it may affect Codex performance.",
            ),
            chunk("agent_message_chunk", "Hello world"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "agent");
        assert_eq!(rows[0].1, "Hello world");
    }
}
